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
const batch = z.strictObject({ vault: uuid, rows: z.array(entry).min(1).max(batchSize) })
  .refine(({ rows }) => new Set(rows.map(r => r.id)).size === rows.length);
const bytes = value => Buffer.from(value, 'base64');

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
    const { rows } = await db.query(`SELECT e.id,e.version,e.iv,e.ciphertext
      FROM fin.entries e JOIN fin.vaults v ON v.id=e.vault_id
      WHERE v.owner_id=$1 AND v.id=$2 AND ($3::uuid IS NULL OR e.id>$3)
        AND e.ciphertext IS NOT NULL ORDER BY e.id LIMIT 101`, [owner, id, after]);
    const page = rows.slice(0, 100).map(row => ({
      ...row, iv: row.iv.toString('base64'), ciphertext: row.ciphertext.toString('base64')
    }));
    res.json({ rows: page, next: rows.length > 100 ? page.at(-1).id : null });
  });

  app.post('/api/entries', async ({ db, owner, body }, res) => {
    const { vault, rows } = batch.parse(body);
    const result = await db.query(`INSERT INTO fin.entries (vault_id,id,version,iv,ciphertext)
      SELECT v.id,r.id,r.version,decode(r.iv,'base64'),decode(r.ciphertext,'base64')
      FROM fin.vaults v CROSS JOIN jsonb_to_recordset($3::jsonb)
        AS r(id uuid, version smallint, iv text, ciphertext text)
      WHERE v.owner_id=$1 AND v.id=$2
      ON CONFLICT (vault_id,id) DO NOTHING`, [owner, vault, JSON.stringify(rows)]);
    if (!result.rowCount) {
      const match = await db.query('SELECT 1 FROM fin.vaults WHERE owner_id=$1 AND id=$2', [owner, vault]);
      if (!match.rowCount) return res.sendStatus(404);
    }
    res.json({ inserted: result.rowCount });
  });

  app.delete('/api/entries/:vault/:id', async ({ db, owner, params }, res) => {
    const result = await db.query(`UPDATE fin.entries e SET ciphertext=NULL FROM fin.vaults v
      WHERE v.owner_id=$1 AND v.id=$2 AND e.vault_id=v.id AND e.id=$3 AND e.ciphertext IS NOT NULL`,
      [owner, uuid.parse(params.vault), uuid.parse(params.id)]);
    res.sendStatus(result.rowCount ? 204 : 404);
  });
}
