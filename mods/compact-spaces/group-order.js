// Shared ordering & persistence helpers for sidebar machine groups (SPACES)
// and space groups (AGENTS). Pure JS with injectable storage so it can be
// bundled into compact-spaces, session-agents, and sheet-side-aliases.

export const MACHINE_ORDER_STORAGE_KEY = 'machines.order';
export const MACHINE_ORDER_SHARED_KEY = 'machines.order';
export const AGENT_SPACE_ORDER_STORAGE_KEY = 'agents.spaceOrder';
export const AGENT_SPACE_ORDER_SHARED_KEY = 'agents.spaceOrder';
export const LOCAL_MACHINE_ORDER_KEY = '__local__';
export const MAX_SAVED_ORDER_KEYS = 200;

export function machineOrderKey(machine) {
  return machine ? String(machine) : LOCAL_MACHINE_ORDER_KEY;
}

export function normalizeOrderList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= MAX_SAVED_ORDER_KEYS) break;
  }
  return out;
}

export function applyOrder(items, savedOrder, getKey) {
  if (!Array.isArray(items) || items.length <= 1) return Array.isArray(items) ? [...items] : [];
  const order = normalizeOrderList(savedOrder);
  if (!order.length) return [...items];
  const rank = new Map(order.map((key, index) => [key, index]));
  return items
    .map((item, index) => {
      const key = getKey(item);
      const pos = rank.has(key) ? rank.get(key) : order.length + index;
      return { item, pos, index };
    })
    .sort((a, b) => a.pos - b.pos || a.index - b.index)
    .map((entry) => entry.item);
}

export function reorderKeys(visibleKeys, savedOrder, fromKey, toKey) {
  const visible = normalizeOrderList(visibleKeys);
  const fromIdx = visible.indexOf(fromKey);
  const toIdx = visible.indexOf(toKey);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return null;
  const nextVisible = [...visible];
  const [moved] = nextVisible.splice(fromIdx, 1);
  nextVisible.splice(toIdx, 0, moved);
  const visibleSet = new Set(nextVisible);
  const rest = normalizeOrderList(savedOrder).filter((key) => !visibleSet.has(key));
  return [...nextVisible, ...rest].slice(0, MAX_SAVED_ORDER_KEYS);
}

export function loadStoredOrder(storageKey, storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(storageKey);
    return normalizeOrderList(raw ? JSON.parse(raw) : []);
  } catch {
    return [];
  }
}

export function persistStoredOrder(storageKey, order, storage = globalThis.localStorage) {
  const next = normalizeOrderList(order);
  try {
    storage?.setItem?.(storageKey, JSON.stringify(next));
  } catch {}
  return next;
}

const hydratedOrderKeys = new Set();

export function readSharedOrder(sharedKey, storageKey, readShared, writeShared, storage = globalThis.localStorage) {
  const current = readShared?.(sharedKey);
  if (Array.isArray(current)) return normalizeOrderList(current);
  const cacheKey = `${sharedKey}\0${storageKey}`;
  if (storage === globalThis.localStorage && hydratedOrderKeys.has(cacheKey)) return [];
  const stored = loadStoredOrder(storageKey, storage);
  if (storage === globalThis.localStorage) hydratedOrderKeys.add(cacheKey);
  if (stored.length) writeShared?.(sharedKey, stored);
  return stored;
}

export function saveSharedOrder(sharedKey, storageKey, order, writeShared, storage = globalThis.localStorage) {
  const next = persistStoredOrder(storageKey, order, storage);
  writeShared?.(sharedKey, next);
  return next;
}
