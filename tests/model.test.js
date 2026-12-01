import test from 'node:test';
import assert from 'node:assert/strict';
import { filters, location, label, groupResults, literalParts } from '../mods/code-search/model.js';
import { matchRange } from '../mods/code-search-files/selection.js';

test('brace globs and spaces survive filter parsing', () => {
  assert.deepEqual(filters('*.{cc,h}; a b/**\n src/**;'), ['*.{cc,h}', 'a b/**', 'src/**']);
});
test('remote space and focused pane determine search origin', () => {
  assert.deepEqual(location([{id:'remote/s', machine:'remote', folder:'/old'}],
    [{pane:'remote/p', cwd:'/repo'}], {space:'remote/s', pane:'remote/p'}),
    {root:'/repo', on:'remote', space:'remote/s', pane:'remote/p', tab:undefined});
});

test('interleaved streaming matches stay grouped; collapse preserves source index', () => {
  const rows = [{path:'a.cc'}, {path:'b.cc'}, {path:'a.cc'}];
  const result = groupResults(rows);
  assert.equal(result.files, 2);
  assert.deepEqual(result.items.filter(r => r.kind === 'match').map(r => r.index), [0,2,1]);
  assert.deepEqual(groupResults(rows, new Set(['a.cc'])).items.filter(r => r.kind === 'match').map(r => r.index), [1]);
});
test('literal highlighting is bounded and preserves source', () => {
  const parts = literalParts('SomeNeedle needle NEEDLE', 'needle', false, false);
  assert.equal(parts.filter(p => p.hit).length, 3);
  assert.equal(parts.map(p => p.text).join(''), 'SomeNeedle needle NEEDLE');
  assert.equal(literalParts('aaaa', '(a+)+', false, true).length, 1);
});
test('Files navigation converts UTF-8 columns to editor UTF-16 offsets', () => {
  const text = 'header\n中文😀match\nend';
  assert.deepEqual(matchRange(text, 2, 11), {start:11, end:16});
  assert.deepEqual(matchRange(text, 100, 1), {start:text.length,end:text.length});
});
test('partial and error results are disclosed', () => {
  assert.match(label({count:2000, reason:'limit'}), /上限/);
  assert.equal(label({error:'invalid regex'}), 'invalid regex');
});
