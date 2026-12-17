// Persist only successful Quick Open destinations, never queries or file contents.
export const RECENT_FILES_KEY = 'file-search.recent-files.v1';
export const MAX_RECENT_FILES = 200;
export const MAX_SHOWN_RECENT_FILES = 50;

export function recentFile(value) {
  if (!value || typeof value.space !== 'string' || !value.space
      || (value.on != null && typeof value.on !== 'string')
      || typeof value.root !== 'string' || !value.root.startsWith('/')
      || typeof value.path !== 'string' || !value.path || value.path.startsWith('/')) return null;
  const root = value.root.replace(/\/+$/, '') || '/';
  const path = value.path.replace(/^\.\//, '');
  if (!path || path.split('/').some(p => p === '..' || p === '.' || !p)
      || [root, path, value.space, value.on ?? ''].some(s => s.length > 4096 || s.includes('\0'))) return null;
  return { on: value.on ?? null, space: value.space, root, path };
}

const identity = entry => `${entry.on ?? ''}\0${entry.space}\0${entry.root}\0${entry.path}`;

export function normalizeRecentFiles(value) {
  const entries = [], seen = new Set();
  if (!Array.isArray(value)) return entries;
  const limit = Math.min(value.length, MAX_RECENT_FILES);
  for (let i = 0; i < limit; i++) {
    const entry = recentFile(value[i]);
    if (!entry) continue;
    const key = identity(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  return entries;
}

export function rememberRecentFile(value, destination) {
  const entry = recentFile(destination), entries = normalizeRecentFiles(value);
  if (!entry) return entries;
  const targetKey = identity(entry);
  const out = [entry];
  for (let i = 0; i < entries.length && out.length < MAX_RECENT_FILES; i++) {
    if (identity(entries[i]) !== targetKey) out.push(entries[i]);
  }
  return out;
}

export function recentFileRows(value, target) {
  const root = target.root?.trim().replace(/\/+$/, '') || '/';
  return normalizeRecentFiles(value).filter(entry => entry.on === (target.on ?? null)
    && entry.space === target.space && entry.root === root)
    .slice(0, MAX_SHOWN_RECENT_FILES).map(entry => ({ path: entry.path, line: 1, column: 1 }));
}

// Files calls this only after opening successfully (including an already-open editor).
export function openedRecentFile(request, path, on) {
  const entry = recentFile(request?.recentFile);
  if (!entry || entry.space !== request.space || entry.on !== (on ?? null)) return null;
  return `${entry.root === '/' ? '' : entry.root}/${entry.path}` === path ? entry : null;
}
