import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { isAgentTab } from '../mods/scratch-close/model.js';

const source = readFileSync(new URL('../mods/scratch-close/main.js', import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '').replace('export default class ScratchClose', 'class ScratchClose');

function fixture({
  agent = true,
  paneSnapshot = [],
  props = { overlay: 'launcher' },
  focusedTerminal = null,
  terminalsList = [],
  scratchState = null,
} = {}) {
  const events = [], bindings = [], handlers = new Map();
  let tab = 'original';
  let tabs = [{ id: 'original', name: 'Agent task', active: true }, { id: 'other' }];
  const cx = { focus_handle: () => ({ focus() {} }), bind_keys: keys => bindings.push(...keys) };
  const element = () => new Proxy({}, { get: (_, key) => (...args) => {
    if (key === 'on_action') handlers.set(args[0], args[1]);
    return element();
  } });
  const sandbox = {
    View: class {}, isAgentTab, checking: () => false, modProps: () => props,
    focused: () => ({ tab, terminal: focusedTerminal }),
    spaces: () => [{ active: true, tabs }], panes: () => paneSnapshot,
    agents: () => agent ? [{ tab: 'original' }] : [], terminals: () => terminalsList,
    openOverlay: spec => events.push({ type: 'open', spec }),
    closeOverlay: id => events.push({ type: 'dismiss', id }),
    run: (command, args) => events.push({ type: 'run', command, args }),
    theme: () => ({}), div: element, h_flex: element, v_flex: element,
  };
  const ctx = vm.createContext(sandbox);
  if (scratchState) {
    ctx[Symbol.for('herdr.scratchTerminal.v2')] = scratchState;
  }
  const Controller = vm.runInContext(source + '\nScratchClose;', ctx);
  const view = new Controller(); view.init(undefined, cx);
  return { view, events, bindings, handlers, state: ctx[Symbol.for('herdr.scratchTerminal.v2')], focus: id => { tab = id; }, removeOriginal: () => { tabs = [{ id: 'other' }]; } };
}

test('agent close opens a dismissible dialog without closing a tab', () => {
  const f = fixture();
  assert.deepEqual(f.events.map(e => e.type), ['dismiss', 'open']);
  const spec = f.events[1].spec;
  assert.equal(spec.kind, 'dialog'); assert.equal(spec.modal, false);
  assert.equal(spec.props.tabId, 'original'); assert.equal(spec.props.mode, 'confirm');
});

test('ordinary shell tabs close directly with an explicit target', () => {
  const f = fixture({ agent: false });
  assert.equal(f.events[1].command, 'tab.close');
  assert.equal(f.events[1].args.id, 'original');
});

const confirmProps = { mode: 'confirm', tabId: 'original', overlay: 'dialog' };
test('Enter closes the captured tab once even when focus moved elsewhere', () => {
  const f = fixture({ props: confirmProps });
  f.focus('other'); f.view.render();
  const action = f.bindings.find(b => b.keystroke === 'enter').action;
  f.handlers.get(action)({}, { stop_propagation() {} });
  f.view.confirm();
  const runs = f.events.filter(e => e.type === 'run');
  assert.equal(runs.length, 1); assert.equal(runs[0].args.id, 'original');
  assert.equal(runs[0].args.confirmed, true);
});

test('Escape, Cmd-W, cancel and outside teardown never close any tab', () => {
  for (const key of ['escape', 'cmd-w', 'button', 'outside']) {
    const f = fixture({ props: confirmProps }); f.view.render();
    if (key === 'outside') f.view.close();
    else if (key === 'button') f.view.cancel();
    else f.handlers.get(f.bindings.find(b => b.keystroke === key).action)({}, { stop_propagation() {} });
    f.view.confirm(); // Late events cannot undo dismissal.
    assert.equal(f.events.filter(e => e.type === 'run').length, 0);
  }
});

test('confirmation of a vanished tab never falls back to the currently focused tab', () => {
  const f = fixture({ props: confirmProps }); f.removeOriginal(); f.focus('other');
  f.view.confirm();
  assert.equal(f.events.filter(e => e.type === 'run').length, 0);
});

test('Cmd-W routes a shell with a historical Codex app directly to the captured tab', () => {
  const f = fixture({ agent: false, paneSnapshot: [
    { tab: 'original', terminal: 'remote/t6', program: { shell: true, agent: false }, app: 'codex', status: null },
  ] });
  assert.deepEqual(f.events.map(e => e.type), ['dismiss', 'run']);
  assert.equal(f.events[1].command, 'tab.close');
  assert.equal(f.events[1].args.id, 'original');
});

test('Cmd-W hides an open scratch terminal dialog without killing it or closing the tab below', () => {
  const scratchState = {
    registry: new Map([['t9', 'scratch-dialog']]),
    session: { address: 't9', machine: null, cwd: '/tmp' },
    lastClosedAt: 0,
  };
  const f = fixture({
    agent: false,
    focusedTerminal: 't9',
    terminalsList: [{ address: 't9', state: 'live', labels: { 'herdr.scratch': '1' } }],
    scratchState,
  });
  assert.deepEqual(f.events, [
    { type: 'dismiss', id: 'launcher' },
    { type: 'dismiss', id: 'scratch-dialog' },
  ]);
  assert.equal(scratchState.registry.size, 0);
  assert.equal(scratchState.session?.address, 't9');
});

test('Cmd-W closes a normal tab while a hidden scratch terminal stays alive in background', () => {
  const scratchState = {
    registry: new Map(),
    session: { address: 't9', machine: null, cwd: '/tmp' },
    lastClosedAt: 0,
  };
  const f = fixture({
    agent: false,
    focusedTerminal: 't1',
    terminalsList: [
      { address: 't1', state: 'live', labels: {} },
      { address: 't9', state: 'live', labels: { 'herdr.scratch': '1' } },
    ],
    scratchState,
  });
  assert.deepEqual(f.events.map(e => e.type), ['dismiss', 'run']);
  assert.equal(f.events[0].id, 'launcher');
  assert.equal(f.events[1].command, 'tab.close');
  assert.equal(f.events[1].args.id, 'original');
  assert.equal(scratchState.session?.address, 't9');
});
