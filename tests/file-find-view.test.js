import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFindDocument, findDocumentLine, findLineParts } from '../mods/code-search-files/find-view.js';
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
