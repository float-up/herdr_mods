import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as model from '../mods/scratch-terminal/model.js';

const source = readFileSync(new URL('../mods/scratch-terminal/main.js', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?from ['"][^'"]+['"];\n/gm, '')
  .replace('export default class ScratchTerminal', 'class ScratchTerminal');

function controller(hc, { terminalsFn, runFn, closeOverlayFn, propsFn } = {}) {
  const events = [];
  const stateMap = {};
  const Scratch = vm.runInNewContext(source + '\nScratchTerminal;', {
    View: class {}, ...model, hc,
    terminals: terminalsFn ?? (() => assert.fail('A new launch must not poll the terminal snapshot')),
    openOverlay: spec => { events.push(spec); return `dialog-${events.length}`; },
    closeOverlay: closeOverlayFn ?? (id => events.push({ type: 'closeOverlay', id })),
    run: runFn ?? ((command, args) => events.push({ type: 'run', command, args })),
    modProps: propsFn ?? (() => ({})),
    home: () => '/Users/me',
    checking: () => false,
    spaces: () => [],
    panes: () => [],
    focused: () => null,
    nextCommand: () => new Promise(() => {}),
    notify: () => {},
    theme: () => ({}),
    div: () => ({}),
    svg: () => ({}),
    h_flex: () => ({}),
  });
  return { view: new Scratch(), Scratch, events, stateMap };
}

test('launch opens a native terminal before its model snapshot syncs, after closing the launcher', async () => {
  const { view, events } = controller(async () => ({ code: 0, stdout: '{"address":"t9"}' }));
  await view.launchOrFocus({ machine: 'remote', cwd: '/work' }, () => events.push('close'));
  assert.equal(events[0], 'close');
  assert.equal(events[1].kind, 'dialog');
  assert.equal(events[1].modal, true);
  assert.equal(events[1].layout.children[1].content.terminal, 'remote/t9');
});

test('closing dialog hides without killing, and relaunching reattaches to the live scratch terminal', async () => {
  let hcCalls = 0;
  let liveTerminals = [{ address: 'remote/t9', state: 'live', cwd: '/work/sub', labels: { 'herdr.scratch': '1' } }];
  const { Scratch, events } = controller(
    async () => { hcCalls++; return { code: 0, stdout: '{"address":"t9"}' }; },
    { terminalsFn: () => liveTerminals },
  );

  // 1. Initial launch spawns shell and opens dialog.
  const launcher = new Scratch();
  await launcher.launchOrFocus({ machine: 'remote', cwd: '/work' }, () => events.push('close-launcher'));
  assert.equal(hcCalls, 1);
  assert.equal(events.filter(e => e?.kind === 'dialog').length, 1);

  // 2. Closing dialog (e.g. Cmd+W or outside click) hides window without killing terminal.
  const titlebar = new Scratch();
  titlebar.mode = 'titlebar';
  titlebar.destroyed = false;
  titlebar.props = { mode: 'titlebar', terminal: 'remote/t9', machine: 'remote', cwd: '/work', overlay: 'dialog-2' };
  await titlebar.close();
  assert.equal(events.filter(e => e?.type === 'run' && e.command === 'terminal.kill').length, 0);

  // 3. Re-launching re-opens dialog attached to the existing live terminal without calling hc run.
  const relauncher = new Scratch();
  await relauncher.launchOrFocus({ machine: 'remote', cwd: '/other' }, () => events.push('close-relauncher'));
  assert.equal(hcCalls, 1);
  const dialogs = events.filter(e => e?.kind === 'dialog');
  assert.equal(dialogs.length, 2);
  assert.equal(dialogs[1].layout.children[1].content.terminal, 'remote/t9');
  assert.equal(dialogs[1].layout.children[0].content.props.cwd, '/work/sub');

  // 4. Clicking X (`destroyNow`) truly kills the terminal and clears session so next launch spawns fresh.
  titlebar.destroyNow();
  await titlebar.close(); // Subsequent teardown must not resurrect session or double-kill.
  const kills = events.filter(e => e?.type === 'run' && e.command === 'terminal.kill');
  assert.equal(kills.length, 1);
  assert.equal(kills[0].args.terminal, 'remote/t9');

  liveTerminals = [];
  const afterDestroy = new Scratch();
  await afterDestroy.launchOrFocus({ machine: 'remote', cwd: '/fresh' }, () => events.push('close-fresh'));
  assert.equal(hcCalls, 2);
});

test('relaunching after hidden scratch terminal exited on its own spawns a fresh terminal', async () => {
  let hcCalls = 0;
  let liveTerminals = [{ address: 't9', state: 'live', cwd: '/a', labels: { 'herdr.scratch': '1' } }];
  const { Scratch } = controller(
    async () => { hcCalls++; return { code: 0, stdout: `{"address":"t${9 + hcCalls}"}` }; },
    { terminalsFn: () => liveTerminals },
  );
  const first = new Scratch();
  await first.launchOrFocus({ machine: null, cwd: '/a' }, () => {});
  assert.equal(hcCalls, 1);

  const titlebar = new Scratch();
  titlebar.mode = 'titlebar';
  titlebar.destroyed = false;
  titlebar.props = { mode: 'titlebar', terminal: 't10', machine: null, cwd: '/a', overlay: 'dialog-1' };
  await titlebar.close();

  // User typed `exit` in the shell.
  liveTerminals = [{ address: 't10', state: 'exited', cwd: '/a', labels: { 'herdr.scratch': '1' } }];
  const next = new Scratch();
  await next.launchOrFocus({ machine: null, cwd: '/b' }, () => {});
  assert.equal(hcCalls, 2);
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
