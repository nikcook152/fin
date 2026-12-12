import { createApp } from './server/app.js';
import { ConfigurationError, ready, runtimePool, startupDiagnostic } from './server/database.js';

try {
  const { GITHUB_CLIENT_ID: clientId, GITHUB_CLIENT_SECRET: clientSecret,
    FIN_SESSION_SECRET: sessionSecret, PORT, NODE_ENV } = process.env;
  const missing = ['FIN_ORIGIN', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'FIN_SESSION_SECRET', 'FIN_DATABASE_URL']
    .filter(name => !process.env[name]);
  if (missing.length) throw new ConfigurationError('Missing runtime variables: ' + missing.join(', '));
  const origin = process.env.FIN_ORIGIN.replace(/\/$/, '');
  const local = NODE_ENV !== 'production' && /^http:\/\/localhost:\d+$/.test(origin);
  if (!local && origin !== 'https://fin.euc.nodionapp.net')
    throw new ConfigurationError('FIN_ORIGIN must match the Fin HTTPS origin.');
  if (sessionSecret.length < 43)
    throw new ConfigurationError('FIN_SESSION_SECRET must be at least 43 characters.');
  const pool = runtimePool(process.env);
  await ready(pool);
  const server = createApp(pool, { origin, clientId, clientSecret, sessionSecret })
    .listen(Number(PORT || 3000), local ? '127.0.0.1' : '0.0.0.0');
  server.requestTimeout = 15000;
  server.maxConnections = 64;
  process.on('SIGTERM', () => server.close(() => pool.end()));
} catch (error) {
  console.error('Fin startup failed.', startupDiagnostic(error));
  process.exitCode = 1;
}
