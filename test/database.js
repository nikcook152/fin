import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import assert from 'node:assert/strict';
import { migrate } from '../db/migrate.js';

export async function cluster(t, { beforeMigrate } = {}) {
  const bin = process.env.PGBIN || '';
  const temp = await mkdtemp(join(tmpdir(), 'fin-test-'));
  const data = join(temp, 'db');
  const ctl = (...args) => execFileSync(join(bin, 'pg_ctl'), ['-D', data, ...args]);
  const version = execFileSync(join(bin, 'initdb'), ['--version']).toString();
  assert.match(version, /PostgreSQL\) 18\./);
  t.diagnostic(version.trim());
  execFileSync(join(bin, 'initdb'), ['-D', data, '-U', 'admin', '--no-locale', '-E', 'UTF8', '-A', 'trust']);
  ctl('-l', join(temp, 'test.log'), '-o', "-k " + temp + " -h '' -p 5432 -c max_connections=32 -c shared_buffers=16MB", '-w', 'start');
  const config = (user, database = 'fin') => ({ user, database, host: temp, port: 5432 });
  const control = new pg.Client(config('admin', 'postgres'));
  const admin = new pg.Client(config('admin'));
  const pool = new pg.Pool({ ...config('fin_app'), max: 2 });
  t.after(async () => {
    await Promise.all([pool.end(), admin.end(), control.end()]);
    ctl('-m', 'fast', '-w', 'stop');
    await rm(temp, { recursive: true, force: true });
  });
  const sql = await readFile(new URL('../db/provision.sql', import.meta.url), 'utf8');
  const [bootstrap, schema] = sql.split('\\connect fin');
  await control.connect();
  for (const statement of bootstrap.replace(/^\\.*$/gm, '').split(';')) {
    if (statement.trim()) await control.query(statement);
  }
  await admin.connect();
  await admin.query(schema.replace(/^\\.*$/gm, ''));
  const migrator = config('fin_migrator');
  if (beforeMigrate) await beforeMigrate({ migrator, pool });
  await Promise.all([migrate(migrator), migrate(migrator)]);
  const verify = await readFile(new URL('../db/verify.sql', import.meta.url), 'utf8');
  await admin.query(verify.replace(/^\\.*$/gm, ''));
  await assert.rejects(migrate(config('fin_app')), /Wrong migration role/);
  assert.deepEqual((await admin.query('SELECT name FROM fin.migrations ORDER BY name')).rows,
    [{ name: '001_vault.sql' }, { name: '002_entry_updates.sql' }]);
  await assert.rejects(pool.query('SELECT * FROM fin.migrations'), { code: '42501' });
  await assert.rejects(pool.query('CREATE TABLE fin.forbidden (n int)'), { code: '42501' });
  await assert.rejects(pool.query('DELETE FROM fin.vaults'), { code: '42501' });
  await assert.rejects(pool.query('UPDATE fin.vaults SET entry_generation=gen_random_uuid()'), { code: '42501' });
  await assert.rejects(pool.query('DELETE FROM fin.entry_nonces'), { code: '42501' });
  await control.query('CREATE DATABASE sibling');
  await control.query('REVOKE ALL ON DATABASE sibling FROM PUBLIC');
  await control.query('CREATE ROLE sibling_app LOGIN');
  for (const role of ['fin_app', 'fin_migrator']) {
    await assert.rejects(new pg.Client(config(role, 'sibling')).connect(), { code: '42501' });
  }
  await assert.rejects(new pg.Client(config('sibling_app')).connect(), { code: '42501' });
  return { pool, admin };
}
