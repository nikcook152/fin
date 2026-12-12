import express from 'express';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { auth } from './auth.js';
import { api } from './api.js';
import { ready } from './database.js';

export function createApp(pool, config) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Strict-Transport-Security': 'max-age=31536000'
    });
    if (!['GET', 'HEAD'].includes(req.method) &&
        (req.get('origin') !== config.origin || req.get('x-fin') !== '1' ||
          !req.get('content-type')?.match(/^application\/json(?:;|$)/i))) return res.sendStatus(403);
    req.db = pool;
    next();
  });
  app.get('/ready', async (_req, res) => {
    await ready(pool);
    res.sendStatus(204);
  });
  auth(app, config);
  api(app);
  const assets = express.static(fileURLToPath(new URL('../dist/', import.meta.url)), {
    redirect: false, etag: false, lastModified: false
  });
  app.get(['/', '/app.js', '/argon.js', '/styles.css', '/fin.webmanifest',
    '/icons/fin.svg', '/icons/apple-touch-icon.png', '/icons/fin-192.png', '/icons/fin-512.png'], assets);
  app.use((_req, res) => res.sendStatus(404));
  app.use((err, _req, res, _next) => {
    if (err instanceof ZodError || err.type === 'entity.parse.failed') return res.sendStatus(400);
    if (err.status === 413 || err.status === 415) return res.sendStatus(err.status);
    if (err.code === '23505') return res.sendStatus(409);
    res.sendStatus(503);
  });
  return app;
}
