import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { databaseConfig } from '../server/database.js';

export async function migrate(config) {
  const db = new pg.Client(config);
  await db.connect();
  try {
    await db.query('BEGIN');
    const { rows } = await db.query(`SELECT current_user = 'fin_migrator' AND current_database() = 'fin'
      AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls) AS ok
      FROM pg_roles WHERE rolname = current_user`);
    if (!rows[0]?.ok) throw Error('Wrong migration role');
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('fin.migrations', 0))");
    await db.query(`CREATE TABLE IF NOT EXISTS fin.migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const directory = new URL('./migrations/', import.meta.url);
    const files = (await readdir(directory)).filter(f => /^\d+_\w+\.sql$/.test(f)).sort();
    const history = (await db.query('SELECT name, checksum FROM fin.migrations ORDER BY name')).rows;
    if (!files.length || history.length > files.length) throw Error('Missing migration');
    for (const [i, name] of files.entries()) {
      const sql = await readFile(new URL(name, directory), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      if (history[i]) {
        if (history[i].name !== name || history[i].checksum !== checksum) throw Error('Migration drift');
        continue;
      }
      await db.query(sql);
      await db.query('INSERT INTO fin.migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
    }
    await db.query('COMMIT');
  } finally {
    await db.end(); // Disconnect rolls back any unfinished transaction.
  }
}

if (import.meta.main) {
  try {
    if (process.env.FIN_DATABASE_URL || process.env.DATABASE_URL || process.env.PGPASSWORD)
      throw Error('Remove unrelated database credentials');
    await migrate(databaseConfig(process.env.FIN_MIGRATION_URL, 'fin_migrator'));
    console.log('Fin migrations complete');
  } catch {
    console.error('Migration failed. Check credentials, database privileges and migration history.');
    process.exitCode = 1;
  }
}
