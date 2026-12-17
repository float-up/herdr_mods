import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  MACHINE_RECONNECT_SHARED_KEY,
  RECONNECT_BUSY_STALE_MS,
  RECONNECT_ERROR_TTL_MS,
  buildMachineReconnectArgs,
  canQuickReconnect,
  formatReconnectFeedback,
  getMachineReconnectState,
  isRebuiltMachine,
  listReconnectableMachines,
  mergeMachineUpdate,
  normalizeSharedReconnectStore,
  parseMachineConnectOutput,
  reconnectMachineNow,
} from '../mods/compact-spaces/machine-reconnect.js';
import { HerdrBenchRuntime, installModuleHooks, setActiveRuntime } from '../scripts/bench/herdr_harness.mjs';

installModuleHooks();

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

let stagedRoot = null;
let manifest = null;

function ensureStaged() {
  if (manifest) return manifest;
  stagedRoot = mkdtempSync(path.join(tmpdir(), 'herdr-machine-reconnect-test-'));
  const raw = execFileSync(
    'python3',
    [
      '-c',
      `import json, sys; from pathlib import Path; sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts/bench'))}); `
      + `from stage_bundles import stage_all_mods; print(json.dumps(stage_all_mods(Path(${JSON.stringify(stagedRoot)}))))`,
    ],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  manifest = JSON.parse(raw);
  return manifest;
}

async function importMod(name) {
  const m = ensureStaged();
  const entry = m[name]?.entry;
  if (!entry) return null;
  return import(`${pathToFileURL(entry).href}?mr=${Date.now()}-${Math.random().toString(16).slice(2)}`);
}

function findElementById(node, targetId) {
  if (!node || typeof node !== 'object') return null;
  if (node._id === targetId) return node;
  if (Array.isArray(node._children)) {
    for (const child of node._children) {
      const found = findElementById(child, targetId);
      if (found) return found;
    }
  }
  return null;
}

function findClickHandler(rt, tag, targetId) {
  const list = rt.handlers.get(`${tag}:on_click`) ?? [];
  return list.find((item) => item.id === targetId)?.fn ?? null;
}

test.after(() => {
  if (stagedRoot) rmSync(stagedRoot, { recursive: true, force: true });
});

test('canQuickReconnect and listReconnectableMachines handle unreachable, connecting, rebuilt, and needs_login cleanly', () => {
  const rebuilt = { name: 'box-rebuilt', state: 'unreachable', why: 'a different core answers there ("abc123")' };
  const offline = { name: 'box-down', state: 'unreachable', why: 'cannot reach box-down' };
  const connecting = { name: 'box-conn', state: 'connecting', why: null };
  const login = { name: 'box-login', state: 'needs_login', why: 'auth required' };
  const healthy = { name: 'box-ok', state: 'connected', why: null };

  assert.equal(isRebuiltMachine(rebuilt), true);
  assert.equal(isRebuiltMachine(offline), false);

  assert.equal(canQuickReconnect(null, null, 'unavailable'), false);
  assert.equal(canQuickReconnect('box-rebuilt', rebuilt, 'unavailable'), false);
  assert.equal(canQuickReconnect('box-login', login, 'unavailable'), false);
  assert.equal(canQuickReconnect('box-ok', healthy, 'ready'), false);
  assert.equal(canQuickReconnect('box-ok', healthy, 'loading'), false);
  assert.equal(canQuickReconnect('box-ok', healthy, 'unavailable'), true);
  assert.equal(canQuickReconnect('box-down', offline, 'unavailable'), true);
  assert.equal(canQuickReconnect('box-conn', connecting, 'unavailable'), true);

  assert.deepEqual(
    listReconnectableMachines(
      [rebuilt, offline, connecting, login, healthy, { name: 'tmp-box', state: 'unreachable', temporary: true }],
      [
        { name: null, layout: 'ready' },
        { name: 'box-ok', layout: 'ready' },
        { name: 'box-lag', layout: 'unavailable' },
      ],
    ),
    ['box-conn', 'box-down', 'box-lag'],
  );
});

test('parseMachineConnectOutput and formatReconnectFeedback classify every outcome accurately', () => {
  const connected = parseMachineConnectOutput({
    code: 0,
    stdout: JSON.stringify({ ok: true, machine: { name: 'ws-a', state: 'connected' } }) + '\n',
    stderr: '',
  });
  assert.equal(connected.ok, true);
  assert.equal(connected.state, 'connected');
  assert.equal(formatReconnectFeedback('ws-a', '研发机 A', connected).level, 'success');
  assert.match(formatReconnectFeedback('ws-a', '研发机 A', connected).title, /已重连 研发机 A/);

  const stillDown = parseMachineConnectOutput({
    code: 0,
    stdout: JSON.stringify({ ok: true, machine: { name: 'ws-a', state: 'unreachable', why: 'connection refused' } }),
    stderr: '',
  });
  assert.equal(stillDown.ok, false);
  assert.equal(stillDown.state, 'unreachable');
  assert.equal(stillDown.why, 'connection refused');
  assert.match(formatReconnectFeedback('ws-a', '研发机 A', stillDown).body, /connection refused/);

  const needsLogin = parseMachineConnectOutput({
    code: 0,
    stdout: JSON.stringify({ ok: true, machine: { name: 'ws-a', state: 'needs_login' } }),
    stderr: '',
  });
  assert.equal(needsLogin.ok, false);
  assert.match(formatReconnectFeedback('ws-a', '研发机 A', needsLogin).body, /hc machine login ws-a/);

  const timeout = parseMachineConnectOutput({
    code: 0,
    stdout: JSON.stringify({ ok: false, kind: 'timeout', error: '重连超时' }),
    stderr: '',
  });
  assert.equal(timeout.ok, false);
  assert.equal(timeout.kind, 'timeout');
  assert.match(formatReconnectFeedback('ws-a', '研发机 A', timeout).title, /超时/);

  const malformed = parseMachineConnectOutput({ code: 1, stdout: 'not-json', stderr: 'boom' });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.error, 'boom');
});

test('shared reconnect store expires stale busy flags, prunes old entries, and merges machine updates', () => {
  const now = 1_000_000;
  const raw = {
    seq: 4,
    lastMachine: 'ws-1',
    lastAt: now - 1000,
    machines: {
      'ws-stale-busy': { busy: true, startedAt: now - RECONNECT_BUSY_STALE_MS - 10, updatedAt: now - RECONNECT_BUSY_STALE_MS - 10 },
      'ws-expired': { busy: false, startedAt: now - RECONNECT_ERROR_TTL_MS - 50, updatedAt: now - RECONNECT_ERROR_TTL_MS - 50, error: 'old' },
      'ws-active': { busy: true, startedAt: now - 2000, updatedAt: now - 2000 },
    },
  };
  const norm = normalizeSharedReconnectStore(raw, now);
  assert.equal(norm.machines['ws-stale-busy'].busy, false);
  assert.equal('ws-expired' in norm.machines, false);
  assert.equal(norm.machines['ws-active'].busy, true);

  assert.equal(getMachineReconnectState(raw, 'ws-stale-busy', now).busy, false);
  assert.equal(getMachineReconnectState(raw, 'ws-active', now).busy, true);

  const merged = mergeMachineUpdate(
    [{ name: 'ws-1', state: 'unreachable', why: 'net down' }],
    { name: 'ws-1', state: 'connected', why: null },
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].state, 'connected');
});

test('reconnectMachineNow deduplicates concurrent calls, updates shared state, and emits feedback', async () => {
  const sharedBag = new Map();
  const readShared = (k) => sharedBag.get(k);
  const writeShared = (k, v) => sharedBag.set(k, v);
  const toasts = [];
  let execCalls = 0;
  let resolveExec;

  const execFn = () => {
    execCalls++;
    return new Promise((resolve) => { resolveExec = resolve; });
  };

  const p1 = reconnectMachineNow('ws-dedup', {
    execFn,
    readShared,
    writeShared,
    notifyFn: (n) => toasts.push(n),
    displayName: 'DevBox',
  });
  const p2 = reconnectMachineNow('ws-dedup', {
    execFn,
    readShared,
    writeShared,
    notifyFn: (n) => toasts.push(n),
    displayName: 'DevBox',
  });

  assert.equal(execCalls, 1);
  assert.equal(getMachineReconnectState(readShared(MACHINE_RECONNECT_SHARED_KEY), 'ws-dedup').busy, true);

  resolveExec({
    code: 0,
    stdout: JSON.stringify({ ok: true, machine: { name: 'ws-dedup', state: 'connected' } }) + '\n',
    stderr: '',
  });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(getMachineReconnectState(readShared(MACHINE_RECONNECT_SHARED_KEY), 'ws-dedup').busy, false);
  assert.equal(getMachineReconnectState(readShared(MACHINE_RECONNECT_SHARED_KEY), 'ws-dedup').state, 'connected');
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].level, 'success');
});

test('compact-spaces renders per-machine and reconnect-all buttons for offline machines and dials immediately on click', async () => {
  const mod = await importMod('compact-spaces');
  if (!mod) return;

  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  rt.state.spaces = [
    { id: 'ws-down/sp1', index: 1, name: 'repo', folder: '/srv/repo', machine: 'ws-down', active: false, tabs: [{ id: 'ws-down/t1', active: true }] },
    { id: 'ws-ok/sp1', index: 2, name: 'ok', folder: '/srv/ok', machine: 'ws-ok', active: true, tabs: [{ id: 'ws-ok/t1', active: true }] },
  ];
  rt.state.panes = [
    { pane: 'ws-ok/p1', terminal: 'ws-ok/term1', tab: 'ws-ok/t1', cwd: '/srv/ok', program: { key: 'shell', shell: true }, focused: true },
  ];
  rt.state.machines = [
    { name: null, layout: 'ready' },
    { name: 'ws-down', layout: 'unavailable' },
    { name: 'ws-ok', layout: 'ready' },
    { name: 'ws-rebuilt', layout: 'unavailable' },
    { name: 'ws-login', layout: 'unavailable' },
  ];
  rt.state.layout = { id: 'root', type: 'row', children: [{ id: 'sidebar', size: { px: 268 }, children: [{ id: 'spaces', size: { px: 200 } }] }] };

  let wsDownState = 'unreachable';
  rt.hcHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({
      machines: [
        { name: 'ws-down', state: wsDownState, why: wsDownState === 'unreachable' ? 'network changed' : null, temporary: false },
        { name: 'ws-ok', state: 'connected', temporary: false },
        { name: 'ws-rebuilt', state: 'unreachable', why: 'a different core answers there ("newcore")', temporary: false },
        { name: 'ws-login', state: 'needs_login', why: 'login required', temporary: false },
      ],
    }),
    stderr: '',
  });

  const dialed = [];
  rt.execHandler = async (cmd, args) => {
    if (cmd === 'python3' && args.includes('ws-down')) {
      dialed.push('ws-down');
      wsDownState = 'connected';
      rt.state.machines = rt.state.machines.map((m) => (m.name === 'ws-down' ? { ...m, layout: 'ready' } : m));
      return {
        code: 0,
        stdout: JSON.stringify({ ok: true, machine: { name: 'ws-down', state: 'connected', temporary: false } }) + '\n',
        stderr: '',
      };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  const view = new mod.default();
  const cx = rt.createContext('compact-spaces');
  view.init({}, cx);
  await rt.advanceTime(100);
  const tree1 = rt.renderView(view, cx, 'compact-spaces');

  assert.ok(findElementById(tree1, 'machine-reconnect-ws-down'), 'unreachable machine must render inline reconnect button');
  assert.equal(findElementById(tree1, 'machine-reconnect-ws-ok'), null, 'connected machine must not render inline reconnect button');
  assert.equal(findElementById(tree1, 'machine-reconnect-ws-rebuilt'), null, 'rebuilt machine must keep Connect repair flow');
  assert.ok(findElementById(tree1, 'machine-connect-ws-rebuilt'), 'rebuilt machine must still render upstream Connect');
  assert.equal(findElementById(tree1, 'machine-reconnect-ws-login'), null, 'needs_login machine must keep login Copy flow');
  assert.ok(findElementById(tree1, 'machines-reconnect-all'), 'header must render reconnect-all button when offline machines exist');

  // Seed backoff to verify manual reconnect clears it
  view.machineBackoff.set('ws-down', { failures: 3, until: Date.now() + 300_000 });

  // Click the per-machine reconnect button
  const clickHandler = findClickHandler(rt, 'compact-spaces', 'machine-reconnect-ws-down');
  assert.equal(typeof clickHandler, 'function');
  clickHandler({}, cx);
  await rt.advanceTime(100);

  assert.deepEqual(dialed, ['ws-down']);
  assert.equal(view.machineBackoff.has('ws-down'), false, 'successful reconnect must clear git backoff');

  const tree2 = rt.renderView(view, cx, 'compact-spaces');
  assert.equal(findElementById(tree2, 'machine-reconnect-ws-down'), null, 'button must hide once reconnected');
  assert.equal(findElementById(tree2, 'machines-reconnect-all'), null, 'reconnect-all must hide when no quick-reconnectable machines remain');

  view.close(cx);
  rt.clearTimersAndWatches();
});

test('sheet-side-aliases renders per-machine reconnect and reconnect-all buttons', async () => {
  const mod = await importMod('sheet-side-aliases');
  if (!mod) return;

  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  rt.state.props = { part: 'spaces' };
  rt.state.spaces = [
    { id: 'ws-1/sp', index: 1, name: 'repo-1', folder: '/srv/1', machine: 'ws-1', active: false, tabs: [{ id: 'ws-1/t', active: true }] },
    { id: 'ws-2/sp', index: 2, name: 'repo-2', folder: '/srv/2', machine: 'ws-2', active: true, tabs: [{ id: 'ws-2/t', active: true }] },
  ];
  rt.state.machines = [
    { name: null, layout: 'ready' },
    { name: 'ws-1', layout: 'unavailable' },
    { name: 'ws-2', layout: 'unavailable' },
  ];
  rt.state.layout = { id: 'root', type: 'row', children: [{ id: 'sidebar', size: { px: 268 } }] };

  const states = { 'ws-1': 'unreachable', 'ws-2': 'connecting' };
  rt.hcHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({
      machines: [
        { name: 'ws-1', state: states['ws-1'], temporary: false },
        { name: 'ws-2', state: states['ws-2'], temporary: false },
      ],
    }),
    stderr: '',
  });

  const dialed = [];
  rt.execHandler = async (cmd, args) => {
    if (cmd === 'python3') {
      const target = args[3];
      dialed.push(target);
      states[target] = 'connected';
      rt.state.machines = rt.state.machines.map((m) => (m.name === target ? { ...m, layout: 'ready' } : m));
      return {
        code: 0,
        stdout: JSON.stringify({ ok: true, machine: { name: target, state: 'connected', temporary: false } }) + '\n',
        stderr: '',
      };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  const view = new mod.default();
  const cx = rt.createContext('sheet-side-aliases');
  view.init(rt.state.props, cx);
  await rt.advanceTime(100);
  const tree1 = rt.renderView(view, cx, 'sheet-side-aliases');

  assert.ok(findElementById(tree1, 'machine-reconnect-ws-1'));
  assert.ok(findElementById(tree1, 'machine-reconnect-ws-2'));
  assert.ok(findElementById(tree1, 'machines-reconnect-all'));

  const reconnectAll = findClickHandler(rt, 'sheet-side-aliases', 'machines-reconnect-all');
  assert.equal(typeof reconnectAll, 'function');
  reconnectAll({}, cx);
  await rt.advanceTime(150);

  assert.deepEqual(dialed.sort(), ['ws-1', 'ws-2']);
  const tree2 = rt.renderView(view, cx, 'sheet-side-aliases');
  assert.equal(findElementById(tree2, 'machines-reconnect-all'), null);

  view.close();
  rt.clearTimersAndWatches();
});

test('remote-status shows offline reconnect pill only when active remote space is unavailable', async () => {
  const mod = await importMod('remote-status');
  if (!mod) return;

  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  rt.state.window = { ...rt.state.window, visible: true, active: true };
  rt.state.spaces = [{ id: 'ws-1/sp', name: 'ws-1', folder: '/w', machine: 'ws-1', active: true, tabs: [{ id: 'ws-1/t', active: true }] }];
  rt.state.focused = { space: 'ws-1/sp', tab: 'ws-1/t', pane: null, terminal: null, cwd: '/w' };
  rt.state.machines = [{ name: null, layout: 'ready' }, { name: 'ws-1', layout: 'ready' }];

  const view = new mod.default();
  const cx = rt.createContext('remote-status');
  view.init({}, cx);
  const treeOnline = rt.renderView(view, cx, 'remote-status');
  assert.equal(findElementById(treeOnline, 'status-machine-reconnect'), null);

  // Flip active machine layout to unavailable
  rt.state.machines = [{ name: null, layout: 'ready' }, { name: 'ws-1', layout: 'unavailable' }];
  let dialed = false;
  rt.execHandler = async (cmd, args) => {
    if (cmd === 'python3' && args.includes('ws-1')) {
      dialed = true;
      rt.state.machines = [{ name: null, layout: 'ready' }, { name: 'ws-1', layout: 'ready' }];
      return {
        code: 0,
        stdout: JSON.stringify({ ok: true, machine: { name: 'ws-1', state: 'connected' } }) + '\n',
        stderr: '',
      };
    }
    return { code: 0, stdout: 'up=10.0\ncg=2\nc2_us=100\nc2_max=400000 100000\nm2_cur=1024\nm2_max=4096\nncpu=4\n', stderr: '' };
  };

  const treeOffline = rt.renderView(view, cx, 'remote-status');
  assert.ok(findElementById(treeOffline, 'status-machine-reconnect'));

  const onClick = findClickHandler(rt, 'remote-status', 'status-machine-reconnect');
  assert.equal(typeof onClick, 'function');
  onClick({}, cx);
  await rt.advanceTime(100);
  assert.equal(dialed, true);

  const treeRecovered = rt.renderView(view, cx, 'remote-status');
  assert.equal(findElementById(treeRecovered, 'status-machine-reconnect'), null);

  view.close();
  rt.clearTimersAndWatches();
});

test('machine-alias-dialog renders reconnect button for remote machines only', async () => {
  const mod = await importMod('machine-alias-dialog');
  if (!mod) return;

  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  const cx = rt.createContext('dialog');
  const t = rt.state.theme;

  const remoteState = mod.initMachineAliasDialog({ machine: 'ws-1', overlay: 'ov-1', iconMod: 'compact-spaces' }, cx);
  const remoteTree = mod.renderMachineAliasDialog(remoteState, t);
  assert.ok(findElementById(remoteTree, 'machine-alias-reconnect'));
  mod.releaseMachineAliasDialog(remoteState);

  const localState = mod.initMachineAliasDialog({ machine: null, overlay: 'ov-2', iconMod: 'compact-spaces' }, cx);
  const localTree = mod.renderMachineAliasDialog(localState, t);
  assert.equal(findElementById(localTree, 'machine-alias-reconnect'), null);
  mod.releaseMachineAliasDialog(localState);

  rt.clearTimersAndWatches();
});

test('MACHINE_CONNECT_PY reconnects a real isolated unreachable herdr-core machine immediately', async (t) => {
  const hasHc = spawnSync('hc', ['--version'], { encoding: 'utf8' }).status === 0;
  if (!hasHc) {
    t.skip('hc binary not available');
    return;
  }

  const tmp = mkdtempSync('/tmp/hcmr-t-');
  const envA = { ...process.env, XDG_STATE_HOME: `${tmp}/a`, XDG_CONFIG_HOME: `${tmp}/ca`, HC_SESSION: 'a' };
  const envB = { ...process.env, XDG_STATE_HOME: `${tmp}/b`, XDG_CONFIG_HOME: `${tmp}/cb`, HC_SESSION: 'b' };
  const modeFile = `${tmp}/mode`;
  const via = `${tmp}/via.sh`;
  writeFileSync(via, `#!/bin/sh
mode=$(cat "${modeFile}" 2>/dev/null || echo ok)
[ "$mode" = "fail" ] && { echo "simulated offline" >&2; exit 255; }
export XDG_STATE_HOME="${tmp}/b" XDG_CONFIG_HOME="${tmp}/cb" HC_SESSION="b"
exec sh -c "$1"
`);
  chmodSync(via, 0o755);

  try {
    writeFileSync(modeFile, 'ok');
    execFileSync('hc', ['server', 'start'], { env: envB, stdio: 'ignore' });
    execFileSync('hc', ['server', 'start'], { env: envA, stdio: 'ignore' });
    execFileSync('hc', ['machine', 'add', '--via', via, '--name', 'rem', '--json'], { env: envA, stdio: 'ignore' });

    writeFileSync(modeFile, 'fail');
    execFileSync('hc', ['server', 'stop'], { env: envB, stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 1500));

    const failed = spawnSync('python3', buildMachineReconnectArgs('rem'), { env: envA, encoding: 'utf8' });
    const parsedFail = parseMachineConnectOutput({ code: failed.status, stdout: failed.stdout, stderr: failed.stderr });
    assert.equal(parsedFail.ok, false);
    assert.equal(parsedFail.state, 'unreachable');
    assert.match(parsedFail.why ?? '', /simulated offline/);

    execFileSync('hc', ['server', 'start'], { env: envB, stdio: 'ignore' });
    writeFileSync(modeFile, 'ok');
    const t0 = Date.now();
    const okRes = spawnSync('python3', buildMachineReconnectArgs('rem'), { env: envA, encoding: 'utf8' });
    const elapsed = Date.now() - t0;
    const parsedOk = parseMachineConnectOutput({ code: okRes.status, stdout: okRes.stdout, stderr: okRes.stderr });
    assert.equal(parsedOk.ok, true);
    assert.equal(parsedOk.state, 'connected');
    assert.ok(elapsed < 5000, `expected fast reconnect (<5s), took ${elapsed}ms`);
  } finally {
    spawnSync('hc', ['server', 'stop'], { env: envA, stdio: 'ignore' });
    spawnSync('hc', ['server', 'stop'], { env: envB, stdio: 'ignore' });
    rmSync(tmp, { recursive: true, force: true });
  }
});
