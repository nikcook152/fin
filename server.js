import { createApp } from './server/app.js';
import { ready, runtimePool } from './server/database.js';

try {
  const { FIN_ORIGIN: origin, GITHUB_CLIENT_ID: clientId, GITHUB_CLIENT_SECRET: clientSecret,
    FIN_SESSION_SECRET: sessionSecret, PORT, NODE_ENV } = process.env;
  const local = NODE_ENV !== 'production' && /^http:\/\/localhost:\d+$/.test(origin);
  if ((!local && origin !== 'https://fin.euc.nodionapp.net') || !clientId || !clientSecret ||
      !sessionSecret || sessionSecret.length < 43) throw Error();
  const pool = runtimePool(process.env);
  await ready(pool);
  const server = createApp(pool, { origin, clientId, clientSecret, sessionSecret })
    .listen(Number(PORT || 3000), local ? '127.0.0.1' : '0.0.0.0');
  server.requestTimeout = 15000;
  server.maxConnections = 64;
  process.on('SIGTERM', () => server.close(() => pool.end()));
} catch {
  console.error('Fin startup failed. Check configuration, database access and migrations.');
  process.exitCode = 1;
}
