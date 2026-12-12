import { createHash, createHmac, randomBytes } from 'node:crypto';
import { parse } from 'cookie';

const OWNER = 78684176;
const SESSION = '__Host-fin-session';
const FLOW = '__Host-fin-oauth';
const options = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };
const random = () => randomBytes(32).toString('base64url');

export function auth(app, { origin, clientId, clientSecret, sessionSecret, githubFetch = fetch }) {
  const callback = origin + '/auth/github/callback';
  const digest = (purpose, value) => createHmac('sha256', sessionSecret)
    .update(JSON.stringify(['fin', origin, clientId, purpose, value])).digest('base64url');
  // One web process. A restart revokes all opaque sessions and pending logins.
  const sessions = new Map();
  const flows = new Map();
  const key = (req, name) => digest(name, parse(req.headers.cookie || '')[name] || '');
  function prune(map) {
    for (const [k, item] of map) if (item.expires <= Date.now()) map.delete(k);
  }

  app.post('/auth/github', (req, res) => {
    prune(flows);
    if (flows.size >= 256) return res.sendStatus(429);
    const cookie = random();
    const state = random();
    const verifier = random();
    flows.set(digest(FLOW, cookie), { state, verifier, expires: Date.now() + 300_000 });
    res.cookie(FLOW, cookie, { ...options, maxAge: 300_000 });
    const query = new URLSearchParams({
      client_id: clientId, redirect_uri: callback, state, scope: '', allow_signup: 'false',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url')
    });
    res.json({ url: 'https://github.com/login/oauth/authorize?' + query });
  });

  app.get('/auth/github/callback', async (req, res) => {
    const id = key(req, FLOW);
    const flow = flows.get(id);
    flows.delete(id);
    res.clearCookie(FLOW, options);
    const { state, code } = req.query;
    const deny = () => res.redirect(303, '/?error=login');
    if (req.get('host') !== new URL(origin).host ||
        !flow || flow.expires <= Date.now() || state !== flow.state ||
        typeof code !== 'string' || !code || code.length > 512) return deny();
    try {
      const response = await githubFetch('https://github.com/login/oauth/access_token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { Accept: 'application/json' },
        body: new URLSearchParams({
          client_id: clientId, client_secret: clientSecret, code,
          redirect_uri: callback, code_verifier: flow.verifier
        })
      });
      if (!response.ok) return deny();
      const token = await response.json();
      if (token.error || !token.access_token || token.scope) return deny();
      const profile = await githubFetch('https://api.github.com/user', {
        redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { Authorization: 'Bearer ' + token.access_token, Accept: 'application/vnd.github+json' }
      });
      if (!profile.ok || (await profile.json()).id !== OWNER) return deny();
    } catch {
      return deny();
    }
    prune(sessions);
    sessions.delete(key(req, SESSION));
    if (sessions.size >= 32) sessions.delete(sessions.keys().next().value);
    const cookie = random();
    const maxAge = 30 * 60_000;
    sessions.set(digest(SESSION, cookie), { provider: 'github', owner: OWNER, expires: Date.now() + maxAge });
    res.cookie(SESSION, cookie, { ...options, maxAge });
    res.redirect(303, '/');
  });

  app.post('/auth/logout', (req, res) => {
    sessions.delete(key(req, SESSION));
    flows.delete(key(req, FLOW));
    res.clearCookie(SESSION, options).clearCookie(FLOW, options).sendStatus(204);
  });

  app.use('/api', (req, res, next) => {
    const session = sessions.get(key(req, SESSION));
    if (session?.provider !== 'github' || session.owner !== OWNER ||
        session.expires <= Date.now()) return res.sendStatus(401);
    req.owner = session.owner;
    res.set('X-Fin-Session-Ms', String(session.expires - Date.now()));
    next();
  });
  app.get('/api/session', (req, res) => res.sendStatus(204));
}
