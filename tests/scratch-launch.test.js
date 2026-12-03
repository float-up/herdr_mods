import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as model from '../mods/scratch-terminal/model.js';

const source = readFileSync(new URL('../mods/scratch-terminal/main.js', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?from ['"][^'"]+['"];\n/gm, '')
  .replace('export default class ScratchTerminal', 'class ScratchTerminal');

function controller(hc) {
  const events = [];
  const Scratch = vm.runInNewContext(source + '\nScratchTerminal;', {
    View: class {}, ...model, hc,
    terminals: () => assert.fail('A new launch must not poll the terminal snapshot'),
    openOverlay: spec => { events.push(spec); return 'dialog'; },
  });
  return { view: new Scratch(), events };
}

test('launch opens a native terminal before its model snapshot syncs, after closing the launcher', async () => {
  const { view, events } = controller(async () => ({ code: 0, stdout: '{"address":"t9"}' }));
  await view.launchOrFocus({ machine: 'remote', cwd: '/work' }, () => events.push('close'));
  assert.equal(events[0], 'close');
  assert.equal(events[1].kind, 'dialog');
  assert.equal(events[1].modal, true);
  assert.equal(events[1].layout.children[1].content.terminal, 'remote/t9');
});

test('invalid inherited directory retries in the same machine home', async () => {
  const calls = [];
  const { view, events } = controller(async args => {
    calls.push(args);
    return calls.length === 1 ? { code: 1, stderr: 'missing cwd' }
      : { code: 0, stdout: '{"address":"remote/t9"}' };
  });
  await view.launchOrFocus({ machine: 'remote', cwd: '/missing' }, () => events.push('close'));
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes('--cwd'));
  assert.ok(!calls[1].includes('--cwd'));
  assert.equal(calls[1][calls[1].indexOf('--on') + 1], 'remote');
});

test('failed launch does not open a terminal dialog', async () => {
  const { view, events } = controller(async () => ({ code: 1, stderr: 'offline' }));
  await assert.rejects(view.launchOrFocus({ machine: 'remote', cwd: '' }, () => {}), /offline/);
  assert.equal(events.length, 0);
});

test('launcher has no frame and uses pixel dimensions above the fractional range', () => {
  const { overlay } = JSON.parse(readFileSync(new URL('../mods/scratch-terminal/mod.json', import.meta.url)));
  assert.equal(overlay.frame, 'none');
  assert.ok(overlay.width > 1 && overlay.width <= 2);
  assert.ok(overlay.height > 1 && overlay.height <= 2);
});
