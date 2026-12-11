import { buildLineOffsets, displayColumns, offsetToLine } from './git-info.js';

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;
const SPACE_CHAR_RE = /\s/u;

function expandTabs(text, column = 0, tabSize = 4) {
  const width = Math.max(1, Number(tabSize) || 4);
  const chunks = text.split('\t');
  let expanded = chunks[0];
  column += displayColumns(chunks[0]);
  for (const chunk of chunks.slice(1)) {
    const spaces = width - column % width;
    expanded += ' '.repeat(spaces) + chunk;
    column += spaces + displayColumns(chunk);
  }
  return { text: expanded, column };
}

// Built once per text snapshot. Queries only change the bounded match array.
export function buildFindDocument(text, offsets = buildLineOffsets(text), path = '', tabSize = 4, syntax = []) {
  const width = Math.max(1, Number(tabSize) || 4);
  const document = {
    text,
    offsets,
    syntax,
    path,
    tabSize: width,
    longest: 0,
    gutterChars: Math.max(3, String(offsets.length).length),
  };
  for (let i = 0; i < offsets.length; i++) {
    document.longest = Math.max(document.longest, expandTabs(findDocumentLine(document, i).text, 0, width).column);
  }
  return document;
}

export function findDocumentLine({ text, offsets }, index) {
  const start = offsets[index];
  const next = offsets[index + 1] ?? text.length;
  let end = index + 1 < offsets.length ? next - 1 : next;
  if (end > start && text[end - 1] === '\r') end--;
  return { start, end, next, text: text.slice(start, end) };
}

// Map a visual column (expanded tabs + display width) to a UTF-16 offset on `line`.
export function columnToLineOffset(line, visualCol, tabSize = 4) {
  if (!line || typeof line.text !== 'string') return 0;
  const target = Math.max(0, Number(visualCol) || 0);
  const width = Math.max(1, Number(tabSize) || 4);
  let col = 0;
  let i = 0;
  const text = line.text;
  while (i < text.length) {
    const cp = text.codePointAt(i);
    const step = cp > 0xffff ? 2 : 1;
    const ch = text.slice(i, i + step);
    const w = ch === '\t' ? (width - (col % width)) : Math.max(1, displayColumns(ch));
    if (target < col + w * 0.5) return line.start + i;
    col += w;
    i += step;
  }
  return line.end;
}

function charClass(ch) {
  if (!ch) return 'none';
  if (WORD_CHAR_RE.test(ch)) return 'word';
  if (SPACE_CHAR_RE.test(ch)) return 'space';
  return 'punct';
}

// Compute double-click word selection bounds in document UTF-16 offsets.
export function wordRangeAtOffset(line, offset) {
  if (!line || !line.text) return { start: line?.start ?? 0, end: line?.start ?? 0 };
  const text = line.text;
  const units = [];
  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i);
    const step = cp > 0xffff ? 2 : 1;
    units.push({ start: i, end: i + step, cls: charClass(text.slice(i, i + step)) });
    i += step;
  }
  if (!units.length) return { start: line.start, end: line.start };
  const local = Math.max(0, Math.min(text.length, (Number(offset) || line.start) - line.start));
  let idx = units.findIndex(u => local >= u.start && local < u.end);
  if (idx < 0) idx = units.length - 1;
  if (units[idx].cls !== 'word' && idx > 0 && local === units[idx].start && units[idx - 1].cls === 'word') {
    idx -= 1;
  }
  const cls = units[idx].cls;
  let lo = idx;
  let hi = idx;
  while (lo > 0 && units[lo - 1].cls === cls) lo--;
  while (hi + 1 < units.length && units[hi + 1].cls === cls) hi++;
  return { start: line.start + units[lo].start, end: line.start + units[hi].end };
}

// Compute viewport-aligned anchor lines and final selection range when exiting find view,
// so Editor remounts at the same visual vertical position without jumping up or down.
export function computeCloseFindAlignment({
  offsetY,
  viewportH,
  rowH,
  barH = 38,
  totalLines,
  openedLine = 0,
  currentRange = null,
  selection = null,
  lineOffsets = [0],
  softWrap = false,
}) {
  const count = Math.max(1, Number(totalLines) || lineOffsets.length || 1);
  const safeRowH = Math.max(1, Number(rowH) || 19);
  const safeOffsetY = Math.max(0, Number(offsetY) || 0);
  const safeViewportH = Math.max(safeRowH, Number(viewportH) || safeRowH);
  const safeBarH = Math.max(0, Number(barH) || 0);

  const findTopLine = Math.max(0, Math.min(count - 1, Math.round(safeOffsetY / safeRowH)));
  const barLines = Math.round(safeBarH / safeRowH);
  const editorVisibleLines = Math.max(1, Math.floor((safeViewportH + safeBarH) / safeRowH));

  let alignedTopLine = Math.max(0, findTopLine - barLines);
  const alignedBottomLine = Math.min(count - 1, alignedTopLine + editorVisibleLines - 1);
  if (alignedBottomLine === count - 1) {
    alignedTopLine = Math.max(0, count - editorVisibleLines);
  }

  const inViewport = range => {
    if (!range) return false;
    const lineIdx = offsetToLine(lineOffsets, Number(range.start) || 0) - 1;
    return lineIdx >= alignedTopLine && lineIdx <= alignedBottomLine;
  };

  let finalRange;
  if (selection && selection.end > selection.start && inViewport(selection)) {
    finalRange = { start: selection.start, end: selection.end };
  } else if (currentRange && inViewport(currentRange)) {
    finalRange = { start: currentRange.start, end: currentRange.end };
  } else {
    const centerLine = Math.min(count - 1, alignedTopLine + Math.floor(editorVisibleLines / 2));
    const start = lineOffsets[centerLine] ?? 0;
    finalRange = { start, end: start };
  }

  let anchorLines = [];
  if (count > editorVisibleLines) {
    const alignedCenter = Math.floor((alignedTopLine + alignedBottomLine) / 2);
    if (softWrap) {
      anchorLines = [alignedTopLine];
    } else if (alignedCenter >= (Number(openedLine) || 0) - 2) {
      anchorLines = alignedBottomLine === alignedTopLine
        ? [alignedTopLine]
        : [alignedBottomLine, alignedTopLine];
    } else {
      anchorLines = alignedBottomLine === alignedTopLine
        ? [alignedTopLine]
        : [alignedTopLine, alignedBottomLine];
    }
  }

  return { alignedTopLine, alignedBottomLine, anchorLines, finalRange };
}

// Only visible lines are segmented. Binary search avoids rescanning all 5,000
// matches for every virtual row; offsets stay in the original UTF-16 text.
export function findLineParts(line, matches, syntax = [], tabSize = 4, selection = null) {
  let lo = 0, hi = matches.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1, m = matches[mid];
    if (m.end < line.start || (m.end === line.start && m.start < m.end)) lo = mid + 1;
    else hi = mid;
  }
  let syntaxLo = 0, syntaxHi = syntax.length;
  while (syntaxLo < syntaxHi) {
    const mid = (syntaxLo + syntaxHi) >> 1;
    if (syntax[mid].end <= line.start) syntaxLo = mid + 1;
    else syntaxHi = mid;
  }
  const hasSelection = Boolean(selection && selection.end > selection.start && selection.end > line.start && selection.start < line.end);
  const selStart = hasSelection ? Math.max(line.start, selection.start) : -1;
  const selEnd = hasSelection ? Math.min(line.end, selection.end) : -1;

  const parts = [];
  let cursor = line.start, column = 0;
  const append = (text, matchIndex = -1, kind = null, bold = false, selected = false) => {
    if (!text) return;
    const expanded = expandTabs(text, column, tabSize);
    column = expanded.column;
    parts.push({
      text: expanded.text,
      matchIndex,
      ...(kind ? { kind } : {}),
      ...(bold ? { bold: true } : {}),
      ...(selected ? { selected: true } : {}),
    });
  };
  const appendRange = (start, end, matchIndex = -1) => {
    while (start < end) {
      while (syntaxLo < syntax.length && syntax[syntaxLo].end <= start) syntaxLo++;
      const span = syntax[syntaxLo];
      const inside = span && span.start <= start;
      let next = Math.min(end, span ? inside ? span.end : span.start : end);
      let selected = false;
      if (hasSelection) {
        if (start < selStart) {
          next = Math.min(next, selStart);
        } else if (start < selEnd) {
          next = Math.min(next, selEnd);
          selected = true;
        }
      }
      append(
        line.text.slice(start - line.start, next - line.start),
        matchIndex,
        inside ? span.kind : null,
        Boolean(inside && span.bold),
        selected,
      );
      start = next;
    }
  };
  for (let i = lo; i < matches.length; i++) {
    const m = matches[i];
    if (m.start >= line.next && !(line.next === line.end && m.start === line.end)) break;
    const start = Math.max(line.start, Math.min(line.end, m.start));
    const end = Math.max(start, Math.min(line.end, m.end));
    appendRange(cursor, start);
    if (start === end) append(m.start === m.end ? '│' : '↵', i);
    else appendRange(start, end, i);
    cursor = end;
  }
  appendRange(cursor, line.end);
  return parts;
}

function isPureAsciiPrintable(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

// Build either zero-stretch single-ShapedLine monospace layers (for pure ASCII lines,
// eliminating Taffy per-div integer width rounding) or minimally merged flex parts
// (for lines containing CJK/emoji wide glyphs).
export function buildFindLineRender(parts, { syntax = {}, defaultColor = '#ffffff', activeMatchIndex = -1 } = {}) {
  const styled = [];
  for (const part of parts) {
    if (!part?.text) continue;
    const color = syntax[part.kind] ?? defaultColor;
    const bold = part.kind === 'heading' || part.kind === 'strong' || Boolean(part.bold);
    const italic = part.kind === 'emphasis';
    const highlight = part.selected
      ? 'selection'
      : part.matchIndex >= 0
        ? (part.matchIndex === activeMatchIndex ? 'current' : 'match')
        : null;
    const prev = styled[styled.length - 1];
    // Whitespace has no ink, so merge unhighlighted spaces into an unhighlighted neighbor
    // to minimize separate flex boxes on non-ASCII lines too.
    const pureSpaces = !highlight && /^ +$/.test(part.text);
    if (prev && prev.highlight === highlight && (
      pureSpaces || (prev.color === color && prev.bold === bold && prev.italic === italic)
    )) {
      prev.text += part.text;
    } else {
      styled.push({ text: part.text, color, bold, italic, highlight, matchIndex: part.matchIndex });
    }
  }

  let totalLen = 0;
  let ascii = true;
  for (const item of styled) {
    totalLen += item.text.length;
    if (ascii && !isPureAsciiPrintable(item.text)) ascii = false;
  }

  if (!ascii || totalLen === 0) {
    return { mode: 'flex', parts: styled };
  }

  const highlights = [];
  const layerMap = new Map();
  let col = 0;
  for (const item of styled) {
    const len = item.text.length;
    if (item.highlight) {
      const prevHl = highlights[highlights.length - 1];
      if (prevHl && prevHl.kind === item.highlight && prevHl.col + prevHl.len === col) {
        prevHl.len += len;
      } else {
        highlights.push({ col, len, kind: item.highlight });
      }
    }
    if (item.text.trim().length > 0) {
      const key = `${item.color}|${item.bold ? 1 : 0}|${item.italic ? 1 : 0}`;
      let layer = layerMap.get(key);
      if (!layer) {
        layer = { color: item.color, bold: item.bold, italic: item.italic, chunks: [], len: 0 };
        layerMap.set(key, layer);
      }
      if (col > layer.len) layer.chunks.push(' '.repeat(col - layer.len));
      layer.chunks.push(item.text);
      layer.len = col + len;
    }
    col += len;
  }

  const layers = [];
  for (const layer of layerMap.values()) {
    layers.push({
      color: layer.color,
      bold: layer.bold,
      italic: layer.italic,
      text: layer.chunks.join('').replace(/ +$/, ''),
    });
  }
  return { mode: 'layered', totalCols: totalLen, highlights, layers };
}
