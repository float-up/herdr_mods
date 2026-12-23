import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AGENTS_LFU_SHARED_KEY,
  AGENTS_LFU_STATS_STORAGE_KEY,
  DEFAULT_LFU_TOP_N,
  LFU_RETENTION_MS,
  MAX_LFU_ENTRIES,
  MAX_LFU_TOP_N,
  MIN_LFU_TOP_N,
  clampLfuTopN,
  createLfuTracker,
  getAgentLfuEntry,
  loadLfuStats,
  loadStoredLfuConfig,
  normalizeLfuConfig,
  parseTopNInput,
  persistStoredLfuConfig,
  readLfuConfig,
  saveLfuConfig,
  selectLfuTopN,
  touchLfuAgent,
  updateLfuTracker,
} from '../mods/session-agents/lfu.js';
import { HerdrBenchRuntime, installModuleHooks, setActiveRuntime } from '../scripts/bench/herdr_harness.mjs';

installModuleHooks();

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function makeMemoryStorage() {
  const bag = new Map();
  return {
    bag,
    getItem: (k) => (bag.has(k) ? bag.get(k) : null),
    setItem: (k, v) => { bag.set(k, String(v)); },
    removeItem: (k) => { bag.delete(k); },
  };
}

let stagedRoot = null;
let manifest = null;

function ensureStaged() {
  if (manifest) return manifest;
  stagedRoot = mkdtempSync(path.join(tmpdir(), 'herdr-agent-lfu-'));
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
  return import(`${pathToFileURL(entry).href}?lfu=${Date.now()}-${Math.random().toString(16).slice(2)}`);
}

test.after(() => {
  if (stagedRoot) rmSync(stagedRoot, { recursive: true, force: true });
});

test('LFU config normalization, clamping, input parsing, legacy migration, and persistence', () => {
  assert.equal(clampLfuTopN(0), MIN_LFU_TOP_N);
  assert.equal(clampLfuTopN(-5), MIN_LFU_TOP_N);
  assert.equal(clampLfuTopN(999), MAX_LFU_TOP_N);
  assert.equal(clampLfuTopN('12'), 12);
  assert.equal(clampLfuTopN('abc', 7), 7);

  assert.equal(parseTopNInput('8'), 8);
  assert.equal(parseTopNInput(' 0 '), MIN_LFU_TOP_N);
  assert.equal(parseTopNInput('99'), MAX_LFU_TOP_N);
  assert.equal(parseTopNInput(''), null);
  assert.equal(parseTopNInput('12px'), null);

  assert.deepEqual(normalizeLfuConfig(null), { enabled: false, topN: DEFAULT_LFU_TOP_N, resetSeq: 0 });
  assert.deepEqual(normalizeLfuConfig({ enabled: true, topN: 12, resetSeq: 3 }), { enabled: true, topN: 12, resetSeq: 3 });
  assert.deepEqual(normalizeLfuConfig({ enabled: 'yes', topN: 0 }), { enabled: false, topN: MIN_LFU_TOP_N, resetSeq: 0 });

  const storage = makeMemoryStorage();
  const sharedMap = new Map();
  const readShared = (k) => sharedMap.get(k);
  const writeShared = (k, v) => sharedMap.set(k, v);

  // Legacy LRU config migrates cleanly if new key is absent
  storage.setItem('agents.lru.config', JSON.stringify({ enabled: true, topN: 7 }));
  assert.deepEqual(loadStoredLfuConfig(storage), { enabled: true, topN: 7, resetSeq: 0 });

  const saved = saveLfuConfig({ enabled: true, topN: 8 }, readShared, writeShared, storage);
  assert.deepEqual(saved, { enabled: true, topN: 8, resetSeq: 0 });
  assert.deepEqual(sharedMap.get(AGENTS_LFU_SHARED_KEY), { enabled: true, topN: 8, resetSeq: 0 });

  sharedMap.clear();
  persistStoredLfuConfig({ enabled: true, topN: 10, resetSeq: 2 }, storage);
  assert.deepEqual(readLfuConfig(readShared, writeShared, storage, true), { enabled: true, topN: 10, resetSeq: 2 });
  assert.deepEqual(sharedMap.get(AGENTS_LFU_SHARED_KEY), { enabled: true, topN: 10, resetSeq: 2 });

  sharedMap.clear();
  assert.deepEqual(readLfuConfig(readShared, writeShared, storage, false), { enabled: true, topN: 10, resetSeq: 2 });
  assert.equal(sharedMap.has(AGENTS_LFU_SHARED_KEY), false);
});

test('LFU tracker counts focus switches, real turns, avoids click+focus double-counting, ignores SSH reconnect inflation, and supports resetSeq', () => {
  const storage = makeMemoryStorage();
  const tracker = createLfuTracker(storage, true);
  const t0 = 1_700_000_000_000;
  const day = 86400_000;

  const initialAgents = [
    { address: 'a1', status: 'idle', since: t0 - 20 * day, seq: 1, focused: false },
    { address: 'a2', status: 'idle', since: t0 - 2 * day, seq: 2, focused: false },
    { address: 'a3', status: 'working', since: t0 - 60_000, seq: 3, focused: true },
  ];
  updateLfuTracker(tracker, initialAgents, { now: t0 });
  // Cold start: only focused a3 starts with count=1; unfocused idle agents stay at count=0 with seeded lastUsed
  assert.deepEqual(getAgentLfuEntry(tracker, initialAgents[0]), { count: 0, lastUsed: t0 - 20 * day });
  assert.deepEqual(getAgentLfuEntry(tracker, initialAgents[1]), { count: 0, lastUsed: t0 - 2 * day });
  assert.deepEqual(getAgentLfuEntry(tracker, initialAgents[2]), { count: 1, lastUsed: t0 });

  // Clicking a1 then receiving focus render must count ONCE (not twice!)
  const t1 = t0 + 10_000;
  touchLfuAgent(tracker, 'a1', t1);
  const focusA1 = initialAgents.map((a) => ({ ...a, focused: a.address === 'a1' }));
  updateLfuTracker(tracker, focusA1, { now: t1 + 50 });
  assert.equal(getAgentLfuEntry(tracker, focusA1[0]).count, 1);

  // Repeated accidental click on already-focused a1 does not inflate count
  touchLfuAgent(tracker, 'a1', t1 + 100);
  assert.equal(getAgentLfuEntry(tracker, focusA1[0]).count, 1);

  // Staying inside a1 and running two agent turns (idle -> working -> done -> working) increments frequency per turn
  const t2 = t1 + 5_000;
  updateLfuTracker(tracker, focusA1.map((a) => (a.address === 'a1' ? { ...a, status: 'working', since: t2 } : a)), { now: t2 });
  assert.equal(getAgentLfuEntry(tracker, focusA1[0]).count, 2);
  const t3 = t2 + 5_000;
  // working -> done is same turn (no double count)
  updateLfuTracker(tracker, focusA1.map((a) => (a.address === 'a1' ? { ...a, status: 'done', since: t2 } : a)), { now: t3 });
  assert.equal(getAgentLfuEntry(tracker, focusA1[0]).count, 2);
  const t4 = t3 + 5_000;
  // next turn working increments again
  updateLfuTracker(tracker, focusA1.map((a) => (a.address === 'a1' ? { ...a, status: 'working', since: t4 } : a)), { now: t4 });
  assert.equal(getAgentLfuEntry(tracker, focusA1[0]).count, 3);

  // SSH reconnect with old idle agent must NOT inflate count
  const t5 = t4 + 5_000;
  const withRemote = [
    ...focusA1.map((a) => (a.address === 'a1' ? { ...a, status: 'working', since: t4 } : a)),
    { address: 'ssh-box/old', status: 'idle', since: t0 - 15 * day, seq: 99, focused: false },
  ];
  updateLfuTracker(tracker, withRemote, { now: t5 });
  assert.deepEqual(getAgentLfuEntry(tracker, withRemote[3]), { count: 0, lastUsed: t0 - 15 * day });

  // Helper becoming blocked bumps parent count
  const t6 = t5 + 5_000;
  updateLfuTracker(tracker, withRemote, { now: t6, helpersMap: new Map([['a2', [{ address: 'sub-1', status: 'idle' }]]]) });
  const t7 = t6 + 5_000;
  updateLfuTracker(tracker, withRemote, { now: t7, helpersMap: new Map([['a2', [{ address: 'sub-1', status: 'blocked' }]]]) });
  assert.equal(getAgentLfuEntry(tracker, withRemote[1]).count, 1);

  // resetSeq clears persisted and in-memory counts (focused agent re-registers as 1)
  const t8 = t7 + 5_000;
  updateLfuTracker(tracker, withRemote, { now: t8, config: { enabled: true, topN: 5, resetSeq: 1 } });
  assert.equal(getAgentLfuEntry(tracker, withRemote[1]).count, 0);
  assert.equal(getAgentLfuEntry(tracker, withRemote[2]).count, 0);
  assert.equal(getAgentLfuEntry(tracker, withRemote[0]).count, 1); // currently focused

  // Non-persisting tracker does not write storage
  const roStorage = makeMemoryStorage();
  const roTracker = createLfuTracker(roStorage, false);
  updateLfuTracker(roTracker, initialAgents, { now: t0 });
  assert.equal(roStorage.bag.has(AGENTS_LFU_STATS_STORAGE_KEY), false);
});

test('LFU tracker prunes stale entries older than 30d and bounds total stored entries to 300', () => {
  const storage = makeMemoryStorage();
  const now = 1_700_000_000_000;
  const seeded = {};
  for (let i = 0; i < MAX_LFU_ENTRIES + 40; i++) {
    seeded[`ag-${i}`] = { c: i + 1, at: now - i * 1000 };
  }
  seeded['ancient-dead'] = { c: 500, at: now - LFU_RETENTION_MS - 10_000 };
  storage.setItem(AGENTS_LFU_STATS_STORAGE_KEY, JSON.stringify(seeded));

  const tracker = createLfuTracker(storage, true);
  updateLfuTracker(tracker, [{ address: 'fresh', status: 'working', since: now, focused: true }], { now });
  const stored = loadLfuStats(storage);
  assert.equal(Object.keys(stored).length <= MAX_LFU_ENTRIES, true);
  assert.equal('ancient-dead' in stored, false);
});

test('selectLfuTopN ranks by frequency first, LRU recency second, and counts hidden blocked/working agents', () => {
  const items = [
    { address: 'a1', status: 'idle', since: 100, seq: 1 },
    { address: 'a2', status: 'blocked', since: 500, seq: 2 },
    { address: 'a3', status: 'working', since: 300, seq: 3 },
    { address: 'a4', status: 'idle', since: 200, seq: 4 },
    { address: 'a5', status: 'done', since: 400, seq: 5 },
  ];
  const stats = {
    a1: { c: 10, at: 100 }, // highest freq -> #1 despite oldest timestamp
    a2: { c: 1, at: 500 },  // low freq -> hidden despite newest timestamp
    a3: { c: 3, at: 300 },  // tied freq 3, older than a5 -> #3 (hidden)
    a4: { c: 0, at: 200 },
    a5: { c: 3, at: 400 },  // tied freq 3, newer than a3 -> #2
  };
  const result = selectLfuTopN(items, {
    topN: 2,
    getCount: (a) => stats[a.address].c,
    getLastUsed: (a) => stats[a.address].at,
  });
  assert.deepEqual(result.visible.map((a) => a.address), ['a1', 'a5']);
  assert.deepEqual(result.hidden.map((a) => a.address), ['a3', 'a2', 'a4']);
  assert.equal(result.hiddenBlocked, 1);
  assert.equal(result.hiddenWorking, 1);
});

test('session-agents staged mod supports LFU Top-N toggle, frequency ranking, configurable N, reset, and clean sortMenu lifecycle', async () => {
  const mod = await importMod('session-agents');
  if (!mod) return;

  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  const now = rt.nowMs;
  const day = 86400_000;

  rt.state.layout = { id: 'root', type: 'row', children: [{ id: 'sidebar', size: { px: 268 } }] };
  rt.state.spaces = [
    { id: 'sp-1', name: 'Alpha', machine: null, active: true, tabs: [{ id: 't1', name: 'tab1', active: true }] },
    { id: 'sp-2', name: 'Beta', machine: 'ssh-1', active: false, tabs: [{ id: 't2', name: 'tab2', active: true }] },
  ];
  rt.state.agents = [
    { address: 'a1', pane: 'p1', space: 'sp-1', space_name: 'Alpha', tab: 't1', tab_name: 'tab1', status: 'idle', since: now - 10 * day, seq: 1, pinned: false, focused: false, program: { key: 'codex', name: 'Codex', agent: true }, title: 'FrequentOld' },
    { address: 'a2', pane: 'p2', space: 'sp-1', space_name: 'Alpha', tab: 't1', tab_name: 'tab1', status: 'idle', since: now - 5 * day, seq: 2, pinned: false, focused: false, program: { key: 'codex', name: 'Codex', agent: true }, title: 'RareOld' },
    { address: 'a3', pane: 'p3', space: 'sp-2', space_name: 'Beta', tab: 't2', tab_name: 'tab2', status: 'working', since: now - 60_000, seq: 3, pinned: false, focused: false, program: { key: 'codex', name: 'Codex', agent: true }, title: 'MidFreq' },
    { address: 'a4', pane: 'p4', space: 'sp-2', space_name: 'Beta', tab: 't2', tab_name: 'tab2', status: 'idle', since: now - 10_000, seq: 4, pinned: false, focused: true, program: { key: 'codex', name: 'Codex', agent: true }, title: 'JustOpened' },
  ];
  rt.state.terminals = rt.state.agents.map((a) => ({ address: a.address, state: 'live', labels: {}, title: a.title }));
  rt.state.panes = rt.state.agents.map((a) => ({ pane: a.pane, terminal: a.address, tab: a.tab, title: a.title, program: a.program, focused: a.focused }));
  rt.state.focused = { space: 'sp-2', tab: 't2', pane: 'p4', terminal: 'a4', agent: 'a4' };
  rt.sharedStore.set('agents.sort', 'grouped');

  const view = new mod.default();
  const cx = rt.createContext('session-agents-lfu');
  rt.state.props = {};
  view.init({}, cx);
  // Pre-seed usage history so a1 (5×) > a3 (3×) > a4 (1× after focus) > a2 (0×)
  view.lfu.stats = {
    a1: { c: 5, at: now - 3600_000 },
    a3: { c: 3, at: now - 60_000 },
  };
  rt.renderView(view, cx, 'session-agents-lfu');

  // Default: LFU OFF -> all 4 agents shown
  assert.equal(rt.state.agentOrder.length, 4);
  assert.equal(rt.getHandlers('on_click', 'session-agents-lfu').some((h) => h.id === 'ag-lfu-toggle'), true);
  assert.equal(rt.getHandlers('on_click', 'session-agents-lfu').some((h) => h.id === 'ag-lfu-more'), false);

  // Configure topN = 2 and enable LFU via toggle click
  rt.sharedStore.set(AGENTS_LFU_SHARED_KEY, { enabled: false, topN: 2, resetSeq: 0 });
  rt.getHandlers('on_click', 'session-agents-lfu').find((h) => h.id === 'ag-lfu-toggle').fn({}, cx);
  assert.deepEqual(rt.sharedStore.get(AGENTS_LFU_SHARED_KEY), { enabled: true, topN: 2, resetSeq: 0 });

  rt.renderView(view, cx, 'session-agents-lfu');
  // Pure LFU Top-2: a1 (5×) and a3 (3×) beat newly focused a4 (1×)!
  assert.deepEqual(rt.state.agentOrder, ['a1', 'a3']);
  assert.equal(rt.getHandlers('on_click', 'session-agents-lfu').some((h) => h.id === 'ag-lfu-more'), true);

  // Adjust N to 3 -> a4 (1×) enters Top-3
  rt.sharedStore.set(AGENTS_LFU_SHARED_KEY, { enabled: true, topN: 3, resetSeq: 0 });
  rt.renderView(view, cx, 'session-agents-lfu');
  assert.deepEqual(rt.state.agentOrder, ['a1', 'a3', 'a4']);

  // Click "展开全部" footer -> turns LFU off and restores all 4
  rt.getHandlers('on_click', 'session-agents-lfu').find((h) => h.id === 'ag-lfu-more').fn({}, cx);
  assert.equal(rt.sharedStore.get(AGENTS_LFU_SHARED_KEY).enabled, false);
  rt.renderView(view, cx, 'session-agents-lfu');
  assert.equal(rt.state.agentOrder.length, 4);

  // Rightmost sort button: left-click toggles grouped <-> priority without opening menu; right-click opens menu
  const overlayOpensBeforeSort = rt.metrics.overlayOpens;
  const agSortLeft = rt.getHandlers('on_click', 'session-agents-lfu').find((h) => h.id === 'ag-sort');
  assert.ok(agSortLeft, 'ag-sort button must handle left-click toggle');
  agSortLeft.fn({}, cx);
  assert.equal(rt.sharedStore.get('agents.sort'), 'priority');
  assert.equal(rt.metrics.overlayOpens, overlayOpensBeforeSort, 'left-click on ag-sort must not open overlay menu');

  rt.renderView(view, cx, 'session-agents-lfu');
  rt.getHandlers('on_click', 'session-agents-lfu').find((h) => h.id === 'ag-sort').fn({}, cx);
  assert.equal(rt.sharedStore.get('agents.sort'), 'grouped');
  assert.equal(rt.metrics.overlayOpens, overlayOpensBeforeSort);

  // When LFU is active, left-clicking ag-sort toggles sort mode and exits LFU
  rt.sharedStore.set(AGENTS_LFU_SHARED_KEY, { enabled: true, topN: 2, resetSeq: 0 });
  rt.renderView(view, cx, 'session-agents-lfu');
  rt.getHandlers('on_click', 'session-agents-lfu').find((h) => h.id === 'ag-sort').fn({}, cx);
  assert.equal(rt.sharedStore.get('agents.sort'), 'priority');
  assert.equal(rt.sharedStore.get(AGENTS_LFU_SHARED_KEY).enabled, false);
  assert.equal(rt.metrics.overlayOpens, overlayOpensBeforeSort);

  // Right-click on ag-sort opens the sort menu popup
  rt.renderView(view, cx, 'session-agents-lfu');
  const agSortRight = rt.getHandlers('on_mouse_down', 'session-agents-lfu').filter((h) => h.id === 'ag-sort').at(-1);
  assert.ok(agSortRight, 'ag-sort button must handle right-click menu');
  agSortRight.fn({}, cx);
  assert.equal(rt.metrics.overlayOpens, overlayOpensBeforeSort + 1);

  view.close();

  // Verify sortMenu popup lifecycle, toggle, presets, stepper, reset button, and handle cleanup
  const leakedBefore = rt.leakedHandles().total;
  const menuView = new mod.default();
  const menuCx = rt.createContext('session-agents-menu');
  rt.state.props = { sortMenu: true, overlay: 'ov-sort' };
  menuView.init(rt.state.props, menuCx);
  rt.renderView(menuView, menuCx, 'session-agents-menu');

  const menuToggle = rt.getHandlers('on_click', 'session-agents-menu').find((h) => h.id === 'ag-lfu-menu-toggle');
  assert.ok(menuToggle, 'Sort menu must render LFU toggle switch');
  menuToggle.fn({}, menuCx);
  assert.equal(rt.sharedStore.get(AGENTS_LFU_SHARED_KEY).enabled, true);

  const preset8 = rt.getHandlers('on_click', 'session-agents-menu').find((h) => h.id === 'ag-lfu-preset-8');
  assert.ok(preset8, 'Sort menu must render preset chips');
  preset8.fn({}, menuCx);
  assert.equal(rt.sharedStore.get(AGENTS_LFU_SHARED_KEY).topN, 8);

  const incBtn = rt.getHandlers('on_click', 'session-agents-menu').find((h) => h.id === 'ag-lfu-inc');
  assert.ok(incBtn, 'Sort menu must render increment button');
  incBtn.fn({}, menuCx);
  assert.equal(rt.sharedStore.get(AGENTS_LFU_SHARED_KEY).topN, 9);

  const resetBtn = rt.getHandlers('on_click', 'session-agents-menu').find((h) => h.id === 'ag-lfu-reset');
  assert.ok(resetBtn, 'Sort menu must render reset counts button');
  resetBtn.fn({}, menuCx);
  assert.equal(rt.sharedStore.get(AGENTS_LFU_SHARED_KEY).resetSeq, 1);

  menuView.close();
  assert.equal(rt.leakedHandles().total, leakedBefore, 'sortMenu close() must release InputState and FocusHandle');
  rt.clearTimersAndWatches();
});

test('sheet-side-aliases staged mod supports LFU Top-N toggle, frequency ordering, and sortMenu cleanup', async () => {
  const mod = await importMod('sheet-side-aliases');
  if (!mod) return;

  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  const now = rt.nowMs;
  const day = 86400_000;

  rt.state.layout = { id: 'root', type: 'row', children: [{ id: 'sidebar', size: { px: 268 } }] };
  rt.state.spaces = [
    { id: 'sp-1', name: 'Alpha', machine: null, active: true, tabs: [{ id: 't1', name: 'tab1', active: true }] },
  ];
  rt.state.agents = [
    { address: 's1', pane: 'p1', space: 'sp-1', space_name: 'Alpha', tab: 't1', tab_name: 'tab1', status: 'idle', since: now - 10 * day, seq: 1, pinned: false, focused: false, program: { key: 'codex', name: 'Codex', agent: true }, title: 'MostFrequent' },
    { address: 's2', pane: 'p2', space: 'sp-1', space_name: 'Alpha', tab: 't1', tab_name: 'tab1', status: 'working', since: now - 5000, seq: 2, pinned: false, focused: true, program: { key: 'codex', name: 'Codex', agent: true }, title: 'Fresh' },
    { address: 's3', pane: 'p3', space: 'sp-1', space_name: 'Alpha', tab: 't1', tab_name: 'tab1', status: 'idle', since: now - 60_000, seq: 3, pinned: false, focused: false, program: { key: 'codex', name: 'Codex', agent: true }, title: 'ZeroFreq' },
  ];
  rt.state.terminals = rt.state.agents.map((a) => ({ address: a.address, state: 'live', labels: {}, title: a.title }));
  rt.state.panes = rt.state.agents.map((a) => ({ pane: a.pane, terminal: a.address, tab: a.tab, title: a.title, program: a.program, focused: a.focused }));
  rt.state.focused = { space: 'sp-1', tab: 't1', pane: 'p2', terminal: 's2', agent: 's2' };
  rt.sharedStore.set(AGENTS_LFU_SHARED_KEY, { enabled: true, topN: 2, resetSeq: 0 });

  const view = new mod.default();
  const cx = rt.createContext('sheet-side-lfu');
  rt.state.props = { part: 'agents' };
  view.init(rt.state.props, cx);
  view.agents.lfu.stats = { s1: { c: 4, at: now - 3600_000 } };
  rt.renderView(view, cx, 'sheet-side-lfu');

  // s1 (4×) > s2 (1× focused) > s3 (0×)
  assert.deepEqual(rt.state.agentOrder, ['s1', 's2']);
  assert.equal(rt.getHandlers('on_click', 'sheet-side-lfu').some((h) => h.id === 'sheet-agent-lfu'), true);
  assert.equal(rt.getHandlers('on_click', 'sheet-side-lfu').some((h) => h.id === 'sheet-lfu-more'), true);

  // Rightmost sort button: left-click toggles priority <-> grouped (and exits LFU); right-click opens menu
  rt.sharedStore.set('agents.sort', 'grouped');
  rt.renderView(view, cx, 'sheet-side-lfu');
  const overlayOpensBefore = rt.metrics.overlayOpens;
  rt.getHandlers('on_click', 'sheet-side-lfu').find((h) => h.id === 'sheet-agent-sort').fn({}, cx);
  assert.equal(rt.sharedStore.get('agents.sort'), 'priority');
  assert.equal(rt.sharedStore.get(AGENTS_LFU_SHARED_KEY).enabled, false);
  assert.equal(rt.metrics.overlayOpens, overlayOpensBefore);

  rt.renderView(view, cx, 'sheet-side-lfu');
  rt.getHandlers('on_click', 'sheet-side-lfu').find((h) => h.id === 'sheet-agent-sort').fn({}, cx);
  assert.equal(rt.sharedStore.get('agents.sort'), 'grouped');
  assert.equal(rt.metrics.overlayOpens, overlayOpensBefore);

  rt.renderView(view, cx, 'sheet-side-lfu');
  rt.getHandlers('on_mouse_down', 'sheet-side-lfu').filter((h) => h.id === 'sheet-agent-sort').at(-1).fn({}, cx);
  assert.equal(rt.metrics.overlayOpens, overlayOpensBefore + 1);

  view.close();

  const leakedBefore = rt.leakedHandles().total;
  const menuView = new mod.default();
  const menuCx = rt.createContext('sheet-side-menu');
  rt.state.props = { sortMenu: true, overlay: 'ov-sheet-sort' };
  menuView.init(rt.state.props, menuCx);
  rt.renderView(menuView, menuCx, 'sheet-side-menu');
  assert.equal(rt.getHandlers('on_click', 'sheet-side-menu').some((h) => h.id === 'ag-lfu-menu-toggle'), true);
  menuView.close();
  assert.equal(rt.leakedHandles().total, leakedBefore, 'sheet-side sortMenu close() must release handles');
  rt.clearTimersAndWatches();
});
