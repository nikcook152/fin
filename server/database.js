import pg from 'pg';

// Only messages constructed from constants may cross the startup log boundary.
export class ConfigurationError extends Error {}

export function startupDiagnostic(error) {
  if (error instanceof ConfigurationError) return error.message;
  if (error.message === 'The server does not support SSL connections')
    return 'Database rejected TLS negotiation. Check FIN_DB_TRANSPORT.';
  if (error.message === 'Connection terminated due to connection timeout')
    return 'Private database connection timed out.';
  const reason = new Map([
    ['ENOTFOUND', 'Private database hostname did not resolve.'],
    ['EAI_AGAIN', 'Temporary database DNS failure.'],
    ['ECONNREFUSED', 'Private database connection refused. Check host and port.'],
    ['ETIMEDOUT', 'Private database connection timed out.'],
    ['ECONNRESET', 'Private database connection reset.'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'Database certificate hostname mismatch.'],
    ['SELF_SIGNED_CERT_IN_CHAIN', 'Database TLS certificate not trusted.'],
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'Check the database TLS certificate chain.'],
    ['28P01', 'Database rejected fin_app password. Check URL encoding.'],
    ['28000', 'Database denied fin_app access.'],
    ['3D000', 'Database fin unavailable.'],
    ['42P01', 'Missing Fin table. Check migrations.'],
    ['42703', 'Missing Fin column. Check migrations.'],
    ['42501', 'Database permissions missing. Check grants.'],
    ['53300', 'Database connection limit reached.']
  ]);
  return reason.get(error.code) ?? 'Unexpected startup error.';
}

export function databaseConfig(value, user, env = process.env) {
  let url, password;
  try {
    url = new URL(value);
    password = decodeURIComponent(url.password);
  } catch {
    throw new ConfigurationError('Invalid database URL or password encoding.');
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.search || url.hash)
    throw new ConfigurationError('Use a PostgreSQL URL without query parameters or fragments.');
  if (url.username !== user || !password)
    throw new ConfigurationError('Expected dedicated Fin role and password.');
  if (url.pathname !== '/fin') throw new ConfigurationError('Expected database path /fin.');
  if ((!local && url.hostname !== 'main-db.internal') || (env.NODE_ENV === 'production' && local))
    throw new ConfigurationError('Expected private host main-db.internal.');
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 5432),
    database: 'fin', user, password,
    ssl: local || env.FIN_DB_TRANSPORT === 'verified-private-network' ? false :
      { rejectUnauthorized: true, ca: env.FIN_DB_CA || undefined },
    connectionTimeoutMillis: 5000, statement_timeout: 10000,
    application_name: user
  };
}

export function runtimePool(env) {
  const inherited = ['FIN_MIGRATION_URL', 'DATABASE_URL', 'PGPASSWORD'].filter(name => env[name]);
  if (inherited.length) throw new ConfigurationError('Remove inherited credentials: ' + inherited.join(', '));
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
      AND NOT has_table_privilege('fin.entry_nonces', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      AND NOT has_column_privilege('fin.vaults', 'entry_generation', 'INSERT,UPDATE')
      AND has_column_privilege('fin.vaults', 'entry_generation', 'SELECT')
      AND has_function_privilege('fin.lock_entry_writes()', 'EXECUTE')
      AND has_column_privilege('fin.entries', 'ciphertext', 'UPDATE')
      AND has_column_privilege('fin.entries', 'iv', 'UPDATE')
      AND has_column_privilege('fin.vaults', 'wrapped', 'UPDATE') AS ok
    FROM pg_roles WHERE rolname = current_user`);
  if (!rows[0]?.ok) throw new ConfigurationError('Fin role or privilege check failed.');
}
