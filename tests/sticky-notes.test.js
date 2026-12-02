import test from 'node:test';
import assert from 'node:assert/strict';
import {
  noteTitle, noteFileName, nameMatches, parseIndex, serializeIndex, gridColumns, previewBody, dateStamp, firstLine,
} from '../mods/sticky-notes/model.js';

const created = new Date(2026, 11, 2, 15, 0).getTime();

test('title uses the first non-empty line, 45 code points, file-safe', () => {
  assert.equal(noteTitle('\n\n  买菜: 鸡蛋/牛奶  \n第二行'), '买菜 鸡蛋 牛奶');
  assert.equal(Array.from(noteTitle('字'.repeat(80))).length, 45);
  assert.equal(noteTitle('😀'.repeat(50)), '😀'.repeat(45));
  assert.equal(noteTitle('...hidden'), 'hidden');
  assert.equal(noteTitle('   \n  '), '便签');
  assert.equal(firstLine('\n a \nb'), 'a');
});

test('file name is title + local date with collision suffix', () => {
  assert.equal(dateStamp(created), '2026-12-02');
  assert.equal(noteFileName('周会纪要\n内容', created), '周会纪要_2026-12-02.txt');
  assert.equal(noteFileName('周会纪要', created, 3), '周会纪要_2026-12-02 (3).txt');
});

test('nameMatches accepts suffixed names and rejects changed titles', () => {
  assert.ok(nameMatches('/u/Documents/周会纪要_2026-12-02.txt', '周会纪要\nx', created));
  assert.ok(nameMatches('/u/Documents/周会纪要_2026-12-02 (2).txt', '周会纪要', created));
  assert.ok(!nameMatches('/u/Documents/周会纪要_2026-12-02.txt', '新标题', created));
  assert.ok(!nameMatches('/u/Documents/周会纪要_2026-12-02 (x).txt', '周会纪要', created));
});

test('index parsing is defensive and round-trips', () => {
  assert.deepEqual(parseIndex('not json'), []);
  assert.deepEqual(parseIndex('{}'), []);
  const notes = parseIndex(JSON.stringify([
    { id: 'a', path: '/d/a.txt', created: 1, updated: 2, color: 7 },
    { id: 'b', path: '/d/a.txt' },
    { id: 'c', path: 'relative.txt' },
  ]));
  assert.equal(notes.length, 1);
  assert.equal(notes[0].color, 1);
  assert.deepEqual(parseIndex(serializeIndex([...notes, { id: 'x', path: null }])), notes);
});

test('grid fills width and preview is bounded', () => {
  assert.deepEqual(gridColumns(1000, 230, 14), { columns: 4, cardWidth: 239 });
  assert.equal(gridColumns(100, 230, 14).columns, 1);
  assert.equal(previewBody('title\n\nl1\nl2'), 'l1\nl2');
  assert.equal(previewBody(''), '');
  assert.ok(previewBody('t\n' + 'x'.repeat(1000)).endsWith('…'));
});
