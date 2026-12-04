// Real core + isolated session. Never attach to or stop the user's default core.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Core } from '../server/core.js';
import { createApp } from '../server/app.js';

const dir = await mkdtemp(join(tmpdir(), 'herdr-web-test-'));
const env = { ...process.env, HC_SESSION: `web-test-${process.pid}`, XDG_STATE_HOME: dir, XDG_CONFIG_HOME: dir,
  HC_SOCKET: `/tmp/herdr-web-test-${process.pid}.sock` };
const control = new Core({ env });
await control.ready;
const holders = [];
const terminal = await control.call('terminal.run', { argv: ['python3', '-u', '-c',
  'import sys\nprint("\\033]7501;app=codex:state=working\\007",flush=True)\nprint("\\033]2;Implement workspace navigation\\007",flush=True)\nprint("HERDR_WEB_TEST_READY")\nfor line in sys.stdin:\n print("REPLY:" + line.strip())\n if line.strip() == "burst":\n  print("x" * 400000)\n  print("BURST_COMPLETE")'], no_parent: true, no_notify: true });
const address = terminal.terminal?.address ?? terminal.address;
if (!address) throw new Error('Missing fixture terminal address');
const second = await control.call('terminal.run', { argv: ['python3', '-u', '-c', 'import sys\nprint("\\033]7501;app=claude:state=blocked\\007",flush=True)\nprint("\\033]2;Review terminal rendering\\007",flush=True)\nprint("SECOND_TERMINAL")\nfor line in sys.stdin: print("SECOND:" + line.strip())'], no_parent: true, no_notify: true });
const secondAddress = second.terminal?.address ?? second.address;
const third = await control.call('terminal.run', { argv: ['python3', '-u', '-c', 'import sys\nprint("\\033]7501;app=codex:state=done\\007",flush=True)\nprint("\\033]2;Polish sidebar details\\007",flush=True)\nprint("DESIGN_REVIEW_READY")\nfor line in sys.stdin: print("DESIGN:" + line.strip())'], no_parent: true, no_notify: true });
const thirdAddress = third.terminal?.address ?? third.address;
holders.push(...(await control.call('server.status')).holders.map(h => h.pid));
await control.call('doc.set', { name: 'herdr-app', version: 0, value: { spaces: [{ id: 's-test', name: 'Web smoke test', folder: dir,
  tabs: [{ id: 'tab-test', name: 'Test terminal', root: { type: 'row', children: [{ id: 'pane-test', content: { terminal: address } }] } },
    { id: 'tab-second', name: 'Second terminal', root: { type: 'row', children: [{ id: 'pane-second', content: { terminal: secondAddress } }] } },
    { id: 'tab-split', name: 'Split view', root: { type: 'row', children: [{ id: 'split-a', content: { terminal: address } }, { id: 'split-b', content: { terminal: secondAddress } }] } }] },
    { id: 's-review', name: 'Design review', folder: dir, tabs: [{ id: 'tab-review', name: 'Review', root: { content: { terminal: thirdAddress } } }] }] } });
const app = createApp({ key: 'test-only-key-012345678901234567890123456789', origin: 'http://localhost:4329',
  dist: fileURLToPath(new URL('../dist', import.meta.url)), coreFactory: () => new Core({ env }) });
app.server.listen(4329, '127.0.0.1', () => console.log('Fixture ready'));
let closing = false;
async function close() {
  if (closing) return; closing = true;
  app.close();
  for (const terminal of [address, secondAddress, thirdAddress]) {
    try { await control.call('terminal.kill', { terminal }); await control.call('terminal.rm', { terminal }); } catch { /* Isolated fixture only. */ }
  }
  try { await control.call('server.stop'); } catch { /* The isolated core may close before its reply. */ }
  control.close();
  for (const pid of holders) { try { process.kill(pid, 'SIGTERM'); } catch { /* Already exited. */ } }
}
process.on('SIGTERM', close); process.on('SIGINT', close);
