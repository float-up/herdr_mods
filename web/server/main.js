import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { Core } from './core.js';
import { readVault, connectionCommand } from './vault.js';

const port = Number(process.env.HERDR_WEB_PORT || 4318);
const host = process.env.HERDR_WEB_HOST || '127.0.0.1';
const origin = process.env.HERDR_WEB_ORIGIN || `http://localhost:${port}`;
let tls;
if (process.env.HERDR_WEB_TLS_CERT || process.env.HERDR_WEB_TLS_KEY) {
  tls = { cert: await readFile(process.env.HERDR_WEB_TLS_CERT), key: await readFile(process.env.HERDR_WEB_TLS_KEY) };
}
const app = createApp({ key: process.env.HERDR_WEB_KEY, origin, tls,
  profiles: process.env.HERDR_WEB_VAULT ? {
    unlock: password => readVault(process.env.HERDR_WEB_VAULT, password).then(data => data.profiles),
    connect: profile => new Core(connectionCommand(profile, process.env.HERDR_WEB_HC || 'hc')),
  } : undefined,
  dist: fileURLToPath(new URL('../dist', import.meta.url)),
  coreFactory: () => new Core({ executable: process.env.HERDR_WEB_HC || 'hc' }) });
app.server.listen(port, host, () => console.log(`Herdr Web: ${origin} (listening on ${host}:${port})`));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { app.close(); });
