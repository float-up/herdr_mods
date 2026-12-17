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

/** Count Unicode code points without allocating an Array via Array.from(). */
export function countCodePoints(text) {
  const s = String(text ?? '');
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    count++;
  }
  return count;
}

/** Slice the first `maxPoints` Unicode code points without allocating an Array. */
function sliceCodePoints(s, maxPoints) {
  if (s.length <= maxPoints) return s;
  let count = 0;
  let i = 0;
  while (i < s.length && count < maxPoints) {
    const code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    i++;
    count++;
  }
  return s.slice(0, i);
}

/** The note's first line (leading blank lines skipped), raw. O(first-line) without splitting whole text. */
export function firstLine(text) {
  const s = String(text ?? '');
  let pos = 0;
  const len = s.length;
  while (pos < len) {
    let nl = s.indexOf('\n', pos);
    if (nl < 0) nl = len;
    const end = nl > pos && s.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
    const trimmed = s.slice(pos, end).trim();
    if (trimmed) return trimmed;
    pos = nl + 1;
  }
  return '';
}

/** First 45 characters (code points) of the first line, safe for macOS/Linux file names. */
export function noteTitle(text) {
  const cleaned = firstLine(text)
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const title = sliceCodePoints(cleaned, TITLE_CHARS).trim().replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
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

/** Body preview: lines after the first non-empty one, bounded without splitting whole text. */
export function previewBody(text, maxLines = 7, maxChars = 360) {
  const s = String(text ?? '');
  const len = s.length;
  let pos = 0;
  let foundFirst = false;
  while (pos < len) {
    let nl = s.indexOf('\n', pos);
    if (nl < 0) nl = len;
    const end = nl > pos && s.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
    if (s.slice(pos, end).trim()) {
      pos = nl + 1;
      foundFirst = true;
      break;
    }
    pos = nl + 1;
  }
  if (!foundFirst || pos >= len) return '';
  // Skip a single leading blank line after the title (matches original `.replace(/^\s*\n/, '')`).
  {
    let nl = s.indexOf('\n', pos);
    if (nl >= 0) {
      const end = nl > pos && s.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
      if (!s.slice(pos, end).trim()) pos = nl + 1;
    }
  }
  if (pos >= len) return '';
  const collected = [];
  let remaining = maxChars;
  let truncated = false;
  while (pos < len && collected.length < maxLines) {
    let nl = s.indexOf('\n', pos);
    const hasMore = nl >= 0;
    if (nl < 0) nl = len;
    const end = nl > pos && s.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
    const line = s.slice(pos, end);
    const sepCost = collected.length > 0 ? 1 : 0;
    if (remaining - sepCost <= 0) {
      truncated = true;
      break;
    }
    const lineBudget = remaining - sepCost;
    const clippedLine = sliceCodePoints(line, lineBudget);
    collected.push(clippedLine);
    remaining -= sepCost + countCodePoints(clippedLine);
    if (clippedLine.length < line.length) {
      truncated = true;
      break;
    }
    pos = nl + 1;
    if (collected.length === maxLines && hasMore && pos <= len) {
      if (pos < len || s.charCodeAt(len - 1) === 10) truncated = true;
      break;
    }
  }
  return collected.join('\n') + (truncated ? '…' : '');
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
