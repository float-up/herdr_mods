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

export function clipboardFingerprint(text) {
  if (typeof text !== 'string' || text.length === 0) return '';
  if (text.length <= 2048) return text;
  // Compact collision-resistant fingerprint so multi-MB clipboards are never retained in closure memory.
  let h1 = 2166136261;
  let h2 = 0x811c9dc5;
  const len = text.length;
  const step = Math.max(1, Math.floor(len / 512));
  for (let i = 0; i < len; i += step) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ (c + i), 2246822519);
  }
  return `\0fp:${len}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}:${text.slice(0, 64)}:${text.slice(-64)}`;
}

export function detectCopiedText({ currentClipboard, baselineClipboard, currentSelection, startSelection }) {
  if (typeof currentClipboard !== 'string' || currentClipboard.length === 0) return null;
  if (baselineClipboard && baselineClipboard.startsWith('\0fp:')) {
    if (clipboardFingerprint(currentClipboard) !== baselineClipboard) return currentClipboard;
  } else if (currentClipboard !== baselineClipboard) {
    return currentClipboard;
  }
  const curSel = selectionKey(currentSelection);
  if (curSel && curSel !== (startSelection ?? '')) return currentClipboard;
  return null;
}

export function formatCopyToast(text, maxPreviewChars = 48) {
  const raw = typeof text === 'string' ? text : '';
  const len = raw.length;
  let charCount = 0;
  let lineBreaks = 0;
  let trailingNewline = false;
  let preview = '';
  let previewChars = 0;
  let previewTruncated = false;
  let previewLineDone = false;
  let pendingSpace = false;

  for (let i = 0; i < len; i++) {
    const code = raw.charCodeAt(i);
    if (code === 13) {
      // CRLF or lone CR counts as a single newline.
      if (i + 1 < len && raw.charCodeAt(i + 1) === 10) i++;
      charCount++;
      lineBreaks++;
      trailingNewline = i === len - 1;
      if (previewChars > 0) previewLineDone = true;
      continue;
    }
    if (code === 10) {
      charCount++;
      lineBreaks++;
      trailingNewline = i === len - 1;
      if (previewChars > 0) previewLineDone = true;
      continue;
    }
    trailingNewline = false;
    // Count UTF-16 surrogate pairs as 1 Unicode code point (matching Array.from(str).length) with zero allocation.
    let cpEnd = i;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const low = raw.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) cpEnd = i + 1;
    }
    charCount++;

    if (!previewLineDone) {
      const isWs = code === 32 || code === 9 || code === 11 || code === 12 || code === 160 || code === 0x3000;
      if (isWs) {
        if (previewChars > 0) pendingSpace = true;
      } else {
        if (pendingSpace) {
          if (previewChars < maxPreviewChars) {
            preview += ' ';
            previewChars++;
          } else {
            previewTruncated = true;
            previewLineDone = true;
          }
          pendingSpace = false;
        }
        if (!previewLineDone) {
          if (previewChars < maxPreviewChars) {
            preview += cpEnd > i ? raw.slice(i, cpEnd + 1) : raw[i];
            previewChars++;
          } else {
            previewTruncated = true;
            previewLineDone = true;
          }
        }
      }
    }
    i = cpEnd;
  }

  if (previewTruncated && maxPreviewChars > 0) {
    // Drop the last collected code point to make room for '…'.
    const last = preview.charCodeAt(preview.length - 1);
    const drop = last >= 0xdc00 && last <= 0xdfff && preview.length >= 2 ? 2 : 1;
    preview = preview.slice(0, preview.length - drop) + '…';
  }

  const totalLines = lineBreaks + 1;
  const lineCount = trailingNewline ? Math.max(1, totalLines - 1) : totalLines;

  const title = lineCount > 1
    ? `${COPY_TOAST_TITLE_PREFIX} · ${lineCount} 行 (${charCount} 字)`
    : `${COPY_TOAST_TITLE_PREFIX} · ${charCount} 字`;

  return {
    title,
    ...(preview ? { body: preview } : {}),
    level: 'success',
    timeout: COPY_TOAST_TIMEOUT_MS,
  };
}
