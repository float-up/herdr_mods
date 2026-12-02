// Pure helpers for terminal-driven file-open and download requests delivered via `hc label`.
export const OPEN_FILE_LABEL = 'herdr.open-file';
export const DOWNLOAD_FILE_LABEL = 'herdr.download-file';

function positiveInt(value) {
  const num = Number(value);
  return Number.isInteger(num) && num >= 1 ? num : null;
}

export function parentDir(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) return '';
  const trimmed = path.length > 1 ? path.replace(/\/+$/, '') : path;
  const idx = trimmed.lastIndexOf('/');
  if (idx <= 0) return '/';
  return trimmed.slice(0, idx);
}

export function parseOpenFileLabel(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const id = typeof data.id === 'string' ? data.id.trim() : '';
  if (!id || id.length > 128) return null;

  const action = data.action === 'close' ? 'close' : data.action === 'open' ? 'open' : null;
  if (!action) return null;
  if (action === 'close') return { id, action: 'close' };

  const path = typeof data.path === 'string' ? data.path.trim() : '';
  if (!path.startsWith('/')) return null;
  const kind = data.kind === 'dir' ? 'dir' : 'file';
  const cwd = typeof data.cwd === 'string' && data.cwd.startsWith('/') ? data.cwd : null;
  const line = kind === 'file' ? positiveInt(data.line) : null;
  const col = kind === 'file' && line !== null ? positiveInt(data.col) : null;
  return {
    id,
    action: 'open',
    kind,
    path,
    cwd,
    line,
    col,
    blame: kind === 'file' && Boolean(data.blame),
    focus: data.focus !== false,
  };
}

export function resolveTerminalTarget(term, allTerminals, allPanes, allSpaces) {
  if (!term || typeof term.address !== 'string' || !term.address) return null;
  const on = term.address.includes('/') ? term.address.split('/')[0] : null;
  const byAddress = new Map((allTerminals ?? []).map(t => [t.address, t]));
  const paneByTerminal = new Map();
  for (const p of allPanes ?? []) {
    if (p?.terminal) paneByTerminal.set(p.terminal, p);
  }

  let pane = null;
  const visited = new Set();
  let cur = term;
  while (cur && !visited.has(cur.address)) {
    visited.add(cur.address);
    const hit = paneByTerminal.get(cur.address);
    if (hit) {
      pane = hit;
      break;
    }
    cur = cur.parent ? byAddress.get(cur.parent) ?? null : null;
  }

  const spacesList = allSpaces ?? [];
  let space = null;
  let tab = pane?.tab ?? null;

  if (tab) {
    space = spacesList.find(s => (s.tabs ?? []).some(t => t.id === tab)) ?? null;
  }

  if (!space) {
    const rawSpace = term.labels?.['herdr.space'];
    const rawTab = term.labels?.['herdr.tab'];
    const spaceId = rawSpace ? (on && !rawSpace.includes('/') ? `${on}/${rawSpace}` : rawSpace) : null;
    const tabId = rawTab ? (on && !rawTab.includes('/') ? `${on}/${rawTab}` : rawTab) : null;
    if (spaceId) space = spacesList.find(s => s.id === spaceId) ?? null;
    if (!tab && tabId && space && (space.tabs ?? []).some(t => t.id === tabId)) {
      tab = tabId;
    }
  }

  if (!space) {
    space = spacesList.find(s => s.active && (s.machine ?? null) === on)
      ?? spacesList.find(s => (s.machine ?? null) === on)
      ?? null;
  }
  if (!space) return null;

  if (!tab) {
    tab = (space.tabs ?? []).find(t => t.active)?.id ?? space.tabs?.[0]?.id ?? null;
  }

  return {
    on,
    space: space.id,
    tab,
    pane: pane?.pane ?? null,
    cwd: pane?.cwd || term.cwd || space.folder || null,
  };
}

export function computeContextCwd(request, target) {
  if (request.kind === 'dir') return request.path;
  return request.cwd || target?.cwd || parentDir(request.path) || '/';
}

export function collectPendingOpenRequests(allTerminals, seenIds) {
  const pending = [];
  for (const term of allTerminals ?? []) {
    const raw = term?.labels?.[OPEN_FILE_LABEL];
    if (!raw) continue;
    const request = parseOpenFileLabel(raw);
    if (!request || seenIds?.has(request.id)) continue;
    pending.push({ term, request });
  }
  return pending;
}

export function parseDownloadFileLabel(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const id = typeof data.id === 'string' ? data.id.trim() : '';
  if (!id || id.length > 128) return null;
  if (data.action !== 'download' || !Array.isArray(data.items) || !data.items.length) return null;

  const items = [];
  for (const rawItem of data.items.slice(0, 20)) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const path = typeof rawItem.path === 'string' ? rawItem.path.trim() : '';
    if (!path.startsWith('/')) continue;
    const kind = rawItem.kind === 'dir' ? 'dir' : 'file';
    const rawName = typeof rawItem.name === 'string' ? rawItem.name.trim() : '';
    const fallbackName = path.split('/').filter(Boolean).pop() || (kind === 'dir' ? 'archive.tar.gz' : 'download');
    const name = rawName && !rawName.includes('/') && !rawName.includes('\\') && rawName !== '.' && rawName !== '..'
      ? rawName
      : (kind === 'dir' ? `${fallbackName}.tar.gz` : fallbackName);
    const size = kind === 'file' && Number.isFinite(Number(rawItem.size)) && Number(rawItem.size) >= 0
      ? Math.floor(Number(rawItem.size))
      : null;
    items.push({ path, name, kind, size });
  }
  if (!items.length) return null;
  const cwd = typeof data.cwd === 'string' && data.cwd.startsWith('/') ? data.cwd : null;
  return { id, action: 'download', items, cwd };
}

export function collectPendingDownloadRequests(allTerminals, seenIds) {
  const pending = [];
  for (const term of allTerminals ?? []) {
    const raw = term?.labels?.[DOWNLOAD_FILE_LABEL];
    if (!raw) continue;
    const request = parseDownloadFileLabel(raw);
    if (!request || seenIds?.has(request.id)) continue;
    pending.push({ term, request });
  }
  return pending;
}
