// Pure external-change detection, cursor remapping, and remote stat probe
// helpers for code-search-files. Zero GPUI/Node imports.

import { offsetToLine } from './git-info.js';

export const REMOTE_SYNC_INTERVAL_MS = 2000;
export const LOCAL_WATCH_FALLBACK_INTERVAL_MS = 5000;
export const LOCAL_NOWATCH_INTERVAL_MS = 2000;
export const MAX_SYNC_BACKOFF_MS = 15000;

function stripTrailingSlash(path) {
  if (!path || typeof path !== 'string') return '';
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

function baseNameOf(path) {
  const s = stripTrailingSlash(path);
  const idx = s.lastIndexOf('/');
  return idx >= 0 ? s.slice(idx + 1) : s;
}

function parentDirOf(path) {
  const s = stripTrailingSlash(path);
  const idx = s.lastIndexOf('/');
  if (idx < 0) return '';
  return idx === 0 ? '/' : s.slice(0, idx);
}

/**
 * Returns true if a watchFolder() event batch could affect `filePath`.
 * `watchFolder` returns absolute paths; a batch containing the watched root
 * (or an ancestor directory) means refresh everything under it.
 * Also handles symlinked directories (e.g. macOS `/tmp` -> `/private/tmp`
 * where FSEvents emits canonical paths) when watching the file's parent dir.
 */
export function watchBatchMatchesFile(paths, filePath, watchedDir = null) {
  if (!Array.isArray(paths) || !paths.length || !filePath) return false;
  const target = stripTrailingSlash(filePath);
  const root = watchedDir ? stripTrailingSlash(watchedDir) : null;
  const isParentWatch = Boolean(root && parentDirOf(target) === root);
  const targetBase = isParentWatch ? baseNameOf(target) : null;
  const rootBase = isParentWatch ? baseNameOf(root) : null;
  for (const raw of paths) {
    if (typeof raw !== 'string' || !raw) continue;
    const p = stripTrailingSlash(raw);
    if (p === target) return true;
    if (root && p === root) return true;
    if (p === '/' || target.startsWith(`${p}/`)) return true;
    if (isParentWatch) {
      const pBase = baseNameOf(p);
      if (pBase === targetBase || (rootBase && pBase === rootBase)) return true;
    }
  }
  return false;
}

function lineLengthAt(text, lineOffsets, line) {
  const idx = Math.max(0, Math.min(lineOffsets.length - 1, line - 1));
  const start = lineOffsets[idx] ?? 0;
  const rawEnd = idx + 1 < lineOffsets.length ? lineOffsets[idx + 1] : text.length;
  let end = rawEnd;
  if (end > start && text.charCodeAt(end - 1) === 10) end--;
  if (end > start && text.charCodeAt(end - 1) === 13) end--;
  return Math.max(0, end - start);
}

function offsetToLineCol(oldLineOffsets, offset) {
  const clamped = Math.max(0, Number(offset) || 0);
  const line = offsetToLine(oldLineOffsets, clamped);
  const lineStart = oldLineOffsets[Math.max(0, line - 1)] ?? 0;
  return { line, col: Math.max(0, clamped - lineStart) };
}

function lineColToOffset(newText, newLineOffsets, line, col) {
  const totalLines = Math.max(1, newLineOffsets.length);
  const clampedLine = Math.max(1, Math.min(totalLines, line));
  const lineStart = newLineOffsets[clampedLine - 1] ?? 0;
  const maxCol = lineLengthAt(newText, newLineOffsets, clampedLine);
  const clampedCol = Math.max(0, Math.min(maxCol, col));
  return Math.min(newText.length, lineStart + clampedCol);
}

/**
 * Maps an editor UTF-16 selection range from oldText to newText by preserving
 * (line, col) positions clamped to the new document bounds.
 */
export function remapCursorRange(oldText, oldLineOffsets, oldRange, newText, newLineOffsets) {
  const safeOldOffsets = Array.isArray(oldLineOffsets) && oldLineOffsets.length ? oldLineOffsets : [0];
  const safeNewOffsets = Array.isArray(newLineOffsets) && newLineOffsets.length ? newLineOffsets : [0];
  const startOff = Math.max(0, Math.min((oldText ?? '').length, Number(oldRange?.start) || 0));
  const endOff = Math.max(startOff, Math.min((oldText ?? '').length, Number(oldRange?.end) ?? startOff));

  const startLC = offsetToLineCol(safeOldOffsets, startOff);
  const newStart = lineColToOffset(newText, safeNewOffsets, startLC.line, startLC.col);

  let newEnd = newStart;
  if (endOff !== startOff) {
    const endLC = offsetToLineCol(safeOldOffsets, endOff);
    newEnd = Math.max(newStart, lineColToOffset(newText, safeNewOffsets, endLC.line, endLC.col));
  }

  const cursorLine = offsetToLine(safeNewOffsets, newStart);
  return { start: newStart, end: newEnd, cursorLine };
}

/**
 * Decides how to reconcile an editor buffer with freshly read disk content.
 */
export function classifyDiskChange({
  savedText,
  currentText,
  dirty,
  diskText,
  dismissedExternalText = null,
}) {
  if (diskText === null || diskText === undefined) {
    return { action: 'deleted' };
  }
  if (diskText.includes('\0')) {
    return { action: 'binary' };
  }
  if (diskText === savedText) {
    return { action: 'noop' };
  }
  if (!dirty) {
    return { action: 'auto-reload' };
  }
  if (diskText === currentText) {
    return { action: 'converged' };
  }
  if (dismissedExternalText !== null && diskText === dismissedExternalText) {
    return { action: 'keep-dismissed' };
  }
  return { action: 'conflict' };
}

const REMOTE_STAT_SCRIPT = [
  'p="$1"',
  'if [ ! -e "$p" ]; then printf "MISSING\\n"; exit 0; fi',
  'if out=$(stat -L -c "%Y %y %s %i" -- "$p" 2>/dev/null); then printf "OK %s\\n" "$out"',
  'elif out=$(stat -L -f "%Fm %z %i" -- "$p" 2>/dev/null); then printf "OK %s\\n" "$out"',
  'elif out=$(stat -L -f "%m %z %i" -- "$p" 2>/dev/null); then printf "OK %s\\n" "$out"',
  'else printf "UNSUPPORTED\\n"; fi',
].join('; ');

/**
 * Lightweight remote file metadata probe for SSH buffers.
 * Avoids transferring full file contents over SSH when nothing changed.
 */
export async function probeRemoteFileStat(path, on, { exec }) {
  if (!path || !exec) return { kind: 'unsupported' };
  try {
    const res = await exec('sh', ['-c', REMOTE_STAT_SCRIPT, 'herdr-stat', path], { on, timeout: 4000 });
    if (!res || res.code !== 0) return { kind: 'error' };
    const out = (res.stdout ?? '').trim();
    if (out === 'MISSING') return { kind: 'missing' };
    if (out.startsWith('OK ')) {
      const sig = out.slice(3).trim();
      if (sig) return { kind: 'stat', sig };
    }
    return { kind: 'unsupported' };
  } catch {
    return { kind: 'error' };
  }
}
