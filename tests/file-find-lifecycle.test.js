import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { SearchHistory } from '../mods/code-search/history.js';
import * as find from '../mods/code-search-files/find.js';
import { buildFindDocument, findDocumentLine, findLineParts } from '../mods/code-search-files/find-view.js';
import { buildLineOffsets, offsetToLine } from '../mods/code-search-files/git-info.js';
import * as router from '../mods/code-search-files/editor-router.js';
import * as explorer from '../mods/code-search-files/explorer.js';
import * as drafts from '../mods/code-search-files/drafts.js';

// Exercise the actual controller, with only native GPUI/Herdr calls replaced.
const source = readFileSync(new URL('../mods/code-search-files/main.js', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?;\n/gm, '')
  .replace('export default class SearchFiles', 'class SearchFiles');
const actions = [];
const notifications = [];
const closedOverlays = [];
let toastSeq = 0;
let loadSyntaxImpl;
const SearchFiles = vm.runInNewContext(source + '\nSearchFiles;', {
  loadSyntax: (...args) => loadSyntaxImpl(...args),
  View: class {}, ...find, ...router, ...explorer, ...drafts,
  buildLineOffsets, offsetToLine, buildFindDocument, findDocumentLine, findLineParts,
  run: (command, args) => actions.push({ command, args }),
  notify: n => { const id = `toast-${++toastSeq}`; notifications.push({ id, ...n }); return id; },
  closeOverlay: id => closedOverlays.push(id),
  focused: () => ({ tab: 't1', pane: 'p-ed' }),
  panes: () => [{ tab: 't1', pane: 'p1', terminal: 'term1' }, { tab: 't1', pane: 'p-ed', mod: 'code-search-files' }],
  spaces: () => [{ id: 's1', active: true, tabs: [{ id: 't1', active: true }] }],
});

test('Editor close command closes split pane and focuses sibling terminal without closing tabs', () => {
  for (const file of [null, 'test.txt']) {
    actions.length = 0;
    const view = new SearchFiles();
    Object.assign(view, {
      paneId: 'p-ed', targetTab: 't1', targetSpace: 's1',
      buffers: [], activeBufferId: null, file, dirty: false,
      restoreZoomAfterBlame() {},
    });
    assert.equal(view.handleCommand('close-panel', {}), true);
    assert.deepEqual(actions.map(x => x.command), ['pane.close', 'pane.focus']);
    assert.equal(actions[0].args.pane, 'p-ed');
    assert.equal(actions[1].args.pane, 'p1');
  }
});

test('Editor close command preserves dirty buffer until the user decides', () => {
  actions.length = 0;
  const view = new SearchFiles();
  Object.assign(view, {
    paneId: 'p-ed', targetTab: 't1',
    buffers: [], activeBufferId: null, file: 'test.txt', dirty: true,
  });
  view.handleCommand('close-panel', { notify() {} });
  assert.equal(view.pendingAction.type, 'close-panel');
  assert.equal(view.dirty, true);
  assert.equal(actions.length, 0);
});

test('Editor close command closes only the active buffer when multiple files are open', () => {
  actions.length = 0;
  let released = 0;
  const view = new SearchFiles();
  const b1 = { id: 'b1', path: '/a.js', name: 'a.js', on: null, dirty: false, editor: { focus() {}, release() { released++; } } };
  const b2 = { id: 'b2', path: '/b.js', name: 'b.js', on: null, dirty: false, editor: { focus() {}, release() { released++; } } };
  Object.assign(view, {
    paneId: 'p-ed', targetTab: 't1', targetSpace: 's1',
    buffers: [b1, b2], activeBufferId: 'b2', drafts: {}, treeOpen: false,
    syncPaneTitle() {}, restoreZoomAfterBlame() {},
  });
  assert.equal(view.handleCommand('close-panel', { notify() {}, spawn() {} }), true);
  assert.equal(view.buffers.length, 1);
  assert.equal(view.activeBufferId, 'b1');
  assert.equal(released, 1);
  assert.equal(actions.length, 0);
});

function fixture(text = 'alpha beta alpha') {
  const view = new SearchFiles();
  const timers = [];
  let query = 'alpha', range = { start: 0, end: 0 }, reads = 0, inputFocus = 0;
  Object.assign(view, {
    buffers: [], activeBufferId: null, prepareFindSyntax() {},
    file: 'test.txt', fileText: text, lineOffsets: buildLineOffsets(text), cursorLine: 1,
    openSerial: 1, findOpen: true, findQuery: query, findViewRevision: 0,
    findScroll: { scroll_to_item() {} }, findInput: {
      value: () => query, set_value: value => { query = value; },
      set_selected_range() {}, focus: () => inputFocus++,
    },
    code: {
      value: () => { reads++; return text; },
      selected_range: () => range,
      set_selected_range: value => { range = value; },
      focus: () => assert.fail('Search navigation must not take keyboard focus'),
    },
    onCursorLineChanged() {},
  });
  view.resetFindResults();
  const cx = {
    notify() {},
    timer: { after(ms, fn) {
      const timer = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } };
      timers.push(timer);
      return timer;
    } },
  };
  return { view, cx, timers, query: value => { query = value; },
    reads: () => reads, range: () => range, inputFocus: () => inputFocus };
}

test('file find history recomputes highlights and restores draft without moving focus', () => {
  const f = fixture();
  f.view.findHistory = new SearchHistory(['beta']);
  f.cx.stop_propagation = () => {};
  f.view.recallFindHistory(-1, f.cx);
  assert.equal(f.view.findQuery, 'beta');
  assert.equal(f.view.findMatches.length, 1);
  assert.equal(f.range().start, 6);
  f.view.recallFindHistory(1, f.cx);
  assert.equal(f.view.findQuery, 'alpha');
  assert.equal(f.view.findMatches.length, 2);
  assert.equal(f.inputFocus(), 0);
});

test('opening find reads the editor once and repairs offsets after a pending edit', () => {
  const f = fixture('line one\nalpha');
  f.view.fileText = 'old content';
  f.view.lineOffsets = [0];
  f.view.openFind(f.cx);
  assert.equal(f.reads(), 1);
  assert.equal(f.view.cursorLine, 2);
  assert.equal(f.range().start, 9);
  assert.equal(f.inputFocus(), 1);
});

test('editor change recomputation reuses the buffer already copied by the caller', () => {
  const f = fixture();
  f.view.recomputeFind(f.cx, { text: f.view.fileText });
  assert.equal(f.reads(), 0);
  assert.equal(f.view.findMatches.length, 2);
});

test('find navigation updates selection without scheduling any focus change', () => {
  const f = fixture();
  f.view.recomputeFind(f.cx);
  f.view.stepFind(1, f.cx);
  assert.equal(f.range().start, 11);
  assert.equal(f.timers.length, 0);
  assert.equal(f.inputFocus(), 0);
});

test('queries reuse the highlight document, and closing find preserves the editor and edits', () => {
  const f = fixture('unsaved alpha');
  f.view.dirty = true;
  f.view.savedText = 'alpha';
  f.view.recomputeFind(f.cx);
  const document = f.view.findDocument, editor = f.view.code;
  f.query('unsaved');
  f.view.handleFindInputChange(f.cx);
  assert.equal(f.view.findDocument, document);
  assert.equal(f.reads(), 1);
  editor.focus = () => {};
  f.view.closeFind(f.cx);
  assert.equal(f.view.findDocument, null);
  assert.equal(f.view.code, editor);
  assert.equal(f.view.dirty, true);
  assert.equal(f.view.fileText, 'unsaved alpha');
});

test('typing a new query clears stale matches; Enter flushes the pending query once', () => {
  const f = fixture('alpha beta ' + 'x'.repeat(200_000));
  f.view.recomputeFind(f.cx);
  f.query('beta');
  f.view.handleFindInputChange(f.cx);
  assert.equal(f.view.findMatches.length, 0);
  assert.equal(f.timers.length, 1);
  const before = f.reads();
  f.view.stepFind(1, f.cx);
  assert.equal(f.reads(), before); // The read-only find view reuses its text snapshot.
  assert.equal(f.range().start, 6);
  assert.equal(f.timers[0].cancelled, true);
  assert.equal(f.view.findDebounceTimer, null);
});

test('clearing or changing options cancels the pending search', () => {
  const f = fixture('alpha ' + 'x'.repeat(200_000));
  f.query('ALPHA');
  f.view.handleFindInputChange(f.cx);
  f.view.toggleFindOption('findCase', f.cx);
  assert.equal(f.timers[0].cancelled, true);
  assert.equal(f.view.findMatches.length, 0);
  f.query('alpha');
  f.view.handleFindInputChange(f.cx);
  f.query('');
  const before = f.reads();
  f.view.handleFindInputChange(f.cx);
  assert.equal(f.timers[1].cancelled, true);
  assert.equal(f.view.findMatches.length, 0);
  assert.equal(f.reads(), before);
});

test('a late debounce cannot search a newly opened file or a closed find bar', () => {
  for (const change of [view => view.openSerial++, view => { view.findOpen = false; }]) {
    const f = fixture('x'.repeat(200_000));
    f.query('beta');
    f.view.handleFindInputChange(f.cx);
    change(f.view);
    f.timers[0].fn(f.cx);
    assert.equal(f.reads(), 0);
  }
});

test('native actions and mod commands share save/find/Escape guards', () => {
  const f = fixture();
  const calls = [];
  f.view.openFind = () => calls.push('find');
  f.view.closeFind = () => { calls.push('close'); f.view.findOpen = false; };
  f.view.toggleBlameMode = () => calls.push('blame');
  f.view.saveFile = () => calls.push('save');
  assert.equal(f.view.handleCommand('code-search-files.find', f.cx), true);
  assert.equal(f.view.handleCommand('find', f.cx), true);
  f.view.blameMode = true;
  assert.equal(f.view.handleCommand('escape', f.cx), true);
  assert.equal(f.view.handleCommand('escape', f.cx), true);
  assert.equal(f.view.handleCommand('save', f.cx), false);
  f.view.blameMode = false;
  assert.equal(f.view.handleCommand('save', f.cx), true);
  assert.equal(f.view.handleCommand('toggle-case', f.cx), false);
  f.view.file = null;
  assert.equal(f.view.handleCommand('find', f.cx), false);
  assert.deepEqual(calls, ['find', 'find', 'close', 'blame', 'save']);
});

test('copy-path copies active buffer absolute path, replaces prior toast, and ignores empty editor', () => {
  notifications.length = 0;
  closedOverlays.length = 0;
  const copied = [];
  const cx = { write_to_clipboard: text => copied.push(text) };
  const view = new SearchFiles();
  const b1 = { id: 'b1', path: '/repo/src/a.js', relPath: 'src/a.js', name: 'a.js', on: 'devbox' };
  const b2 = { id: 'b2', path: '/repo/src/b.js', relPath: 'src/b.js', name: 'b.js', on: null };
  Object.assign(view, { buffers: [b1, b2], activeBufferId: 'b1', copyToastId: null, blameMode: true });

  assert.equal(view.handleCommand('code-search-files.copy-path', cx), true);
  assert.deepEqual(copied, ['/repo/src/a.js']);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].title, '已复制路径');
  assert.equal(notifications[0].body, '/repo/src/a.js');
  assert.equal(notifications[0].level, 'success');

  const firstToastId = notifications[0].id;
  view.activeBufferId = 'b2';
  assert.equal(view.handleCommand('copy-path', cx), true);
  assert.deepEqual(copied, ['/repo/src/a.js', '/repo/src/b.js']);
  assert.deepEqual(closedOverlays, [firstToastId]);
  assert.equal(notifications[1].body, '/repo/src/b.js');

  view.buffers = [];
  view.activeBufferId = null;
  assert.equal(view.handleCommand('copy-path', cx), false);
  assert.equal(copied.length, 2);
});

function asyncSyntaxFixture() {
  const f = fixture('const alpha = "alpha";');
  delete f.view.prepareFindSyntax;
  f.view.syntaxRequest = 0;
  const jobs = [];
  f.cx.spawn = fn => { const job = fn(f.cx); jobs.push(job); return job; };
  return { ...f, jobs };
}

test('late syntax results cannot repaint a closed search or another file', async () => {
  for (const close of [false, true]) {
    const f = asyncSyntaxFixture();
    let resolve;
    loadSyntaxImpl = () => new Promise(r => { resolve = r; });
    f.view.recomputeFind(f.cx);
    const old = f.view.findDocument;
    assert.equal(f.view.syntaxPending, true);
    if (close) { f.view.code.focus = () => {}; f.view.closeFind(f.cx); }
    else { f.view.file = 'other.js'; f.view.findDocument = null; }
    resolve([{ start:0,end:5,kind:'keyword' }]);
    await Promise.all(f.jobs);
    assert.equal(old.syntax.length, 0);
    assert.equal(f.view.findDocument, null);
  }
});

test('syntax errors keep a visible error and never substitute approximate colors', async () => {
  const f = asyncSyntaxFixture();
  loadSyntaxImpl = async () => { throw new Error('missing helper'); };
  f.view.recomputeFind(f.cx);
  await Promise.all(f.jobs);
  assert.equal(f.view.syntaxPending, false);
  assert.equal(f.view.syntaxError, 'missing helper');
  assert.equal(f.view.findDocument.syntax.length, 0);
  assert.equal(f.view.findMatches.length, 2);
});

test('query changes reuse the in-flight native parse and keep its latest match position', async () => {
  const f = asyncSyntaxFixture();
  let resolve, calls = 0;
  loadSyntaxImpl = () => { calls++; return new Promise(r => { resolve = r; }); };
  f.view.recomputeFind(f.cx);
  const doc=f.view.findDocument;
  f.query('const');
  f.view.handleFindInputChange(f.cx);
  resolve([{start:0,end:5,kind:'keyword'}]);
  await Promise.all(f.jobs);
  assert.equal(calls,1);
  assert.equal(f.view.findDocument,doc);
  assert.equal(doc.syntax[0].kind,'keyword');
  assert.equal(f.view.syntaxPending,false);
  assert.equal(f.view.findQuery,'const');
  assert.equal(f.range().start,0);
});

test('Pinned editor tabs group at the front and ignore close shortcut', () => {
  actions.length = 0;
  notifications.length = 0;
  const mk = id => ({ id, key: id, path: `/${id}.js`, name: `${id}.js`, on: null, dirty: false, editor: { focus() {}, release() {} } });
  const [b1, b2, b3] = ['b1', 'b2', 'b3'].map(mk);
  const view = new SearchFiles();
  Object.assign(view, {
    paneId: 'p-ed', targetTab: 't1', targetSpace: 's1',
    buffers: [b1, b2, b3], activeBufferId: 'b3', drafts: {}, treeOpen: false,
    syncPaneTitle() {}, restoreZoomAfterBlame() {},
  });
  const cx = { notify() {}, spawn() {} };
  assert.equal(view.handleCommand('toggle-pin', cx), true);
  assert.deepEqual(view.buffers.map(b => b.id), ['b3', 'b1', 'b2']);
  view.togglePinBuffer('b2', cx);
  assert.deepEqual(view.buffers.map(b => b.id), ['b3', 'b2', 'b1']);
  assert.equal(view.handleCommand('close-panel', cx), true);
  assert.equal(view.buffers.length, 3);
  assert.equal(notifications.at(-1).title, '标签已固定');
  assert.equal(actions.length, 0);
  view.togglePinBuffer('b3', cx);
  assert.deepEqual(view.buffers.map(b => b.id), ['b2', 'b3', 'b1']);
  assert.equal(b3.pinned, false);
});

test('toggle-explorer command works via Cmd+E with or without an open file', () => {
  let refreshed = 0;
  let notified = 0;
  const view = new SearchFiles();
  Object.assign(view, {
    buffers: [], activeBufferId: null, file: null,
    treeOpen: true, treeContext: null, treeEntries: new Map(),
    refreshTree() { refreshed++; },
    revealFileInTree() {},
  });
  const cx = { notify() { notified++; } };
  assert.equal(view.handleCommand('toggle-explorer', cx), true);
  assert.equal(view.treeOpen, false);
  assert.equal(view.handleCommand('code-search-files.toggle-explorer', cx), true);
  assert.equal(view.treeOpen, true);
  assert.equal(refreshed, 1);
  assert.equal(notified, 2);
});
