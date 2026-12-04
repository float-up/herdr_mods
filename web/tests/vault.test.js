import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptVault, decryptVault, connectionCommand, writeVault, readVault } from '../server/vault.js';
import { mkdtemp, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const key = 'test-vault-password-at-least-32-characters';
const data = { version: 1, profiles: [{ id: 'remote', name: 'Private space', transport: 'ssh', host: 'host.example.test', port: 2222, user: 'developer', session: 'work' }] };

test('AES-GCM vault hides connection data, rejects wrong keys/tampering and has random salt/IV', async () => {
  const encrypted = await encryptVault(data, key);
  assert.ok(!encrypted.includes('example.test')); assert.ok(!encrypted.includes('developer'));
  assert.deepEqual(await decryptVault(encrypted, key), data);
  assert.notEqual(encrypted, await encryptVault(data, key));
  await assert.rejects(decryptVault(encrypted, 'wrong-password-at-least-32-characters'), /篡改/);
  const damaged = JSON.parse(encrypted); const bytes = Buffer.from(damaged.ciphertext, 'base64'); bytes[3] ^= 1; damaged.ciphertext = bytes.toString('base64');
  await assert.rejects(decryptVault(JSON.stringify(damaged), key), /篡改/);
  const file = join(await mkdtemp(join(tmpdir(), 'herdr-vault-')), 'connections.vault');
  await writeVault(file, data, key); assert.equal((await stat(file)).mode & 0o777, 0o600);
  await assert.rejects(writeVault(file, data, key), { code: 'EEXIST' });
  assert.deepEqual(await readVault(file, key), data);
});

test('SSH bridge uses argv, pinned host trust, no agent forwarding; rejects injected command tokens', () => {
  const command = connectionCommand(data.profiles[0]);
  assert.equal(command.executable, 'ssh'); assert.ok(command.args.includes('StrictHostKeyChecking=yes'));
  assert.ok(command.args.includes('ForwardAgent=no')); assert.match(command.args.at(-1), /connect --session work/);
  for (const patch of [{ host: '-oProxyCommand=bad' }, { session: 'x;touch bad' }, { user: 'x $(bad)' }, { port: 0 }]) assert.throws(() => connectionCommand({ ...data.profiles[0], ...patch }));
  assert.deepEqual(connectionCommand({ id: 'local', name: 'Local', transport: 'local', session: 'test' }), { executable: 'hc', args: ['connect', '--session', 'test'] });
});
