import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const digest = text => createHash('sha256').update(text).digest();
export const COOKIE = 'herdr_web_session';

export class Auth {
  constructor(key, { ttl = 8 * 60 * 60 * 1000, now = Date.now } = {}) {
    if (typeof key !== 'string' || key.length < 32) throw new Error('HERDR_WEB_KEY must contain at least 32 characters. Run npm run keygen.');
    this.key = digest(key);
    this.ttl = ttl;
    this.now = now;
    this.sessions = new Map();
    this.attempts = new Map();
  }

  prune() {
    const now = this.now();
    for (const [id, value] of this.sessions) if (value.expires <= now) this.sessions.delete(id);
    for (const [id, value] of this.attempts) if (value.until <= now) this.attempts.delete(id);
  }

  login(key, address) {
    this.prune();
    const attempt = this.attempts.get(address) ?? { count: 0, until: this.now() + 60000 };
    if (attempt.count >= 8 || this.attempts.size >= 4096) return { status: 429 };
    attempt.count++;
    this.attempts.set(address, attempt);
    if (typeof key !== 'string' || key.length > 4096 || !timingSafeEqual(digest(key), this.key)) return { status: 401 };
    if (this.sessions.size >= 32) return { status: 429 };
    const token = randomBytes(32).toString('base64url');
    const session = { expires: this.now() + this.ttl };
    this.sessions.set(token, session);
    return { status: 200, token, session };
  }

  token(request) {
    return (request.headers.cookie ?? '').split(';').map(s => s.trim()).find(s => s.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  }

  get(request) {
    const token = this.token(request), session = this.sessions.get(token);
    if (!session || session.expires <= this.now()) {
      this.sessions.delete(token);
      return null;
    }
    return { token, ...session };
  }

  cookie(token, secure, remove = false) {
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${remove ? 0 : Math.floor(this.ttl / 1000)}${secure ? '; Secure' : ''}`;
  }
}
