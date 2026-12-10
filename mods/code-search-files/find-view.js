import { buildLineOffsets, displayColumns } from './git-info.js';
import { syntaxSpans } from './syntax.js';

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
export function buildFindDocument(text, offsets = buildLineOffsets(text), path = '', tabSize = 4) {
  const width = Math.max(1, Number(tabSize) || 4);
  const document = {
    text,
    offsets,
    syntax: syntaxSpans(text, path),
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

// Only visible lines are segmented. Binary search avoids rescanning all 5,000
// matches for every virtual row; offsets stay in the original UTF-16 text.
export function findLineParts(line, matches, syntax = [], tabSize = 4) {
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
  const parts = [];
  let cursor = line.start, column = 0;
  const append = (text, matchIndex = -1, kind = null, bold = false) => {
    if (!text) return;
    const expanded = expandTabs(text, column, tabSize);
    column = expanded.column;
    parts.push({ text: expanded.text, matchIndex, ...(kind ? { kind } : {}), ...(bold ? { bold: true } : {}) });
  };
  const appendRange = (start, end, matchIndex = -1) => {
    while (start < end) {
      while (syntaxLo < syntax.length && syntax[syntaxLo].end <= start) syntaxLo++;
      const span = syntax[syntaxLo];
      const inside = span && span.start <= start;
      const next = Math.min(end, span ? inside ? span.end : span.start : end);
      append(
        line.text.slice(start - line.start, next - line.start),
        matchIndex,
        inside ? span.kind : null,
        Boolean(inside && span.bold),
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
