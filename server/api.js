import express from 'express';
import { z } from 'zod';
import { batchSize, kdf, maxPayload } from '../format.js';

const binary = (min, max = min) => z.base64().max(4 * Math.ceil(max / 3)).refine(value => {
  const bytes = Buffer.from(value, 'base64');
  return bytes.length >= min && bytes.length <= max && bytes.toString('base64') === value;
});
const uuid = z.uuid().lowercase();
const envelope = { id: uuid, version: z.literal(1), iv: binary(12) };
const vault = z.strictObject({
  ...envelope, salt: binary(16), wrapped: binary(48),
  kdf: z.strictObject(Object.fromEntries(Object.entries(kdf).map(([k, v]) => [k, z.literal(v)])))
});
const entry = z.strictObject({ ...envelope, ciphertext: binary(17, maxPayload + 16) });
const generationToken = z.string().min(1).max(64);
const batch = z.strictObject({
  vault: uuid, generation: generationToken.optional(), rows: z.array(entry).min(1).max(batchSize)
})
  .refine(({ rows }) => new Set(rows.map(r => r.id)).size === rows.length);
const replacements = batch.safeExtend({ generation: generationToken });
const deletion = z.strictObject({ generation: generationToken.optional() });
const bytes = value => Buffer.from(value, 'base64');

async function writeEntries(pool, owner, { vault, generation, missingStatus = 404 }, mutate) {
  const db = await pool.connect();
  let releaseError;
  try {
    await db.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await db.query('SELECT fin.lock_entry_writes()');
    const readGeneration = async () => (await db.query(
      'SELECT entry_generation FROM fin.vaults WHERE owner_id=$1 AND id=$2', [owner, vault]
    )).rows[0]?.entry_generation;
    const current = await readGeneration();
    let result;
    if (!current) result = { status: missingStatus };
    else if (generation && generation !== current) result = { status: 409 };
    else result = await mutate(db);
    if (result.status) {
      await db.query('ROLLBACK');
      return result;
    }
    const updatedGeneration = await readGeneration();
    await db.query('COMMIT');
    return { ...result, generation: updatedGeneration };
  } catch (error) {
    await db.query('ROLLBACK').catch(rollbackError => { releaseError = rollbackError; });
    throw error;
  } finally {
    db.release(releaseError);
  }
}

export function api(app) {
  app.use('/api', express.json({ limit: '560kb', inflate: false }));

  app.get('/api/vault', async ({ db, owner }, res) => {
    const { rows } = await db.query(
      'SELECT id, version, kdf, salt, iv, wrapped, revision FROM fin.vaults WHERE owner_id=$1', [owner]);
    const v = rows[0];
    if (v) for (const field of ['salt', 'iv', 'wrapped']) v[field] = v[field].toString('base64');
    res.json({ vault: v ?? null });
  });

  app.post('/api/vault', async ({ db, owner, body }, res) => {
    const v = vault.parse(body);
    await db.query(`INSERT INTO fin.vaults (owner_id,id,version,kdf,salt,iv,wrapped)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [owner, v.id, v.version, v.kdf, bytes(v.salt), bytes(v.iv), bytes(v.wrapped)]);
    res.sendStatus(201);
  });

  app.put('/api/vault', async ({ db, owner, body }, res) => {
    const v = vault.extend({ revision: z.int().positive() }).parse(body);
    const result = await db.query(`UPDATE fin.vaults SET salt=$1,iv=$2,wrapped=$3,revision=revision+1
      WHERE owner_id=$4 AND id=$5 AND revision=$6 AND salt<>$1 AND iv<>$2`,
      [bytes(v.salt), bytes(v.iv), bytes(v.wrapped), owner, v.id, v.revision]);
    res.sendStatus(result.rowCount ? 204 : 409);
  });

  app.get('/api/entries/:vault', async ({ db, owner, params, query }, res) => {
    const id = uuid.parse(params.vault);
    const after = uuid.optional().parse(query.after);
    const { rows } = await db.query(`SELECT v.entry_generation,e.id,e.version,e.iv,e.ciphertext
      FROM fin.vaults v LEFT JOIN LATERAL (
        SELECT id,version,iv,ciphertext FROM fin.entries
        WHERE vault_id=v.id AND ($3::uuid IS NULL OR id>$3) AND ciphertext IS NOT NULL
        ORDER BY id LIMIT 101
      ) e ON true WHERE v.owner_id=$1 AND v.id=$2 ORDER BY e.id`, [owner, id, after]);
    if (!rows.length) return res.sendStatus(404);
    const page = rows[0].id ? rows.slice(0, 100).map(({ id, version, iv, ciphertext }) => ({
      id, version, iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64')
    })) : [];
    res.json({ rows: page, next: rows.length > 100 ? page.at(-1).id : null, generation: rows[0].entry_generation });
  });

  app.post('/api/entries', async ({ db: pool, owner, body }, res) => {
    const { vault, rows, generation } = batch.parse(body);
    const result = await writeEntries(pool, owner, { vault, generation }, async db => {
      const { rowCount } = await db.query(`INSERT INTO fin.entries (vault_id,id,version,iv,ciphertext)
        SELECT $1,r.id,r.version,decode(r.iv,'base64'),decode(r.ciphertext,'base64')
        FROM jsonb_to_recordset($2::jsonb) AS r(id uuid, version smallint, iv text, ciphertext text)
        ON CONFLICT (vault_id,id) DO NOTHING`, [vault, JSON.stringify(rows)]);
      return { inserted: rowCount };
    });
    if (result.status) return res.sendStatus(result.status);
    res.json(result);
  });

  app.put('/api/entries', async ({ db: pool, owner, body }, res) => {
    const { vault, rows, generation } = replacements.parse(body);
    const result = await writeEntries(pool, owner, { vault, generation, missingStatus: 409 }, async db => {
      const { rowCount } = await db.query(`UPDATE fin.entries e
        SET iv=decode(r.iv,'base64'),ciphertext=decode(r.ciphertext,'base64')
        FROM jsonb_to_recordset($2::jsonb) AS r(id uuid, version smallint, iv text, ciphertext text)
        WHERE e.vault_id=$1 AND e.id=r.id AND e.version=r.version AND e.ciphertext IS NOT NULL
          AND e.iv<>decode(r.iv,'base64')`, [vault, JSON.stringify(rows)]);
      return rowCount === rows.length ? { updated: rowCount } : { status: 409 };
    });
    if (result.status) return res.sendStatus(result.status);
    res.json(result);
  });

  app.delete('/api/entries/:vault/:id', async ({ db: pool, owner, params, body }, res) => {
    const vault = uuid.parse(params.vault);
    const id = uuid.parse(params.id);
    const { generation } = deletion.parse(body ?? {});
    const result = await writeEntries(pool, owner, { vault, generation }, async db => {
      const { rowCount } = await db.query(`UPDATE fin.entries SET ciphertext=NULL
        WHERE vault_id=$1 AND id=$2 AND ciphertext IS NOT NULL`, [vault, id]);
      return rowCount ? {} : { status: 404 };
    });
    if (result.status) return res.sendStatus(result.status);
    if (!generation) return res.sendStatus(204);
    res.json(result);
  });
}
