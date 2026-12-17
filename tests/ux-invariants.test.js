/**
 * Product UX-First Invariant Suite ("用户体验红线测试").
 *
 * Anti-Goodhart guardrails paired with scripts/bench_perf.py:
 * Performance optimizations MUST NEVER satisfy CPU/memory/FFI targets by
 * slowing down user-visible freshness beyond these SLAs, dropping interactive
 * capabilities (drag_paths, click, reveal, shortcuts), losing unsaved/lazy data,
 * or returning stale/cross-contaminated cached views.
 *
 * Do NOT relax any SLA threshold here during a performance optimization pass
 * without explicit user approval.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HerdrBenchRuntime, installModuleHooks, setActiveRuntime } from '../scripts/bench/herdr_harness.mjs';

installModuleHooks();

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

let stagedRoot = null;
let manifest = null;

function ensureStaged() {
  if (manifest) return manifest;
  stagedRoot = mkdtempSync(path.join(tmpdir(), 'herdr-ux-invariants-'));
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
  return import(`${pathToFileURL(entry).href}?ux=${Date.now()}-${Math.random().toString(16).slice(2)}`);
}

test.after(() => {
  if (stagedRoot) rmSync(stagedRoot, { recursive: true, force: true });
});

// ============================================================================
// A. Freshness SLAs (anti-cheating against disabling/slowing timers & polling)
// ============================================================================

test('UX-01 [Freshness SLA] Remote editor auto-reloads clean file within <= 3000ms and preserves cursorLine', async () => {
  const mod = await importMod('code-search-files');
  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  globalThis[Symbol.for('herdr.filesGitRemote.v2')]?.clear?.();
  globalThis[Symbol.for('herdr.filesGitDir.v1')]?.clear?.();
  globalThis[Symbol.for('herdr.codeEditor.claimedPanes.v2')]?.clear?.();

  rt.state.spaces = [{ id: 'ssh-1/sp', name: 'repo', folder: '/srv/repo', machine: 'ssh-1', active: true, tabs: [{ id: 'ssh-1/tab', active: true }] }];
  rt.state.panes = [{ pane: 'ssh-1/pane', mod: 'code-search-files', tab: 'ssh-1/tab', focused: true, zoomed: false }];
  rt.state.focused = { space: 'ssh-1/sp', tab: 'ssh-1/tab', pane: 'ssh-1/pane', terminal: null, cwd: '/srv/repo' };
  rt.state.window = { ...rt.state.window, visible: true, active: true };

  let diskVersion = 1;
  let diskContent = Array.from({ length: 25 }, (_, i) => `const line_${i + 1} = "v1";`).join('\n') + '\n';
  let statSig = '1760000001 1760000001 500 101';

  rt.readFileHandler = async (_p, opts) => (opts?.on === 'ssh-1' ? diskContent : null);
  rt.execHandler = async (cmd, _args, opts = {}) => {
    if (!opts?.on) return { code: 0, stdout: '', stderr: '' };
    if (cmd === 'sh') return { code: 0, stdout: `OK ${statSig}\n`, stderr: '' };
    return { code: 1, stdout: '', stderr: 'not a git repository' };
  };

  const view = new mod.default();
  const cx = rt.createContext('ux-01');
  rt.state.props = {
    pane: 'ssh-1/pane',
    initialRequest: { id: 'ux-open-1', path: '/srv/repo/app.js', cwd: '/srv/repo', on: 'ssh-1', space: 'ssh-1/sp', tab: 'ssh-1/tab', line: 12, showTree: false },
  };
  view.init(rt.state.props, cx);
  await rt.advanceTime(300);

  const buf = view.activeBuffer();
  assert.equal(buf.cursorLine, 12);
  assert.match(buf.text, /line_12 = "v1"/);

  // Remote agent modifies file on disk; do NOT call checkBufferExternalChange manually — timer loop must catch it.
  diskVersion = 2;
  diskContent = Array.from({ length: 25 }, (_, i) => `const line_${i + 1} = "v${diskVersion}";`).join('\n') + '\n';
  statSig = '1760000004 1760000004 505 101';

  await rt.advanceTime(3000);
  assert.match(buf.text, /line_12 = "v2"/, 'Remote clean file must auto-reload within 3000ms SLA');
  assert.equal(buf.cursorLine, 12, 'Auto-reload must preserve the user cursor line');

  await view.close(cx);
  rt.clearTimersAndWatches();
});

test('UX-02 [Freshness SLA] hopen/hget terminal watcher responds <= 600ms foreground and <= 2500ms while hidden', async () => {
  const m = ensureStaged();
  const listenerPath = path.join(m['git-tabs'].dir, 'open-file-listener.js');
  const { startTerminalOpenWatcher } = await import(`${pathToFileURL(listenerPath).href}?ux=${Date.now()}`);
  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  const seenState = globalThis[Symbol.for('herdr.terminalOpenFile.seen.v1')];
  if (seenState) {
    seenState.ids.clear();
    seenState.lastScanAt = 0;
    seenState.lastRaw.clear();
  }

  rt.state.spaces = [{ id: 'ssh-1/sp', name: 'remote-sp', folder: '/srv/app', machine: 'ssh-1', active: true, tabs: [{ id: 'ssh-1/tab', active: true }] }];
  rt.state.panes = [{ pane: 'ssh-1/p1', terminal: 'ssh-1/t1', tab: 'ssh-1/tab', cwd: '/srv/app', focused: true }];
  rt.state.focused = { space: 'ssh-1/sp', tab: 'ssh-1/tab', pane: 'ssh-1/p1', terminal: 'ssh-1/t1', cwd: '/srv/app' };
  rt.state.terminals = [{ address: 'ssh-1/t1', state: 'live', labels: {} }];
  rt.state.window = { ...rt.state.window, visible: true, active: true };

  const clearedLabels = [];
  rt.hcHandler = async (args) => {
    if (args[0] === 'label') clearedLabels.push(args);
    return { code: 0, stdout: '', stderr: '' };
  };

  const cx = rt.createContext('ux-02');
  const watcher = startTerminalOpenWatcher(cx);

  // Foreground hopen request must fire within <= 600ms
  rt.state.terminals[0].labels['herdr.open-file'] = JSON.stringify({
    v: 1, id: 'ux-open-fg-1', action: 'open', kind: 'file', path: '/srv/app/main.py', cwd: '/srv/app', line: 7,
  });
  await rt.advanceTime(600);
  assert.ok(rt.metrics.runByCmd['pane.split'] >= 1 || rt.metrics.setSharedByKey['code-search.open-file'] >= 1,
    'Foreground hopen must open editor within <= 600ms');
  assert.ok(clearedLabels.some(a => a[1] === 'ssh-1/t1' && a[2] === 'herdr.open-file='),
    'Consumed hopen label must be cleared via hc label');

  // Background/hidden hget request must still fire within <= 2500ms (must not pause when hidden)
  rt.state.window = { ...rt.state.window, visible: false, active: false };
  rt.state.terminals[0].labels = {
    'herdr.download-file': JSON.stringify({
      v: 1, id: 'ux-dl-bg-1', action: 'download', items: [{ path: '/srv/app/out.log', name: 'out.log', kind: 'file', size: 1024 }],
    }),
  };
  const overlaysBefore = rt.metrics.overlayOpens;
  await rt.advanceTime(2500);
  assert.equal(rt.metrics.overlayOpens, overlaysBefore + 1, 'Background hget must open download overlay within <= 2500ms');
  assert.ok(clearedLabels.some(a => a[1] === 'ssh-1/t1' && a[2] === 'herdr.download-file='),
    'Consumed hget label must be cleared via hc label');

  watcher?.cancel();
  rt.clearTimersAndWatches();
});

test('UX-03 [Freshness SLA] remote-status populates live metrics within <= 500ms + RTT on switching to an uncached SSH Space', async () => {
  const mod = await importMod('remote-status');
  if (!mod) return;

  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  const RTT = 80;
  let sampleN = 0;
  rt.execHandler = async (_cmd, _args, opts = {}) => {
    if (!opts?.on) return { code: 0, stdout: '', stderr: '' };
    await rt.virtualDelay(RTT);
    sampleN++;
    const cpuUs = 10_000_000 + sampleN * 2_000_000;
    const up = (100 + sampleN * 1.0).toFixed(2);
    return {
      code: 0,
      stdout: `up=${up}\ncg=2\nc2_us=${cpuUs}\nc2_max=400000 100000\nm2_cur=2147483648\nm2_max=8589934592\nncpu=4\ndf=104857600\t52428800\t52428800\t50%\t/\n`,
      stderr: '',
    };
  };

  const mkSpace = (m) => ({ id: `${m}/sp`, name: m, folder: '/w', machine: m, active: true, tabs: [{ id: `${m}/t`, active: true }] });
  rt.state.window = { ...rt.state.window, visible: true, active: true };
  rt.state.spaces = [mkSpace('ssh-a')];
  rt.state.focused = { space: 'ssh-a/sp', tab: 'ssh-a/t', pane: null, terminal: null, cwd: '/w' };

  const view = new mod.default();
  const cx = rt.createContext('ux-03');
  view.init({}, cx);
  rt.renderView(view, cx, 'ux-03');
  await rt.advanceTime(300);

  // Switch to an uncached machine ssh-b and settle there
  rt.state.spaces = [mkSpace('ssh-b')];
  rt.state.focused = { space: 'ssh-b/sp', tab: 'ssh-b/t', pane: null, terminal: null, cwd: '/w' };
  rt.renderView(view, cx, 'ux-03');

  // Within <= 500ms + RTT, MEM & DISK must already display real numbers (not dashes)
  await rt.advanceTime(500 + RTT);
  const firstSummary = view.metrics.summaryFor('ssh-b');
  const memItem = firstSummary.items.find(i => i.key === 'mem');
  const diskItem = firstSummary.items.find(i => i.key === 'disk');
  assert.notEqual(memItem?.text, '—', 'MEM must appear within 500ms + RTT after switching SSH space');
  assert.notEqual(diskItem?.text, '—', 'DISK must appear within 500ms + RTT after switching SSH space');

  // After cold followup (<= 2500ms), CPU% must also be populated
  await rt.advanceTime(2500);
  const cpuItem = view.metrics.summaryFor('ssh-b').items.find(i => i.key === 'cpu');
  assert.match(cpuItem?.text ?? '', /^\d+%$/, 'CPU% must resolve via cold followup within 2.5s');

  view.close();
  rt.clearTimersAndWatches();
});

test('UX-04 [Freshness SLA] compact-spaces updates branch <= 2000ms after busy->idle and still refreshes inactive remote space <= 180s', async () => {
  const mod = await importMod('compact-spaces');
  if (!mod) return;

  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  rt.state.spaces = [
    { id: 'ssh-1/sp', index: 1, name: 'active-repo', folder: '/srv/a', machine: 'ssh-1', branch: 'main', active: true, tabs: [{ id: 'ssh-1/t', active: true }] },
    { id: 'ssh-2/sp', index: 2, name: 'bg-repo', folder: '/srv/b', machine: 'ssh-2', branch: 'main', active: false, tabs: [{ id: 'ssh-2/t', active: true }] },
  ];
  rt.state.panes = [
    { pane: 'ssh-1/p', terminal: 'ssh-1/term', tab: 'ssh-1/t', cwd: '/srv/a', status: 'working', program: { key: 'codex', shell: false, agent: true }, focused: true },
    { pane: 'ssh-2/p', terminal: 'ssh-2/term', tab: 'ssh-2/t', cwd: '/srv/b', status: 'idle', program: { key: 'shell', shell: true, agent: false }, focused: false },
  ];
  rt.state.machines = [
    { name: null, layout: 'ready' },
    { name: 'ssh-1', layout: 'ready' },
    { name: 'ssh-2', layout: 'ready' },
  ];
  rt.state.layout = { id: 'root', type: 'row', children: [{ id: 'sidebar', size: { px: 240 }, children: [{ id: 'spaces', size: { px: 160 } }] }] };
  rt.hcHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({ machines: [{ name: 'ssh-1', state: 'connected' }, { name: 'ssh-2', state: 'connected' }] }),
    stderr: '',
  });

  const branches = { 'ssh-1': 'main', 'ssh-2': 'main' };
  rt.execHandler = async (_cmd, _args, opts = {}) => {
    await rt.virtualDelay(60);
    const b = branches[opts.on] ?? 'main';
    return { code: 0, stdout: `${opts.cwd}\n${opts.cwd}/.git\nrefs/heads/${b}\n`, stderr: '' };
  };

  const view = new mod.default();
  const cx = rt.createContext('ux-04');
  view.init({}, cx);
  rt.renderView(view, cx, 'ux-04');
  await rt.advanceTime(1500);
  const k1 = JSON.stringify(['ssh-1', '/srv/a']);
  const k2 = JSON.stringify(['ssh-2', '/srv/b']);
  assert.equal(view.git[k1]?.branch, 'main');
  assert.equal(view.git[k2]?.branch, 'main');

  // Agent finishes checkout (working -> idle): active space must reflect new branch within <= 2000ms
  branches['ssh-1'] = 'feat/ux-sla';
  rt.state.panes[0].status = 'idle';
  await rt.advanceTime(2000);
  assert.equal(view.git[k1]?.branch, 'feat/ux-sla', 'Branch must update within 2000ms after agent turn ends');

  // Background remote space changes branch externally: must still auto-refresh within <= 180s
  branches['ssh-2'] = 'feat/bg-update';
  await rt.advanceTime(180_000);
  assert.equal(view.git[k2]?.branch, 'feat/bg-update', 'Inactive remote space must still auto-refresh within 180s');

  view.close(cx);
  rt.clearTimersAndWatches();
});

test('UX-05 [Freshness SLA] smart-picker immediately unfolds quiet Space on query and surfaces new blocked agent within <= 300ms', async () => {
  const mod = await importMod('smart-picker');
  if (!mod) return;

  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  rt.state.spaces = [
    { id: 'ssh-1/busy', name: 'busy-space', folder: '/srv/busy', machine: 'ssh-1', active: true, status: 'working', tabs: [{ id: 'ssh-1/t1', index: 1, name: 'work', active: true, status: 'working' }] },
    { id: 'ssh-2/quiet', name: 'quiet-space', folder: '/srv/quiet', machine: 'ssh-2', active: false, status: null, tabs: [{ id: 'ssh-2/t2', index: 1, name: 'deploy-pipeline', named: true, active: true, status: null }] },
  ];
  rt.state.agents = [{ address: 'ssh-1/a1', pane: 'ssh-1/p1', space: 'ssh-1/busy', space_name: 'busy-space', tab: 'ssh-1/t1', tab_name: 'work', status: 'working', program: { key: 'codex', name: 'Codex', agent: true }, title: 'work' }];
  rt.state.terminals = [{ address: 'ssh-1/a1', state: 'live', labels: {} }];
  rt.state.panes = [
    { pane: 'ssh-1/p1', terminal: 'ssh-1/a1', tab: 'ssh-1/t1', cwd: '/srv/busy', status: 'working', program: { key: 'codex', name: 'Codex', agent: true } },
    { pane: 'ssh-2/p2', terminal: 'ssh-2/term2', tab: 'ssh-2/t2', cwd: '/srv/quiet', status: null, program: { key: 'shell', name: 'zsh', shell: true, agent: false } },
  ];
  rt.hcHandler = async () => ({ code: 0, stdout: '{"machines":[]}', stderr: '' });

  const view = new mod.default();
  const cx = rt.createContext('ux-05');
  rt.state.props = { overlay: 'ov-picker' };
  view.init(rt.state.props, cx);
  rt.renderView(view, cx, 'ux-05');

  // Initially quiet space is collapsed behind 'earlier'
  assert.ok(view.cachedRows().pickable.some(r => r.kind === 'earlier'));
  assert.ok(!view.cachedRows().pickable.some(r => r.ctx?.id === 'ssh-2/t2'));

  // Typing a query matching the quiet Space tab must IMMEDIATELY surface it (zero cache lag)
  view.input.set_value('deploy-pipeline');
  view.input._emit('change', {}, cx);
  assert.ok(view.cachedRows().pickable.some(r => r.ctx?.id === 'ssh-2/t2'),
    'Filtering must immediately unfold and match quiet Space tabs');

  // Clear filter; new blocked agent arrives -> must surface at top within <= 300ms
  view.input.set_value('');
  view.input._emit('change', {}, cx);
  rt.state.spaces.push({
    id: 'ssh-3/urgent', name: 'urgent-space', folder: '/srv/urgent', machine: 'ssh-3', active: false, status: 'blocked',
    tabs: [{ id: 'ssh-3/t3', index: 1, name: 'needs-approval', named: true, active: true, status: 'blocked' }],
  });
  rt.state.agents.push({
    address: 'ssh-3/a3', pane: 'ssh-3/p3', space: 'ssh-3/urgent', space_name: 'urgent-space', tab: 'ssh-3/t3',
    tab_name: 'needs-approval', status: 'blocked', program: { key: 'codex', name: 'Codex', agent: true }, title: 'needs-approval',
  });
  await rt.advanceTime(300);
  const pickable = view.cachedRows().pickable;
  assert.equal(pickable[0]?.ctx?.id, 'ssh-3/t3', 'Newly blocked agent must surface at top within <= 300ms SLA');

  view.close();
  rt.clearTimersAndWatches();
});

// ============================================================================
// B. Anti-Data-Loss & Interactive Fidelity Invariants
// ============================================================================

test('UX-06 [Data Safety] Editor never dehydrates dirty buffers, never evicts pinned tabs, finds unsaved edits, and restores dehydrated cursorLine', async () => {
  const mod = await importMod('code-search-files');
  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  globalThis[Symbol.for('herdr.codeEditor.claimedPanes.v2')]?.clear?.();
  globalThis[Symbol.for('herdr.codeEditor.tabSessions.v1')]?.clear?.();
  globalThis[Symbol.for('herdr.codeEditor.spaceSessions.v1')]?.clear?.();

  rt.state.spaces = [{ id: 'sp-1', name: 'local', folder: '/repo', machine: null, active: true, tabs: [{ id: 'tab-1', active: true }, { id: 'tab-other', active: false }] }];
  rt.state.panes = [{ pane: 'pane-ed', mod: 'code-search-files', tab: 'tab-1', focused: true, zoomed: false }];
  rt.state.focused = { space: 'sp-1', tab: 'tab-1', pane: 'pane-ed', terminal: null, cwd: '/repo' };

  const files = new Map();
  for (let i = 1; i <= 17; i++) {
    const body = Array.from({ length: 60 }, (_, ln) => `file_${i}_line_${ln + 1}`).join('\n') + '\n';
    files.set(`/repo/f${i}.js`, body);
  }
  rt.readFileHandler = async (p) => (files.has(p) ? files.get(p) : null);
  rt.execHandler = async () => ({ code: 1, stdout: '', stderr: 'not a git repository' });

  const view = new mod.default();
  const cx = rt.createContext('ux-06');
  rt.state.props = {
    pane: 'pane-ed',
    initialRequest: { id: 'o1', path: '/repo/f1.js', cwd: '/repo', on: null, space: 'sp-1', tab: 'tab-1', line: 42, showTree: false },
  };
  view.init(rt.state.props, cx);
  await rt.advanceTime(100);

  // Open f2..f16 (total 16 buffers = MAX_BUFFERS)
  for (let i = 2; i <= 16; i++) {
    view.openBuffer({ id: `o${i}`, path: `/repo/f${i}.js`, cwd: '/repo', on: null, space: 'sp-1', tab: 'tab-1' }, cx);
    await rt.advanceTime(50);
  }
  assert.equal(view.buffers.length, 16);

  // Pin f2 and f3
  const f2 = view.buffers.find(b => b.path === '/repo/f2.js');
  const f3 = view.buffers.find(b => b.path === '/repo/f3.js');
  view.togglePinBuffer(f2.id, cx);
  view.togglePinBuffer(f3.id, cx);

  // Make f16 dirty with unsaved text and verify Cmd+F finds unsaved text immediately
  const dirtyBuf = view.activeBuffer();
  assert.equal(dirtyBuf.path, '/repo/f16.js');
  const unsaved = dirtyBuf.text + '\nconst UNIQUE_UNSAVED_UX_TOKEN = 999;\n';
  dirtyBuf.editor.set_value(unsaved);
  dirtyBuf.editor._emit('change', {}, cx);
  assert.equal(dirtyBuf.dirty, true);

  view.openFind(cx);
  view.findInput.set_value('UNIQUE_UNSAVED_UX_TOKEN');
  view.findInput._emit('change', {}, cx);
  await rt.advanceTime(250);
  assert.equal(view.findMatches.length, 1, 'In-file Find must search live unsaved edits');
  view.closeFind(cx);

  // Opening 17th file must evict an unpinned clean buffer, NEVER pinned f2/f3 or dirty f16
  view.openBuffer({ id: 'o17', path: '/repo/f17.js', cwd: '/repo', on: null, space: 'sp-1', tab: 'tab-1' }, cx);
  await rt.advanceTime(100);
  assert.equal(view.buffers.length, 16);
  assert.ok(view.buffers.some(b => b.path === '/repo/f2.js' && b.pinned), 'Pinned buffer f2 must never be evicted');
  assert.ok(view.buffers.some(b => b.path === '/repo/f3.js' && b.pinned), 'Pinned buffer f3 must never be evicted');
  assert.ok(view.buffers.some(b => b.path === '/repo/f16.js' && b.dirty), 'Dirty buffer f16 must never be evicted');

  // Switch away to another tab for 120s (> 60s dehydration cutoff)
  rt.state.focused = { space: 'sp-1', tab: 'tab-other', pane: 'pane-other', terminal: 't-other', cwd: '/repo' };
  await rt.advanceTime(120_000);

  // Dirty buffer must NEVER be dehydrated and must retain full unsaved edits
  assert.equal(dirtyBuf.dirty, true);
  assert.ok(dirtyBuf.editor !== null, 'Dirty buffer EditorState must NEVER be dehydrated');
  assert.match(dirtyBuf.editor.value(), /UNIQUE_UNSAVED_UX_TOKEN/);

  // Clean buffer f17 WAS dehydrated; re-selecting it restores text & cursorLine transparently
  const f17 = view.buffers.find(b => b.path === '/repo/f17.js');
  f17.cursorLine = 37;
  assert.equal(f17.editor, null, 'Inactive clean buffer should dehydrate after 60s');

  rt.state.focused = { space: 'sp-1', tab: 'tab-1', pane: 'pane-ed', terminal: null, cwd: '/repo' };
  view.selectBuffer(f2.id, cx);
  await rt.advanceTime(100);
  view.selectBuffer(f17.id, cx);
  await rt.advanceTime(100);
  assert.ok(f17.editor !== null && typeof f17.text === 'string' && f17.text.includes('file_17_line_37'),
    'Selecting dehydrated buffer must transparently re-hydrate content');
  assert.equal(f17.cursorLine, 37, 'Re-hydrated buffer must restore prior cursorLine');

  await view.close(cx);
  rt.clearTimersAndWatches();
});

test('UX-07 [Shortcut Fidelity] Editor re-binds shortcuts after keys.json reload changes keys() signature', async () => {
  const mod = await importMod('code-search-files');
  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  rt.state.spaces = [{ id: 'sp-1', name: 'local', folder: '/repo', machine: null, active: true, tabs: [{ id: 'tab-1', active: true }] }];
  rt.state.panes = [{ pane: 'p1', mod: 'code-search-files', tab: 'tab-1', focused: true }];
  rt.state.keys = [{ section: 'Files', keys: 'cmd-f', action: 'code-search-files.find' }];
  rt.readFileHandler = async () => 'hello\n';
  rt.execHandler = async () => ({ code: 1, stdout: '', stderr: '' });

  const mountOnce = async () => {
    const v = new mod.default();
    const cx = rt.createContext('ux-07');
    rt.state.props = { pane: 'p1', showTree: false };
    v.init(rt.state.props, cx);
    await rt.flushMicrotasks(4);
    await v.close(cx);
  };

  await mountOnce();
  const afterFirst = rt.metrics.bindKeysCalls;
  assert.ok(afterFirst >= 1, 'Initial mount must bind editor shortcuts');

  // Same keys() signature -> dedup prevents redundant global bind_keys accumulation
  await mountOnce();
  assert.equal(rt.metrics.bindKeysCalls, afterFirst, 'Unchanged keys() should skip duplicate bind_keys');

  // Simulate Herdr reloading keys.json (which clears cx.bind_keys) -> must re-bind!
  rt.state.keys = [
    { section: 'Files', keys: 'cmd-f', action: 'code-search-files.find' },
    { section: 'Custom', keys: 'cmd-k', action: 'custom.action' },
  ];
  await mountOnce();
  assert.equal(rt.metrics.bindKeysCalls, afterFirst + 1, 'Editor MUST re-bind shortcuts after keys.json reload');

  rt.clearTimersAndWatches();
});

test('UX-08 [Virtualization Fidelity] Explorer v_virtual_list preserves drag_paths, folder expand clicks, and revealFileInTree scroll', async () => {
  const mod = await importMod('code-search-files');
  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  globalThis[Symbol.for('herdr.codeEditor.claimedPanes.v2')]?.clear?.();
  globalThis[Symbol.for('herdr.codeEditor.tabSessions.v1')]?.clear?.();
  globalThis[Symbol.for('herdr.codeEditor.spaceSessions.v1')]?.clear?.();

  rt.state.spaces = [{ id: 'sp-ux08', name: 'repo', folder: '/repo', machine: null, active: true, tabs: [{ id: 'tab-ux08', active: true }] }];
  rt.state.panes = [{ pane: 'p-ux08', mod: 'code-search-files', tab: 'tab-ux08', focused: true }];
  rt.state.focused = { space: 'sp-ux08', tab: 'tab-ux08', pane: 'p-ux08', cwd: '/repo' };

  const rootOut = ['d\0src\0', ...Array.from({ length: 220 }, (_, i) => `f\0file_${String(i).padStart(3, '0')}.js\0`)].join('');
  rt.execHandler = async (cmd, args) => {
    if (cmd === 'sh') {
      const target = args[3];
      if (target === '/repo') return { code: 0, stdout: rootOut, stderr: '' };
      if (target === '/repo/src') return { code: 0, stdout: 'd\0deep\0f\0index.js\0', stderr: '' };
      if (target === '/repo/src/deep') return { code: 0, stdout: 'f\0target.js\0', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'not a git repository' };
  };

  const view = new mod.default();
  const cx = rt.createContext('ux-08');
  rt.state.props = { pane: 'p1', showTree: true };
  view.init(rt.state.props, cx);
  await rt.advanceTime(200);

  rt.metrics.dragPathsCalls = 0;
  rt.renderView(view, cx, 'ux-08');
  assert.ok(rt.metrics.dragPathsCalls > 0, 'Virtualized Explorer rows MUST retain drag_paths() for terminal drag-and-drop');

  // Trigger on_item_click on 'src' folder row -> must expand and load children
  const listClickHandlers = rt.getHandlers('on_item_click', 'ux-08');
  assert.ok(listClickHandlers.length >= 1, 'Explorer virtual list must register on_item_click');
  listClickHandlers[0].fn('src', cx);
  await rt.advanceTime(200);
  assert.equal(view.treeFolders.has('src'), true, 'Clicking folder row must expand it');
  assert.ok(view.treeEntries.get('src')?.some(e => e.name === 'deep'), 'Expanding folder must load child entries');

  // revealFileInTree must expand ancestor folders and scroll virtual list to exact target row index
  view.revealFileInTree({ path: '/repo/src/deep/target.js', on: null }, cx);
  await rt.advanceTime(200);
  assert.equal(view.treeFolders.has('src/deep'), true, 'revealFileInTree must expand nested ancestor folders');
  const flat = view.getFlatTreeRows();
  const expectedIdx = flat.findIndex(r => r.abs === '/repo/src/deep/target.js');
  assert.ok(expectedIdx > 0, 'Revealed target file must exist in flat virtual rows');
  assert.equal(view.treeScroll.last_scroll_item(), expectedIdx, 'revealFileInTree must scroll virtual list to revealed file');

  await view.close(cx);
  rt.clearTimersAndWatches();
});

test('UX-09 [Data Safety] Sticky Notes lazy-loading preserves unloaded other-Space notes in index.json and loads them on toggle', async () => {
  const mod = await importMod('sticky-notes');
  const tmp = mkdtempSync(path.join(tmpdir(), 'herdr-ux09-'));
  try {
    const appHomeDir = path.join(tmp, 'app-home');
    const homeDir = path.join(tmp, 'user-home');
    const stateDir = path.join(appHomeDir, 'data', 'sticky-notes');
    const docsDir = path.join(homeDir, 'Documents', 'herdr_sticky_notes');
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(docsDir, { recursive: true });

    const indexEntries = [];
    for (let i = 0; i < 3; i++) {
      const p = path.join(docsDir, `spaceA-${i}.md`);
      writeFileSync(p, `Space A Note ${i}\nBody A ${i}\n`, 'utf8');
      indexEntries.push({ id: `a${i}`, path: p, created: 1000 + i, updated: 2000 + i, color: 0, space: 'sp-A', spaceName: 'Alpha' });
    }
    for (let i = 0; i < 4; i++) {
      const p = path.join(docsDir, `spaceB-${i}.md`);
      writeFileSync(p, `Space B Secret ${i}\nBody B ${i}\n`, 'utf8');
      indexEntries.push({ id: `b${i}`, path: p, created: 3000 + i, updated: 4000 + i, color: 1, space: 'sp-B', spaceName: 'Beta' });
    }
    writeFileSync(path.join(stateDir, 'index.json'), JSON.stringify(indexEntries), 'utf8');

    const rt = new HerdrBenchRuntime({ appHomeDir, homeDir });
    setActiveRuntime(rt);
    rt.state.spaces = [
      { id: 'sp-A', name: 'Alpha', active: true, tabs: [{ id: 'tA', active: true }] },
      { id: 'sp-B', name: 'Beta', active: false, tabs: [{ id: 'tB', active: true }] },
    ];
    rt.state.focused = { space: 'sp-A', tab: 'tA', pane: 'pA', terminal: 'termA' };
    rt.execHandler = async (cmd, args) => {
      if (cmd === 'mkdir' && args[1]) mkdirSync(args[1], { recursive: true });
      return { code: 0, stdout: '', stderr: '' };
    };

    const waitFor = async (pred, maxIters = 100) => {
      for (let i = 0; i < maxIters && !pred(); i++) {
        await new Promise(r => setTimeout(r, 5));
        await rt.flushMicrotasks(8);
      }
    };
    const view = new mod.default();
    const cx = rt.createContext('ux-09');
    rt.state.props = { overlay: 'ov-notes' };
    view.init(rt.state.props, cx);
    await waitFor(() => !view.loading);

    // Space B notes are lazily deferred (unloaded stubs), Space A notes are loaded
    assert.equal(view.notes.filter(n => n.space === 'sp-B' && n.unloaded).length, 4);
    assert.equal(view.notes.filter(n => n.space === 'sp-A' && !n.unloaded).length, 3);

    // Edit & save a Space A note -> index.json on disk MUST still contain all 4 Space B notes!
    const noteA0 = view.notes.find(n => n.id === 'a0');
    noteA0.text = 'Space A Note 0 Updated\nNew content\n';
    await view.save(noteA0);
    const savedIndex = JSON.parse(readFileSync(path.join(stateDir, 'index.json'), 'utf8'));
    const savedBIds = savedIndex.filter(n => n.space === 'sp-B').map(n => n.id).sort();
    assert.deepEqual(savedBIds, ['b0', 'b1', 'b2', 'b3'], 'Saving in Space A must NEVER drop unloaded Space B notes from index.json');

    // Toggle "show other spaces" -> Space B notes must load real titles & text
    view.showOtherSpaces = true;
    view.loadOtherSpaceNotes(cx);
    await waitFor(() => view.otherSpacesLoaded && !view.otherSpacesLoading);
    const loadedB = view.notes.filter(n => n.space === 'sp-B');
    assert.equal(loadedB.every(n => !n.unloaded && n.text.includes('Space B Secret')), true,
      'Toggling showOtherSpaces must load real content for deferred Space B notes');

    await view.close();
    rt.clearTimersAndWatches();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('UX-10 [Cache Correctness] Git Changes isolates staged vs unstaged diffs for MM files and invalidates on branch switch & refresh', async () => {
  const mod = await importMod('git-changes');
  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  rt.state.spaces = [{ id: 'ssh-1/sp', name: 'repo', folder: '/srv/repo', machine: 'ssh-1', active: true, tabs: [{ id: 'ssh-1/t', active: true }] }];
  rt.state.panes = [{ pane: 'ssh-1/p', mod: 'git-changes', tab: 'ssh-1/t', focused: true }];
  rt.state.focused = { space: 'ssh-1/sp', tab: 'ssh-1/t', pane: 'ssh-1/p', cwd: '/srv/repo' };

  let unstagedToken = 'UNSTAGED_V1';
  rt.execHandler = async (cmd, args) => {
    if (cmd !== 'git') return { code: 0, stdout: '', stderr: '' };
    if (args.includes('rev-parse')) return { code: 0, stdout: '/srv/repo\n', stderr: '' };
    if (args.includes('branch')) return { code: 0, stdout: 'feat/mm\n', stderr: '' };
    if (args.includes('status')) return { code: 0, stdout: 'MM src/dual.js\x00', stderr: '' };
    if (args.includes('symbolic-ref')) return { code: 0, stdout: 'origin/main\n', stderr: '' };
    if (args.includes('for-each-ref')) return { code: 0, stdout: 'origin/main\t1111111\n', stderr: '' };
    if (args.includes('merge-base')) return { code: 0, stdout: '1111111\n', stderr: '' };
    if (args.includes('rev-list')) return { code: 0, stdout: '2\n', stderr: '' };
    if (args.includes('--name-status')) return { code: 0, stdout: 'M\x00src/dual.js\x00', stderr: '' };
    if (args.includes('--numstat')) return { code: 0, stdout: '1\t1\tsrc/dual.js\x00', stderr: '' };
    if (args.includes('diff')) {
      if (args.includes('--cached')) {
        return { code: 0, stdout: 'diff --git a/src/dual.js b/src/dual.js\n@@ -1,1 +1,1 @@\n-old\n+STAGED_DIFF_LINE\n', stderr: '' };
      }
      if (args.includes('1111111')) {
        return { code: 0, stdout: 'diff --git a/src/dual.js b/src/dual.js\n@@ -1,1 +1,1 @@\n-old\n+BRANCH_DIFF_LINE\n', stderr: '' };
      }
      return { code: 0, stdout: `diff --git a/src/dual.js b/src/dual.js\n@@ -1,1 +1,1 @@\n-old\n+${unstagedToken}\n`, stderr: '' };
    }
    if (args.includes('log')) return { code: 0, stdout: 'abc1234\x1fDev\x1f1h ago\x1ffix\n', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };

  const view = new mod.default();
  const cx = rt.createContext('ux-10');
  rt.state.props = { target: { root: '/srv/repo', on: 'ssh-1', space: 'ssh-1/sp', tab: 'ssh-1/t' } };
  view.init(rt.state.props, cx);
  await rt.advanceTime(200);

  const stagedFile = view.grouped.files.find(f => f.section === 'staged' && f.path === 'src/dual.js');
  const unstagedFile = view.grouped.files.find(f => f.section === 'unstaged' && f.path === 'src/dual.js');
  assert.ok(stagedFile && unstagedFile, 'MM file must appear in both staged and unstaged sections');

  view.selectFile(stagedFile, cx);
  await rt.advanceTime(100);
  assert.ok(view.diff.rows.some(r => String(r.text ?? '').includes('STAGED_DIFF_LINE')), 'Staged entry must show staged diff');

  view.selectFile(unstagedFile, cx);
  await rt.advanceTime(100);
  assert.ok(view.diff.rows.some(r => String(r.text ?? '').includes('UNSTAGED_V1')),
    'Unstaged entry of same MM path must NOT collide with cached staged diff');

  // Switch to branch scope -> must show branch merge-base diff
  view.setScope('branch', cx);
  await rt.flushMicrotasks(40);
  assert.ok(view.diff.rows.some(r => String(r.text ?? '').includes('BRANCH_DIFF_LINE')),
    'Branch scope must NOT collide with working diff cache');

  // Refresh invalidates cache and picks up fresh disk diff
  view.setScope('working', cx);
  await rt.flushMicrotasks(20);
  unstagedToken = 'UNSTAGED_V2_FRESH';
  view.refresh(cx);
  await rt.flushMicrotasks(30);
  const freshUnstaged = view.grouped.files.find(f => f.section === 'unstaged' && f.path === 'src/dual.js');
  view.selectFile(freshUnstaged, cx);
  await rt.flushMicrotasks(20);
  assert.ok(view.diff.rows.some(r => String(r.text ?? '').includes('UNSTAGED_V2_FRESH')),
    'refresh() must invalidate diff cache and show fresh diff');

  view.close();
  rt.clearTimersAndWatches();
});

test('UX-11 [Safety Net] Background completion persists in Done Inbox indefinitely, and Cmd+W protects sibling Agents without nagging exited shells', async () => {
  // Part A: Done Inbox persists background completion without auto-expiry
  {
    const inboxMod = await importMod('done-inbox');
    const rt = new HerdrBenchRuntime();
    setActiveRuntime(rt);
    rt.state.window = { ...rt.state.window, visible: false, active: false };
    rt.state.spaces = [{ id: 'ssh-1/sp', name: 'remote-dev', machine: 'ssh-1', active: true, tabs: [{ id: 'ssh-1/t1', active: true }] }];
    rt.state.agents = [{
      address: 'ssh-1/ag1', pane: 'ssh-1/p1', space: 'ssh-1/sp', space_name: 'remote-dev', tab: 'ssh-1/t1',
      tab_name: 'build', status: 'done', seq: 7, since: rt.nowMs,
      program: { key: 'codex', name: 'Codex', agent: true }, title: 'Finish migration',
    }];
    rt.state.terminals = [{ address: 'ssh-1/ag1', state: 'live', labels: {} }];

    const inbox = new inboxMod.default();
    const cx = rt.createContext('ux-11-inbox');
    inbox.init({}, cx);
    rt.renderView(inbox, cx, 'ux-11-inbox');

    // Advance 10 full minutes — done-inbox items MUST NOT auto-expire by timeout
    await rt.advanceTime(600_000);
    rt.renderView(inbox, cx, 'ux-11-inbox');
    const stored = rt.sharedStore.get('done-inbox.items') ?? [];
    assert.equal(stored.length, 1, 'Background completion must persist in done-inbox without timing out');
    assert.equal(stored[0].address, 'ssh-1/ag1');

    inbox.close();
    rt.clearTimersAndWatches();
  }

  // Part B: ScratchClose protects sibling Agent panes & avoids false positive on exited agent shells
  {
    const closeMod = await importMod('scratch-close');
    const rt = new HerdrBenchRuntime();
    setActiveRuntime(rt);
    globalThis[Symbol.for('herdr.scratchTerminal.v2')]?.registry?.clear?.();
    if (globalThis[Symbol.for('herdr.scratchTerminal.v2')]) {
      globalThis[Symbol.for('herdr.scratchTerminal.v2')].lastClosedAt = 0;
    }

    // Case 1: Shell pane focused, sibling pane runs a live Agent -> MUST confirm, NEVER tab.close directly
    rt.state.spaces = [{ id: 'sp-1', name: 'work', active: true, tabs: [{ id: 'tab-mixed', name: 'work', active: true }] }];
    rt.state.focused = { space: 'sp-1', tab: 'tab-mixed', pane: 'pane-shell', terminal: 't-shell' };
    rt.state.panes = [
      { pane: 'pane-shell', terminal: 't-shell', tab: 'tab-mixed', program: { key: 'shell', shell: true, agent: false }, focused: true },
      { pane: 'pane-agent', terminal: 't-agent', tab: 'tab-mixed', app: 'codex', status: 'working', program: { key: 'codex', shell: false, agent: true }, focused: false },
    ];
    rt.state.agents = [{ address: 't-agent', pane: 'pane-agent', tab: 'tab-mixed', status: 'working', program: { key: 'codex', shell: false, agent: true } }];

    const v1 = new closeMod.default();
    const cx1 = rt.createContext('ux-11-close-1');
    rt.state.props = { overlay: 'ov-c1' };
    v1.init(rt.state.props, cx1);
    assert.equal(rt.metrics.runByCmd['tab.close'] ?? 0, 0, 'Cmd+W MUST NOT close tab with a live sibling Agent');
    assert.equal(rt.metrics.overlayOpens, 1, 'Cmd+W MUST open confirmation dialog when sibling Agent is running');
    v1.close();

    // Case 2: Agent exited back to shell (program.shell=true with stale pane.app) -> MUST close directly without nagging
    rt.resetMetrics();
    rt.state.panes = [
      { pane: 'pane-exited', terminal: 't-shell', tab: 'tab-mixed', app: 'codex', status: null, program: { key: 'shell', shell: true, agent: false }, focused: true },
    ];
    rt.state.agents = [];
    rt.state.focused = { space: 'sp-1', tab: 'tab-mixed', pane: 'pane-exited', terminal: 't-shell' };

    const v2 = new closeMod.default();
    const cx2 = rt.createContext('ux-11-close-2');
    rt.state.props = { overlay: 'ov-c2' };
    v2.init(rt.state.props, cx2);
    assert.equal(rt.metrics.runByCmd['tab.close'], 1, 'Exited shell with stale pane.app must close immediately without nagging');
    assert.equal(rt.metrics.overlayOpens, 0, 'Exited shell must NOT trigger false-positive confirmation dialog');
    v2.close();
    rt.clearTimersAndWatches();
  }
});
