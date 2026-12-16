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

test('focused Files mod pane inherits same-tab terminal cwd instead of default space folder', () => {
  const spaces = [{ id: 'remote/s', machine: 'remote', folder: '/home/user', active: true, tabs: [{ id: 'remote/t1', active: true }] }];
  const panes = [
    { pane: 'remote/p-term', tab: 'remote/t1', terminal: 'remote/term1', cwd: '/home/user/repo', focused: false },
    { pane: 'remote/p-files', tab: 'remote/t1', terminal: null, mod: 'code-search-files', cwd: null, focused: true },
  ];
  const focused = { space: 'remote/s', tab: 'remote/t1', pane: 'remote/p-files', terminal: null, cwd: null };
  assert.deepEqual(location(spaces, panes, focused), {
    root: '/home/user/repo', on: 'remote', space: 'remote/s', pane: 'remote/p-files', tab: 'remote/t1',
  });
});

test('focused Files mod pane with multiple sibling terminals prefers matching editor root', () => {
  const spaces = [{ id: 's1', machine: null, folder: '/home/user', active: true, tabs: [{ id: 't1', active: true }] }];
  const panes = [
    { pane: 'p-term1', tab: 't1', terminal: 'term1', cwd: '/home/user/repoA', focused: false },
    { pane: 'p-term2', tab: 't1', terminal: 'term2', cwd: '/home/user/repoB', focused: false },
    { pane: 'p-files', tab: 't1', terminal: null, mod: 'code-search-files', cwd: null, focused: true },
  ];
  const focused = { space: 's1', tab: 't1', pane: 'p-files', terminal: null, cwd: null };
  assert.deepEqual(location(spaces, panes, focused, { 'p-files': { root: '/home/user/repoB', on: null } }), {
    root: '/home/user/repoB', on: null, space: 's1', pane: 'p-files', tab: 't1',
  });
});

test('standalone Files tab uses editor published root before other tabs or space folder', () => {
  const spaces = [{
    id: 'remote/s', machine: 'remote', folder: '/home/user', active: true,
    tabs: [{ id: 'remote/t1', active: false }, { id: 'remote/t2', active: true }],
  }];
  const panes = [
    { pane: 'remote/p-term', tab: 'remote/t1', terminal: 'remote/term1', cwd: '/home/user/other', focused: false },
    { pane: 'remote/p-files', tab: 'remote/t2', terminal: null, mod: 'code-search-files', cwd: null, focused: true },
  ];
  const focused = { space: 'remote/s', tab: 'remote/t2', pane: 'remote/p-files', terminal: null, cwd: null };
  assert.deepEqual(location(spaces, panes, focused, { 'remote/p-files': { root: '/home/user/repo', on: 'remote' } }), {
    root: '/home/user/repo', on: 'remote', space: 'remote/s', pane: 'remote/p-files', tab: 'remote/t2',
  });
});

test('unrelated mod tab without editor context falls back to same-space terminal cwd then space folder', () => {
  const spaces = [{
    id: 's1', machine: null, folder: '/home/user', active: true,
    tabs: [{ id: 't1', active: false }, { id: 't2', active: true }],
  }];
  const panes = [
    { pane: 'p-term', tab: 't1', terminal: 'term1', cwd: '/home/user/repo', focused: false },
    { pane: 'p-git', tab: 't2', terminal: null, mod: 'git-changes', cwd: null, focused: true },
  ];
  const focused = { space: 's1', tab: 't2', pane: 'p-git', terminal: null, cwd: null };
  assert.deepEqual(location(spaces, panes, focused), {
    root: '/home/user/repo', on: null, space: 's1', pane: 'p-git', tab: 't2',
  });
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
