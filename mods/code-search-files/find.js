export const MAX_FIND_MATCHES = 5000;
export const MAX_SEED_QUERY_LEN = 120;

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isWordChar(ch) {
  return Boolean(ch) && WORD_CHAR_RE.test(ch);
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
      const firstChar = charAt(matchedText, 0);
      const lastChar = charBefore(matchedText, matchedText.length);
      if (isWordChar(firstChar) && start > 0 && isWordChar(charBefore(source, start))) {
        accept = false;
      }
      if (accept && isWordChar(lastChar) && end < source.length && isWordChar(charAt(source, end))) {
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
