import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { argon2id } from 'hash-wasm';
import { createApp } from '../server/app.js';
import { workflows } from './workflows.js';
import { cluster } from './database.js';

test('Fin release rehearsal with synthetic data', { timeout: 90000 }, async t => {
  const { pool, admin } = await cluster(t);
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://localhost:' + server.address().port;
  const token = 'dummy-token-only-on-server';
  const password = 'Synthetic phrase test #401';
  const replacement = 'New synthetic phrase test #402';
  const title = 'PRIVATE-TEST-TITLE';
  const sensitive = [token, password, replacement, title, 'SECRET-CATEGORY'];
  let profile, challenge;
  const config = {
    origin, clientId: 'test', clientSecret: 'fake-oauth-secret', sessionSecret: randomBytes(32),
    async githubFetch(url, options) {
      if (url === 'https://github.com/login/oauth/access_token') {
        assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'), challenge);
        assert.equal(options.body.get('redirect_uri'), origin + '/auth/github/callback');
        return Response.json({ access_token: token, scope: '' });
      }
      assert.equal(url, 'https://api.github.com/user');
      assert.equal(options.headers.Authorization, 'Bearer ' + token);
      return Response.json(profile);
    }
  };
  server.on('request', createApp(pool, config));
  const headers = { origin, 'content-type': 'application/json', 'x-fin': '1' };
  const get = (path, cookie) => fetch(origin + path, { redirect: 'manual', headers: { cookie } });
  const post = (path, body, extra) => fetch(origin + path, {
    method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body)
  });
  async function login(user, wrongState = false) {
    profile = user;
    const start = await post('/auth/github');
    const params = new URL((await start.json()).url).searchParams;
    assert.equal(params.get('scope'), '');
    challenge = params.get('code_challenge');
    const state = wrongState ? 'wrong' : params.get('state');
    const url = '/auth/github/callback?code=fake&state=' + state;
    const flow = start.headers.getSetCookie()[0].split(';')[0];
    const end = await get(url, flow);
    const replay = await get(url, flow);
    assert.equal(replay.headers.get('location'), '/?error=login');
    const session = end.headers.getSetCookie().find(s => s.startsWith('__Host-fin-session='));
    if (!session) return;
    assert.match(session, /HttpOnly; Secure; SameSite=Lax/);
    assert.doesNotMatch(session, /Domain=|dummy-token/);
    return session.split(';')[0];
  }
  assert.equal((await get('/ready')).status, 204);
  assert.equal((await get('/api/vault')).status, 401);
  const manifest = await (await get('/fin.webmanifest')).json();
  assert.equal((await get('/icons/fin.svg')).headers.get('content-type'), 'image/svg+xml');
  for (const { src, sizes } of [...manifest.icons, { src: '/icons/apple-touch-icon.png', sizes: '180x180' }]) {
    const response = await get(src);
    assert.equal(response.headers.get('content-type'), 'image/png');
    const png = Buffer.from(await response.arrayBuffer());
    assert.equal(png.readUInt32BE(16) + 'x' + png.readUInt32BE(20), sizes);
  }
  assert.equal((await get('/server.js')).status, 404);
  assert.equal((await get('/db/provision.sql')).status, 404);
  assert.equal((await post('/auth/github', {}, { origin: 'https://other.invalid' })).status, 403);
  assert.equal(await login({ id: 1 }), undefined);
  assert.equal(await login({}), undefined);
  assert.equal(await login({ id: 78684176 }, true), undefined);
  const cookie = await login({ id: 78684176 });
  assert.ok(cookie);
  const other = createApp(pool, { ...config, clientId: 'other' }).listen(0, '127.0.0.1');
  await once(other, 'listening');
  try {
    assert.equal((await fetch('http://127.0.0.1:' + other.address().port + '/api/vault', { headers: { cookie } })).status, 401);
  } finally { other.close(); }
  assert.deepEqual(await (await get('/api/vault', cookie)).json(), { vault: null });
  assert.equal((await post('/api/vault', { owner: 78684176 }, { cookie })).status, 400);
  assert.equal((await post('/api/entries', { rows: ['x'.repeat(580000)] }, { cookie })).status, 413);
  assert.equal((await post('/auth/logout', {}, { cookie })).status, 204);
  assert.equal((await get('/api/vault', cookie)).status, 401);
  const timed = await login({ id: 78684176 });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(31 * 60_000);
  assert.equal((await get('/api/vault', timed)).status, 401);
  t.mock.timers.reset();

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const traffic = [];
  const errors = [];
  async function fresh() {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.clock.install();
    page.setDefaultTimeout(7500);
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', msg => {
      traffic.push(msg.text());
      if (msg.type() === 'error' && !msg.text().includes('401')) errors.push(msg.text());
    });
    page.on('request', req => traffic.push(req.url(), req.postData() || '', JSON.stringify(req.headers())));
    page.on('dialog', async d => {
      if (d.type() === 'alert') errors.push(d.message());
      await d.accept();
    });
    await page.route('https://github.com/**', async route => {
      const params = new URL(route.request().url()).searchParams;
      challenge = params.get('code_challenge');
      await route.fulfill({ status: 302, headers: {
        location: origin + '/auth/github/callback?code=fake&state=' + params.get('state')
      } });
    });
    await page.goto(origin);
    await page.click('#login');
    await page.waitForSelector('#pass');
    return page;
  }
  let page = await fresh();
  const unlock = async (pass, create = false) => {
    await page.fill('#pass', pass);
    if (create) await page.fill('#confirm', pass);
    await page.click('#open-vault');
  };
  const csv = 'Date,Title,Amount,Category,Expense/Income\r\n' +
    Array(1005).fill('2026-11-01,"' + title + ', ""x""\nline","-4,75",SECRET-CATEGORY,Expense').join('\r\n');
  const select = async text => {
    await page.setInputFiles('#file-import', { name: 'test.csv', mimeType: 'text/csv', buffer: Buffer.from(text) });
    await page.waitForSelector('#preview');
  };
  try {
    const start = Date.now();
    await unlock(password, true);
    await page.waitForSelector('#app-screen');
    t.diagnostic('Setup and unlock in Chromium: ' + (Date.now() - start) + ' ms');
    await select(csv + '\r\n2026-02-31,A,1,B,Expense');
    assert.equal(await page.isDisabled('#import'), true);
    await page.click('#close');
    // Drop the response to a committed batch. A retry in a new page must
    // recognize those IDs without sending any plaintext fingerprint.
    await page.route('**/api/entries', async route => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    await select(csv);
    assert.match(await page.textContent('#summary'), /1005 valid · 0 invalid · 1004 repeated/);
    assert.equal((await admin.query('SELECT 1 FROM fin.entries')).rowCount, 0);
    await page.click('#import');
    await page.waitForSelector('#pass');
    assert.ok(errors.some(message => message.startsWith('Update could not be verified')));
    assert.ok(errors.every(message => /Update could not be verified|net::ERR_FAILED/.test(message)));
    errors.length = 0;
    assert.equal((await admin.query('SELECT 1 FROM fin.entries')).rowCount, 50);
    await unlock(password);
    await page.waitForSelector('#app-screen');
    const begin = Date.now();
    await select(csv);
    await page.click('#import');
    await page.getByText('Inserted 955.', { exact: false }).waitFor();
    assert.match(await page.textContent('#progress'), /0 missing · 0 extra/);
    t.diagnostic('1005 rows retried and verified in ' + (Date.now() - begin) + ' ms');
    await page.click('#close');
    assert.match(await page.textContent('#metric-balance'), /4\.773,75/);
    await page.click('#page-next');
    assert.match(await page.textContent('#page-info'), /51–100/);
    await page.click('#settings-open');
    await page.click('#change');
    await page.fill('#current', password);
    await page.fill('#new', replacement);
    await page.fill('#repeat', replacement);
    await page.click('#save-pass');
    await page.waitForSelector('#pass');
    await unlock(password);
    await page.getByText(/Unable to unlock/).waitFor();
    await unlock(replacement);
    await page.waitForSelector('#app-screen');
    await page.click('#settings-open');
    await page.click('#btn-logout');
    await page.waitForSelector('#login');
    assert.ok(!(await page.textContent('body')).includes(title));
    await page.context().close();
    page = await fresh();
    assert.equal(await page.textContent('#open-vault'), 'Unlock');
    await unlock(replacement);
    await page.waitForSelector('#app-screen');
    await select(csv);
    assert.match(await page.textContent('#summary'), /1005 match · 0 missing · 0 extra/);
    await page.click('#import');
    await page.getByText('Inserted 0.', { exact: false }).waitFor();
    await page.click('#close');
    await page.fill('#e-title', 'TEST-ADD');
    await page.fill('#e-amount', '22,22');
    await page.fill('#e-date', '2026-12-01');
    await page.fill('#e-category', 'Extra');
    await page.press('#e-category', 'Enter');
    await page.click('#entry-submit');
    await page.getByText('TEST-ADD').waitFor();
    await page.locator('.del-btn').first().click();
    await page.getByText('TEST-ADD').waitFor({ state: 'detached' });
    const data = (await admin.query('SELECT * FROM fin.entries')).rows;
    assert.equal(data.length, 1006);
    assert.equal(new Set(data.map(r => r.iv.toString('hex'))).size, data.length);
    const deleted = data.find(r => !r.ciphertext);
    assert.ok(deleted);
    const { vault } = await (await page.request.get(origin + '/api/vault')).json();
    assert.equal(vault.revision, 2);
    // Independently recover the synthetic data key for leak checks.
    const raw = await argon2id({ ...vault.kdf, password: replacement, salt: Buffer.from(vault.salt, 'base64'),
      hashLength: 32, outputType: 'binary' });
    const kek = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    const dek = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: Buffer.from(vault.iv, 'base64'),
      additionalData: Buffer.from(JSON.stringify(['fin', 'vault', vault.id, 1]))
    }, kek, Buffer.from(vault.wrapped, 'base64'));
    for (const key of [raw, dek]) {
      for (const encoding of ['hex', 'base64', 'base64url']) sensitive.push(Buffer.from(key).toString(encoding));
    }
    const duplicate = { id: crypto.randomUUID(), iv: deleted.iv.toString('base64'), version: 1, ciphertext: randomBytes(64).toString('base64') };
    const send = rows => page.request.post(origin + '/api/entries', { headers, data: { vault: vault.id, rows } });
    assert.equal((await send([duplicate])).status(), 409);
    assert.equal((await send(Array(51).fill(duplicate))).status(), 400);
    assert.equal((await page.request.post(origin + '/api/vault', { headers, data: { ...vault, revision: undefined } })).status(), 409);
    assert.equal((await page.request.put(origin + '/api/vault', { headers, data: { ...vault, revision: 1 } })).status(), 409);
    const damaged = data.find(r => r.ciphertext);
    await admin.query("UPDATE fin.entries SET ciphertext=set_byte(ciphertext,0,get_byte(ciphertext,0)#1) WHERE id=$1", [damaged.id]);
    await page.click('#lock');
    await unlock(replacement);
    await page.getByText(/Unable to verify all entries/).waitFor();
    assert.equal(await page.isHidden('#app-screen'), true);
    await admin.query('UPDATE fin.entries SET ciphertext=$1 WHERE id=$2', [damaged.ciphertext, damaged.id]);
    await unlock(replacement);
    await page.waitForSelector('#app-screen');
    sensitive.push('Client invoice', 'Groceries', 'Freelance', 'Updated item', 'Dining');
    await workflows(page, select, replacement);
    const storage = await page.context().storageState({ indexedDB: true });
    assert.deepEqual(storage.origins, []);
    assert.equal(await page.evaluate(() => sessionStorage.length), 0);
    await page.clock.fastForward(601_000);
    await page.waitForSelector('#pass');
    assert.ok(!(await page.textContent('body')).includes(title));
    traffic.push(JSON.stringify(storage), JSON.stringify(vault), ...data.map(r => r.ciphertext?.toString() || ''));
    for (const secret of sensitive) assert.ok(!traffic.some(value => value.includes(secret)));
    assert.deepEqual(errors, []);
    assert.ok(pool.totalCount <= 2);
    t.diagnostic('Test runner and server peak RSS: ' + Math.ceil(process.resourceUsage().maxRSS / 1024) + ' MiB');
  } catch (error) {
    t.diagnostic(JSON.stringify({ errors, message: await page.locator('#message').textContent({timeout:500}).catch(() => null) }));
    throw error;
  }
});
