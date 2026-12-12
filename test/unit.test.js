import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { parseCSV, exportCSV, compare, normalize } from '../client/records.js';
import { encrypt, decrypt, importIds } from '../client/vault.js';
import { databaseConfig, runtimePool, startupDiagnostic } from '../server/database.js';
import { spawnSync } from 'node:child_process';

const row = normalize(['29.2.2024', 'Dinner, "special"\nline two', '-1.234,56 €', 'Meals', 'expense']);
test('CSV round-trips multiline fields, signed cents, dates, duplicates and extra rows', () => {
  assert.equal(row.amount, -123456);
  assert.equal(row.date, '2024-02-29');
  const records = Array(1100).fill(row);
  const csv = exportCSV(records);
  assert.deepEqual(parseCSV('\ufeff' + csv), { records, invalid: [] });
  assert.deepEqual(compare(records, [row, { ...row, amount: 5 }]),
    { duplicates: 1099, matched: 1, missing: 1099, extra: 1 });
  for (const delimiter of [';', '\t']) {
    const data = parseCSV(['2/1/2025', 'A', '+4,75', 'B', 'Income'].join(delimiter));
    assert.equal(data.records[0].amount, 475);
    assert.equal(data.records[0].date, '2025-01-02');
  }
});
test('rejects invalid records without silently converting to zero', () => {
  for (const bad of ['2025-02-29,A,1,X,Expense', '2025-01-01,A,1,X,Unknown',
    '2025-01-01,A,1,X,Expense,extra', '2025-01-01,"broken,1,X,Expense',
    ...['', '1e10', '1.2345', '--5', 'foo', '1.2.3'].map(s => '2025-01-01,A,' + s + ',X,Expense')]) {
    assert.ok(parseCSV(bad).invalid.length);
  }
});
test('row integrity and keyed retry IDs', async () => {
  const keys = {
    key: await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    imports: await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
    id: crypto.randomUUID()
  };
  const id = await importIds(keys, [row, row]);
  assert.notEqual(await id(0), await id(1));
  assert.equal(await id(0), await (await importIds(keys, [row, row]))(0));
  const encrypted = await encrypt(keys, row, await id(0));
  assert.notEqual(encrypted.iv, (await encrypt(keys, row)).iv);
  assert.deepEqual(await decrypt(keys, encrypted), { ...row, id: encrypted.id });
  await assert.rejects(decrypt(keys, { ...encrypted, id: crypto.randomUUID() }));
  await assert.rejects(decrypt(keys, { ...encrypted, version: 2 }));
  await assert.rejects(decrypt({ ...keys, id: crypto.randomUUID() }, encrypted));
});
test('private database routing and roles fail closed', () => {
  const uri = 'postgresql://fin_app:fake@main-db.internal/fin';
  assert.equal(databaseConfig(uri, 'fin_app').ssl.rejectUnauthorized, true);
  for (const bad of [uri + '?sslmode=disable', uri.replace('internal', 'example.com'), uri.replace('fin_app','nodion')]) {
    assert.throws(() => databaseConfig(bad, 'fin_app'));
  }
});
test('startup identifies failed checks without logging secrets or driver messages', () => {
  const secret = 'never-print-this-string';
  const env = {
    FIN_ORIGIN: 'https://fin.euc.nodionapp.net/', GITHUB_CLIENT_ID: 'test',
    GITHUB_CLIENT_SECRET: secret, FIN_SESSION_SECRET: secret.repeat(3),
    FIN_DATABASE_URL: 'postgresql://fin_app:' + secret + '@wrong.invalid/fin'
  };
  for (const [overrides, message] of [
    [{}, 'Expected private host'],
    [{ FIN_DATABASE_URL: secret }, 'Invalid database URL'],
    [{ DATABASE_URL: secret }, 'Remove inherited credentials: DATABASE_URL'],
    [{ FIN_SESSION_SECRET: secret }, 'FIN_SESSION_SECRET must be at least'],
    [{ GITHUB_CLIENT_ID: '' }, 'Missing runtime variables: GITHUB_CLIENT_ID']
  ]) {
    const result = spawnSync(process.execPath, ['server.js'], { env: { ...env, ...overrides }, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(message));
    assert.ok(!(result.stderr + result.stdout).includes(secret));
  }
  assert.throws(() => runtimePool({ PGPASSWORD: secret }), /PGPASSWORD/);
  assert.match(startupDiagnostic({ code: '28P01', message: secret }), /fin_app password/);
  assert.equal(startupDiagnostic({ code: secret, message: secret }), 'Unexpected startup error.');
});
test('only local browser assets ship', async () => {
  assert.deepEqual((await readdir('dist')).sort(), ['app.js', 'argon.js', 'fin.webmanifest', 'icons', 'index.html', 'styles.css']);
  const icons = ['apple-touch-icon.png', 'fin-192.png', 'fin-512.png', 'fin.svg'];
  assert.deepEqual((await readdir('dist/icons')).sort(), icons);
  for (const file of await readdir('dist', { recursive: true })) {
    if (file === 'icons') continue;
    assert.doesNotMatch(await readFile('dist/' + file, 'utf8'), /supabase|sb_publishable_|<script[^>]+https?:|GITHUB_CLIENT_SECRET/i);
  }
});
