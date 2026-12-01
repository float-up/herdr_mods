// ripgrep columns are UTF-8 bytes; EditorState selections are UTF-16 offsets.
export function matchRange(text, line, column) {
  let start = 0;
  for (let n = 1; n < line; n++) {
    const end = text.indexOf('\n', start);
    if (end < 0) return { start: text.length, end: text.length };
    start = end + 1;
  }
  const lineEnd = text.indexOf('\n', start);
  const end = lineEnd < 0 ? text.length : lineEnd;
  let bytes = 0, pos = start;
  for (const char of text.slice(start, end)) {
    const cp = char.codePointAt(0), width = cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
    if (bytes + width > Math.max(0, column - 1)) break;
    bytes += width;
    pos += char.length;
  }
  return { start: pos, end: Math.max(pos, end) };
}
