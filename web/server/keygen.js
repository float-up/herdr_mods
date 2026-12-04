import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const key = randomBytes(32).toString('base64url');
await writeFile(new URL('../.env', import.meta.url), `HERDR_WEB_KEY=${key}\nHERDR_WEB_ORIGIN=http://localhost:4318\n`, { mode: 0o600, flag: 'wx' });
console.log('Created web/.env (0600). Read HERDR_WEB_KEY from that file to log in. Existing keys are never overwritten.');
