import pg from 'pg';

export function databaseConfig(value, user, env = process.env) {
  const url = new URL(value);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.username !== user ||
      url.pathname !== '/fin' || url.search || url.hash || !url.password ||
      (!local && url.hostname !== 'main-db.internal') || (env.NODE_ENV === 'production' && local)) {
    throw Error('Expected the dedicated Fin database and role');
  }
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 5432),
    database: 'fin', user, password: decodeURIComponent(url.password),
    ssl: local || env.FIN_DB_TRANSPORT === 'verified-private-network' ? false :
      { rejectUnauthorized: true, ca: env.FIN_DB_CA || undefined },
    connectionTimeoutMillis: 5000, statement_timeout: 10000,
    application_name: user
  };
}

export function runtimePool(env) {
  if (env.FIN_MIGRATION_URL || env.DATABASE_URL || env.PGPASSWORD) {
    throw Error('Remove inherited database credentials');
  }
  const pool = new pg.Pool({ ...databaseConfig(env.FIN_DATABASE_URL, 'fin_app', env), max: 2 });
  pool.on('error', () => console.error('Database connection lost'));
  return pool;
}

export async function ready(pool) {
  const { rows } = await pool.query(`
    SELECT current_database() = 'fin' AND current_user = 'fin_app'
      AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls)
      AND NOT has_database_privilege('fin', 'CREATE')
      AND NOT has_schema_privilege('fin', 'CREATE')
      AND NOT has_table_privilege('fin.migrations', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      AND NOT has_table_privilege('fin.vaults', 'DELETE,TRUNCATE')
      AND NOT has_table_privilege('fin.entries', 'DELETE,TRUNCATE')
      AND has_column_privilege('fin.entries', 'ciphertext', 'UPDATE')
      AND has_column_privilege('fin.vaults', 'wrapped', 'UPDATE') AS ok
    FROM pg_roles WHERE rolname = current_user`);
  if (!rows[0]?.ok) throw Error('Check database provisioning');
}
