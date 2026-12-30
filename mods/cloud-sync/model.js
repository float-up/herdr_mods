// Pure state, UI-preference whitelist, loop-guard, handoff sorting, and CLI parsing
// helpers for mods/cloud-sync. No GPUI or Node imports/globals allowed.

export const MAX_ORDER_KEYS = 200;

export const SYNCED_SHARED_FIELDS = [
  { sharedKey: 'machines.order', apiKey: 'machinesOrder', kind: 'list' },
  { sharedKey: 'machine.aliases', apiKey: 'machineAliases', kind: 'map' },
  { sharedKey: 'space.colors', apiKey: 'spaceColors', kind: 'map' },
  { sharedKey: 'agents.spaceOrder', apiKey: 'agentsSpaceOrder', kind: 'list' },
];

export const SYNCED_SHARED_KEYS = SYNCED_SHARED_FIELDS.map((f) => f.sharedKey);

export function normalizeOrderList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= MAX_ORDER_KEYS) break;
  }
  return out;
}

export function normalizeStringMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const keys = Object.keys(raw).sort();
  const out = {};
  for (const key of keys) {
    if (typeof key !== 'string' || !key) continue;
    const val = raw[key];
    if (typeof val !== 'string') continue;
    const trimmed = val.trim();
    if (trimmed) out[key] = trimmed;
  }
  return out;
}

export function normalizeUiPrefs(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {
    machinesOrder: normalizeOrderList(src.machinesOrder),
    machineAliases: normalizeStringMap(src.machineAliases),
    spaceColors: normalizeStringMap(src.spaceColors),
    agentsSpaceOrder: normalizeOrderList(src.agentsSpaceOrder),
  };
  if (Number.isFinite(Number(src.updatedAtMs)) && Number(src.updatedAtMs) > 0) {
    out.updatedAtMs = Math.floor(Number(src.updatedAtMs));
  }
  return out;
}

export function extractSyncedUiPrefs(readShared) {
  const out = {};
  for (const field of SYNCED_SHARED_FIELDS) {
    let val;
    try {
      val = readShared?.(field.sharedKey);
    } catch {
      val = undefined;
    }
    out[field.apiKey] = field.kind === 'list' ? normalizeOrderList(val) : normalizeStringMap(val);
  }
  return out;
}

export function isEmptyUiPrefs(prefs) {
  const p = normalizeUiPrefs(prefs);
  return (
    p.machinesOrder.length === 0 &&
    Object.keys(p.machineAliases).length === 0 &&
    Object.keys(p.spaceColors).length === 0 &&
    p.agentsSpaceOrder.length === 0
  );
}

export function hashUiPrefs(prefs) {
  const p = normalizeUiPrefs(prefs);
  const canonical = {
    agentsSpaceOrder: p.agentsSpaceOrder,
    machineAliases: p.machineAliases,
    machinesOrder: p.machinesOrder,
    spaceColors: p.spaceColors,
  };
  return JSON.stringify(canonical);
}

function fieldEqual(kind, a, b) {
  if (kind === 'list') {
    const na = normalizeOrderList(a);
    const nb = normalizeOrderList(b);
    if (na.length !== nb.length) return false;
    for (let i = 0; i < na.length; i += 1) {
      if (na[i] !== nb[i]) return false;
    }
    return true;
  }
  const na = normalizeStringMap(a);
  const nb = normalizeStringMap(b);
  const ka = Object.keys(na);
  const kb = Object.keys(nb);
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i += 1) {
    if (ka[i] !== kb[i] || na[ka[i]] !== nb[kb[i]]) return false;
  }
  return true;
}

export function applySyncedUiPrefs(cloudUiPrefs, readShared, writeShared, lastAppliedHash = '') {
  const current = extractSyncedUiPrefs(readShared);
  const currentHash = hashUiPrefs(current);
  if (!cloudUiPrefs || typeof cloudUiPrefs !== 'object' || Array.isArray(cloudUiPrefs)) {
    return { applied: false, reason: 'missing', changedKeys: [], hash: currentHash, updatedAtMs: 0 };
  }
  const cloud = normalizeUiPrefs(cloudUiPrefs);
  const updatedAtMs = cloud.updatedAtMs ?? 0;
  if (isEmptyUiPrefs(cloud) && updatedAtMs <= 0) {
    return { applied: false, reason: 'empty', changedKeys: [], hash: currentHash, updatedAtMs };
  }
  const cloudHash = hashUiPrefs(cloud);
  if (cloudHash === currentHash) {
    return { applied: false, reason: 'unchanged', changedKeys: [], hash: cloudHash, updatedAtMs };
  }
  if (lastAppliedHash && cloudHash === lastAppliedHash) {
    return { applied: false, reason: 'already-applied', changedKeys: [], hash: cloudHash, updatedAtMs };
  }

  const changedKeys = [];
  for (const field of SYNCED_SHARED_FIELDS) {
    const curVal = current[field.apiKey];
    const nextVal = cloud[field.apiKey];
    if (!fieldEqual(field.kind, curVal, nextVal)) {
      writeShared?.(field.sharedKey, nextVal);
      changedKeys.push(field.sharedKey);
    }
  }
  return {
    applied: changedKeys.length > 0,
    reason: changedKeys.length > 0 ? 'applied' : 'unchanged',
    changedKeys,
    hash: cloudHash,
    updatedAtMs,
  };
}

export function formatRelativeTime(tsMs, nowMs = Date.now()) {
  const ts = Number(tsMs);
  if (!Number.isFinite(ts) || ts <= 0) return '从未';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 15) return '刚刚';
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay} 天前`;
}

export function formatHandoffs(handoffs, currentDeviceId = '', nowMs = Date.now(), options = {}) {
  if (!Array.isArray(handoffs)) return [];
  const excludeSelf = Boolean(options.excludeSelf);
  const selfId = String(currentDeviceId || '').trim();
  const out = [];
  for (const raw of handoffs) {
    if (!raw || typeof raw !== 'object') continue;
    const spaceId = typeof raw.spaceId === 'string' ? raw.spaceId.trim() : '';
    const tabId = typeof raw.tabId === 'string' ? raw.tabId.trim() : '';
    if (!spaceId && !tabId) continue;
    const deviceId = typeof raw.deviceId === 'string' ? raw.deviceId.trim() : '';
    const deviceName = typeof raw.deviceName === 'string' ? raw.deviceName.trim() : '';
    const machine = typeof raw.machine === 'string' ? raw.machine.trim() : '';
    const paneId = typeof raw.paneId === 'string' ? raw.paneId.trim() : '';
    const updatedAtMs = Number.isFinite(Number(raw.updatedAtMs)) ? Math.floor(Number(raw.updatedAtMs)) : 0;
    const isCurrentDevice = Boolean(selfId && deviceId && deviceId === selfId);
    if (excludeSelf && isCurrentDevice) continue;
    const baseName = deviceName || deviceId || '未知设备';
    out.push({
      key: `${deviceId || baseName}:${spaceId}:${tabId}`,
      deviceId,
      deviceName: baseName,
      displayDevice: isCurrentDevice ? `${baseName} (本机)` : baseName,
      isCurrentDevice,
      machine,
      locationLabel: machine || '本机',
      spaceId,
      tabId,
      paneId,
      updatedAtMs,
      relativeTime: formatRelativeTime(updatedAtMs, nowMs),
    });
  }
  out.sort((a, b) => {
    if (a.isCurrentDevice !== b.isCurrentDevice) return a.isCurrentDevice ? 1 : -1;
    return b.updatedAtMs - a.updatedAtMs;
  });
  return out;
}

export function buildLocalHandoff(focusedInfo, spacesList, deviceInfo = {}, nowMs = Date.now()) {
  if (!focusedInfo || typeof focusedInfo !== 'object') return null;
  const spaceId = typeof focusedInfo.space === 'string' ? focusedInfo.space.trim() : '';
  const tabId = typeof focusedInfo.tab === 'string' ? focusedInfo.tab.trim() : '';
  if (!spaceId && !tabId) return null;
  const space = Array.isArray(spacesList) ? spacesList.find((s) => s && s.id === spaceId) : null;
  return {
    deviceId: typeof deviceInfo.deviceId === 'string' ? deviceInfo.deviceId.trim() : '',
    deviceName: typeof deviceInfo.deviceName === 'string' ? deviceInfo.deviceName.trim() : '',
    machine: space && typeof space.machine === 'string' ? space.machine : '',
    spaceId,
    tabId,
    paneId: typeof focusedInfo.pane === 'string' ? focusedInfo.pane.trim() : '',
    updatedAtMs: Math.floor(nowMs),
  };
}

export function parseJsonCliOutput(stdout, fallbackError = 'CLI 输出无法解析') {
  const raw = String(stdout ?? '').trim();
  if (!raw) return { ok: false, error: fallbackError };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: fallbackError };
    }
    return parsed;
  } catch (err) {
    return { ok: false, error: `${fallbackError}: ${err?.message || err}` };
  }
}

export function parseSyncOutput(stdout) {
  const parsed = parseJsonCliOutput(stdout, 'herdr-sync sync 输出不是合法 JSON');
  if (!parsed.ok) {
    return {
      ok: false,
      error: String(parsed.error || '同步失败'),
      added: [],
      removed: [],
      errors: [],
      warnings: [],
      handoffs: [],
      uiPrefs: null,
    };
  }
  return {
    ok: true,
    dryRun: Boolean(parsed.dryRun),
    pullOnly: Boolean(parsed.pullOnly),
    pushOnly: Boolean(parsed.pushOnly),
    changed: Boolean(parsed.changed),
    revision: Number.isFinite(Number(parsed.revision)) ? Math.floor(Number(parsed.revision)) : 0,
    syncedAtMs: Number.isFinite(Number(parsed.syncedAtMs)) ? Math.floor(Number(parsed.syncedAtMs)) : 0,
    deviceId: typeof parsed.deviceId === 'string' ? parsed.deviceId : '',
    deviceName: typeof parsed.deviceName === 'string' ? parsed.deviceName : '',
    url: typeof parsed.url === 'string' ? parsed.url : '',
    added: Array.isArray(parsed.added) ? parsed.added.filter((x) => typeof x === 'string') : [],
    removed: Array.isArray(parsed.removed) ? parsed.removed.filter((x) => typeof x === 'string') : [],
    errors: Array.isArray(parsed.errors) ? parsed.errors : [],
    warnings: Array.isArray(parsed.warnings) ? parsed.warnings.filter((x) => typeof x === 'string') : [],
    uiPrefs: parsed.uiPrefs && typeof parsed.uiPrefs === 'object' ? normalizeUiPrefs(parsed.uiPrefs) : null,
    handoffs: Array.isArray(parsed.handoffs) ? parsed.handoffs : [],
    machines: Array.isArray(parsed.machines) ? parsed.machines : [],
  };
}

export function parseStatusOutput(stdout) {
  return parseJsonCliOutput(stdout, 'herdr-sync status 输出不是合法 JSON');
}

export function buildSyncCandidates(homeDir) {
  const out = ['herdr-sync'];
  if (typeof homeDir === 'string' && homeDir.trim()) {
    out.push(`${homeDir.replace(/\/+$/, '')}/.local/bin/herdr-sync`);
  }
  return out;
}
