import * as searchTask from '../mods/code-search/task.js';
import * as editorRouter from '../mods/code-search-files/editor-router.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { normalizeRecentFiles, rememberRecentFile, recentFileRows, openedRecentFile, RECENT_FILES_KEY } from '../mods/code-search/recent-files.js';

const target = { on: 'ssh', space: 'project', root: '/repo' };
const entry = path => ({ ...target, path });

test('LRU deduplicates and reopens move to front; persisted records round-trip without query/content', () => {
  let history = rememberRecentFile([], { ...entry('a'), query: 'secret', text: 'content' });
  history = rememberRecentFile(history, entry('b'));
  history = rememberRecentFile(history, entry('a'));
  assert.deepEqual(recentFileRows(JSON.parse(JSON.stringify(history)), target).map(r => r.path), ['a', 'b']);
  assert.deepEqual(Object.keys(history[0]).sort(), ['on', 'path', 'root', 'space']);
});

test('bounded global LRU and per-context display; machines, projects and roots stay separate', () => {
  let history = [];
  for (let i = 0; i < 250; i++) history = rememberRecentFile(history, entry(`file${i}`));
  assert.equal(history.length, 200);
  assert.equal(recentFileRows(history, target).length, 50);
  for (const other of [{ on: null }, { space: 'other' }, { root: '/other' }]) {
    assert.deepEqual(recentFileRows(history, { ...target, ...other }), []);
  }
  assert.equal(recentFileRows(history, { ...target, root: '/repo/' })[0].path, 'file249');
});

test('corrupt history is ignored and special filenames survive', () => {
  assert.deepEqual(normalizeRecentFiles({}), []);
  assert.deepEqual(normalizeRecentFiles([null, entry('../secret'), entry('/absolute'), entry('a\0b')]), []);
  const special = "dir/中文 ' quoted\nfile.txt";
  assert.equal(rememberRecentFile([], entry(special))[0].path, special);
});

test('only a successful Files request matching the exact destination may be recorded', () => {
  const request = { space: target.space, recentFile: entry('src/a.js') };
  assert.deepEqual(openedRecentFile(request, '/repo/src/a.js', 'ssh'), entry('src/a.js'));
  assert.equal(openedRecentFile(request, '/repo/other', 'ssh'), null);
  assert.equal(openedRecentFile(request, '/repo/src/a.js', null), null);
  assert.equal(openedRecentFile({}, '/repo/src/a.js', 'ssh'), null);
  assert.equal(openedRecentFile({ ...request, space: 'other' }, '/repo/src/a.js', 'ssh'), null);
});

function controller() {
  const strip = path => readFileSync(new URL(path, import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from ["'][^"']+["'];\n/gm, '').replace('export default class', 'class');
  let history = [entry('recent.js')];
  const events = [], timers = [];
  const FileSearch = vm.runInNewContext(strip('../mods/code-search/main.js') + '\n' + strip('../mods/file-search/main.js') + '\nFileSearch;', {
    View: class {}, ...searchTask, ...editorRouter, RECENT_FILES_KEY, recentFileRows,
    shared: key => { assert.equal(key, RECENT_FILES_KEY); return history; },
    groupResults: () => ({ items: [] }),
    spaces: () => [{ id: 'project', machine: 'ssh', folder: '/repo', active: true, tabs: [{ id: 'tab1', active: true }] }],
    panes: () => [{ pane: 'p1', tab: 'tab1', cwd: '/repo', terminal: 'ssh/t1', focused: true }],
    focused: () => ({ space: 'project', tab: 'tab1', pane: 'p1', cwd: '/repo' }),
    run: (name, args) => events.push({ name, args }),
    setShared: (key, value) => events.push({ key, value }),
    token: () => 'request', closeOverlay: () => {},
  });
  const view = new FileSearch();
  let query = '';
  Object.assign(view, { target, root: { value: () => target.root }, query: { value: () => query },
    revision: 0, collapsed: new Set(), scroll: { scroll_to_item() {} }, props: {}, rows: [] });
  const cx = { notify() {}, spawn() { assert.fail('Empty idle query must not launch work'); },
    timer: { after(delay) { const timer = { delay, cancelled: false, cancel() { this.cancelled = true; } }; timers.push(timer); return timer; } } };
  return { view, cx, events, timers, query: value => { query = value; }, history: value => { history = value; } };
}

test('empty or whitespace query shows recent rows without timers; typing clears old rows; clearing cancels debounce', () => {
  const f = controller();
  f.view.schedule(f.cx);
  assert.equal(f.view.rows[0].path, 'recent.js');
  assert.equal(f.timers.length, 0);
  f.query('new'); f.view.schedule(f.cx);
  assert.equal(f.view.rows.length, 0);
  assert.equal(f.timers[0].delay, 800);
  f.query('  '); f.view.schedule(f.cx);
  assert.equal(f.view.rows[0].path, 'recent.js');
  assert.equal(f.timers[0].cancelled, true);
  assert.equal(f.timers.length, 1);
});

test('recent selection opens the original remote path with line 1; dispatch alone does not write history', () => {
  const f = controller(); f.view.schedule(f.cx); f.view.openFile(0, f.cx);
  const split = f.events.find(e => e.name === 'pane.split');
  assert.ok(split);
  assert.equal(split.args.mod, 'code-search-files');
  const request = split.args.props.initialRequest;
  assert.equal(request.path, '/repo/recent.js');
  assert.equal(request.on, 'ssh'); assert.equal(request.line, 1);
  assert.equal(request.recentFile.space, 'project');
  assert.ok(!f.events.some(e => e.key === RECENT_FILES_KEY));
});

test('Enter submit + keydown bubbling opens only one editor pane', () => {
  const f = controller();
  f.view.schedule(f.cx);
  f.view.openFile(0, f.cx);
  f.view.openFile(0, f.cx);
  const splits = f.events.filter(e => e.name === 'pane.split');
  assert.equal(splits.length, 1);
});
