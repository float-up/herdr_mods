// Shared LFU Top-N configuration, frequency tracking, and selection logic for
// the sidebar Agents panel (`session-agents` and `sheet-side-aliases`).
// Pure JS with injectable storage/shared adapters so it can be unit-tested in
// Node and bundled into multiple mods without cross-mod runtime imports.

export const AGENTS_LFU_SHARED_KEY = 'agents.lfu';
export const AGENTS_LFU_CONFIG_STORAGE_KEY = 'agents.lfu.config';
export const AGENTS_LFU_STATS_STORAGE_KEY = 'agents.lfu.stats';

export const DEFAULT_LFU_TOP_N = 5;
export const MIN_LFU_TOP_N = 1;
export const MAX_LFU_TOP_N = 50;
export const LFU_TOP_N_PRESETS = Object.freeze([3, 5, 8, 10, 15, 20]);

export const MAX_LFU_ENTRIES = 300;
export const LFU_RETENTION_MS = 30 * 86400000;
export const MAX_LFU_COUNT = 1_000_000;

export function clampLfuTopN(value, fallback = DEFAULT_LFU_TOP_N) {
  const num = typeof value === 'number' ? value : Number.parseInt(String(value ?? '').trim(), 10);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.trunc(num);
  if (rounded < MIN_LFU_TOP_N) return MIN_LFU_TOP_N;
  if (rounded > MAX_LFU_TOP_N) return MAX_LFU_TOP_N;
  return rounded;
}

export function parseTopNInput(text, fallback = DEFAULT_LFU_TOP_N) {
  const trimmed = String(text ?? '').trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return clampLfuTopN(Number.parseInt(trimmed, 10), fallback);
}

export function normalizeLfuConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: false, topN: DEFAULT_LFU_TOP_N, resetSeq: 0 };
  }
  const resetSeq = typeof raw.resetSeq === 'number' && Number.isFinite(raw.resetSeq) && raw.resetSeq > 0
    ? Math.trunc(raw.resetSeq)
    : 0;
  return {
    enabled: raw.enabled === true,
    topN: clampLfuTopN(raw.topN, DEFAULT_LFU_TOP_N),
    resetSeq,
  };
}

export function loadStoredLfuConfig(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(AGENTS_LFU_CONFIG_STORAGE_KEY);
    if (raw) return normalizeLfuConfig(JSON.parse(raw));
    // One-way fallback from prior LRU config key if present.
    const legacy = storage?.getItem?.('agents.lru.config');
    return normalizeLfuConfig(legacy ? JSON.parse(legacy) : null);
  } catch {
    return { enabled: false, topN: DEFAULT_LFU_TOP_N, resetSeq: 0 };
  }
}

export function persistStoredLfuConfig(config, storage = globalThis.localStorage) {
  const next = normalizeLfuConfig(config);
  try {
    storage?.setItem?.(AGENTS_LFU_CONFIG_STORAGE_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

let configHydrated = false;

export function readLfuConfig(readShared, writeShared, storage = globalThis.localStorage, persist = true) {
  const current = readShared?.(AGENTS_LFU_SHARED_KEY);
  if (current && typeof current === 'object' && !Array.isArray(current)) {
    if (storage === globalThis.localStorage) configHydrated = true;
    return normalizeLfuConfig(current);
  }
  if (storage === globalThis.localStorage && configHydrated) {
    return { enabled: false, topN: DEFAULT_LFU_TOP_N, resetSeq: 0 };
  }
  const stored = loadStoredLfuConfig(storage);
  if (storage === globalThis.localStorage) configHydrated = true;
  if (persist && (stored.enabled || stored.topN !== DEFAULT_LFU_TOP_N || stored.resetSeq > 0)) {
    writeShared?.(AGENTS_LFU_SHARED_KEY, stored);
  }
  return stored;
}

export function saveLfuConfig(patch, readShared, writeShared, storage = globalThis.localStorage) {
  const base = readLfuConfig(readShared, null, storage, false);
  const next = persistStoredLfuConfig({ ...base, ...(patch && typeof patch === 'object' ? patch : {}) }, storage);
  writeShared?.(AGENTS_LFU_SHARED_KEY, next);
  return next;
}

export function normalizeLfuStats(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries = [];
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== 'string' || !key || !value || typeof value !== 'object') continue;
    const count = Math.trunc(Number(value.c ?? value.count ?? 0));
    const at = Math.trunc(Number(value.at ?? 0));
    if (!Number.isFinite(count) || count < 0) continue;
    const safeCount = Math.min(MAX_LFU_COUNT, count);
    const safeAt = Number.isFinite(at) && at > 0 ? at : 0;
    if (safeCount === 0 && safeAt === 0) continue;
    entries.push([key, { c: safeCount, at: safeAt }]);
  }
  if (entries.length > MAX_LFU_ENTRIES) {
    entries.sort((a, b) => (b[1].c - a[1].c) || (b[1].at - a[1].at));
    entries.length = MAX_LFU_ENTRIES;
  }
  return Object.fromEntries(entries);
}

export function loadLfuStats(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(AGENTS_LFU_STATS_STORAGE_KEY);
    return normalizeLfuStats(raw ? JSON.parse(raw) : null);
  } catch {
    return {};
  }
}

export function persistLfuStats(stats, storage = globalThis.localStorage) {
  const next = normalizeLfuStats(stats);
  try {
    storage?.setItem?.(AGENTS_LFU_STATS_STORAGE_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function clearStoredLfuStats(storage = globalThis.localStorage) {
  try {
    storage?.removeItem?.(AGENTS_LFU_STATS_STORAGE_KEY);
  } catch {
    try {
      storage?.setItem?.(AGENTS_LFU_STATS_STORAGE_KEY, '{}');
    } catch {}
  }
}

export function createLfuTracker(storage = globalThis.localStorage, persist = true) {
  return {
    stats: persist ? loadLfuStats(storage) : {},
    seenStatuses: new Map(),
    seenSince: new Map(),
    seenHelperStatuses: new Map(),
    lastFocused: null,
    resetSeq: 0,
    initialized: false,
    storage,
    persist: Boolean(persist),
  };
}

function pruneAndPersistStats(tracker, liveAddresses, now) {
  const entries = Object.entries(tracker.stats);
  const kept = [];
  for (const [addr, entry] of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const c = Math.min(MAX_LFU_COUNT, Math.max(0, Math.trunc(Number(entry.c) || 0)));
    const at = Math.max(0, Math.trunc(Number(entry.at) || 0));
    if (c === 0 && at === 0) continue;
    if (liveAddresses && !liveAddresses.has(addr) && at > 0 && now - at > LFU_RETENTION_MS) continue;
    kept.push([addr, { c, at }]);
  }
  if (kept.length > MAX_LFU_ENTRIES) {
    kept.sort((a, b) => (b[1].c - a[1].c) || (b[1].at - a[1].at));
    kept.length = MAX_LFU_ENTRIES;
  }
  tracker.stats = Object.fromEntries(kept);
  if (tracker.persist) {
    persistLfuStats(tracker.stats, tracker.storage);
  }
}

function bumpEntry(tracker, addr, now, delta = 1) {
  const prev = tracker.stats[addr];
  const nextCount = Math.min(MAX_LFU_COUNT, (prev?.c ?? 0) + delta);
  const nextAt = Math.max(prev?.at ?? 0, now);
  tracker.stats[addr] = { c: nextCount, at: nextAt };
}

export function syncLfuReset(tracker, config) {
  if (!tracker || !config) return false;
  const seq = typeof config.resetSeq === 'number' && Number.isFinite(config.resetSeq) ? Math.trunc(config.resetSeq) : 0;
  if (!tracker.initialized) {
    tracker.resetSeq = seq;
    return false;
  }
  if (seq === tracker.resetSeq) return false;
  tracker.resetSeq = seq;
  tracker.stats = {};
  tracker.lastFocused = null;
  if (tracker.persist) clearStoredLfuStats(tracker.storage);
  return true;
}

export function touchLfuAgent(tracker, address, now = Date.now()) {
  if (!tracker || typeof address !== 'string' || !address) return false;
  const ts = Math.trunc(now);
  if (!Number.isFinite(ts) || ts <= 0) return false;
  // Avoid double-counting an already focused row on accidental repeat click.
  if (tracker.lastFocused === address) {
    const prev = tracker.stats[address];
    if (prev && prev.c > 0) {
      if (prev.at >= ts) return false;
      tracker.stats[address] = { c: prev.c, at: ts };
      pruneAndPersistStats(tracker, null, ts);
      return true;
    }
  }
  tracker.lastFocused = address;
  bumpEntry(tracker, address, ts, 1);
  pruneAndPersistStats(tracker, null, ts);
  return true;
}

export function updateLfuTracker(tracker, list, options = {}) {
  if (!tracker || !Array.isArray(list)) return false;
  const now = Math.trunc(options.now ?? Date.now());
  const changedMap = options.changedMap ?? null;
  const helpersMap = options.helpersMap ?? null;
  const liveAddresses = new Set();
  let dirty = false;

  if (options.config) {
    syncLfuReset(tracker, options.config);
  }

  const focusedInList = list.find((a) => a?.focused)?.address ?? null;
  const explicitFocus = options.focusedAddr && list.some((a) => a?.address === options.focusedAddr)
    ? options.focusedAddr
    : null;
  const activeAddr = focusedInList || explicitFocus;

  for (const agent of list) {
    const addr = agent?.address;
    if (typeof addr !== 'string' || !addr) continue;
    liveAddresses.add(addr);

    const hasPrev = tracker.seenStatuses.has(addr);
    const prevStatus = tracker.seenStatuses.get(addr);
    const prevSince = tracker.seenSince.get(addr) ?? 0;
    const coreSince = typeof agent.since === 'number' && Number.isFinite(agent.since) && agent.since > 0
      ? Math.trunc(agent.since)
      : 0;
    const changedAt = typeof changedMap?.[addr]?.at === 'number' && Number.isFinite(changedMap[addr].at) && changedMap[addr].at > 0
      ? Math.trunc(changedMap[addr].at)
      : 0;
    const existing = tracker.stats[addr];

    if (!hasPrev) {
      // Seed recency tie-breaker without inflating count on initial startup or SSH reconnect.
      if (existing) {
        if (coreSince > existing.at) {
          tracker.stats[addr] = { c: existing.c, at: coreSince };
          dirty = true;
        }
      } else {
        const seedAt = coreSince || changedAt || (tracker.initialized ? now : 0);
        if (seedAt > 0) {
          tracker.stats[addr] = { c: 0, at: seedAt };
          dirty = true;
        }
      }
    } else {
      // Count one usage per real agent turn/attention event:
      // entering working/blocked, or entering done directly without a seen working transition,
      // or coreSince advancing while non-idle.
      const enteredWorking = prevStatus !== 'working' && agent.status === 'working';
      const enteredBlocked = prevStatus !== 'blocked' && agent.status === 'blocked';
      const directDone = prevStatus !== 'working' && prevStatus !== 'done' && agent.status === 'done';
      const sinceAdvanced = coreSince > 0 && coreSince > prevSince && agent.status !== 'idle';
      if (enteredWorking || enteredBlocked || directDone || sinceAdvanced) {
        bumpEntry(tracker, addr, Math.max(coreSince, now), 1);
        dirty = true;
      }
    }

    tracker.seenStatuses.set(addr, agent.status ?? null);
    tracker.seenSince.set(addr, coreSince);
  }

  if (activeAddr) {
    if (activeAddr !== tracker.lastFocused) {
      tracker.lastFocused = activeAddr;
      bumpEntry(tracker, activeAddr, now, 1);
      dirty = true;
    }
  } else {
    tracker.lastFocused = null;
  }

  if (helpersMap && typeof helpersMap.entries === 'function') {
    const liveHelpers = new Set();
    for (const [parentAddr, kids] of helpersMap.entries()) {
      if (!Array.isArray(kids)) continue;
      for (const kid of kids) {
        const kAddr = kid?.terminal?.address ?? kid?.t?.address ?? kid?.address;
        if (typeof kAddr !== 'string' || !kAddr) continue;
        liveHelpers.add(kAddr);
        const kStatus = kid?.status ?? kid?.terminal?.status ?? kid?.t?.status ?? null;
        const hadPrev = tracker.seenHelperStatuses.has(kAddr);
        const prevK = tracker.seenHelperStatuses.get(kAddr);
        if (tracker.initialized && hadPrev && prevK !== kStatus && (kStatus === 'blocked' || kStatus === 'working')) {
          bumpEntry(tracker, parentAddr, now, 1);
          dirty = true;
        }
        tracker.seenHelperStatuses.set(kAddr, kStatus);
      }
    }
    for (const key of [...tracker.seenHelperStatuses.keys()]) {
      if (!liveHelpers.has(key)) tracker.seenHelperStatuses.delete(key);
    }
  }

  for (const key of [...tracker.seenStatuses.keys()]) {
    if (!liveAddresses.has(key)) {
      tracker.seenStatuses.delete(key);
      tracker.seenSince.delete(key);
    }
  }

  tracker.initialized = true;
  if (dirty) {
    pruneAndPersistStats(tracker, liveAddresses, now);
  }
  return dirty;
}

export function getAgentLfuEntry(tracker, agent, changedMap = null) {
  const addr = agent?.address;
  if (!addr) return { count: 0, lastUsed: 0 };
  const entry = tracker?.stats?.[addr];
  const count = entry && Number.isFinite(entry.c) && entry.c > 0 ? Math.trunc(entry.c) : 0;
  let lastUsed = entry && Number.isFinite(entry.at) && entry.at > 0 ? Math.trunc(entry.at) : 0;
  if (!lastUsed) {
    if (typeof agent.since === 'number' && Number.isFinite(agent.since) && agent.since > 0) {
      lastUsed = Math.trunc(agent.since);
    } else {
      const changedAt = changedMap?.[addr]?.at ?? 0;
      lastUsed = Number.isFinite(changedAt) && changedAt > 0 ? Math.trunc(changedAt) : 0;
    }
  }
  return { count, lastUsed };
}

export function selectLfuTopN(items, options = {}) {
  if (!Array.isArray(items) || !items.length) {
    return { visible: [], hidden: [], hiddenBlocked: 0, hiddenWorking: 0 };
  }
  const topN = clampLfuTopN(options.topN, DEFAULT_LFU_TOP_N);
  const getAgent = options.getAgent ?? ((x) => x);
  const getCount = options.getCount ?? (() => 0);
  const getLastUsed = options.getLastUsed ?? ((x) => getAgent(x)?.since ?? 0);
  const getFallbackTime = options.getFallbackTime ?? ((x) => getAgent(x)?.since ?? 0);
  const getSeq = options.getSeq ?? ((x) => getAgent(x)?.seq ?? 0);

  const ranked = items
    .map((item, index) => ({
      item,
      index,
      count: Number(getCount(item)) || 0,
      lastUsed: Number(getLastUsed(item)) || 0,
      fallback: Number(getFallbackTime(item)) || 0,
      seq: Number(getSeq(item)) || 0,
    }))
    .sort((a, b) => (b.count - a.count)
      || (b.lastUsed - a.lastUsed)
      || (b.fallback - a.fallback)
      || (b.seq - a.seq)
      || (a.index - b.index))
    .map((entry) => entry.item);

  const visible = ranked.slice(0, topN);
  const hidden = ranked.slice(topN);
  let hiddenBlocked = 0;
  let hiddenWorking = 0;
  for (const item of hidden) {
    const st = options.getState ? options.getState(item) : getAgent(item)?.status;
    if (st === 'blocked') hiddenBlocked++;
    else if (st === 'working') hiddenWorking++;
  }
  return { visible, hidden, hiddenBlocked, hiddenWorking };
}
