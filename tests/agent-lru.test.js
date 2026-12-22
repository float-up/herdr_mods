import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AGENTS_LRU_CONFIG_STORAGE_KEY,
  AGENTS_LRU_RECENCY_STORAGE_KEY,
  AGENTS_LRU_SHARED_KEY,
  DEFAULT_LRU_TOP_N,
  LRU_RETENTION_MS,
  MAX_LRU_RECENCY_ENTRIES,
  MAX_LRU_TOP_N,
  MIN_LRU_TOP_N,
  clampLruTopN,
  createLruTracker,
  getAgentLruTime,
  loadLruRecency,
  loadStoredLruConfig,
  normalizeLruConfig,
  parseTopNInput,
  persistStoredLruConfig,
  readLruConfig,
  saveLruConfig,
  selectLruTopN,
  touchLruAgent,
  updateLruTracker,
} from '../mods/session-agents/lru.js';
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
  stagedRoot = mkdtempSync(path.join(tmpdir(), 'herdr-agent-lru-'));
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
  return import(`${pathToFileURL(entry).href}?lru=${Date.now()}-${Math.random().toString(16).slice(2)}`);
}

test.after(() => {
  if (stagedRoot) rmSync(stagedRoot, { recursive: true, force: true });
});

test('LRU config normalization, clamping, input parsing, and persistence', () => {
  assert.equal(clampLruTopN(0), MIN_LRU_TOP_N);
  assert.equal(clampLruTopN(-5), MIN_LRU_TOP_N);
  assert.equal(clampLruTopN(999), MAX_LRU_TOP_N);
  assert.equal(clampLruTopN('12'), 12);
  assert.equal(clampLruTopN('abc', 7), 7);

  assert.equal(parseTopNInput('8'), 8);
  assert.equal(parseTopNInput(' 0 '), MIN_LRU_TOP_N);
  assert.equal(parseTopNInput('99'), MAX_LRU_TOP_N);
  assert.equal(parseTopNInput(''), null);
  assert.equal(parseTopNInput('12px'), null);

  assert.deepEqual(normalizeLruConfig(null), { enabled: false, topN: DEFAULT_LRU_TOP_N });
  assert.deepEqual(normalizeLruConfig({ enabled: true, topN: 12 }), { enabled: true, topN: 12 });
  assert.deepEqual(normalizeLruConfig({ enabled: 'yes', topN: 0 }), { enabled: false, topN: MIN_LRU_TOP_N });

  const storage = makeMemoryStorage();
  const sharedMap = new Map();
  const readShared = (k) => sharedMap.get(k);
  const writeShared = (k, v) => sharedMap.set(k, v);

  // Save updates both localStorage and shared state
  const saved = saveLruConfig({ enabled: true, topN: 8 }, readShared, writeShared, storage);
  assert.deepEqual(saved, { enabled: true, topN: 8 });
  assert.deepEqual(sharedMap.get(AGENTS_LRU_SHARED_KEY), { enabled: true, topN: 8 });
  assert.deepEqual(loadStoredLruConfig(storage), { enabled: true, topN: 8 });

  // Hydrate shared state from storage after restart
  sharedMap.clear();
  persistStoredLruConfig({ enabled: true, topN: 10 }, storage);
  assert.deepEqual(readLruConfig(readShared, writeShared, storage, true), { enabled: true, topN: 10 });
  assert.deepEqual(sharedMap.get(AGENTS_LRU_SHARED_KEY), { enabled: true, topN: 10 });

  // Non-persisting read (e.g. checking()) does not write shared state
  sharedMap.clear();
  assert.deepEqual(readLruConfig(readShared, writeShared, storage, false), { enabled: true, topN: 10 });
  assert.equal(sharedMap.has(AGENTS_LRU_SHARED_KEY), false);
});

test('LRU tracker seeds from since/changed, updates on focus/status/helper transitions, and survives SSH reconnect without hijacking Top-N', () => {
  const storage = makeMemoryStorage();
  const tracker = createLruTracker(storage, true);
  const t0 = 1_700_000_000_000;
  const day = 86400_000;

  const initialAgents = [
    { address: 'a1', status: 'idle', since: t0 - 20 * day, seq: 1, focused: false },
    { address: 'a2', status: 'idle', since: t0 - 2 * day, seq: 2, focused: false },
    { address: 'a3', status: 'working', since: t0 - 60_000, seq: 3, focused: true },
    { address: 'a4', status: 'idle', since: null, seq: 4, focused: false },
  ];
  const changedMap = { a4: { s: 'idle', at: t0 - 5 * day } };

  updateLruTracker(tracker, initialAgents, { now: t0, changedMap });
  assert.equal(getAgentLruTime(tracker, initialAgents[0], changedMap), t0 - 20 * day);
  assert.equal(getAgentLruTime(tracker, initialAgents[1], changedMap), t0 - 2 * day);
  assert.equal(getAgentLruTime(tracker, initialAgents[2], changedMap), t0);
  assert.equal(getAgentLruTime(tracker, initialAgents[3], changedMap), t0 - 5 * day);

  // Focusing an older agent bumps it to #1
  const t1 = t0 + 10_000;
  const nextAgents = initialAgents.map((a) => ({ ...a, focused: a.address === 'a1' }));
  updateLruTracker(tracker, nextAgents, { now: t1, changedMap });
  assert.equal(getAgentLruTime(tracker, nextAgents[0], changedMap), t1);

  // Background agent transitions idle -> done -> bumps to t2
  const t2 = t1 + 5_000;
  const doneAgents = nextAgents.map((a) => (a.address === 'a2' ? { ...a, status: 'done', since: t2 } : a));
  updateLruTracker(tracker, doneAgents, { now: t2, changedMap });
  assert.equal(getAgentLruTime(tracker, doneAgents[1], changedMap), t2);

  // Remote SSH machine reconnects with an old 15-day idle agent -> must NOT stamp with now!
  const t3 = t2 + 5_000;
  const reconnected = [
    ...doneAgents,
    { address: 'ssh-box/old', status: 'idle', since: t0 - 15 * day, seq: 99, focused: false },
  ];
  updateLruTracker(tracker, reconnected, { now: t3, changedMap });
  assert.equal(getAgentLruTime(tracker, reconnected[4], changedMap), t0 - 15 * day);

  // Helper transitioning to blocked bumps parent agent
  const t4 = t3 + 5_000;
  const helpers1 = new Map([['a4', [{ address: 'sub-1', status: 'idle' }]]]);
  updateLruTracker(tracker, reconnected, { now: t4, changedMap, helpersMap: helpers1 });
  const t5 = t4 + 5_000;
  const helpers2 = new Map([['a4', [{ address: 'sub-1', status: 'blocked' }]]]);
  updateLruTracker(tracker, reconnected, { now: t5, changedMap, helpersMap: helpers2 });
  assert.equal(getAgentLruTime(tracker, reconnected[3], changedMap), t5);

  // Manual click touch bumps timestamp and persists
  const t6 = t5 + 5_000;
  assert.equal(touchLruAgent(tracker, 'ssh-box/old', t6), true);
  assert.equal(loadLruRecency(storage)['ssh-box/old'], t6);

  // Non-persisting tracker does not write storage
  const roStorage = makeMemoryStorage();
  const roTracker = createLruTracker(roStorage, false);
  updateLruTracker(roTracker, initialAgents, { now: t0, changedMap });
  assert.equal(roStorage.bag.has(AGENTS_LRU_RECENCY_STORAGE_KEY), false);
});

test('LRU tracker prunes entries older than 30d and bounds total stored entries to 300', () => {
  const storage = makeMemoryStorage();
  const now = 1_700_000_000_000;
  const seeded = {};
  for (let i = 0; i < MAX_LRU_RECENCY_ENTRIES + 40; i++) {
    seeded[`ag-${i}`] = now - i * 1000;
  }
  seeded['ancient-dead'] = now - LRU_RETENTION_MS - 10_000;
  storage.setItem(AGENTS_LRU_RECENCY_STORAGE_KEY, JSON.stringify(seeded));

  const tracker = createLruTracker(storage, true);
  updateLruTracker(tracker, [{ address: 'fresh', status: 'working', since: now, focused: true }], { now });
  const stored = loadLruRecency(storage);
  assert.equal(Object.keys(stored).length <= MAX_LRU_RECENCY_ENTRIES, true);
  assert.equal('ancient-dead' in stored, false);
  assert.equal(stored.fresh, now);
});

test('selectLruTopN orders by recency, slices topN, and counts hidden blocked/working agents', () => {
  const items = [
    { address: 'a1', status: 'idle', since: 100, seq: 1 },
    { address: 'a2', status: 'blocked', since: 200, seq: 2 },
    { address: 'a3', status: 'working', since: 300, seq: 3 },
    { address: 'a4', status: 'idle', since: 500, seq: 4 },
    { address: 'a5', status: 'done', since: 400, seq: 5 },
  ];
  const times = { a1: 100, a2: 200, a3: 300, a4: 500, a5: 400 };
  const result = selectLruTopN(items, { topN: 2, getTime: (a) => times[a.address] });
  assert.deepEqual(result.visible.map((a) => a.address), ['a4', 'a5']);
  assert.deepEqual(result.hidden.map((a) => a.address), ['a3', 'a2', 'a1']);
  assert.equal(result.hiddenBlocked, 1);
  assert.equal(result.hiddenWorking, 1);
});

test('session-agents staged mod supports LRU Top-N toggle, configurable N, focus promotion, and clean sortMenu lifecycle', async () => {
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
    { address: 'a1', pane: 'p1', space: 'sp-1', space_name: 'Alpha', tab: 't1', tab_name: 'tab1', status: 'idle', since: now - 10 * day, seq: 1, pinned: false, focused: false, program: { key: 'codex', name: 'Codex', agent: true }, title: 'Oldest' },
    { address: 'a2', pane: 'p2', space: 'sp-1', space_name: 'Alpha', tab: 't1', tab_name: 'tab1', status: 'idle', since: now - 5 * day, seq: 2, pinned: false, focused: false, program: { key: 'codex', name: 'Codex', agent: true }, title: 'MidOld' },
    { address: 'a3', pane: 'p3', space: 'sp-2', space_name: 'Beta', tab: 't2', tab_name: 'tab2', status: 'working', since: now - 60_000, seq: 3, pinned: false, focused: false, program: { key: 'codex', name: 'Codex', agent: true }, title: 'RecentWork' },
    { address: 'a4', pane: 'p4', space: 'sp-2', space_name: 'Beta', tab: 't2', tab_name: 'tab2', status: 'idle', since: now - 10_000, seq: 4, pinned: false, focused: true, program: { key: 'codex', name: 'Codex', agent: true }, title: 'ActiveNow' },
    { address: 'a5', pane: 'p5', space: 'sp-1', space_name: 'Alpha', tab: 't1', tab_name: 'tab1', status: 'idle', since: now - 20 * day, seq: 5, pinned: true, focused: false, program: { key: 'codex', name: 'Codex', agent: true }, title: 'PinnedOne' },
  ];
  rt.state.terminals = rt.state.agents.map((a) => ({ address: a.address, state: 'live', labels: {}, title: a.title }));
  rt.state.panes = rt.state.agents.map((a) => ({ pane: a.pane, terminal: a.address, tab: a.tab, title: a.title, program: a.program, focused: a.focused }));
  rt.state.focused = { space: 'sp-2', tab: 't2', pane: 'p4', terminal: 'a4', agent: 'a4' };
  rt.sharedStore.set('agents.sort', 'grouped');

  const view = new mod.default();
  const cx = rt.createContext('session-agents-lru');
  rt.state.props = {};
  view.init({}, cx);
  rt.renderView(view, cx, 'session-agents-lru');

  // Default: LRU OFF -> all 5 agents in order
  assert.equal(rt.state.agentOrder.length, 5);
  assert.equal(rt.getHandlers('on_click', 'session-agents-lru').some((h) => h.id === 'ag-lru-toggle'), true);
  assert.equal(rt.getHandlers('on_click', 'session-agents-lru').some((h) => h.id === 'ag-lru-more'), false);

  // Configure topN = 2 and enable LRU via toggle click
  rt.sharedStore.set(AGENTS_LRU_SHARED_KEY, { enabled: false, topN: 2 });
  const toggleHandler = rt.getHandlers('on_click', 'session-agents-lru').find((h) => h.id === 'ag-lru-toggle');
  toggleHandler.fn({}, cx);
  assert.deepEqual(rt.sharedStore.get(AGENTS_LRU_SHARED_KEY), { enabled: true, topN: 2 });

  rt.renderView(view, cx, 'session-agents-lru');
  // Pure LRU Top-2 across all agents: a4 (focused) and a3 (1m ago); old pinned a5 (20d ago) is hidden
  assert.deepEqual(rt.state.agentOrder, ['a4', 'a3']);
  assert.equal(rt.getHandlers('on_click', 'session-agents-lru').some((h) => h.id === 'ag-lru-more'), true);

  // Focus oldest agent a1 -> immediately jumps to #1 of Top-2
  rt.nowMs += 30_000;
  for (const a of rt.state.agents) a.focused = a.address === 'a1';
  rt.state.focused = { space: 'sp-1', tab: 't1', pane: 'p1', terminal: 'a1', agent: 'a1' };
  rt.renderView(view, cx, 'session-agents-lru');
  assert.deepEqual(rt.state.agentOrder, ['a1', 'a4']);

  // Adjust N to 3 -> a3 re-enters visible list
  rt.sharedStore.set(AGENTS_LRU_SHARED_KEY, { enabled: true, topN: 3 });
  rt.renderView(view, cx, 'session-agents-lru');
  assert.deepEqual(rt.state.agentOrder, ['a1', 'a4', 'a3']);

  // Click "展开全部" footer -> turns LRU off and restores all 5
  const moreHandler = rt.getHandlers('on_click', 'session-agents-lru').find((h) => h.id === 'ag-lru-more');
  moreHandler.fn({}, cx);
  assert.equal(rt.sharedStore.get(AGENTS_LRU_SHARED_KEY).enabled, false);
  rt.renderView(view, cx, 'session-agents-lru');
  assert.equal(rt.state.agentOrder.length, 5);

  view.close();

  // Verify sortMenu popup lifecycle & handle cleanup
  const leakedBefore = rt.leakedHandles().total;
  const menuView = new mod.default();
  const menuCx = rt.createContext('session-agents-menu');
  rt.state.props = { sortMenu: true, overlay: 'ov-sort' };
  menuView.init(rt.state.props, menuCx);
  rt.renderView(menuView, menuCx, 'session-agents-menu');

  const menuToggle = rt.getHandlers('on_click', 'session-agents-menu').find((h) => h.id === 'ag-lru-menu-toggle');
  assert.ok(menuToggle, 'Sort menu must render LRU toggle switch');
  menuToggle.fn({}, menuCx);
  assert.equal(rt.sharedStore.get(AGENTS_LRU_SHARED_KEY).enabled, true);

  const preset8 = rt.getHandlers('on_click', 'session-agents-menu').find((h) => h.id === 'ag-lru-preset-8');
  assert.ok(preset8, 'Sort menu must render preset chips');
  preset8.fn({}, menuCx);
  assert.equal(rt.sharedStore.get(AGENTS_LRU_SHARED_KEY).topN, 8);

  const incBtn = rt.getHandlers('on_click', 'session-agents-menu').find((h) => h.id === 'ag-lru-inc');
  assert.ok(incBtn, 'Sort menu must render increment button');
  incBtn.fn({}, menuCx);
  assert.equal(rt.sharedStore.get(AGENTS_LRU_SHARED_KEY).topN, 9);

  menuView.close();
  assert.equal(rt.leakedHandles().total, leakedBefore, 'sortMenu close() must release InputState and FocusHandle');
  rt.clearTimersAndWatches();
});

test('sheet-side-aliases staged mod supports LRU Top-N toggle, Top-N ordering, and sortMenu cleanup', async () => {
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
    { address: 's1', pane: 'p1', space: 'sp-1', space_name: 'Alpha', tab: 't1', tab_name: 'tab1', status: 'idle', since: now - 10 * day, seq: 1, pinned: false, focused: false, program: { key: 'codex', name: 'Codex', agent: true }, title: 'Old1' },
    { address: 's2', pane: 'p2', space: 'sp-1', space_name: 'Alpha', tab: 't1', tab_name: 'tab1', status: 'working', since: now - 5000, seq: 2, pinned: false, focused: true, program: { key: 'codex', name: 'Codex', agent: true }, title: 'Fresh' },
    { address: 's3', pane: 'p3', space: 'sp-1', space_name: 'Alpha', tab: 't1', tab_name: 'tab1', status: 'idle', since: now - 1000 * 60, seq: 3, pinned: false, focused: false, program: { key: 'codex', name: 'Codex', agent: true }, title: 'Second' },
  ];
  rt.state.terminals = rt.state.agents.map((a) => ({ address: a.address, state: 'live', labels: {}, title: a.title }));
  rt.state.panes = rt.state.agents.map((a) => ({ pane: a.pane, terminal: a.address, tab: a.tab, title: a.title, program: a.program, focused: a.focused }));
  rt.state.focused = { space: 'sp-1', tab: 't1', pane: 'p2', terminal: 's2', agent: 's2' };
  rt.sharedStore.set(AGENTS_LRU_SHARED_KEY, { enabled: true, topN: 2 });

  const view = new mod.default();
  const cx = rt.createContext('sheet-side-lru');
  rt.state.props = { part: 'agents' };
  view.init(rt.state.props, cx);
  rt.renderView(view, cx, 'sheet-side-lru');

  assert.deepEqual(rt.state.agentOrder, ['s2', 's3']);
  assert.equal(rt.getHandlers('on_click', 'sheet-side-lru').some((h) => h.id === 'sheet-agent-lru'), true);
  assert.equal(rt.getHandlers('on_click', 'sheet-side-lru').some((h) => h.id === 'sheet-lru-more'), true);
  view.close();

  const leakedBefore = rt.leakedHandles().total;
  const menuView = new mod.default();
  const menuCx = rt.createContext('sheet-side-menu');
  rt.state.props = { sortMenu: true, overlay: 'ov-sheet-sort' };
  menuView.init(rt.state.props, menuCx);
  rt.renderView(menuView, menuCx, 'sheet-side-menu');
  assert.equal(rt.getHandlers('on_click', 'sheet-side-menu').some((h) => h.id === 'ag-lru-menu-toggle'), true);
  menuView.close();
  assert.equal(rt.leakedHandles().total, leakedBefore, 'sheet-side sortMenu close() must release handles');
  rt.clearTimersAndWatches();
});
