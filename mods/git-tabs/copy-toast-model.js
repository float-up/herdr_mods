// Pure helpers for terminal copy-on-select toast detection and formatting.

export const DRAG_THRESHOLD_PX = 4;
export const DOUBLE_CLICK_BASELINE_WINDOW_MS = 800;
export const CLIPBOARD_CHECK_DELAYS_MS = [25, 65, 110, 180, 260];
export const COPY_TOAST_TIMEOUT_MS = 1600;
export const COPY_TOAST_TITLE_PREFIX = '已复制';

export function selectionKey(selection) {
  if (!selection || !selection.start || !selection.end) return '';
  return `${selection.start.row}:${selection.start.col}-${selection.end.row}:${selection.end.col}`;
}

export function isPointInsideBounds(localPos, bounds) {
  if (!localPos || !bounds) return false;
  const width = Number(bounds.width ?? 0);
  const height = Number(bounds.height ?? 0);
  if (width <= 0 || height <= 0) return false;
  return localPos.x >= 0 && localPos.x <= width && localPos.y >= 0 && localPos.y <= height;
}

export function movedEnough(startX, startY, x, y, threshold = DRAG_THRESHOLD_PX) {
  if (!Number.isFinite(startX) || !Number.isFinite(startY) || !Number.isFinite(x) || !Number.isFinite(y)) {
    return false;
  }
  return Math.hypot(x - startX, y - startY) >= threshold;
}

export function isSelectionReleaseGesture(press, releaseEvent) {
  if (!press?.active) return false;
  if (press.moved) return true;
  const pressClicks = Number(press.clickCount ?? 1);
  const releaseClicks = Number(releaseEvent?.click_count ?? 1);
  if (pressClicks >= 2 || releaseClicks >= 2) return true;
  if (press.shift || Boolean(releaseEvent?.modifiers?.shift)) return true;
  return false;
}

export function canShowCopyToast(win, focusedState) {
  if (!focusedState?.terminal) return false;
  if (!win || typeof win !== 'object') return false;
  return win.active !== false && win.visible !== false;
}

export function detectCopiedText({ currentClipboard, baselineClipboard, currentSelection, startSelection }) {
  if (typeof currentClipboard !== 'string' || currentClipboard.length === 0) return null;
  if (currentClipboard !== baselineClipboard) return currentClipboard;
  const curSel = selectionKey(currentSelection);
  if (curSel && curSel !== (startSelection ?? '')) return currentClipboard;
  return null;
}

export function formatCopyToast(text, maxPreviewChars = 48) {
  const raw = typeof text === 'string' ? text : '';
  const normalized = raw.replace(/\r\n?/g, '\n');
  const charCount = Array.from(normalized).length;
  const lines = normalized.split('\n');
  const nonEmptyLines = lines.map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const lineCount = normalized.endsWith('\n') ? Math.max(1, lines.length - 1) : lines.length;

  const title = lineCount > 1
    ? `${COPY_TOAST_TITLE_PREFIX} · ${lineCount} 行 (${charCount} 字)`
    : `${COPY_TOAST_TITLE_PREFIX} · ${charCount} 字`;

  let preview = nonEmptyLines[0] ?? '';
  const chars = Array.from(preview);
  if (chars.length > maxPreviewChars) {
    preview = chars.slice(0, maxPreviewChars - 1).join('') + '…';
  }

  return {
    title,
    ...(preview ? { body: preview } : {}),
    level: 'success',
    timeout: COPY_TOAST_TIMEOUT_MS,
  };
}
