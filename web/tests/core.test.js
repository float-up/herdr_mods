import test from 'node:test';
import assert from 'node:assert/strict';
import { Core, FrameDecoder, frame, MAX_FRAME } from '../server/core.js';
import { workspace } from '../server/workspace.js';

test('framing preserves arbitrary binary bytes across split headers, payloads and coalesced frames', () => {
  const decoder = new FrameDecoder(), received = [];
  const data = Buffer.concat([frame(8, 0, Buffer.from([0, 255, 195, 169])), frame(0, 0, Buffer.from('{"id":1}'))]);
  for (const byte of data) decoder.push(Buffer.from([byte]), (...args) => received.push(args));
  assert.deepEqual(received.map(([ch, kind, bytes]) => [ch, kind, [...bytes]]), [[8, 0, [0, 255, 195, 169]], [0, 0, [...Buffer.from('{"id":1}')]]]);
  const header = Buffer.alloc(9); header.writeUInt32LE(MAX_FRAME + 1, 5);
  assert.throws(() => decoder.push(header, () => {}), /exceeds/);
});

test('channel registration happens before output arriving in the same core chunk', () => {
  const core = Object.create(Core.prototype);
  core.framed = true; core.decoder = new FrameDecoder(); core.pending = new Map();
  let registered = false, sawOutput = false;
  core.pending.set(1, { timer: null, accept: () => { registered = true; }, resolve() {}, reject: assert.fail });
  core.on('frame', () => { assert.equal(registered, true); sawOutput = true; });
  core.receive(Buffer.concat([frame(0, 0, Buffer.from('{"id":1,"result":{"channel":7}}')), frame(7, 0, Buffer.from('hello'))]));
  assert.equal(sawOutput, true);
});

test('workspace keeps machine identity, split trees and unsupported mod panes explicit', () => {
  const value = { spaces: [{ id: 's1', folder: '/repo', tabs: [{ id: 't1', root: { type: 'column', children: [{ content: { terminal: 't7' } }, { content: { mod: 'git-changes' } }] } }] }] };
  const result = workspace({ terminals: [{ address: 'remote/t7', state: 'live' }, { address: 't9', state: 'finished' }], machines: [] }, [{ machine: 'remote', value }, { machine: 'offline', error: 'Unavailable' }], 'host');
  assert.equal(result.spaces[0].id, 'remote/s1');
  assert.equal(result.spaces[0].tabs[0].root.children[0].terminal, 'remote/t7');
  assert.equal(result.spaces[0].tabs[0].root.children[1].mod, 'git-changes');
  assert.equal(result.terminals.length, 1);
  assert.equal(result.errors.length, 1);
});
