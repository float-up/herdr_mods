import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as find from '../mods/code-search-files/find.js';
import { buildLineOffsets, offsetToLine, splitFilePath } from '../mods/code-search-files/git-info.js';
import * as router from '../mods/code-search-files/editor-router.js';
import * as explorer from '../mods/code-search-files/explorer.js';
import * as drafts from '../mods/code-search-files/drafts.js';
import * as fileSync from '../mods/code-search-files/file-sync.js';
import { findSpotlightMutedColor } from '../mods/code-search-files/syntax.js';

const {
  watchBatchMatchesFile,
  remapCursorRange,
  classifyDiskChange,
  probeRemoteFileStat,
} = fileSync;

test('watchBatchMatchesFile matches exact file, parent dir, and ancestors but ignores siblings', () => {
  assert.equal(watchBatchMatchesFile(['/repo/src/app.js'], '/repo/src/app.js', '/repo/src'), true);
  assert.equal(watchBatchMatchesFile(['/repo/src/'], '/repo/src/app.js', '/repo/src'), true);
  assert.equal(watchBatchMatchesFile(['/repo'], '/repo/src/app.js', '/repo/src'), true);
  assert.equal(watchBatchMatchesFile(['/repo/src/other.js'], '/repo/src/app.js', '/repo/src'), false);
  assert.equal(watchBatchMatchesFile(['/repo/src2/app.js'], '/repo/src/app.js', '/repo'), false);
  // Symlinked parent dir (e.g. macOS /tmp -> /private/tmp) emits canonical paths
  assert.equal(watchBatchMatchesFile(['/private/tmp/test.txt'], '/tmp/test.txt', '/tmp'), true);
  assert.equal(watchBatchMatchesFile(['/private/tmp'], '/tmp/test.txt', '/tmp'), true);
  assert.equal(watchBatchMatchesFile(['/private/tmp/other.txt'], '/tmp/test.txt', '/tmp'), false);
  assert.equal(watchBatchMatchesFile([], '/repo/src/app.js', '/repo/src'), false);
});

test('remapCursorRange preserves line/col and clamps to new document bounds', () => {
  const oldText = 'first line\nsecond line here\nthird line\n';
  const oldOffsets = buildLineOffsets(oldText);
  // Line 2, col 7 ("second |line here")
  const oldStart = oldOffsets[1] + 7;
  const newText = 'first line\nsecond line updated\nthird line\nfourth\n';
  const newOffsets = buildLineOffsets(newText);
  const res = remapCursorRange(oldText, oldOffsets, { start: oldStart, end: oldStart + 4 }, newText, newOffsets);
  assert.equal(res.cursorLine, 2);
  assert.equal(res.start, newOffsets[1] + 7);
  assert.equal(res.end, newOffsets[1] + 11);

  // Shorter file: clamps line and col safely
  const shortText = 'hi\n';
  const shortOffsets = buildLineOffsets(shortText);
  const clamped = remapCursorRange(oldText, oldOffsets, { start: oldOffsets[2] + 8, end: oldOffsets[2] + 8 }, shortText, shortOffsets);
  assert.equal(clamped.cursorLine, 2);
  assert.ok(clamped.start <= shortText.length && clamped.end <= shortText.length);
});

test('classifyDiskChange handles clean reload, dirty conflict, convergence, dismiss, delete, and binary', () => {
  assert.deepEqual(
    classifyDiskChange({ savedText: 'a', currentText: 'a', dirty: false, diskText: 'a' }),
    { action: 'noop' },
  );
  assert.deepEqual(
    classifyDiskChange({ savedText: 'a', currentText: 'a', dirty: false, diskText: 'b' }),
    { action: 'auto-reload' },
  );
  assert.deepEqual(
    classifyDiskChange({ savedText: 'a', currentText: 'local', dirty: true, diskText: 'remote' }),
    { action: 'conflict' },
  );
  assert.deepEqual(
    classifyDiskChange({ savedText: 'a', currentText: 'same', dirty: true, diskText: 'same' }),
    { action: 'converged' },
  );
  assert.deepEqual(
    classifyDiskChange({ savedText: 'a', currentText: 'local', dirty: true, diskText: 'remote', dismissedExternalText: 'remote' }),
    { action: 'keep-dismissed' },
  );
  assert.deepEqual(
    classifyDiskChange({ savedText: 'a', currentText: 'local', dirty: true, diskText: 'remote-v2', dismissedExternalText: 'remote' }),
    { action: 'conflict' },
  );
  assert.deepEqual(
    classifyDiskChange({ savedText: 'a', currentText: 'a', dirty: false, diskText: null }),
    { action: 'deleted' },
  );
  assert.deepEqual(
    classifyDiskChange({ savedText: 'a', currentText: 'a', dirty: false, diskText: 'bin\0ary' }),
    { action: 'binary' },
  );
});

test('probeRemoteFileStat parses OK, MISSING, UNSUPPORTED, and errors', async () => {
  assert.deepEqual(
    await probeRemoteFileStat('/a/b.txt', 'dev', {
      exec: async () => ({ code: 0, stdout: 'OK 1700000000 2026-12-15 10:00:00.123 +0800 42 999\n' }),
    }),
    { kind: 'stat', sig: '1700000000 2026-12-15 10:00:00.123 +0800 42 999' },
  );
  assert.deepEqual(
    await probeRemoteFileStat('/a/b.txt', 'dev', {
      exec: async () => ({ code: 0, stdout: 'MISSING\n' }),
    }),
    { kind: 'missing' },
  );
  assert.deepEqual(
    await probeRemoteFileStat('/a/b.txt', 'dev', {
      exec: async () => ({ code: 0, stdout: 'UNSUPPORTED\n' }),
    }),
    { kind: 'unsupported' },
  );
  assert.deepEqual(
    await probeRemoteFileStat('/a/b.txt', 'dev', {
      exec: async () => { throw new Error('ssh timeout'); },
    }),
    { kind: 'error' },
  );
});

// ---- Controller integration tests ----

const mainSource = readFileSync(new URL('../mods/code-search-files/main.js', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?;\n/gm, '')
  .replace('export default class SearchFiles', 'class SearchFiles');

function createHarness({ readTextFile, exec, watchFolder, windowState = { visible: true, active: true } }) {
  const sandbox = {
    View: class {}, ...find, ...router, ...explorer, ...drafts, ...fileSync, findSpotlightMutedColor,
    buildLineOffsets, offsetToLine, splitFilePath,
    checking: () => false,
    theme: () => ({ background: '#1a1d24', foreground: '#edf0f7', surface: '#1f232c', muted: '#b2bacb' }),
    settings: () => ({ font_size: 12 }),
    window: () => windowState,
    readTextFile,
    exec: exec ?? (async () => ({ code: 1, stdout: '', stderr: '' })),
    watchFolder: watchFolder ?? (() => {
      const p = new Promise(() => {});
      p.cancel = () => {};
      return p;
    }),
    run() {},
    notify() {},
    focused: () => ({ tab: 't1', pane: 'p-ed' }),
    panes: () => [{ tab: 't1', pane: 'p-ed', mod: 'code-search-files' }],
    spaces: () => [{ id: 's1', active: true, tabs: [{ id: 't1', active: true }] }],
  };
  const SearchFiles = vm.runInNewContext(mainSource + '\nSearchFiles;', sandbox);
  const view = new SearchFiles();
  let notified = 0;
  const timers = [];
  const tasks = [];
  const cx = {
    notify() { notified++; },
    spawn(fn) {
      const p = Promise.resolve().then(() => fn(cx));
      tasks.push(p);
      return p;
    },
    timer: {
      after(ms, fn) {
        let cancelled = false;
        const entry = { ms, run: () => { if (!cancelled) fn(cx); }, cancel() { cancelled = true; } };
        timers.push(entry);
        return entry;
      },
    },
  };
  Object.assign(view, {
    _closed: false,
    buffers: [],
    activeBufferId: null,
    drafts: {},
    draftChanges: new Set(),
    findOpen: false,
    blameMode: false,
    treeOpen: false,
    windowActive: true,
    fileWatch: null,
    updateDraftFor() {},
    recomputeFind() {},
    loadFullBlame() {},
  });
  return {
    view,
    cx,
    timers,
    get notified() { return notified; },
    async flush() {
      while (tasks.length) {
        const batch = tasks.splice(0, tasks.length);
        await Promise.all(batch);
      }
    },
  };
}

function makeBuffer(overrides = {}) {
  const text = overrides.text ?? 'line1\nline2\nline3\n';
  let editorValue = text;
  let range = { start: 6, end: 6 };
  let focusCalls = 0;
  const editor = {
    value: () => editorValue,
    set_value: v => { editorValue = v; },
    selected_range: () => range,
    set_selected_range: r => { range = r; },
    focus: () => { focusCalls++; },
    release() {},
  };
  const buf = {
    id: 'b1',
    key: 'local:/repo/a.txt',
    path: '/repo/a.txt',
    name: 'a.txt',
    on: null,
    target: splitFilePath('/repo/a.txt'),
    serial: 1,
    loading: false,
    saving: false,
    dirty: false,
    text,
    savedText: text,
    lineOffsets: buildLineOffsets(text),
    cursorLine: 2,
    editor,
    syncInFlight: false,
    syncDebounceTimer: null,
    nextSyncAt: 0,
    remoteStatSig: null,
    externalChange: false,
    externalDiskText: null,
    dismissedExternalText: null,
    deletedOnDisk: false,
    dismissedDeleted: false,
    suppressEditorChange: false,
    saveConflict: false,
    saveError: null,
    saveNotice: null,
    saveNoticeTimer: null,
    changeDebounceTimer: null,
    recoverableDraft: null,
    inGitRepo: false,
    blameData: null,
    ...overrides,
  };
  return { buf, getFocusCalls: () => focusCalls, setEditorValue: v => { editorValue = v; } };
}

test('Clean local buffer auto-reloads in-place without stealing focus and preserves cursor line', async () => {
  let disk = 'line1\nline2-updated\nline3\n';
  const h = createHarness({ readTextFile: async () => disk });
  const { buf, getFocusCalls } = makeBuffer();
  h.view.buffers.push(buf);
  h.view.activeBufferId = buf.id;

  h.view.checkBufferExternalChange(buf, h.cx);
  await h.flush();

  assert.equal(buf.text, disk);
  assert.equal(buf.savedText, disk);
  assert.equal(buf.editor.value(), disk);
  assert.equal(buf.dirty, false);
  assert.equal(buf.cursorLine, 2);
  assert.equal(buf.saveNotice, '已同步');
  assert.equal(getFocusCalls(), 0);
});

test('Typing during in-flight async read prevents auto-reload from clobbering user edits', async () => {
  let resolveRead;
  const h = createHarness({
    readTextFile: () => new Promise(r => { resolveRead = r; }),
  });
  const { buf, setEditorValue } = makeBuffer();
  h.view.buffers.push(buf);
  h.view.activeBufferId = buf.id;

  h.view.checkBufferExternalChange(buf, h.cx);
  // Wait a microtask so readTextFile is called
  await Promise.resolve();
  // User types in editor while readTextFile is still in flight
  setEditorValue('line1\nmy unsaved edit\nline3\n');
  buf.dirty = true;
  resolveRead('line1\nexternal edit\nline3\n');
  await h.flush();

  assert.equal(buf.editor.value(), 'line1\nmy unsaved edit\nline3\n');
  assert.equal(buf.dirty, true);
  assert.equal(buf.externalChange, true);
  assert.equal(buf.externalDiskText, 'line1\nexternal edit\nline3\n');
});

test('Remote SSH buffer skips readTextFile when stat signature is unchanged and reloads when it changes', async () => {
  let statSig = '1700000001 2026-12-15 10:00:01.000 +0800 18 1234';
  let disk = 'line1\nline2\nline3\n';
  let reads = 0;
  const h = createHarness({
    readTextFile: async () => { reads++; return disk; },
    exec: async () => ({ code: 0, stdout: `OK ${statSig}\n` }),
  });
  const { buf } = makeBuffer({ on: 'devbox', remoteStatSig: statSig });
  h.view.buffers.push(buf);
  h.view.activeBufferId = buf.id;

  // Unchanged stat -> zero readTextFile calls
  h.view.checkBufferExternalChange(buf, h.cx);
  await h.flush();
  assert.equal(reads, 0);

  // Remote file changes -> stat changes -> readTextFile runs & auto-reloads
  statSig = '1700000002 2026-12-15 10:00:02.000 +0800 24 1234';
  disk = 'line1\nremote-v2\nline3\n';
  h.view.checkBufferExternalChange(buf, h.cx);
  await h.flush();
  assert.equal(reads, 1);
  assert.equal(buf.text, disk);
  assert.equal(buf.editor.value(), disk);
  assert.equal(buf.remoteStatSig, statSig);
});

test('Deleted file on disk flags deletedOnDisk without wiping editor content', async () => {
  const h = createHarness({ readTextFile: async () => null });
  const { buf } = makeBuffer();
  h.view.buffers.push(buf);
  h.view.activeBufferId = buf.id;

  h.view.checkBufferExternalChange(buf, h.cx);
  await h.flush();

  assert.equal(buf.deletedOnDisk, true);
  assert.equal(buf.editor.value(), 'line1\nline2\nline3\n');
});

test('Window refocus triggers immediate external sync check', async () => {
  let reads = 0;
  const windowState = { visible: true, active: false };
  const h = createHarness({
    readTextFile: async () => { reads++; return 'line1\nrefocused\nline3\n'; },
    windowState,
  });
  const { buf } = makeBuffer({ nextSyncAt: Date.now() + 60_000 });
  h.view.buffers.push(buf);
  h.view.activeBufferId = buf.id;

  // First tick while unfocused records windowActive = false
  h.view.pollTick(h.cx);
  assert.equal(reads, 0);

  // Window becomes active -> refocused triggers immediate sync even before nextSyncAt
  windowState.active = true;
  h.view.pollTick(h.cx);
  await h.flush();
  assert.equal(reads, 1);
  assert.equal(buf.text, 'line1\nrefocused\nline3\n');
});
