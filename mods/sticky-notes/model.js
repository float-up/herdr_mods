// Pure helpers for the sticky-notes mod: file naming, index parsing and grid sizing.

export const TITLE_CHARS = 45;
export const MAX_NOTES = 300;
export const NOTE_EXTENSION = '.txt';
export const COLORS = ['#f2c94c', '#6fcf97', '#56ccf2', '#eb8fb5', '#bb9af7', '#f2994a'];

const pad = value => String(value).padStart(2, '0');

/** Local calendar date, YYYY-MM-DD. */
export function dateStamp(ms) {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The note's first line (leading blank lines skipped), raw. */
export function firstLine(text) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (line.trim()) return line.trim();
  }
  return '';
}

/** First 45 characters (code points) of the first line, safe for macOS/Linux file names. */
export function noteTitle(text) {
  const cleaned = firstLine(text)
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const title = Array.from(cleaned).slice(0, TITLE_CHARS).join('').trim().replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  return title || '便签';
}

/** `<首行45字>_<YYYY-MM-DD>[ (n)].txt` */
export function noteFileName(text, createdMs, attempt = 1) {
  const suffix = attempt > 1 ? ` (${attempt})` : '';
  return `${noteTitle(text)}_${dateStamp(createdMs)}${suffix}${NOTE_EXTENSION}`;
}

export function baseName(path) {
  return String(path ?? '').split('/').pop();
}

export function dirName(path) {
  const parts = String(path ?? '').split('/');
  parts.pop();
  return parts.join('/') || '/';
}

/** True when `path` already carries the name this text would get (any collision suffix). */
export function nameMatches(path, text, createdMs) {
  const name = baseName(path);
  const stem = noteFileName(text, createdMs).slice(0, -NOTE_EXTENSION.length);
  if (name === `${stem}${NOTE_EXTENSION}`) return true;
  return name.startsWith(`${stem} (`) && /^ \(\d+\)\.txt$/.test(name.slice(stem.length));
}

/** Validated note index from index.json; legacy entries have no space. */
export function parseIndex(raw) {
  let value;
  try { value = JSON.parse(raw ?? '[]'); } catch { return []; }
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const notes = [];
  for (const item of value) {
    if (!item || typeof item.path !== 'string' || !item.path.startsWith('/') || seen.has(item.path)) continue;
    seen.add(item.path);
    notes.push({
      id: typeof item.id === 'string' ? item.id : `n${notes.length}-${Date.now()}`,
      path: item.path,
      space: typeof item.space === 'string' && item.space ? item.space : null,
      spaceName: typeof item.spaceName === 'string' ? item.spaceName : '',
      created: Number.isFinite(item.created) ? item.created : Date.now(),
      updated: Number.isFinite(item.updated) ? item.updated : Number.isFinite(item.created) ? item.created : Date.now(),
      color: Number.isInteger(item.color) ? item.color % COLORS.length : 0,
    });
    if (notes.length >= MAX_NOTES) break;
  }
  return notes;
}

export function serializeIndex(notes) {
  return JSON.stringify(notes.filter(note => note.path).slice(0, MAX_NOTES)
    .map(({ id, path, created, updated, color, space, spaceName }) => ({ id, path, created, updated, color, space, spaceName })));
}

/** Column count and card width that fill `width` with cards of at least `min` px. */
export function gridColumns(width, min = 240, gap = 14) {
  const usable = Math.max(min, width);
  const columns = Math.max(1, Math.floor((usable + gap) / (min + gap)));
  return { columns, cardWidth: Math.floor((usable - gap * (columns - 1)) / columns) };
}

/** 2D grid keyboard navigation for sticky-notes cards (index 0 is New Note, 1..n are notes). */
export function moveGridSelection(current, key, total, columns) {
  if (total <= 0) return 0;
  const cols = Math.max(1, Number(columns) || 1);
  const idx = Math.max(0, Math.min(total - 1, Number(current) || 0));
  if (key === 'left' || key === 'h') return Math.max(0, idx - 1);
  if (key === 'right' || key === 'l') return Math.min(total - 1, idx + 1);
  if (key === 'up' || key === 'k') return idx >= cols ? idx - cols : idx;
  if (key === 'down' || key === 'j') {
    if (idx + cols < total) return idx + cols;
    const currentRow = Math.floor(idx / cols);
    const lastRow = Math.floor((total - 1) / cols);
    return currentRow < lastRow ? total - 1 : idx;
  }
  if (key === 'home') return 0;
  if (key === 'end') return total - 1;
  return idx;
}

/** Body preview: lines after the first non-empty one, bounded. */
export function previewBody(text, maxLines = 7, maxChars = 360) {
  const lines = String(text ?? '').split(/\r?\n/);
  const start = lines.findIndex(line => line.trim());
  if (start < 0) return '';
  const body = lines.slice(start + 1).join('\n').replace(/^\s*\n/, '');
  const clipped = Array.from(body.split('\n').slice(0, maxLines).join('\n')).slice(0, maxChars).join('');
  return clipped + (clipped.length < body.length ? '…' : '');
}

export function relativeTime(ms, now = Date.now()) {
  const seconds = Math.max(0, Math.round((now - ms) / 1000));
  if (seconds < 60) return '刚刚';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  if (seconds < 86400 * 7) return `${Math.floor(seconds / 86400)} 天前`;
  return dateStamp(ms);
}

/** Assign only legacy notes, once; never infer ownership from a mutable name/cwd. */
export function assignLegacySpace(notes, space) {
  if (!space?.id) return false;
  let changed = false;
  for (const note of notes) {
    if (note.space) continue;
    note.space = space.id;
    note.spaceName = space.name || space.id;
    changed = true;
  }
  return changed;
}

export function visibleNotes(notes, spaceId, showOtherSpaces = false) {
  return notes.filter(note => note.path && (showOtherSpaces || note.space === spaceId))
    .sort((a, b) => b.updated - a.updated);
}
