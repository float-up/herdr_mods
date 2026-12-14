import * as searchTask from '../mods/code-search/task.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { groupResults } from '../mods/code-search/model.js';
import { SearchHistory } from '../mods/code-search/history.js';

// Exercise actual controller methods without loading the native GPUI runtime.
const source = readFileSync(new URL('../mods/code-search/main.js', import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '')
  .replace('export default class CodeSearch', 'class CodeSearch');
const Search = vm.runInNewContext(source + '\nCodeSearch;', { View: class {}, ...searchTask, groupResults });

test('global history replaces input and cancels stale search results', () => {
  const view = new Search();
  let value = 'draft', scheduled = 0;
  Object.assign(view, { history: new SearchHistory(['previous']),
    query: { value: () => value, set_value: next => { value = next; }, set_selected_range() {} },
    schedule: () => scheduled++,
  });
  const cx = { stop_propagation() {} };
  view.recallHistory(-1, cx);
  assert.equal(value, 'previous');
  view.recallHistory(1, cx);
  assert.equal(value, 'draft');
  assert.equal(scheduled, 2);
});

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

test('native search uses frozen remote context and applies a final batch through shared lifecycle', async () => {
  let finishWorker;
  const worker = new Promise(resolve => { finishWorker = resolve; });
  const calls = [], tasks = [], waits = [];
  const Native = vm.runInNewContext(source + '\nCodeSearch;', {
    View: class {}, ...searchTask, groupResults, token: () => 'fixed', filters: () => [], label: () => 'complete',
    exec: async (command, args, options) => {
      calls.push({ command, args, options });
      if (args[2] === 'run') return worker;
      finishWorker({ code: 0 });
      return { code: 0, stdout: JSON.stringify({ done: true, rows: [{ path: './a.cc', line: 2, column: 1, text: 'hit' }] }) };
    },
  });
  const view = new Native();
  Object.assign(view, { ready: true, target: { on: 'remote-A' }, root: { value: () => '/repo-A' },
    query: { value: () => 'hit' }, include: { value: () => '' }, exclude: { value: () => '' }, flags: {},
    worker: 'worker-code', rpc: 'rpc-code', rows: [], collapsed: new Set(), revision: 4 });
  const cx = { notify() {}, sleep: async ms => waits.push(ms), spawn: fn => tasks.push(fn(cx)) };
  view.search(cx, 4);
  view.target.on = 'remote-B';
  await Promise.all(tasks);
  assert.equal(calls.length, 2); assert.ok(calls.every(c => c.options.on === 'remote-A'));
  assert.equal(JSON.parse(calls[0].args[4]).root, '/repo-A');
  assert.equal(calls[0].options.timeout, 40000); assert.equal(calls[1].options.timeout, 3500);
  assert.deepEqual(waits, [180]); assert.equal(view.rows[0].path, './a.cc');
  assert.equal(view.busy, false); assert.equal(view.job, null);
});

test('native close uses three 60ms pending-stop retries and releases inputs', async () => {
  const view = new Search(), waits = []; let released = 0, calls = 0;
  Object.assign(view, { rpc: 'rpc', query: { value: () => '', release: () => released++ },
    root: { release: () => released++ }, include: { release: () => released++ }, exclude: { release: () => released++ },
    job: { exited: false }, call: async () => { calls++; return { pending: true }; } });
  await view.close({ sleep: async ms => waits.push(ms) });
  assert.equal(released, 4); assert.equal(calls, 3); assert.deepEqual(waits, [60, 60, 60]); assert.equal(view.job, null);
});

test('global search binds VS Code case/word shortcuts across panel and inputs, but fileMode does not', () => {
  const bindings = [];
  const makeInput = () => ({ value: () => '', on() {}, focus() {}, release() {} });
  const Native = vm.runInNewContext(source + '\nCodeSearch;', {
    View: class {}, ...searchTask, groupResults,
    HISTORY_CONTEXT: 'SearchKeywordHistory || (SearchKeywordHistory > Input)',
    HISTORY_KEYS: [['up', 'previous'], ['down', 'next']],
    sessionHistory: () => new SearchHistory(),
    modProps: () => ({ target: { root: '/repo', on: null } }),
    spaces: () => [], panes: () => [], focused: () => null, location: () => ({ root: '/repo', on: null }),
    checking: () => true,
    InputState: { new: makeInput },
    VirtualListScrollHandle: { new: () => ({}) },
  });
  const cx = { focus_handle: () => ({}), bind_keys: entries => bindings.push(...entries) };
  const globalView = new Native();
  globalView.init({}, cx);
  const caseBind = bindings.find(b => b.action === 'code-search.toggle-case');
  const wordBind = bindings.find(b => b.action === 'code-search.toggle-word');
  assert.equal(caseBind?.keystroke, 'cmd-alt-c');
  assert.equal(wordBind?.keystroke, 'cmd-alt-w');
  assert.equal(caseBind?.context, 'CodeSearch || (CodeSearch > Input) || (CodeSearch > SearchKeywordHistory > Input)');
  assert.equal(wordBind?.context, caseBind?.context);

  const fileBindings = [];
  const fileView = new Native();
  fileView.fileMode = true;
  fileView.init({}, { focus_handle: () => ({}), bind_keys: entries => fileBindings.push(...entries) });
  assert.equal(fileBindings.length, 0);
});

test('toggleFlag flips case/word flags, reschedules search and stops propagation', () => {
  const view = new Search();
  let scheduled = 0, stopped = 0;
  Object.assign(view, {
    flags: { case: false, word: false, regex: false, hidden: false, ignored: false },
    schedule: () => scheduled++,
  });
  const cx = { stop_propagation: () => stopped++ };
  view.toggleFlag('case', cx);
  assert.equal(view.flags.case, true);
  assert.equal(view.flags.word, false);
  view.toggleFlag('word', cx);
  assert.equal(view.flags.word, true);
  view.toggleFlag('case', cx);
  assert.equal(view.flags.case, false);
  view.toggleFlag('unknown', cx);
  assert.equal(scheduled, 3);
  assert.equal(stopped, 3);
});
