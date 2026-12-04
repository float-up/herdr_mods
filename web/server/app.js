import http from 'node:http';
import https from 'node:https';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { WebSocketServer } from 'ws';
import { Auth } from './auth.js';
import { bridge } from './bridge.js';

export function createApp({ key, origin, dist, tls, coreFactory, sessionTTL, notes, profiles }) {
  const url = new URL(origin);
  if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol)) throw new Error('HERDR_WEB_ORIGIN must be an exact http(s) origin');
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Remote browser access requires an HTTPS origin');
  const auth = new Auth(key, { ttl: sessionTTL });
  const secure = url.protocol === 'https:';
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false });
  const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
  const headers = {
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store',
    'Permissions-Policy': 'fullscreen=(self), keyboard-map=(self)',
  };
  function json(res, status, value, extra = {}) {
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json', ...extra });
    res.end(JSON.stringify(value));
  }
  function valid(req) {
    return req.headers.host === url.host && (!req.headers.origin || req.headers.origin === origin)
      && req.headers['sec-fetch-site'] !== 'cross-site';
  }
  async function handler(req, res) {
    try {
      if (!valid(req)) return json(res, 403, { error: 'Origin rejected' });
      const path = new URL(req.url, origin).pathname;
      if (path === '/api/login' && req.method === 'POST') {
        if (req.headers.origin !== origin || !req.headers['content-type']?.startsWith('application/json')) return json(res, 403, { error: 'Origin or content type rejected' });
        const body = await bodyJSON(req);
        const result = auth.login(body.key, req.socket.remoteAddress);
        if (result.status !== 200) return json(res, result.status, { error: result.status === 429 ? '尝试过于频繁，请稍后再试' : '密钥不正确' });
        if (profiles) {
          try { result.session.profiles = await profiles.unlock(body.vaultKey || body.key); }
          catch (error) { auth.sessions.delete(result.token); return json(res, 401, { error: error.message }); }
        }
        return json(res, 200, { authenticated: true }, { 'Set-Cookie': auth.cookie(result.token, secure) });
      }
      if (path === '/api/config' && req.method === 'GET') return json(res, 200, { vault: !!profiles });
      if (path === '/api/profiles' && req.method === 'GET') {
        const session = auth.get(req);
        if (!session) return json(res, 401, { error: '请先登录' });
        return json(res, 200, { profiles: session.profiles?.map(p => ({ id: p.id, name: p.name })) || [{ id: 'local', name: '当前 Herdr Core' }] });
      }
      if (path === '/api/session' && req.method === 'GET') return json(res, 200, { authenticated: !!auth.get(req) });
      if (path === '/api/logout' && req.method === 'POST') {
        if (req.headers.origin !== origin) return json(res, 403, { error: 'Origin rejected' });
        const token = auth.token(req);
        auth.sessions.delete(token);
        for (const ws of sockets.clients) if (ws.sessionToken === token) ws.close(4001, 'Logged out');
        return json(res, 200, {}, { 'Set-Cookie': auth.cookie('', secure, true) });
      }
      if (path.startsWith('/api/')) return json(res, auth.get(req) ? 404 : 401, { error: 'Unavailable' });
      if (!['GET', 'HEAD'].includes(req.method)) return json(res, 405, { error: 'Method not allowed' });
      const file = resolve(dist, `.${decodeURIComponent(path === '/' ? '/index.html' : path)}`);
      if (!file.startsWith(resolve(dist) + sep)) return json(res, 404, { error: 'Not found' });
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
      if (!types[extname(file)]) return json(res, 404, { error: 'Not found' });
      const data = await readFile(file);
      res.writeHead(200, { ...headers, 'Content-Type': types[extname(file)] });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (error) { json(res, error.code === 'ENOENT' ? 404 : 400, { error: error.code === 'ENOENT' ? 'Build the frontend first: npm run build' : 'Invalid request' }); }
  }
  server.on('upgrade', (req, socket, head) => {
    const session = auth.get(req);
    const wsUrl = new URL(req.url, origin);
    const selected = session?.profiles?.find(p => p.id === wsUrl.searchParams.get('profile'));
    if (!valid(req) || req.headers.origin !== origin || wsUrl.pathname !== '/ws' || !session || sockets.clients.size >= 8 || profiles && !selected) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
    }
    sockets.handleUpgrade(req, socket, head, ws => {
      ws.sessionToken = session.token;
      bridge(ws, { coreFactory: profiles ? () => profiles.connect(selected) : coreFactory, expires: session.expires, notes });
    });
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  return { server, auth, close: () => { for (const ws of sockets.clients) ws.terminate(); sockets.close(); server.close(); } };
}

async function bodyJSON(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk.toString();
    if (Buffer.byteLength(data) > 8192) throw new Error('Body too large');
  }
  return JSON.parse(data);
}
