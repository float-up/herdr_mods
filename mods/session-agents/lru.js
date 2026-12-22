// Shared LRU Top-N configuration, recency tracking, and selection logic for
// the sidebar Agents panel (`session-agents` and `sheet-side-aliases`).
// Pure JS with injectable storage/shared adapters so it can be unit-tested in
// Node and bundled into multiple mods without cross-mod runtime imports.

export const AGENTS_LRU_SHARED_KEY = 'agents.lru';
export const AGENTS_LRU_CONFIG_STORAGE_KEY = 'agents.lru.config';
export const AGENTS_LRU_RECENCY_STORAGE_KEY = 'agents.lru.recency';

export const DEFAULT_LRU_TOP_N = 5;
export const MIN_LRU_TOP_N = 1;
export const MAX_LRU_TOP_N = 50;
export const LRU_TOP_N_PRESETS = Object.freeze([3, 5, 8, 10, 15, 20]);

export const MAX_LRU_RECENCY_ENTRIES = 300;
export const LRU_RETENTION_MS = 30 * 86400000;

export function clampLruTopN(value, fallback = DEFAULT_LRU_TOP_N) {
  const num = typeof value === 'number' ? value : Number.parseInt(String(value ?? '').trim(), 10);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.trunc(num);
  if (rounded < MIN_LRU_TOP_N) return MIN_LRU_TOP_N;
  if (rounded > MAX_LRU_TOP_N) return MAX_LRU_TOP_N;
  return rounded;
}

export function parseTopNInput(text, fallback = DEFAULT_LRU_TOP_N) {
  const trimmed = String(text ?? '').trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return clampLruTopN(Number.parseInt(trimmed, 10), fallback);
}

export function normalizeLruConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: false, topN: DEFAULT_LRU_TOP_N };
  }
  return {
    enabled: raw.enabled === true,
    topN: clampLruTopN(raw.topN, DEFAULT_LRU_TOP_N),
  };
}

export function loadStoredLruConfig(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(AGENTS_LRU_CONFIG_STORAGE_KEY);
    return normalizeLruConfig(raw ? JSON.parse(raw) : null);
  } catch {
    return { enabled: false, topN: DEFAULT_LRU_TOP_N };
  }
}

export function persistStoredLruConfig(config, storage = globalThis.localStorage) {
  const next = normalizeLruConfig(config);
  try {
    storage?.setItem?.(AGENTS_LRU_CONFIG_STORAGE_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

let configHydrated = false;

export function readLruConfig(readShared, writeShared, storage = globalThis.localStorage, persist = true) {
  const current = readShared?.(AGENTS_LRU_SHARED_KEY);
  if (current && typeof current === 'object' && !Array.isArray(current)) {
    if (storage === globalThis.localStorage) configHydrated = true;
    return normalizeLruConfig(current);
  }
  if (storage === globalThis.localStorage && configHydrated) {
    return { enabled: false, topN: DEFAULT_LRU_TOP_N };
  }
  const stored = loadStoredLruConfig(storage);
  if (storage === globalThis.localStorage) configHydrated = true;
  if (persist && (stored.enabled || stored.topN !== DEFAULT_LRU_TOP_N)) {
    writeShared?.(AGENTS_LRU_SHARED_KEY, stored);
  }
  return stored;
}

export function saveLruConfig(patch, readShared, writeShared, storage = globalThis.localStorage) {
  const base = readLruConfig(readShared, null, storage, false);
  const next = persistStoredLruConfig({ ...base, ...(patch && typeof patch === 'object' ? patch : {}) }, storage);
  writeShared?.(AGENTS_LRU_SHARED_KEY, next);
  return next;
}

export function normalizeLruRecency(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries = [];
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== 'string' || !key) continue;
    const ts = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    entries.push([key, Math.trunc(ts)]);
  }
  if (entries.length > MAX_LRU_RECENCY_ENTRIES) {
    entries.sort((a, b) => b[1] - a[1]);
    entries.length = MAX_LRU_RECENCY_ENTRIES;
  }
  return Object.fromEntries(entries);
}

export function loadLruRecency(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(AGENTS_LRU_RECENCY_STORAGE_KEY);
    return normalizeLruRecency(raw ? JSON.parse(raw) : null);
  } catch {
    return {};
  }
}

export function persistLruRecency(recency, storage = globalThis.localStorage) {
  const next = normalizeLruRecency(recency);
  try {
    storage?.setItem?.(AGENTS_LRU_RECENCY_STORAGE_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function createLruTracker(storage = globalThis.localStorage, persist = true) {
  return {
    recency: persist ? loadLruRecency(storage) : {},
    seenStatuses: new Map(),
    seenSince: new Map(),
    seenHelperStatuses: new Map(),
    lastFocused: null,
    initialized: false,
    storage,
    persist: Boolean(persist),
  };
}

function pruneAndPersistRecency(tracker, liveAddresses, now) {
  const entries = Object.entries(tracker.recency);
  const kept = [];
  for (const [addr, ts] of entries) {
    if (!Number.isFinite(ts) || ts <= 0) continue;
    if (liveAddresses && !liveAddresses.has(addr) && now - ts > LRU_RETENTION_MS) continue;
    kept.push([addr, Math.trunc(ts)]);
  }
  if (kept.length > MAX_LRU_RECENCY_ENTRIES) {
    kept.sort((a, b) => b[1] - a[1]);
    kept.length = MAX_LRU_RECENCY_ENTRIES;
  }
  tracker.recency = Object.fromEntries(kept);
  if (tracker.persist) {
    persistLruRecency(tracker.recency, tracker.storage);
  }
}

export function touchLruAgent(tracker, address, now = Date.now()) {
  if (!tracker || typeof address !== 'string' || !address) return false;
  const ts = Math.trunc(now);
  if (!Number.isFinite(ts) || ts <= 0) return false;
  const prev = tracker.recency[address] ?? 0;
  const next = Math.max(prev, ts);
  tracker.lastFocused = address;
  if (next === prev) return false;
  tracker.recency[address] = next;
  pruneAndPersistRecency(tracker, null, ts);
  return true;
}

export function updateLruTracker(tracker, list, options = {}) {
  if (!tracker || !Array.isArray(list)) return false;
  const now = Math.trunc(options.now ?? Date.now());
  const changedMap = options.changedMap ?? null;
  const helpersMap = options.helpersMap ?? null;
  const liveAddresses = new Set();
  let dirty = false;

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
    const existing = tracker.recency[addr] ?? 0;

    if (!hasPrev) {
      if (existing > 0) {
        if (coreSince > existing) {
          tracker.recency[addr] = coreSince;
          dirty = true;
        }
      } else {
        let seed = 0;
        if (agent.focused || addr === activeAddr) seed = now;
        else if (coreSince > 0) seed = coreSince;
        else if (changedAt > 0) seed = changedAt;
        else if (tracker.initialized) seed = now;
        if (seed > 0) {
          tracker.recency[addr] = seed;
          dirty = true;
        }
      }
    } else {
      const statusActivated = prevStatus !== agent.status
        && (agent.status === 'working' || agent.status === 'blocked' || agent.status === 'done');
      const sinceAdvanced = coreSince > 0 && coreSince > prevSince;
      if (statusActivated || sinceAdvanced) {
        const nextTs = Math.max(existing, coreSince, now);
        if (nextTs !== existing) {
          tracker.recency[addr] = nextTs;
          dirty = true;
        }
      }
    }

    tracker.seenStatuses.set(addr, agent.status ?? null);
    tracker.seenSince.set(addr, coreSince);
  }

  if (activeAddr) {
    if (activeAddr !== tracker.lastFocused) {
      tracker.lastFocused = activeAddr;
      if ((tracker.recency[activeAddr] ?? 0) < now) {
        tracker.recency[activeAddr] = now;
        dirty = true;
      }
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
          if ((tracker.recency[parentAddr] ?? 0) < now) {
            tracker.recency[parentAddr] = now;
            dirty = true;
          }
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
    pruneAndPersistRecency(tracker, liveAddresses, now);
  }
  return dirty;
}

export function getAgentLruTime(tracker, agent, changedMap = null) {
  const addr = agent?.address;
  if (!addr) return 0;
  const recorded = tracker?.recency?.[addr] ?? 0;
  if (recorded > 0) return recorded;
  if (typeof agent.since === 'number' && Number.isFinite(agent.since) && agent.since > 0) {
    return Math.trunc(agent.since);
  }
  const changedAt = changedMap?.[addr]?.at ?? 0;
  return Number.isFinite(changedAt) && changedAt > 0 ? Math.trunc(changedAt) : 0;
}

export function selectLruTopN(items, options = {}) {
  if (!Array.isArray(items) || !items.length) {
    return { visible: [], hidden: [], hiddenBlocked: 0, hiddenWorking: 0 };
  }
  const topN = clampLruTopN(options.topN, DEFAULT_LRU_TOP_N);
  const getAgent = options.getAgent ?? ((x) => x);
  const getTime = options.getTime ?? ((x) => getAgent(x)?.since ?? 0);
  const getFallbackTime = options.getFallbackTime ?? ((x) => getAgent(x)?.since ?? 0);
  const getSeq = options.getSeq ?? ((x) => getAgent(x)?.seq ?? 0);

  const ranked = items
    .map((item, index) => ({
      item,
      index,
      time: Number(getTime(item)) || 0,
      fallback: Number(getFallbackTime(item)) || 0,
      seq: Number(getSeq(item)) || 0,
    }))
    .sort((a, b) => (b.time - a.time)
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
