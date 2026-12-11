import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFindDocument, findDocumentLine, findLineParts, buildFindLineRender,
  columnToLineOffset, wordRangeAtOffset, computeCloseFindAlignment,
} from '../mods/code-search-files/find-view.js';
import { findMatches } from '../mods/code-search-files/find.js';

test('highlight document preserves raw UTF-16 offsets, CRLF and the final empty line', () => {
  const doc = buildFindDocument('中😀\tfoo\r\nbar\n');
  assert.equal(doc.offsets.length, 3);
  assert.deepEqual(findDocumentLine(doc, 0), { start: 0, end: 7, next: 9, text: '中😀\tfoo' });
  assert.equal(findDocumentLine(doc, 1).start, 9);
  assert.equal(findDocumentLine(doc, 2).text, '');
  assert.ok(doc.longest >= 7);
});

test('all matches get stable identities and tab alignment survives segmentation', () => {
  const doc = buildFindDocument('a\tfoo foo\tend');
  const matches = findMatches(doc.text, 'foo').matches;
  const parts = findLineParts(findDocumentLine(doc, 0), matches);
  assert.deepEqual(parts.filter(p => p.matchIndex >= 0), [
    { text: 'foo', matchIndex: 0 }, { text: 'foo', matchIndex: 1 },
  ]);
  assert.equal(parts.map(p => p.text).join(''), 'a   foo foo end');
});

test('multiline and newline-only matches highlight each relevant row', () => {
  const doc = buildFindDocument('abc\ndef\nxyz');
  const matches = findMatches(doc.text, 'c\nde').matches;
  assert.deepEqual(findLineParts(findDocumentLine(doc, 0), matches), [
    { text: 'ab', matchIndex: -1 }, { text: 'c', matchIndex: 0 },
  ]);
  assert.deepEqual(findLineParts(findDocumentLine(doc, 1), matches), [
    { text: 'de', matchIndex: 0 }, { text: 'f', matchIndex: -1 },
  ]);
  const newline = findMatches(doc.text, '\n').matches;
  assert.equal(findLineParts(findDocumentLine(doc, 0), newline).at(-1).text, '↵');
  assert.ok(findLineParts(findDocumentLine(doc, 2), newline).every(p => p.matchIndex < 0));
});

test('zero-width matches remain visible, including at EOF, and clear with query', () => {
  const doc = buildFindDocument('😀\n');
  const matches = findMatches(doc.text, '$', { regex: true }).matches;
  assert.deepEqual(findLineParts(findDocumentLine(doc, 1), matches), [{ text: '│', matchIndex: 0 }]);
  assert.deepEqual(findLineParts(findDocumentLine(doc, 0), []), [{ text: '😀', matchIndex: -1 }]);
  assert.deepEqual(findLineParts(findDocumentLine(doc, 1), []), []);
});

test('buildFindDocument and findLineParts respect custom tabSize', () => {
  const doc = buildFindDocument('a\tb', undefined, '', 2);
  assert.equal(doc.tabSize, 2);
  const parts = findLineParts(findDocumentLine(doc, 0), [], [], doc.tabSize);
  assert.equal(parts.map(p => p.text).join(''), 'a b');
});

test('findLineParts highlights selection ranges cleanly across syntax and match boundaries', () => {
  const doc = buildFindDocument('const alpha = beta_val;');
  const line = findDocumentLine(doc, 0);
  const matches = findMatches(doc.text, 'alpha').matches;
  const syntax = [{ start: 0, end: 5, kind: 'keyword' }];
  const parts = findLineParts(line, matches, syntax, 2, { start: 14, end: 22 });
  assert.equal(parts.map(p => p.text).join(''), doc.text);
  assert.deepEqual(
    parts.filter(p => p.selected).map(p => p.text),
    ['beta_val'],
  );
  assert.equal(parts.find(p => p.text === 'alpha').matchIndex, 0);
});

test('columnToLineOffset and wordRangeAtOffset handle tabs, CJK, and double-click words', () => {
  const doc = buildFindDocument('\tfoo_bar(中文) + baz');
  const line = findDocumentLine(doc, 0);
  // Tab expands to 4 columns; column 5 is inside "foo_bar"
  const off = columnToLineOffset(line, 5.2, 4);
  const word = wordRangeAtOffset(line, off);
  assert.equal(doc.text.slice(word.start, word.end), 'foo_bar');
  // Column after '(' hits CJK word "中文"
  const cjkOff = columnToLineOffset(line, 12.6, 4);
  const cjkWord = wordRangeAtOffset(line, cjkOff);
  assert.equal(doc.text.slice(cjkWord.start, cjkWord.end), '中文');
});

test('computeCloseFindAlignment keeps Esc exit visually aligned when moving down, up, or scrolled away', () => {
  const lines = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`);
  const doc = buildFindDocument(lines.join('\n'));
  // Moved DOWN from line 0 to find viewport starting at line 150 (viewportH = 380 => 20 rows, barH = 38 => 2 rows)
  const down = computeCloseFindAlignment({
    offsetY: 150 * 19,
    viewportH: 380,
    rowH: 19,
    barH: 38,
    totalLines: 300,
    openedLine: 0,
    currentRange: { start: doc.offsets[160], end: doc.offsets[160] + 4 },
    lineOffsets: doc.offsets,
  });
  assert.equal(down.alignedTopLine, 148);
  assert.equal(down.alignedBottomLine, 169);
  assert.deepEqual(down.anchorLines, [169, 148]);
  assert.deepEqual(down.finalRange, { start: doc.offsets[160], end: doc.offsets[160] + 4 });

  // Moved UP from line 250 to line 40: anchors top first, then bottom
  const up = computeCloseFindAlignment({
    offsetY: 40 * 19,
    viewportH: 380,
    rowH: 19,
    barH: 38,
    totalLines: 300,
    openedLine: 250,
    currentRange: { start: doc.offsets[50], end: doc.offsets[50] + 4 },
    lineOffsets: doc.offsets,
  });
  assert.equal(up.alignedTopLine, 38);
  assert.equal(up.alignedBottomLine, 59);
  assert.deepEqual(up.anchorLines, [38, 59]);

  // Scrolled away from old match (match at line 5, viewport at line 200): moves cursor into visible viewport so Editor never jumps back to line 5
  const scrolledAway = computeCloseFindAlignment({
    offsetY: 200 * 19,
    viewportH: 380,
    rowH: 19,
    barH: 38,
    totalLines: 300,
    openedLine: 5,
    currentRange: { start: doc.offsets[5], end: doc.offsets[5] + 4 },
    lineOffsets: doc.offsets,
  });
  assert.equal(scrolledAway.alignedTopLine, 198);
  assert.equal(scrolledAway.finalRange.start, doc.offsets[209]);
  assert.equal(scrolledAway.finalRange.end, doc.offsets[209]);
});

test('buildFindLineRender groups ASCII tokens into single-ShapedLine layers and merges flex parts for CJK', () => {
  const doc = buildFindDocument('if (foo === 1) { return foo; }');
  const line = findDocumentLine(doc, 0);
  const matches = findMatches(doc.text, 'foo').matches;
  const syntax = [
    { start: 0, end: 2, kind: 'keyword' },
    { start: 12, end: 13, kind: 'number' },
    { start: 17, end: 23, kind: 'keyword' },
  ];
  const parts = findLineParts(line, matches, syntax, 2);
  const rendered = buildFindLineRender(parts, {
    syntax: { keyword: '#c678dd', number: '#d19a66' },
    defaultColor: '#abb2bf',
    activeMatchIndex: 0,
  });
  assert.equal(rendered.mode, 'layered');
  assert.equal(rendered.totalCols, doc.text.length);
  assert.deepEqual(rendered.highlights, [
    { col: 4, len: 3, kind: 'current' },
    { col: 24, len: 3, kind: 'match' },
  ]);
  const kwLayer = rendered.layers.find(l => l.color === '#c678dd');
  assert.equal(kwLayer.text, 'if               return');

  // CJK lines stay in flex mode while collapsing redundant unhighlighted whitespace boxes
  const cjkDoc = buildFindDocument('const x = "中文"; // 注释');
  const cjkParts = findLineParts(findDocumentLine(cjkDoc, 0), [], [{ start: 0, end: 5, kind: 'keyword' }], 2);
  const cjkRendered = buildFindLineRender(cjkParts, {
    syntax: { keyword: '#c678dd' },
    defaultColor: '#abb2bf',
  });
  assert.equal(cjkRendered.mode, 'flex');
  assert.equal(cjkRendered.parts.map(p => p.text).join(''), cjkDoc.text);
  assert.equal(cjkRendered.parts.length, 2);
});
