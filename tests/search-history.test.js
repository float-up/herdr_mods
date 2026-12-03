import test from 'node:test';
import assert from 'node:assert/strict';
import { SearchHistory, sessionHistory } from '../mods/code-search/history.js';

test('history traverses newest first, clamps at oldest and restores the draft', () => {
  const h = new SearchHistory(['beta', 'alpha']);
  assert.equal(h.step('draft', 1), 'draft');
  assert.equal(h.step('draft', -1), 'beta');
  assert.equal(h.step('beta', -1), 'alpha');
  assert.equal(h.step('alpha', -1), 'alpha');
  assert.equal(h.step('alpha', 1), 'beta');
  assert.equal(h.step('beta', 1), 'draft');
  assert.equal(h.step('draft', 1), 'draft');
});

test('searching a recalled keyword cannot reorder the active browsing snapshot', () => {
  const h = new SearchHistory(['beta', 'alpha']);
  assert.equal(h.step('', -1), 'beta');
  h.remember('beta');
  assert.equal(h.step('beta', -1), 'alpha');
  h.remember('alpha');
  assert.equal(h.step('alpha', 1), 'beta');
  assert.equal(h.step('beta', 1), '');
});

test('editing recalled input starts a fresh navigation and retains its draft', () => {
  const h = new SearchHistory(['beta', 'alpha']);
  h.step('', -1);
  h.edit('new');
  assert.equal(h.step('new', -1), 'beta');
  assert.equal(h.step('beta', 1), 'new');
});

test('history deduplicates exact values and bounds count and keyword size', () => {
  const h = new SearchHistory();
  for (let i = 0; i < 80; i++) h.remember(`term${i}`);
  assert.equal(h.entries.length, 50);
  assert.equal(h.entries.at(-1), 'term30');
  h.remember('term40');
  assert.equal(h.entries[0], 'term40');
  assert.equal(h.entries.length, 50);
  for (const value of ['', '  ', '\n', 'x'.repeat(4097)]) h.remember(value);
  assert.equal(h.entries.length, 50);
  h.remember(' foo ');
  assert.equal(h.entries[0], ' foo ');
});

test('empty histories keep input and whitespace drafts intact', () => {
  const h = new SearchHistory();
  assert.equal(h.step('  ', -1), '  ');
  assert.equal(h.step('  ', 1), '  ');
  assert.equal(h.entries.length, 0);
});

test('reopening a category preserves history and categories remain separate', () => {
  sessionHistory('test-global').remember('中文🔎');
  assert.equal(sessionHistory('test-global').step('', -1), '中文🔎');
  assert.equal(sessionHistory('test-file').step('', -1), '');
});
