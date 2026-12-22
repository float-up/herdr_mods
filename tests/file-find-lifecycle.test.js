import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { SearchHistory } from '../mods/code-search/history.js';
import * as find from '../mods/code-search-files/find.js';
import { buildLineOffsets, offsetToLine, splitFilePath } from '../mods/code-search-files/git-info.js';
import * as router from '../mods/code-search-files/editor-router.js';
import * as explorer from '../mods/code-search-files/explorer.js';
import * as drafts from '../mods/code-search-files/drafts.js';
import * as fileSync from '../mods/code-search-files/file-sync.js';
import * as largeFile from '../mods/code-search-files/large-file.js';
import { findSpotlightMutedColor } from '../mods/code-search-files/syntax.js';

// Exercise the actual controller, with only native GPUI/Herdr calls replaced.
const source = readFileSync(new URL('../mods/code-search-files/main.js', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?;\n/gm, '')
  .replace('export default class SearchFiles', 'class SearchFiles');
const actions = [];
const notifications = [];
const closedOverlays = [];
let toastSeq = 0;
let mockHerdrTheme = { background: '#1a1d24', foreground: '#edf0f7', surface: '#1f232c', muted: '#b2bacb' };
let mockGpuiTheme = {
  appearance: 'dark',
  is_dark: true,
  colors: { background: '#1a1d24', foreground: '#edf0f7', surface: '#1f232c', muted_foreground: '#b2bacb' },
  spacing: { md: 8 },
  radius: { md: 6 },
};
const setThemeCalls = [];
const mockShared = new Map();
const vmSandbox = {
  View: class {}, ...find, ...router, ...explorer, ...drafts, ...fileSync, ...largeFile, findSpotlightMutedColor,
  buildLineOffsets, offsetToLine, splitFilePath,
  checking: () => false,
  shared: key => (mockShared.has(key) ? mockShared.get(key) : null),
  setShared: (key, value) => {
    if (value === null || value === undefined) mockShared.delete(key);
    else mockShared.set(key, value);
  },
  theme: () => mockHerdrTheme,
  set_theme: next => {
    setThemeCalls.push(JSON.parse(JSON.stringify(next)));
    mockGpuiTheme = {
      appearance: next.appearance,
      is_dark: next.appearance === 'dark',
      colors: { ...next.tokens.colors },
      spacing: { ...next.tokens.spacing },
      radius: { ...next.tokens.radius },
    };
  },
  run: (command, args) => actions.push({ command, args }),
  notify: n => { const id = `toast-${++toastSeq}`; notifications.push({ id, ...n }); return id; },
  closeOverlay: id => closedOverlays.push(id),
  focused: () => ({ tab: 't1', pane: 'p-ed' }),
  panes: () => [{ tab: 't1', pane: 'p1', terminal: 'term1' }, { tab: 't1', pane: 'p-ed', mod: 'code-search-files' }],
  spaces: () => [{ id: 's1', active: true, tabs: [{ id: 't1', active: true }] }],
};
const SearchFiles = vm.runInNewContext(source + '\nSearchFiles;', vmSandbox);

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
    buffers: [], activeBufferId: null,
    file: 'test.txt', fileText: text, lineOffsets: buildLineOffsets(text), cursorLine: 1,
    openSerial: 1, findOpen: true, findQuery: query,
    findInput: {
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

test('closing find preserves the native editor instance and unsaved edits without swapping views', () => {
  const f = fixture('unsaved alpha');
  f.view.dirty = true;
  f.view.savedText = 'alpha';
  f.view.recomputeFind(f.cx);
  const editor = f.view.code;
  let focused = 0;
  f.query('unsaved');
  f.view.handleFindInputChange(f.cx);
  editor.focus = () => { focused++; };
  f.view.closeFind(f.cx);
  assert.equal(f.view.findOpen, false);
  assert.equal(focused, 1);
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
  f.view.stepFind(1, f.cx);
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

test('Files toggle saves open buffers/pin state and restores lazily on reopen, while Cmd+W clears single-file session', () => {
  actions.length = 0;
  const view1 = new SearchFiles();
  const b1 = { id: 'b1', key: '\0/repo/a.js', path: '/repo/a.js', name: 'a.js', on: null, dirty: false, pinned: true, cursorLine: 12, softWrap: true, tabSize: 4, editor: { blur() {}, release() {} } };
  const b2 = { id: 'b2', key: '\0/repo/b.js', path: '/repo/b.js', name: 'b.js', on: null, dirty: false, pinned: false, cursorLine: 34, softWrap: false, tabSize: 2, editor: { blur() {}, release() {} } };
  Object.assign(view1, {
    paneId: 'p-ed', targetTab: 't1', targetSpace: 's1', root: '/repo', on: null,
    treeOpen: false, blameMode: false, skipSessionSave: false,
    buffers: [b1, b2], activeBufferId: 'b2',
    restoreZoomAfterBlame() {},
  });
  view1.closeSelfPane({ notify() {} });
  assert.deepEqual(actions.map(x => x.command), ['pane.close', 'pane.focus']);

  // Reopen restores snapshot lazily: only active buffer loads immediately; inactive loads on selectBuffer.
  const loaded = [];
  const view2 = new SearchFiles();
  Object.assign(view2, {
    targetTab: 't1', targetSpace: 's1', root: '/other', on: null,
    treeOpen: true, blameMode: false, buffers: [], activeBufferId: null,
    loadBufferContent(buf, req) { loaded.push({ path: buf.path, line: req?.line }); buf.loading = true; },
    revealFileInTree() {}, syncPaneTitle() {}, expandZoomForBlame() {},
  });
  const saved = view1.buildSessionSnapshot();
  assert.equal(view2.restoreSessionSnapshot(saved, { notify() {} }), true);
  assert.deepEqual(view2.buffers.map(b => [b.path, b.pinned, b.cursorLine, b.softWrap, b.tabSize]), [
    ['/repo/a.js', true, 12, true, 4],
    ['/repo/b.js', false, 34, false, 2],
  ]);
  assert.equal(view2.treeOpen, false);
  assert.equal(view2.activeBuffer().path, '/repo/b.js');
  assert.deepEqual(loaded, [{ path: '/repo/b.js', line: 34 }]);

  // Selecting deferred tab triggers on-demand load at its saved line.
  view2.selectBuffer(view2.buffers[0].id, { notify() {} });
  assert.deepEqual(loaded, [
    { path: '/repo/b.js', line: 34 },
    { path: '/repo/a.js', line: 12 },
  ]);

  // Explicit Cmd+W on sole unpinned buffer clears saved session.
  actions.length = 0;
  const view3 = new SearchFiles();
  const sole = { id: 'sole', key: '\0/repo/c.js', path: '/repo/c.js', name: 'c.js', on: null, dirty: false, pinned: false, cursorLine: 1, editor: { blur() {}, release() {} } };
  Object.assign(view3, {
    paneId: 'p-ed', targetTab: 't1', targetSpace: 's1', root: '/repo', on: null,
    treeOpen: false, skipSessionSave: false, buffers: [sole], activeBufferId: 'sole',
    restoreZoomAfterBlame() {},
  });
  view3.saveTabSession('t1');
  assert.equal(view3.handleCommand('close-panel', { notify() {} }), true);
  assert.equal(view3.skipSessionSave, true);
  assert.deepEqual(actions.map(x => x.command), ['pane.close', 'pane.focus']);
});

test('popOutToTab transfers all open buffers, pin state and treeOpen to a standalone Files tab and closes split pane', () => {
  actions.length = 0;
  const view = new SearchFiles();
  const b1 = { id: 'b1', key: '\0/repo/a.js', path: '/repo/a.js', name: 'a.js', on: null, dirty: false, pinned: true, cursorLine: 9, softWrap: false, tabSize: 2 };
  const b2 = { id: 'b2', key: '\0/repo/b.js', path: '/repo/b.js', name: 'b.js', on: null, dirty: false, pinned: false, cursorLine: 25, softWrap: true, tabSize: 4 };
  Object.assign(view, {
    paneId: 'p-ed', targetTab: 't1', targetSpace: 's1', root: '/repo', on: null,
    treeOpen: true, blameMode: false, skipSessionSave: false,
    buffers: [b1, b2], activeBufferId: 'b2',
  });
  view.popOutToTab({ notify() {} });
  assert.deepEqual(actions.map(x => x.command), ['tab.new', 'pane.close']);
  assert.equal(actions[0].args.name, 'Files');
  assert.equal(actions[0].args.mod, 'code-search-files');
  assert.equal(actions[0].args.props.showTree, true);
  assert.deepEqual(JSON.parse(JSON.stringify(actions[0].args.props.sessionSnapshot)), {
    root: '/repo',
    on: null,
    treeOpen: true,
    blameMode: false,
    activeKey: '\0/repo/b.js',
    buffers: [
      { path: '/repo/a.js', on: null, line: 9, pinned: true, softWrap: false, tabSize: 2 },
      { path: '/repo/b.js', on: null, line: 25, pinned: false, softWrap: true, tabSize: 4 },
    ],
  });
  assert.equal(actions[1].args.pane, 'p-ed');
  assert.equal(view.skipSessionSave, true);
});

test('claimPaneId reclaims same-tab pane after hot-reload even before stale view closes', () => {
  const stale = new SearchFiles();
  Object.assign(stale, { paneId: null, targetTab: 't1', _closed: false });
  assert.equal(stale.claimPaneId(), 'p-ed');

  const reloaded = new SearchFiles();
  Object.assign(reloaded, { paneId: null, targetTab: 't1', _closed: false });
  assert.equal(reloaded.claimPaneId(), 'p-ed');
  assert.equal(reloaded.paneId, 'p-ed');
});

test('selecting other text in native Editor while find is open and pressing Cmd+F re-searches it', () => {
  const text = 'first_alpha\nsecond_beta\nthird_beta\nfourth_alpha';
  const f = fixture(text);
  f.view.findHistory = new SearchHistory([]);
  f.view.findQuery = 'alpha';
  f.view.recomputeFind(f.cx, { text, jump: true });

  // User selects "third_beta" directly inside the live native Editor while find bar is open
  const start = text.indexOf('third_beta');
  f.view.code.set_selected_range({ start, end: start + 'third_beta'.length });

  f.view.openFind(f.cx);
  assert.equal(f.view.findQuery, 'third_beta');
  assert.equal(f.view.findMatches.length, 1);
  assert.equal(f.view.findIndex, 0);
  assert.equal(f.range().start, start);
  assert.equal(f.range().end, start + 'third_beta'.length);
});

test('findSpotlightMutedColor dims inactive line numbers across dark and light themes', () => {
  assert.equal(findSpotlightMutedColor('#1f232c', '#edf0f7', true), '#40444c');
  assert.equal(findSpotlightMutedColor('#f5f7fa', '#1b1e26', false), '#ced0d4');
  assert.equal(findSpotlightMutedColor('invalid', '#edf0f7', true), '#3e4656');
  assert.equal(findSpotlightMutedColor('invalid', '#1b1e26', false), '#cbd1dc');
});

test('openFind activates line-number spotlight via set_theme and closeFind/close restore it safely', async () => {
  setThemeCalls.length = 0;
  mockHerdrTheme = { background: '#1a1d24', foreground: '#edf0f7', surface: '#1f232c', muted: '#b2bacb' };
  mockGpuiTheme = {
    appearance: 'dark',
    is_dark: true,
    colors: { background: '#1a1d24', foreground: '#edf0f7', surface: '#1f232c', muted_foreground: '#b2bacb' },
    spacing: { md: 8 },
    radius: { md: 6 },
  };
  const f = fixture('alpha\nbeta\ngamma');
  f.view.findOpen = false;
  f.view.code.focus = () => {};
  const cx = { ...f.cx, theme: () => mockGpuiTheme };

  // Opening find dims only muted_foreground while preserving foreground
  f.view.openFind(cx);
  assert.equal(setThemeCalls.length, 1);
  assert.equal(setThemeCalls[0].tokens.colors.muted_foreground, '#40444c');
  assert.equal(setThemeCalls[0].tokens.colors.foreground, '#edf0f7');

  // Closing find restores original muted_foreground
  f.view.closeFind(cx);
  assert.equal(setThemeCalls.length, 2);
  assert.equal(setThemeCalls[1].tokens.colors.muted_foreground, '#b2bacb');

  // If user switches theme while find is open, closing find must NOT clobber the new theme
  f.view.openFind(cx);
  assert.equal(setThemeCalls.length, 3);
  mockHerdrTheme = { background: '#ffffff', foreground: '#1b1e26', surface: '#f5f7fa', muted: '#495060' };
  mockGpuiTheme = {
    appearance: 'light',
    is_dark: false,
    colors: { background: '#ffffff', foreground: '#1b1e26', surface: '#f5f7fa', muted_foreground: '#495060' },
    spacing: { md: 8 },
    radius: { md: 6 },
  };
  f.view.closeFind(cx);
  assert.equal(setThemeCalls.length, 3);

  // Closing the view while find is still open restores theme cleanly without cx
  f.view.openFind(cx);
  assert.equal(setThemeCalls.length, 4);
  assert.equal(setThemeCalls[3].tokens.colors.muted_foreground, '#ced0d4');
  f.view.findInput.release = () => {};
  f.view.blameScroll = { release() {} };
  await f.view.close();
  assert.equal(setThemeCalls.length, 5);
  assert.equal(setThemeCalls[4].tokens.colors.muted_foreground, '#495060');
});

test('planFindViewport stays stationary for on-screen matches and centers only off-screen jumps', () => {
  // Short file: never peeks
  assert.deepEqual(find.planFindViewport(10, 20, 40, { top: 1, bottom: 20 }), {
    peekLine: null, viewport: { top: 1, bottom: 20 },
  });
  // Already comfortably inside [138..183] (visible=46): zero peek, zero viewport shift
  assert.deepEqual(find.planFindViewport(162, 300, 46, { top: 138, bottom: 183 }), {
    peekLine: null, viewport: { top: 138, bottom: 183 },
  });
  // Jumping off-screen DOWN from [1..46] to line 160: single bottom peek to 183 -> viewport [138..183]
  assert.deepEqual(find.planFindViewport(160, 300, 46, { top: 1, bottom: 46 }), {
    peekLine: 183, viewport: { top: 138, bottom: 183 },
  });
  // Jumping off-screen UP from [218..263] to line 100: single top peek to 77 -> viewport [77..122]
  assert.deepEqual(find.planFindViewport(100, 300, 46, { top: 218, bottom: 263 }), {
    peekLine: 77, viewport: { top: 77, bottom: 122 },
  });
});

test('jumpToFindMatch centers off-screen match once, then steps through same-screen matches without peeking', () => {
  const hitLines = new Set([120, 124, 128, 190]);
  const lines = Array.from({ length: 240 }, (_, i) => `line_${i + 1} ${hitLines.has(i + 1) ? 'dark' : 'filler'}`);
  const text = lines.join('\n') + '\n';
  const f = fixture(text);
  f.view.height = 500;
  f.view.editorBodyH = 430; // visibleLines = floor(430 / 19) = 22
  f.view.estViewport = { top: 1, bottom: 22 };
  f.view.code.focus = () => {};
  const ranges = [];
  const origSet = f.view.code.set_selected_range;
  f.view.code.set_selected_range = r => { ranges.push(r); origSet(r); };

  f.query('dark');
  f.view.findQuery = 'dark';
  f.view.recomputeFind(f.cx, { text, jump: true });

  // First match (line 120) is off-screen from [1..22]: single peek down to 131, then exact match
  const m0 = f.view.findMatches[0];
  assert.equal(f.view.cursorLine, 120);
  assert.equal(ranges.length, 1);
  assert.equal(offsetToLine(f.view.lineOffsets, ranges[0].start), 131);
  assert.equal(f.timers.length, 1);
  f.timers[0].fn(f.cx);
  assert.deepEqual(JSON.parse(JSON.stringify(f.range())), { start: m0.start, end: m0.end });
  assert.equal(f.view.findCenterTimer, null);

  // Second match (line 124) & third match (line 128) are ALREADY inside [110..131]: zero peek, zero timer!
  ranges.length = 0;
  f.view.stepFind(1, f.cx);
  const m1 = f.view.findMatches[1];
  assert.equal(f.timers.length, 1);
  assert.equal(ranges.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(f.range())), { start: m1.start, end: m1.end });

  ranges.length = 0;
  f.view.stepFind(1, f.cx);
  const m2 = f.view.findMatches[2];
  assert.equal(f.timers.length, 1);
  assert.equal(ranges.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(f.range())), { start: m2.start, end: m2.end });

  // Fourth match (line 190) is off-screen: peeks once, and Esc mid-peek commits exact match immediately
  f.view.stepFind(1, f.cx);
  const m3 = f.view.findMatches[3];
  assert.equal(f.timers.length, 2);
  assert.ok(f.view.findCenterTimer);
  f.view.closeFind(f.cx);
  assert.equal(f.view.findCenterTimer, null);
  assert.deepEqual(JSON.parse(JSON.stringify(f.range())), { start: m3.start, end: m3.end });
});

test('nonScrollingMatchRange anchors off-right long-line matches at column 0 when softWrap is off', () => {
  const shortLine = 'const dark = 1;\n';
  const longLine = 'const prefix = "' + 'a'.repeat(120) + '"; const dark = 2;\n';
  const text = shortLine + longLine;
  const offsets = buildLineOffsets(text);
  const mShort = { start: shortLine.indexOf('dark'), end: shortLine.indexOf('dark') + 4 };
  const mLongStart = text.indexOf('dark', shortLine.length);
  const mLong = { start: mLongStart, end: mLongStart + 4 };

  // Within visible width: selects exact match
  assert.deepEqual(find.nonScrollingMatchRange(text, offsets, mShort, { softWrap: false, safeCols: 60 }), mShort);
  // Past visible width: anchors at column 0 of line 2 so horizontal scroll never moves
  assert.deepEqual(find.nonScrollingMatchRange(text, offsets, mLong, { softWrap: false, safeCols: 60 }), {
    start: shortLine.length, end: shortLine.length,
  });
  // With softWrap enabled: no horizontal scroll exists, so exact match is preserved
  assert.deepEqual(find.nonScrollingMatchRange(text, offsets, mLong, { softWrap: true, safeCols: 60 }), mLong);
});

test('standalone Files tab never renames excluded/unregistered pane and restores saved space session', async () => {
  actions.length = 0;
  // Save a session from a standalone tab closing via Files toggle / tab close
  const first = new SearchFiles();
  const b1 = { id: 'b1', key: '\0/repo/a.js', path: '/repo/a.js', name: 'a.js', on: null, dirty: false, pinned: true, cursorLine: 15, softWrap: false, tabSize: 2, editor: { blur() {}, release() {} } };
  const b2 = { id: 'b2', key: '\0/repo/b.js', path: '/repo/b.js', name: 'b.js', on: null, dirty: false, pinned: false, cursorLine: 42, softWrap: true, tabSize: 4, editor: { blur() {}, release() {} } };
  Object.assign(first, {
    paneId: 'p-standalone-1', targetTab: 't-standalone', targetSpace: 's1', root: '/repo', on: null,
    treeOpen: true, blameMode: false, skipSessionSave: false, standaloneTab: true,
    buffers: [b1, b2], activeBufferId: 'b2',
    findInput: { release() {} }, blameScroll: { release() {} }, treeScroll: { release() {} },
    restoreZoomAfterBlame() {},
  });
  await first.close();

  // Newly opened standalone tab with excludePane='p-ed' must NOT claim p-ed or call pane.rename on it
  const next = new SearchFiles();
  Object.assign(next, {
    paneId: null, excludePane: 'p-ed', sourceTab: 't1', standaloneTab: true,
    targetTab: null, targetSpace: 's1', root: '/repo', on: null, buffers: [], activeBufferId: null,
  });
  assert.equal(next.claimPaneId(), null);
  next.syncPaneTitle();
  assert.equal(actions.some(a => a.command === 'pane.rename'), false);

  // Verify close() saved the standalone tab's buffers into SPACE_SESSIONS for s1, and next restores them
  const loaded = [];
  next.loadBufferContent = (buf, req) => loaded.push({ path: buf.path, line: req.line });
  const spaceSessions = vmSandbox.globalThis?.[Symbol.for('herdr.codeEditor.spaceSessions.v1')]
    ?? vm.runInContext('SPACE_SESSIONS', vmSandbox);
  const savedForSpace = spaceSessions.get('s1');
  assert.ok(savedForSpace);
  next.restoreSessionSnapshot(savedForSpace, { notify() {}, spawn() {} });
  assert.deepEqual(next.buffers.map(b => [b.path, b.pinned, b.cursorLine]), [
    ['/repo/a.js', true, 15],
    ['/repo/b.js', false, 42],
  ]);
  assert.deepEqual(loaded, [{ path: '/repo/b.js', line: 42 }]);
});

test('draft debounce merges rapid changes and reuses the supplied document snapshot', () => {
  const view = new SearchFiles(); view.drafts = {};
  const timers = [], tasks = [];
  const cx = { timer: { after(ms, fn) { const timer = { ms, fn, cancel() { this.cancelled = true; } }; timers.push(timer); return timer; } }, spawn(fn) { tasks.push(fn); } };
  const buf = { on: null, path: '/a', savedText: 'base', dirty: true, editor: { value() { assert.fail('duplicate full-text read'); } } };
  view.updateDraftFor(buf, cx, 'first'); view.updateDraftFor(buf, cx, 'second');
  assert.equal(timers[0].cancelled, true);
  assert.equal(timers[1].ms, 5000);
  assert.equal(tasks.length, 0);
  timers[1].fn(cx);
  assert.equal(tasks.length, 1);
  assert.equal([...view.draftChanges.values()][0].draftText, 'second');
});

test('global-search command opens code-search even when Editor Input context has focus', () => {
  for (const file of [null, '/repo/a.js']) {
    actions.length = 0;
    const view = new SearchFiles();
    Object.assign(view, { file });
    assert.equal(view.handleCommand('global-search', {}), true);
    assert.deepEqual(JSON.parse(JSON.stringify(actions)), [{ command: 'mod.open', args: { name: 'code-search' } }]);
  }
  assert.match(source, /\['cmd-shift-f',\s*'global-search'\]/);
  assert.match(source, /\['ctrl-shift-f',\s*'global-search'\]/);
});
