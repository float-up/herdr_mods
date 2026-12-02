import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findMatches,
  MAX_FIND_MATCHES,
  nearestMatchIndex,
  stepMatchIndex,
  extractSeedQuery,
  formatMatchCount,
} from '../mods/code-search-files/find.js';

test('findMatches: basic case-insensitive and case-sensitive search', () => {
  const text = 'Alpha alpha ALPHA beta';
  const ci = findMatches(text, 'alpha');
  assert.equal(ci.error, null);
  assert.equal(ci.truncated, false);
  assert.deepEqual(ci.matches, [
    { start: 0, end: 5 },
    { start: 6, end: 11 },
    { start: 12, end: 17 },
  ]);

  const cs = findMatches(text, 'alpha', { caseSensitive: true });
  assert.deepEqual(cs.matches, [{ start: 6, end: 11 }]);
});

test('findMatches: whole word matching with ASCII, underscores, and Unicode', () => {
  const text = 'foo foobar _foo bar_foo foo-bar (foo) 中文foo中文';
  const res = findMatches(text, 'foo', { wholeWord: true });
  assert.deepEqual(
    res.matches.map(m => [m.start, text.slice(m.start, m.end)]),
    [
      [0, 'foo'],
      [24, 'foo'],
      [33, 'foo'],
    ],
  );
});

test('findMatches: regex mode, invalid regex error, and zero-width match safety', () => {
  const text = 'line1\nline22\nline333';
  const rx = findMatches(text, 'line\\d+', { regex: true });
  assert.equal(rx.error, null);
  assert.deepEqual(rx.matches, [
    { start: 0, end: 5 },
    { start: 6, end: 12 },
    { start: 13, end: 20 },
  ]);

  const bad = findMatches(text, '[unclosed', { regex: true });
  assert.equal(bad.matches.length, 0);
  assert.ok(bad.error);

  // Zero-width regex must terminate without infinite loop (including surrogate pairs).
  const emoji = 'a😀b';
  const zw = findMatches(emoji, 'z*', { regex: true });
  assert.equal(zw.error, null);
  assert.ok(zw.matches.length > 0 && zw.matches.length <= 5);
});

test('findMatches: enforces maxMatches truncation bound', () => {
  const text = 'a'.repeat(50);
  const res = findMatches(text, 'a', { maxMatches: 10 });
  assert.equal(res.matches.length, 10);
  assert.equal(res.truncated, true);
  assert.equal(res.error, null);
  const capped = findMatches('a'.repeat(MAX_FIND_MATCHES + 1), 'a', { maxMatches: Infinity });
  assert.equal(capped.matches.length, MAX_FIND_MATCHES);
  assert.equal(capped.truncated, true);
  assert.equal(findMatches('aaa', 'a', { maxMatches: 3 }).truncated, false);
});

test('findMatches: whole-word edges handle astral letters without copying match arrays', () => {
  const text = '𐐀 𐐀x x𐐀 𐐀';
  const result = findMatches(text, '𐐀', { wholeWord: true });
  assert.deepEqual(result.matches, [{ start: 0, end: 2 }, { start: 11, end: 13 }]);
});

test('findMatches: legacy zero-width regex advances by UTF-16 unit', () => {
  // \\_ forces the legacy fallback; the lookahead must also visit the low surrogate.
  const result = findMatches('😀_', String.raw`(?=.)|\_`, { regex: true });
  assert.deepEqual(result.matches, [{ start: 0, end: 0 }, { start: 1, end: 1 }, { start: 2, end: 2 }]);
});

test('findMatches: preserves UTF-16 offsets for CJK and emoji', () => {
  const text = '你好😀world你好';
  const res = findMatches(text, 'world');
  assert.deepEqual(res.matches, [{ start: 4, end: 9 }]);
  assert.equal(text.slice(res.matches[0].start, res.matches[0].end), 'world');
});

test('nearestMatchIndex: picks enclosing, next, or wrapped match', () => {
  const matches = [
    { start: 5, end: 8 },
    { start: 20, end: 23 },
    { start: 40, end: 43 },
  ];
  assert.equal(nearestMatchIndex(matches, 0), 0);
  assert.equal(nearestMatchIndex(matches, 6), 0);
  assert.equal(nearestMatchIndex(matches, 9), 1);
  assert.equal(nearestMatchIndex(matches, 23), 1);
  assert.equal(nearestMatchIndex(matches, 44), 0);
  assert.equal(nearestMatchIndex([], 0), -1);
});

test('stepMatchIndex: wraps forward and backward', () => {
  assert.equal(stepMatchIndex(3, 0, 1), 1);
  assert.equal(stepMatchIndex(3, 2, 1), 0);
  assert.equal(stepMatchIndex(3, 0, -1), 2);
  assert.equal(stepMatchIndex(3, -1, 1), 0);
  assert.equal(stepMatchIndex(3, -1, -1), 2);
  assert.equal(stepMatchIndex(0, -1, 1), -1);
});

test('extractSeedQuery: extracts single-line bounded selection only', () => {
  const text = 'hello world\nsecond line';
  assert.equal(extractSeedQuery(text, { start: 6, end: 11 }), 'world');
  assert.equal(extractSeedQuery(text, { start: 5, end: 5 }), null);
  assert.equal(extractSeedQuery(text, { start: 6, end: 15 }), null);
  assert.equal(extractSeedQuery('a'.repeat(200), { start: 0, end: 150 }), null);
});

test('formatMatchCount: renders count, truncated count, no-hit, and regex error', () => {
  assert.equal(formatMatchCount([], -1, { query: '' }), '');
  assert.equal(formatMatchCount([], -1, { query: 'abc' }), '无结果');
  assert.equal(formatMatchCount([], -1, { query: '[', error: 'bad' }), '正则错误');
  assert.equal(formatMatchCount([{ start: 0, end: 1 }, { start: 2, end: 3 }], 1, { query: 'a' }), '2 / 2');
  assert.equal(formatMatchCount([{ start: 0, end: 1 }], 0, { query: 'a', truncated: true }), '1 / 1+');
});
