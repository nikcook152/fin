import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import pg from 'pg';
import { decrypt, encrypt } from '../client/vault.js';
import { kdf } from '../format.js';
import { createApp } from '../server/app.js';
import { cluster } from './database.js';

const owner = 78684176;
const record = { date: '2026-12-01', title: 'Synthetic entry', amount: -275, category: 'Old', type: 'Expense' };

async function seedLegacyVault({ migrator, pool }, vault, rows) {
  const name = '001_vault.sql';
  const sql = await readFile(new URL('../db/migrations/' + name, import.meta.url), 'utf8');
  const db = new pg.Client(migrator);
  await db.connect();
  try {
    await db.query(`BEGIN;
      CREATE TABLE fin.migrations (
        name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    await db.query(sql);
    await db.query('INSERT INTO fin.migrations (name, checksum) VALUES ($1, $2)',
      [name, createHash('sha256').update(sql).digest('hex')]);
    await db.query('COMMIT');
  } finally {
    await db.end();
  }
  await pool.query(`INSERT INTO fin.vaults (owner_id,id,version,kdf,salt,iv,wrapped)
    VALUES ($1,$2,1,$3,$4,$5,$6)`, [owner, vault, kdf, randomBytes(16), randomBytes(12), randomBytes(48)]);
  for (const row of rows) {
    await pool.query(`INSERT INTO fin.entries (vault_id,id,version,iv,ciphertext) VALUES ($1,$2,1,$3,$4)`,
      [vault, row.id, Buffer.from(row.iv, 'base64'), row.ciphertext && Buffer.from(row.ciphertext, 'base64')]);
  }
}

async function session(t, pool) {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  server.on('request', createApp(pool, {
    origin,
    clientId: 'test', clientSecret: 'test', sessionSecret: randomBytes(32),
    githubFetch: async url => Response.json(url.endsWith('/user') ? { id: owner } : { access_token: 'test' })
  }));
  const headers = { origin, 'content-type': 'application/json', 'x-fin': '1' };
  const start = await fetch(origin + '/auth/github', { method: 'POST', headers });
  const state = new URL((await start.json()).url).searchParams.get('state');
  const login = await fetch(origin + '/auth/github/callback?code=fake&state=' + state, {
    redirect: 'manual', headers: { cookie: cookiePair(start.headers.getSetCookie()[0]) }
  });
  const cookie = login.headers.getSetCookie().find(value => value.startsWith('__Host-fin-session='));
  assert.ok(cookie);
  headers.cookie = cookiePair(cookie);

  return async (method, path, status, body) => {
    const response = await fetch(origin + path, { method, headers, body: JSON.stringify(body) });
    if (status === null) return response;
    assert.equal(response.status, status, method + ' ' + path + ' returned ' + response.status);
    return status === 200 && response.json();
  };
}

const cookiePair = value => value.split(';')[0];

test('encrypted edits, nonce history and concurrent entry writes', { timeout: 30000 }, async t => {
  const vault = randomUUID();
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const keys = { id: vault, key };
  const makeRow = (id, patch) => encrypt(keys, { ...record, ...patch }, id);
  const [a, b, dead] = await Promise.all([makeRow(), makeRow(), makeRow()]);
  const { pool, admin } = await cluster(t, {
    beforeMigrate: config => seedLegacyVault(config, vault, [a, b, { ...dead, ciphertext: null }])
  });
  const request = await session(t, pool);
  const path = '/api/entries/' + vault;
  const get = after => request('GET', path + (after ? '?after=' + after : ''), 200);
  const write = (method, rows, generation, status = 200) =>
    request(method, '/api/entries', status, { vault, rows, generation });
  const remove = (id, generation, status = 200) =>
    request('DELETE', path + '/' + id, status, generation && { generation });
  const order = rows => [...rows].sort((a, b) => a.id.localeCompare(b.id));

  const initial = await get();
  assert.equal(typeof initial.generation, 'string');
  assert.deepEqual(initial.rows, order([a, b]));
  assert.equal(initial.next, null);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM fin.entry_nonces')).rows[0].n, 3);
  await request('GET', '/api/entries/' + randomUUID(), 404);
  await request('GET', '/ready', 204);

  const edited = await makeRow(a.id, { amount: 1275, category: 'New' });
  const one = await write('PUT', [edited], initial.generation);
  assert.equal(one.updated, 1);
  assert.notEqual(one.generation, initial.generation);
  const afterEdit = await get();
  assert.deepEqual(afterEdit, { rows: order([edited, b]), next: null, generation: one.generation });
  assert.deepEqual(await decrypt(keys, afterEdit.rows.find(row => row.id === a.id)),
    { ...record, id: a.id, amount: 1275, category: 'New' });
  assert.deepEqual(await write('POST', [a, dead]), { inserted: 0, generation: one.generation });
  await write('POST', [{ ...a, id: randomUUID() }], undefined, 409);
  await write('POST', [{ ...dead, id: randomUUID() }], undefined, 409);
  await write('PUT', [a], one.generation, 409);
  await write('PUT', [edited], 'unrecognized-token', 409);
  await write('PUT', [edited], one.generation, 409);
  await write('PUT', [edited], undefined, 400);
  await request('PUT', '/api/entries', 409, { vault: randomUUID(), generation: one.generation, rows: [edited] });

  const newA = await makeRow(a.id, { category: 'Batch' });
  const newB = await makeRow(b.id, { category: 'Batch' });
  await write('PUT', [newA, newA], one.generation, 400);
  await write('PUT', [newB, await makeRow()], one.generation, 409);
  await write('PUT', [newB, await makeRow(dead.id)], one.generation, 409);
  await write('PUT', [newA, { ...newB, iv: newA.iv }], one.generation, 409);
  await write('PUT', [newB, a], one.generation, 409);
  assert.deepEqual(await get(), afterEdit);

  const both = await write('PUT', [newA, newB], one.generation);
  assert.equal(both.updated, 2);
  assert.notEqual(both.generation, one.generation);
  assert.deepEqual((await get()).rows, order([newA, newB]));
  await assert.rejects(pool.query('UPDATE fin.entries SET ciphertext=$1 WHERE id=$2',
    [Buffer.from(dead.ciphertext, 'base64'), dead.id]), { code: '23514' });

  const staleAdd = await makeRow();
  await write('POST', [staleAdd], one.generation, 409);
  await remove(a.id, one.generation, 409);
  const add = await write('POST', [staleAdd], both.generation);
  assert.equal(add.inserted, 1);
  assert.notEqual(add.generation, both.generation);
  const discarded = await remove(staleAdd.id, add.generation);
  assert.notEqual(discarded.generation, add.generation);
  await remove(staleAdd.id, discarded.generation, 404);
  assert.deepEqual(await write('POST', [staleAdd]), { inserted: 0, generation: discarded.generation });

  const alternatives = await Promise.all([makeRow(a.id, { title: 'First' }), makeRow(b.id, { title: 'Second' })]);
  const race = await Promise.all(alternatives.map(row => write('PUT', [row], discarded.generation, null)));
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  const winner = race.findIndex(r => r.status === 200);
  const raced = await get();
  assert.equal((await race[winner].json()).generation, raced.generation);
  assert.deepEqual(raced.rows, order(winner === 0 ? [alternatives[0], newB] : [newA, alternatives[1]]));
  await remove(b.id, undefined, 204);
  assert.notEqual((await get()).generation, raced.generation);

  const filler = await Promise.all(Array.from({ length: 100 }, () => makeRow()));
  await write('POST', [...filler.slice(0, 50), a], undefined, 400);
  await write('POST', filler.slice(0, 50));
  const last = await write('POST', filler.slice(50));
  const first = await get();
  const second = await get(first.next);
  assert.equal(first.rows.length, 100);
  assert.equal(second.rows.length, 1);
  assert.equal(second.next, null);
  assert.equal(first.generation, last.generation);
  assert.equal(second.generation, last.generation);
  assert.deepEqual([...first.rows, ...second.rows].map(row => row.id), order([a, ...filler]).map(row => row.id));

  const legacy = await pool.connect();
  try {
    await legacy.query('BEGIN');
    await legacy.query('UPDATE fin.entries SET ciphertext=NULL WHERE vault_id=$1 AND id=$2', [vault, second.rows[0].id]);
    assert.deepEqual(await get(first.next), second);
    await legacy.query('COMMIT');
  } finally {
    await legacy.query('ROLLBACK');
    legacy.release();
  }
  const changed = await get(first.next);
  assert.deepEqual(changed.rows, []);
  assert.notEqual(changed.generation, first.generation);

  const updatedRecords = await Promise.all(first.rows.slice(0, 50).map(async row => ({
    ...await decrypt(keys, row), category: 'Bulk'
  })));
  const bulk = await Promise.all(updatedRecords.map(({ id, ...record }) => encrypt(keys, record, id)));
  const completed = await write('PUT', bulk, changed.generation);
  assert.equal(completed.updated, 50);
  const updated = await get();
  assert.equal(updated.generation, completed.generation);
  assert.deepEqual(await Promise.all(updated.rows.slice(0, 50).map(row => decrypt(keys, row))), updatedRecords);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM fin.entry_nonces')).rows[0].n, 158);
});
