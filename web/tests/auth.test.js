import test from 'node:test';
import assert from 'node:assert/strict';
import { Auth } from '../server/auth.js';
import { createApp } from '../server/app.js';
import { WebSocket } from 'ws';
import { once } from 'node:events';
import http from 'node:http';

function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, options, res => {
      let data = ''; res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: { get: key => [res.headers[key]].flat().join(';') }, json: async () => JSON.parse(data) }));
    });
    req.on('error', reject); req.end(options.body);
  });
}

const key = 'test-only-key-012345678901234567890123456789';
test('sessions expire and login attempts are bounded', () => {
  let now = 0;
  const auth = new Auth(key, { now: () => now, ttl: 100 });
  for (let i = 0; i < 8; i++) assert.equal(auth.login('wrong', 'a').status, 401);
  assert.equal(auth.login(key, 'a').status, 429);
  const result = auth.login(key, 'b');
  const request = { headers: { cookie: `herdr_web_session=${result.token}` } };
  assert.ok(auth.get(request)); now = 101; assert.equal(auth.get(request), null);
  now = 60001; assert.equal(auth.login(key, 'a').status, 200);
  assert.match(auth.cookie('token', true), /HttpOnly; SameSite=Strict.*Secure/);
  assert.throws(() => new Auth('short'), /32/);
});

test('HTTP and WebSocket reject unauthenticated or cross-origin access; logout revokes cookie', async t => {
  const origin = 'http://localhost:4319';
  const app = createApp({ key, origin, dist: '/nonexistent', coreFactory: () => { throw new Error('Must not reach core'); } });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  t.after(() => app.close());
  const address = `http://127.0.0.1:${app.server.address().port}`;
  const headers = { Host: 'localhost:4319', Origin: origin, 'Content-Type': 'application/json' };
  assert.equal((await request(`${address}/api/unknown`, { headers })).status, 401);
  assert.equal((await request(`${address}/api/login`, { method: 'POST', headers: { ...headers, Origin: 'http://evil.test' }, body: JSON.stringify({ key }) })).status, 403);
  assert.equal((await request(`${address}/api/session`, { headers: { Host: 'evil.test' } })).status, 403);
  const response = await request(`${address}/api/login`, { method: 'POST', headers, body: JSON.stringify({ key }) });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  assert.deepEqual(await (await request(`${address}/api/session`, { headers: { ...headers, Cookie: cookie } })).json(), { authenticated: true });
  for (const wsHeaders of [{ Host: 'localhost:4319', Origin: origin }, { Host: 'localhost:4319', Origin: 'http://evil.test', Cookie: cookie }]) {
    const status = await new Promise(resolve => {
      const ws = new WebSocket(address.replace('http:', 'ws:') + '/ws', { headers: wsHeaders });
      ws.on('unexpected-response', (_req, res) => { res.resume(); ws.terminate(); resolve(res.statusCode); }); ws.on('error', () => {});
    });
    assert.equal(status, 403);
  }
  await request(`${address}/api/logout`, { method: 'POST', headers: { ...headers, Cookie: cookie } });
  assert.deepEqual(await (await request(`${address}/api/session`, { headers: { ...headers, Cookie: cookie } })).json(), { authenticated: false });
});

test('remote HTTP origin is refused', () => {
  assert.throws(() => createApp({ key, origin: 'http://remote.test:4318', dist: '/tmp' }), /HTTPS/);
});

test('vault unlock is authenticated and session-local; public API exposes labels only', async t => {
  const origin = 'http://localhost:4319'; let unlocks = 0;
  const app = createApp({ key, origin, dist: '/nonexistent', profiles: {
    async unlock(password) { unlocks++; if (password !== 'vault-passphrase-12345678') throw new Error('wrong vault key'); return [{ id: 'remote', name: 'Remote', host: 'private.test', transport: 'ssh', port: 22 }]; },
    connect() { throw new Error('must not connect'); },
  } });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening'); t.after(() => app.close());
  const address = `http://127.0.0.1:${app.server.address().port}`;
  const headers = { Host: 'localhost:4319', Origin: origin, 'Content-Type': 'application/json' };
  assert.equal((await request(`${address}/api/profiles`, { headers })).status, 401);
  await request(`${address}/api/login`, { method: 'POST', headers, body: JSON.stringify({ key: 'bad', vaultKey: 'vault-passphrase-12345678' }) });
  assert.equal(unlocks, 0);
  assert.equal((await request(`${address}/api/login`, { method: 'POST', headers, body: JSON.stringify({ key, vaultKey: 'bad' }) })).status, 401);
  assert.equal(app.auth.sessions.size, 0);
  const response = await request(`${address}/api/login`, { method: 'POST', headers, body: JSON.stringify({ key, vaultKey: 'vault-passphrase-12345678' }) });
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const profiles = await (await request(`${address}/api/profiles`, { headers: { ...headers, Cookie: cookie } })).json();
  assert.deepEqual(profiles, { profiles: [{ id: 'remote', name: 'Remote' }] });
});
