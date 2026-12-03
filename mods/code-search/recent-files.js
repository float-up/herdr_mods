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

const identity = entry => JSON.stringify([entry.on, entry.space, entry.root, entry.path]);

export function normalizeRecentFiles(value) {
  const entries = [], seen = new Set();
  for (const raw of Array.isArray(value) ? value.slice(0, MAX_RECENT_FILES) : []) {
    const entry = recentFile(raw);
    if (!entry || seen.has(identity(entry))) continue;
    seen.add(identity(entry)); entries.push(entry);
  }
  return entries;
}

export function rememberRecentFile(value, destination) {
  const entry = recentFile(destination), entries = normalizeRecentFiles(value);
  if (!entry) return entries;
  return [entry, ...entries.filter(old => identity(old) !== identity(entry))].slice(0, MAX_RECENT_FILES);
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
