import test from 'node:test';
import assert from 'node:assert/strict';
import { SearchPanel } from '../client/search-panel.js';
const row = (path, line = 1, column = 1) => ({ path, line, column });
function panel(mode, rows, selection) {
  return Object.assign(Object.create(SearchPanel.prototype), { mode, rows, selection });
}
test('appending content batches preserves the selected path, line and byte column', () => {
  const rows = [row('a', 1), row('a', 5, 2), row('a', 5, 9)];
  const p = panel('text', rows, 2);
  p.acceptResults({ rows: [row('b', 1)] });
  assert.equal(p.selection, 2);
  p.acceptResults({ replace: true, rows: [rows[2], rows[1], rows[0]] });
  assert.equal(p.selection, 0);
  assert.deepEqual(p.rows[p.selection], row('a', 5, 9));
});
test('file reranking follows path; missing selections fall back and empty results clear', () => {
  const p = panel('files', [row('a'), row('b')], 1);
  p.acceptResults({ replace: true, rows: [row('b'), row('a')] });
  assert.equal(p.selection, 0);
  p.acceptResults({ replace: true, rows: [row('c')] });
  assert.equal(p.selection, 0);
  p.acceptResults({ replace: true, rows: [] });
  assert.equal(p.selection, -1);
});
