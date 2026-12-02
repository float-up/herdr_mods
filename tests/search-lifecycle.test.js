import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { groupResults } from '../mods/code-search/model.js';

// Exercise actual controller methods without loading the native GPUI runtime.
const source = readFileSync(new URL('../mods/code-search/main.js', import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '')
  .replace('export default class CodeSearch', 'class CodeSearch');
const Search = vm.runInNewContext(source + '\nCodeSearch;', { View: class {}, groupResults });

for (const query of ['', '   ', '\t\n']) {
  test(`blank input ${JSON.stringify(query)} clears results and cancels pending search`, () => {
    const view = new Search();
    let cancelled = 0, scheduled = 0;
    Object.assign(view, {
      query: { value: () => query }, rows: [{ path: 'a.cc' }], selected: 0,
      collapsed: new Set(['a.cc']), revision: 0, ready: true, fileMode: true,
      busy: true, timer: { cancel: () => cancelled++ },
    });
    const cx = { notify() {}, timer: { after: () => scheduled++ },
      spawn: () => assert.fail('Blank query must not start an exec task') };
    view.schedule(cx);
    view.search(cx, view.revision); // Also guard direct/late callbacks.
    assert.equal(cancelled, 1);
    assert.equal(scheduled, 0);
    assert.equal(view.rows.length, 0);
    assert.equal(view.selected, -1);
    assert.equal(view.busy, false);
  });
}

test('non-blank input uses 800ms default debounce and allows immediate 0ms override', () => {
  const view = new Search();
  const delays = [];
  Object.assign(view, {
    query: { value: () => 'render' }, rows: [], selected: -1,
    collapsed: new Set(), revision: 0, ready: true, fileMode: false,
  });
  const cx = {
    notify() {},
    timer: { after: delay => { delays.push(delay); return { cancel() {} }; } },
  };
  view.schedule(cx);
  view.schedule(cx, 0);
  assert.deepEqual(delays, [800, 0]);
});

test('clearing an active search sends stop to its existing worker', async () => {
  const view = new Search(), job = { id: 'existing-worker', exited: false };
  let stopCount = 0;
  Object.assign(view, { query: { value: () => '' }, rows: [], collapsed: new Set(), revision: 0,
    job, call: async (target, command) => {
      assert.equal(target, job); assert.equal(command, 'stop'); stopCount++;
      return { done: true };
    } });
  const tasks = [];
  view.schedule({ notify() {}, spawn: fn => tasks.push(fn({ sleep() {} })),
    timer: { after: () => assert.fail('No debounce timer for empty input') } });
  await Promise.all(tasks);
  assert.equal(stopCount, 1);
  assert.equal(view.job, null);
});
