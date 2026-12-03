import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assignLegacySpace, visibleNotes, noteTitle, noteFileName, nameMatches, parseIndex, serializeIndex, gridColumns, moveGridSelection, previewBody, dateStamp, firstLine,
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

test('moveGridSelection navigates 2D card grid with arrow keys, hjkl, home and end', () => {
  // 6 items in 4 columns: row 0 = [0,1,2,3], row 1 = [4,5]
  assert.equal(moveGridSelection(0, 'left', 6, 4), 0);
  assert.equal(moveGridSelection(0, 'right', 6, 4), 1);
  assert.equal(moveGridSelection(1, 'down', 6, 4), 5);
  assert.equal(moveGridSelection(2, 'down', 6, 4), 5); // clamps to last item on partial last row
  assert.equal(moveGridSelection(5, 'down', 6, 4), 5); // already on last row
  assert.equal(moveGridSelection(5, 'up', 6, 4), 1);
  assert.equal(moveGridSelection(1, 'up', 6, 4), 1);
  assert.equal(moveGridSelection(2, 'home', 6, 4), 0);
  assert.equal(moveGridSelection(2, 'end', 6, 4), 5);
  assert.equal(moveGridSelection(1, 'l', 6, 4), 2);
  assert.equal(moveGridSelection(2, 'h', 6, 4), 1);
  assert.equal(moveGridSelection(0, 'j', 6, 4), 4);
  assert.equal(moveGridSelection(4, 'k', 6, 4), 0);
});

test('legacy ownership persists once and filtering uses space IDs even after rename', () => {
  const notes = parseIndex(JSON.stringify([
    { id: 'legacy', path: '/d/legacy.txt', updated: 1 },
    { id: 'other', path: '/d/other.txt', space: 'remote/sp1', spaceName: 'Same name', updated: 2 },
  ]));
  assert.equal(assignLegacySpace(notes, { id: 'sp1', name: 'Same name' }), true);
  const restored = parseIndex(serializeIndex(notes));
  assert.equal(assignLegacySpace(restored, { id: 'sp2', name: 'Another project' }), false);
  assert.deepEqual(visibleNotes(restored, 'sp1').map(n => n.id), ['legacy']);
  assert.deepEqual(visibleNotes(restored, 'remote/sp1').map(n => n.id), ['other']);
  assert.deepEqual(visibleNotes(restored, 'sp2'), []);
  assert.deepEqual(visibleNotes(restored, 'sp1', true).map(n => n.id), ['other', 'legacy']);
  assert.equal(restored[0].spaceName, 'Same name');
  assert.equal(assignLegacySpace([{ space: null }], null), false);
});
