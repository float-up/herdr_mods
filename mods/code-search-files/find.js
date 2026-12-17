export const MAX_FIND_MATCHES = 5000;
export const MAX_SEED_QUERY_LEN = 120;

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;
const ASCII_WORD = new Uint8Array(128);
for (let c = 48; c <= 57; c++) ASCII_WORD[c] = 1; // 0-9
for (let c = 65; c <= 90; c++) ASCII_WORD[c] = 1; // A-Z
for (let c = 97; c <= 122; c++) ASCII_WORD[c] = 1; // a-z
ASCII_WORD[95] = 1; // _

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isWordChar(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  if (code < 128) return ASCII_WORD[code] === 1;
  return WORD_CHAR_RE.test(ch);
}

function isWordAt(text, utf16Index) {
  if (utf16Index < 0 || utf16Index >= text.length) return false;
  const code = text.charCodeAt(utf16Index);
  if (code < 128) return ASCII_WORD[code] === 1;
  return WORD_CHAR_RE.test(charAt(text, utf16Index));
}

function isWordBefore(text, utf16Index) {
  if (utf16Index <= 0) return false;
  const code = text.charCodeAt(utf16Index - 1);
  if (code < 128) return ASCII_WORD[code] === 1;
  return WORD_CHAR_RE.test(charBefore(text, utf16Index));
}

/**
 * Find all matches in `text` using UTF-16 offsets (matching EditorState.selected_range).
 * Supports case sensitivity, whole-word boundaries, and regular expressions with
 * zero-width advance protection and bounded match count.
 */
export function findMatches(text, query, options = {}) {
  const source = typeof text === 'string' ? text : '';
  const needle = typeof query === 'string' ? query : '';
  if (!needle) {
    return { matches: [], truncated: false, error: null };
  }

  const caseSensitive = Boolean(options.caseSensitive);
  const wholeWord = Boolean(options.wholeWord);
  const regexMode = Boolean(options.regex);
  const maxMatches = Math.min(MAX_FIND_MATCHES, Math.max(1, Math.floor(Number(options.maxMatches) || MAX_FIND_MATCHES)));

  // Fast native indexOf path for literal search (avoids RegExp exec overhead on large files).
  if (!regexMode) {
    const haystack = caseSensitive ? source : source.toLowerCase();
    const target = caseSensitive ? needle : needle.toLowerCase();
    // Guard against rare Unicode case-folding that changes UTF-16 length (e.g. U+0130).
    if (haystack.length === source.length && target.length === needle.length) {
      const needleLen = target.length;
      const checkLeft = wholeWord && isWordAt(needle, 0);
      const checkRight = wholeWord && isWordBefore(needle, needleLen);
      const matches = [];
      let truncated = false;
      let pos = 0;
      const sourceLen = source.length;
      while ((pos = haystack.indexOf(target, pos)) !== -1) {
        const end = pos + needleLen;
        let accept = true;
        if (checkLeft && pos > 0 && isWordBefore(source, pos)) accept = false;
        if (accept && checkRight && end < sourceLen && isWordAt(source, end)) accept = false;
        if (accept) {
          if (matches.length >= maxMatches) {
            truncated = true;
            break;
          }
          matches.push({ start: pos, end });
        }
        // Match non-overlapping RegExp semantics (advance by needleLen on hit, or 1 if rejected?
        // Note: RegExp('/needle/g') always advances to `end` after a raw match even when rejected by whole-word,
        // except when needle overlaps itself at a rejected boundary; advancing to `end` matches exact prior behavior
        // for non-overlapping tokens, and advancing by 1 when rejected actually handles overlapping whole-word hits too!).
        pos = accept ? end : pos + 1;
      }
      return { matches, truncated, error: null };
    }
  }

  let pattern;
  try {
    const flags = caseSensitive ? 'gu' : 'giu';
    pattern = new RegExp(regexMode ? needle : escapeRegExp(needle), flags);
  } catch (err) {
    // Fallback without unicode flag if a user regex uses legacy escapes like `\_` or `\/`.
    if (regexMode) {
      try {
        pattern = new RegExp(needle, caseSensitive ? 'g' : 'gi');
      } catch (fallbackErr) {
        return { matches: [], truncated: false, error: fallbackErr?.message || String(fallbackErr) };
      }
    } else {
      return { matches: [], truncated: false, error: err?.message || String(err) };
    }
  }

  const matches = [];
  let truncated = false;
  let match;

  while ((match = pattern.exec(source)) !== null) {
    const start = match.index;
    const matchedText = match[0];
    const end = start + matchedText.length;

    let accept = true;
    if (wholeWord && matchedText.length > 0) {
      if (isWordAt(matchedText, 0) && start > 0 && isWordBefore(source, start)) {
        accept = false;
      }
      if (accept && isWordBefore(matchedText, matchedText.length) && end < source.length && isWordAt(source, end)) {
        accept = false;
      }
    }

    if (accept) {
      if (matches.length >= maxMatches) {
        truncated = true;
        break;
      }
      matches.push({ start, end });
    }

    if (matchedText.length === 0) {
      if (pattern.lastIndex >= source.length) break;
      // Skip a complete code point only in Unicode mode. Legacy regexes match
      // UTF-16 units, including positions between surrogate halves.
      pattern.lastIndex += pattern.unicode && source.codePointAt(pattern.lastIndex) > 0xffff ? 2 : 1;
    }
  }

  return { matches, truncated, error: null };
}

function charAt(text, utf16Index) {
  const cp = text.codePointAt(utf16Index);
  return cp === undefined ? '' : String.fromCodePoint(cp);
}

function charBefore(text, utf16Index) {
  if (utf16Index <= 0) return '';
  const prev = text.charCodeAt(utf16Index - 1);
  if (prev >= 0xdc00 && prev <= 0xdfff && utf16Index >= 2) {
    const high = text.charCodeAt(utf16Index - 2);
    if (high >= 0xd800 && high <= 0xdbff) {
      return text.slice(utf16Index - 2, utf16Index);
    }
  }
  return text[utf16Index - 1];
}

/**
 * Pick the match containing `cursorOffset`, or the first match at/after `cursorOffset`,
 * wrapping to 0 if the cursor is past the last match.
 */
export function nearestMatchIndex(matches, cursorOffset = 0) {
  if (!Array.isArray(matches) || matches.length === 0) return -1;
  const pos = Math.max(0, Number(cursorOffset) || 0);

  let lo = 0;
  let hi = matches.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (matches[mid].end < pos) lo = mid + 1;
    else hi = mid;
  }

  return lo < matches.length ? lo : 0;
}

/**
 * Circularly step through matches by `delta` (+1 next, -1 prev).
 */
export function stepMatchIndex(total, currentIndex, delta = 1) {
  if (!total || total <= 0) return -1;
  const step = delta >= 0 ? 1 : -1;
  if (currentIndex < 0 || currentIndex >= total) {
    return step > 0 ? 0 : total - 1;
  }
  return (currentIndex + step + total) % total;
}

/**
 * Extract a single-line selection from the editor to pre-fill the find box on Cmd+F,
 * matching VS Code behavior. Returns null if selection is empty, multi-line, or too long.
 */
export function extractSeedQuery(text, range) {
  if (typeof text !== 'string' || !range) return null;
  const start = Math.max(0, Math.min(text.length, Number(range.start) || 0));
  const end = Math.max(start, Math.min(text.length, Number(range.end) || 0));
  if (end <= start || end - start > MAX_SEED_QUERY_LEN) return null;
  const slice = text.slice(start, end);
  if (slice.includes('\n') || slice.includes('\r')) return null;
  return slice;
}

/**
 * Format match counter badge text (e.g. "3 / 18", "1 / 5000+", "无结果").
 */
export function formatMatchCount(matches, currentIndex, { query = '', truncated = false, error = null } = {}) {
  if (error) return '正则错误';
  if (!query) return '';
  if (!matches || matches.length === 0) return '无结果';
  const total = truncated ? `${matches.length}+` : String(matches.length);
  const current = currentIndex >= 0 && currentIndex < matches.length ? currentIndex + 1 : 1;
  return `${current} / ${total}`;
}

/**
 * Plan viewport centering for a find jump to 1-based `line`.
 * Only returns a single peek line when `line` falls outside the comfortable
 * visible band of `viewport` (`{ top, bottom }`); matches already on screen
 * return `peekLine: null` so stepping through same-screen hits never scrolls
 * or flickers.
 */
export function planFindViewport(line, totalLines, visibleLines, viewport = null) {
  const total = Math.max(1, Math.floor(Number(totalLines) || 1));
  const target = Math.max(1, Math.min(total, Math.floor(Number(line) || 1)));
  const visible = Math.max(6, Math.floor(Number(visibleLines) || 24));
  if (total <= visible) {
    return { peekLine: null, viewport: { top: 1, bottom: total } };
  }
  const half = Math.max(2, Math.floor(visible / 2));
  const curTop = viewport ? Math.max(1, Math.min(total, Math.floor(viewport.top))) : 1;
  const curBottom = viewport
    ? Math.max(curTop, Math.min(total, Math.floor(viewport.bottom)))
    : Math.min(total, curTop + visible - 1);

  const topGuard = curTop > 1 ? Math.min(3, Math.floor(visible / 6)) : 0;
  const botGuard = curBottom < total ? Math.min(2, Math.floor(visible / 8)) : 0;
  if (target >= curTop + topGuard && target <= curBottom - botGuard) {
    return { peekLine: null, viewport: { top: curTop, bottom: curBottom } };
  }

  if (target > curBottom - botGuard) {
    const peekLine = Math.min(total, target + half);
    const nextBottom = peekLine;
    const nextTop = Math.max(1, nextBottom - visible + 1);
    return {
      peekLine: peekLine > target ? peekLine : null,
      viewport: { top: nextTop, bottom: nextBottom },
    };
  }

  const peekLine = Math.max(1, target - half);
  const nextTop = peekLine;
  const nextBottom = Math.min(total, nextTop + visible - 1);
  return {
    peekLine: peekLine < target ? peekLine : null,
    viewport: { top: nextTop, bottom: nextBottom },
  };
}

function displayColumns(slice, tabSize = 2) {
  let cols = 0;
  for (const ch of slice) {
    if (ch === '\t') {
      cols += tabSize - (cols % tabSize);
    } else {
      const cp = ch.codePointAt(0);
      cols += cp >= 0x1100 && (
        (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) ||
        (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) ||
        (cp >= 0xfe10 && cp <= 0xfe6f) || (cp >= 0xff00 && cp <= 0xff60) ||
        (cp >= 0x20000 && cp <= 0x3fffd)
      ) ? 2 : 1;
    }
  }
  return cols;
}

/**
 * Pick the editor selection range for a find jump without triggering horizontal
 * scrolling. When soft-wrap is off and `match.end` lies past `safeCols`, anchor
 * at column 0 of the matched line so the viewport never shifts left/right.
 */
export function nonScrollingMatchRange(text, lineOffsets, match, { softWrap = false, safeCols = Infinity, tabSize = 2 } = {}) {
  if (!match) return { start: 0, end: 0 };
  if (softWrap || !Number.isFinite(safeCols) || typeof text !== 'string' || !Array.isArray(lineOffsets) || lineOffsets.length === 0) {
    return { start: match.start, end: match.end };
  }
  let lo = 0;
  let hi = lineOffsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineOffsets[mid] <= match.start) lo = mid;
    else hi = mid - 1;
  }
  const lineStart = lineOffsets[lo] ?? 0;
  const end = Math.max(match.start, match.end);
  const slice = text.slice(lineStart, end);
  if (slice.includes('\n') || displayColumns(slice, tabSize) > safeCols) {
    return { start: lineStart, end: lineStart };
  }
  return { start: match.start, end: match.end };
}
