import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, chmodSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as find from '../mods/code-search-files/find.js';
import { buildLineOffsets, offsetToLine, splitFilePath } from '../mods/code-search-files/git-info.js';
import * as router from '../mods/code-search-files/editor-router.js';
import * as explorer from '../mods/code-search-files/explorer.js';
import * as drafts from '../mods/code-search-files/drafts.js';
import * as fileSync from '../mods/code-search-files/file-sync.js';
import { findSpotlightMutedColor } from '../mods/code-search-files/syntax.js';
import * as largeFile from '../mods/code-search-files/large-file.js';
import {
  LARGE_READ_PY,
  LARGE_WRITE_PY,
  AUTO_CACHE_MAX_BYTES,
  FULL_EDIT_MAX_BYTES,
  NORMAL_FILE_LIMIT_BYTES,
  formatBytes,
  formatWindowRange,
  looksLikeTooLargeError,
  parseJumpOffset,
  isLargeFragmentEditable,
  isFullEditEligible,
  createWindowCache,
  utf16OffsetForByteOffset,
  lineRangeForByteOffset,
  readLargeFileWindow,
  searchLargeFile,
  computeLargeFileSha,
  saveLargeFragment,
  saveLargeFullText,
} from '../mods/code-search-files/large-file.js';

const execFileAsync = promisify(execFile);

function makeExec() {
  return async (cmd, args) => {
    try {
      const { stdout, stderr } = await execFileAsync(cmd, args, { maxBuffer: 8 * 1024 * 1024 });
      return { code: 0, stdout, stderr };
    } catch (err) {
      return {
        code: typeof err?.code === 'number' ? err.code : 1,
        stdout: err?.stdout ?? '',
        stderr: err?.stderr ?? String(err?.message ?? err),
      };
    }
  };
}

test('pure helpers parse offsets, detect too-large errors, and enforce edit gates', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KiB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MiB');
  assert.equal(formatBytes(2 * 1024 * 1024 * 1024), '2.00 GiB');

  assert.equal(looksLikeTooLargeError('file exceeds 1 MiB limit'), true);
  assert.equal(looksLikeTooLargeError('Error: 文件超过 1 MiB'), true);
  assert.equal(looksLikeTooLargeError('text file too large (max 1048576 bytes)'), true);
  assert.equal(looksLikeTooLargeError('permission denied'), false);

  const total = 100 * 1024 * 1024;
  assert.equal(parseJumpOffset('0%', total), 0);
  assert.equal(parseJumpOffset('50%', total), 50 * 1024 * 1024);
  assert.equal(parseJumpOffset('100%', total), total);
  assert.equal(parseJumpOffset('10M', total), 10 * 1024 * 1024);
  assert.equal(parseJumpOffset('256K', total), 256 * 1024);
  assert.equal(parseJumpOffset('12345', total), 12345);
  assert.equal(parseJumpOffset('150%', total), null);
  assert.equal(parseJumpOffset('abc', total), null);

  assert.equal(isFullEditEligible(NORMAL_FILE_LIMIT_BYTES), false);
  assert.equal(isFullEditEligible(2 * 1024 * 1024), true);
  assert.equal(isFullEditEligible(FULL_EDIT_MAX_BYTES), true);
  assert.equal(isFullEditEligible(FULL_EDIT_MAX_BYTES + 1), false);
  assert.equal(isFullEditEligible(2 * 1024 * 1024, { isRegular: false }), false);
  assert.ok(AUTO_CACHE_MAX_BYTES >= FULL_EDIT_MAX_BYTES);

  assert.equal(isLargeFragmentEditable({ byteStart: 0, byteEnd: 100, binary: false, strictUtf8: true, hasTruncatedLine: false, isRegular: true }), true);
  assert.equal(isLargeFragmentEditable({ byteStart: 0, byteEnd: 100, binary: true, strictUtf8: false, hasTruncatedLine: false, isRegular: true }), false);
  assert.equal(isLargeFragmentEditable({ byteStart: 0, byteEnd: 100, binary: false, strictUtf8: false, hasTruncatedLine: false, isRegular: true }), false);
  assert.equal(isLargeFragmentEditable({ byteStart: 0, byteEnd: 100, binary: false, strictUtf8: true, hasTruncatedLine: true, isRegular: true }), false);

  const rangeText = formatWindowRange({ byteStart: 0, byteEnd: 256 * 1024 }, 1024 * 1024);
  assert.equal(rangeText, '0 B–256.0 KiB / 1.0 MiB (25%)');
});

test('window LRU cache covers offsets and evicts oldest entries', () => {
  const cache = createWindowCache(2);
  cache.set({ byteStart: 0, byteEnd: 1000, bof: true, eof: false, text: 'a' });
  cache.set({ byteStart: 2000, byteEnd: 3000, bof: false, eof: false, text: 'b' });
  assert.equal(cache.findContaining(10)?.text, 'a'); // touches 'a'
  cache.set({ byteStart: 4000, byteEnd: 5000, bof: false, eof: true, text: 'c' }); // evicts 'b'
  assert.equal(cache.size, 2);
  assert.equal(cache.findContaining(2500), null);
  assert.equal(cache.findContaining(10)?.text, 'a');
  assert.equal(cache.findContaining(5000)?.text, 'c');
});

test('utf16OffsetForByteOffset maps multi-byte UTF-8 accurately', () => {
  const win = { byteStart: 10, byteEnd: 40, text: '你好\nworld\n🚀ok' };
  assert.equal(utf16OffsetForByteOffset(win, 10), 0);
  // '你好\n' is 3+3+1 = 7 UTF-8 bytes, 3 UTF-16 code units.
  assert.equal(utf16OffsetForByteOffset(win, 17), 3);
  assert.deepEqual(lineRangeForByteOffset(win, 17), { start: 3, end: 8 });
  // '🚀' is 4 UTF-8 bytes, 2 UTF-16 units; 'world\n' is 6 bytes.
  assert.equal(utf16OffsetForByteOffset(win, 17 + 6 + 4), 3 + 6 + 2);
});

test('LARGE_READ_PY reads aligned windows, handles UTF-8, truncates long lines, and detects binary/invalid UTF-8', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'herdr-large-read-'));
  const exec = makeExec();
  try {
    const utf8Path = join(dir, 'sample.log');
    const lines = [];
    for (let i = 1; i <= 400; i++) {
      lines.push(`第 ${i} 行: payload-${'abc'.repeat(10)} ${i === 350 ? 'TARGET_HIT' : ''}`);
    }
    writeFileSync(utf8Path, lines.join('\n') + '\n', 'utf8');

    const head = await readLargeFileWindow({ path: utf8Path, offset: 0, length: 4096, mode: 'head', exec });
    assert.equal(head.bof, true);
    assert.equal(head.binary, false);
    assert.equal(head.strictUtf8, true);
    assert.equal(head.hasTruncatedLine, false);
    assert.ok(head.text.startsWith('第 1 行:'));
    assert.ok(head.text.endsWith('\n'));

    const tail = await readLargeFileWindow({ path: utf8Path, offset: head.stat.size, length: 2048, mode: 'tail', exec });
    assert.equal(tail.eof, true);
    assert.ok(tail.text.includes('第 400 行:'));

    const prev = await readLargeFileWindow({ path: utf8Path, offset: tail.byteStart, length: 2048, mode: 'end', exec });
    assert.equal(prev.byteEnd, tail.byteStart);
    assert.ok(prev.byteStart < prev.byteEnd);

    // Search returns indexed hits + prefetched windows
    const search = await searchLargeFile({ path: utf8Path, query: 'TARGET_HIT', prefetchCount: 4, exec });
    assert.equal(search.matches.length, 1);
    assert.equal(search.matches[0].line, 350);
    assert.ok(search.windows.length >= 1);
    assert.ok(search.windows[0].text.includes('TARGET_HIT'));

    // Long line truncation disables fragment editing safety gate
    const longPath = join(dir, 'long.txt');
    writeFileSync(longPath, 'short\n' + 'x'.repeat(5200) + 'END_MARK\nafter\n', 'utf8');
    const longWin = await readLargeFileWindow({ path: longPath, offset: 0, length: 16384, mode: 'head', maxLineBytes: 4000, exec });
    assert.equal(longWin.hasTruncatedLine, true);
    assert.equal(longWin.truncatedLines, 1);
    assert.equal(isLargeFragmentEditable(longWin), false);
    assert.ok(longWin.text.includes('已截断'));

    const longSearch = await searchLargeFile({ path: longPath, query: 'END_MARK', prefetchCount: 1, exec });
    assert.equal(longSearch.matches.length, 1);
    assert.equal(longSearch.matches[0].omitted, true);

    // Invalid UTF-8 keeps read-only preview but marks strictUtf8=false
    const badPath = join(dir, 'latin1.txt');
    writeFileSync(badPath, Buffer.from([0x68, 0x69, 0x20, 0xff, 0xfe, 0x0a]));
    const badWin = await readLargeFileWindow({ path: badPath, offset: 0, length: 1024, mode: 'head', exec });
    assert.equal(badWin.binary, false);
    assert.equal(badWin.strictUtf8, false);
    assert.equal(isLargeFragmentEditable(badWin), false);

    // Binary file detected via NUL byte
    const binPath = join(dir, 'bin.dat');
    writeFileSync(binPath, Buffer.from([0x41, 0x00, 0x42, 0x43]));
    const binWin = await readLargeFileWindow({ path: binPath, offset: 0, length: 1024, mode: 'head', exec });
    assert.equal(binWin.binary, true);
    assert.equal(isLargeFragmentEditable(binWin), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('searchLargeFile handles > 2 MiB files without worker 2 MiB limit and honors dash queries & regex errors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'herdr-large-search-'));
  const exec = makeExec();
  try {
    const bigPath = join(dir, 'over2m.log');
    const pad = 'log line filler 1234567890\n'.repeat(100_000); // ~2.7 MiB
    writeFileSync(bigPath, `${pad}--needle-end--\n`, 'utf8');

    const res = await searchLargeFile({ path: bigPath, query: '--needle-end--', prefetchCount: 2, exec });
    assert.equal(res.matches.length, 1);
    assert.ok(res.matches[0].byteOffset > 2 * 1024 * 1024);
    assert.ok(res.windows.length === 1);
    assert.ok(res.windows[0].text.includes('--needle-end--'));

    await assert.rejects(
      () => searchLargeFile({ path: bigPath, query: '[unclosed', regex: true, exec }),
      /./,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('saveLargeFragment atomically splices byte range, preserves mode, and rejects CAS conflicts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'herdr-large-save-'));
  const exec = makeExec();
  const writeFile = async (p, content) => writeFileSync(p, content, 'utf8');
  try {
    const target = join(dir, 'config.txt');
    const headPart = 'head-line-1234567890\n'.repeat(80); // ~1.7 KiB
    const midPart = 'middle-old-1\nmiddle-old-2\n'.repeat(60); // ~1.5 KiB
    const tailPart = 'tail-line-abcdef0123\n'.repeat(80); // ~1.7 KiB
    const original = headPart + midPart + tailPart;
    writeFileSync(target, original, 'utf8');
    chmodSync(target, 0o640);

    const win = await readLargeFileWindow({ path: target, offset: headPart.length, length: 1024, mode: 'start', exec });
    assert.ok(win.byteStart === headPart.length);
    assert.ok(win.byteEnd < headPart.length + midPart.length);
    const hashBefore = await computeLargeFileSha({ path: target, exec });

    const saved = await saveLargeFragment({
      path: target,
      on: null,
      byteStart: win.byteStart,
      byteEnd: win.byteEnd,
      text: 'middle-NEW-LINE!\n',
      expectedSize: win.stat.size,
      expectedSig: win.stat.sig,
      expectedWindowSha: win.windowSha,
      expectedFileSha: hashBefore.sha,
      returnFileSha: true,
      exec,
      writeFile,
    });
    assert.equal(saved.ok, true);
    assert.ok(saved.fileSha);
    assert.equal(statSync(target).mode & 0o777, 0o640);
    const updated = readFileSync(target, 'utf8');
    assert.ok(updated.startsWith(headPart));
    assert.ok(updated.includes('middle-NEW-LINE!\n'));
    assert.ok(updated.endsWith(tailPart));

    // Conflict detection refuses stale splice
    await assert.rejects(
      () => saveLargeFragment({
        path: target,
        on: null,
        byteStart: win.byteStart,
        byteEnd: win.byteEnd,
        text: 'stale-overwrite\n',
        expectedSize: win.stat.size,
        expectedSig: win.stat.sig,
        expectedWindowSha: win.windowSha,
        expectedFileSha: hashBefore.sha,
        exec,
        writeFile,
      }),
      err => err?.code === 'CONFLICT',
    );
    assert.equal(readFileSync(target, 'utf8'), updated);

    // Full streaming replace updates file atomically & checks CAS
    const fullHash = await computeLargeFileSha({ path: target, exec });
    const replacedText = 'replaced-full-file\n' + 'ok\n'.repeat(100);
    const fullSaved = await saveLargeFullText({
      path: target,
      on: null,
      text: replacedText,
      expectedSha: fullHash.sha,
      exec,
      writeFile,
    });
    assert.equal(fullSaved.ok, true);
    assert.equal(readFileSync(target, 'utf8'), replacedText);
    assert.equal(existsSync(target), true);

    await assert.rejects(
      () => saveLargeFullText({
        path: target,
        on: null,
        text: 'should-fail\n',
        expectedSha: fullHash.sha,
        exec,
        writeFile,
      }),
      err => err?.code === 'CONFLICT',
    );
    assert.equal(readFileSync(target, 'utf8'), replacedText);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LARGE_READ_PY and LARGE_WRITE_PY are valid Python syntax', async () => {
  await execFileAsync('python3', ['-c', `compile(${JSON.stringify(LARGE_READ_PY)}, 'large_read.py', 'exec')`]);
  await execFileAsync('python3', ['-c', `compile(${JSON.stringify(LARGE_WRITE_PY)}, 'large_write.py', 'exec')`]);
});

test('controller falls back to large-file mode, caches search prefetch windows, supports fragment edit & skips value() in full mode', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'herdr-large-ctrl-'));
  const target = join(dir, 'big.log');
  const partA = 'alpha-line-1234567890\n'.repeat(60);
  const partB = 'middle-MARKER-line\n' + 'filler-line-abcdef\n'.repeat(60);
  const partC = 'omega-line-9876543210\n'.repeat(60);
  writeFileSync(target, partA + partB + partC, 'utf8');

  const rawExec = makeExec();
  const execCalls = [];
  let editorValueCalls = 0;
  let editorText = '';
  const fakeEditor = () => ({
    value: () => { editorValueCalls++; return editorText; },
    set_value: v => { editorText = v; },
    selected_range: () => ({ start: 0, end: 0 }),
    set_selected_range: () => {},
    on: () => true,
    focus: () => {},
    blur: () => {},
    set_soft_wrap: () => {},
    set_tab_size: () => {},
    release: () => true,
  });
  const mainSource = readFileSync(new URL('../mods/code-search-files/main.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?;\n/gm, '')
    .replace('export default class SearchFiles', 'class SearchFiles');
  const tasks = [];
  const sandbox = {
    View: class {}, ...find, ...router, ...explorer, ...drafts, ...fileSync, ...largeFile, findSpotlightMutedColor,
    GIT_READ_FLAGS: ['--no-optional-locks'], MAX_FULL_BLAME_LINES: 3000, MAX_FULL_BLAME_BYTES: 512 * 1024,
    buildLineOffsets, offsetToLine, splitFilePath, parseCommitInfo: () => null,
    checking: () => false,
    theme: () => ({ background: '#1a1d24', foreground: '#edf0f7', surface: '#1f232c', muted: '#b2bacb' }),
    settings: () => ({ font_size: 12 }),
    window: () => ({ visible: true, active: true }),
    shared: () => null,
    setShared: () => {},
    readTextFile: async () => { throw new Error('file exceeds 1 MiB limit'); },
    exec: async (cmd, args, opts) => {
      execCalls.push({ cmd, op: args?.[3] });
      return rawExec(cmd, args, opts);
    },
    fs: { writeFile: async (p, content) => writeFileSync(p, content, 'utf8'), readFile: async p => readFileSync(p, 'utf8') },
    EditorState: { new: opts => { editorText = opts?.value ?? ''; return fakeEditor(); } },
    watchFolder: () => { const p = new Promise(() => {}); p.cancel = () => {}; return p; },
    run() {},
    notify() {},
    focused: () => ({ tab: 't1', pane: 'p-ed' }),
    panes: () => [{ tab: 't1', pane: 'p-ed', mod: 'code-search-files' }],
    spaces: () => [{ id: 's1', active: true, tabs: [{ id: 't1', active: true }] }],
  };
  const SearchFiles = vm.runInNewContext(mainSource + '\nSearchFiles;', sandbox);
  const view = new SearchFiles();
  Object.assign(view, {
    paneId: 'p-ed', targetTab: 't1', targetSpace: 's1',
    buffers: [], activeBufferId: null, blameMode: false, findOpen: false,
    root: dir, on: null, treeOpen: false,
    restoreZoomAfterBlame() {}, rememberQuickOpen() {}, syncPaneTitle() {},
    saveSpaceSession() {}, revealFileInTree() {}, syncActiveFileWatch() {},
    loadRemoteInfo() {}, loadGitDirAndHead() {}, startCursorTimer() {}, stopCursorTimer() {},
  });
  const cx = {
    notify() {},
    spawn(fn) {
      const p = Promise.resolve().then(() => fn(cx));
      tasks.push(p);
      return p;
    },
    timer: {
      after(_ms, fn) {
        let cancelled = false;
        return { cancel() { cancelled = true; }, run() { if (!cancelled) fn(cx); } };
      },
      every() { return { cancel() {} }; },
    },
  };
  const flush = async () => {
    for (let i = 0; i < 6; i++) {
      await Promise.all(tasks.splice(0));
      await new Promise(r => setTimeout(r, 15));
    }
  };

  try {
    view.openBuffer({ path: target, cwd: dir, on: null, focus: true }, cx);
    await flush();
    const buf = view.activeBuffer();
    assert.ok(buf);
    assert.equal(buf.largeMode, true);
    assert.equal(buf.largeEditMode, 'readonly');
    assert.ok(buf.largeWindow?.bof);

    // Search indexes the hit and prefetches window; selecting it hits LRU cache with 0 extra execs.
    view.findQuery = 'middle-MARKER-line';
    view.runLargeSearch(buf, cx);
    await flush();
    assert.equal(buf.largeSearchMatches.length, 1);
    const execCountAfterSearch = execCalls.length;
    view.selectLargeSearchMatch(buf, 0, cx);
    await flush();
    assert.equal(execCalls.length, execCountAfterSearch);
    assert.ok(buf.largeWindow.text.includes('middle-MARKER-line'));

    // Enter fragment edit, modify, save via atomic splice.
    view.enterLargeFragmentEdit(buf, cx);
    await flush();
    assert.equal(buf.largeEditMode, 'fragment');
    editorText = buf.largeWindow.text.replace('middle-MARKER-line', 'middle-EDITED-line');
    view.handleBufferEditorChange(buf, cx);
    view.saveBuffer(buf, cx);
    await flush();
    assert.equal(buf.dirty, false);
    assert.ok(readFileSync(target, 'utf8').includes('middle-EDITED-line'));

    // Full degraded mode must never call editor.value() on keystroke change events.
    buf.largeEditMode = 'full';
    buf.dirty = false;
    const beforeCalls = editorValueCalls;
    view.handleBufferEditorChange(buf, cx);
    assert.equal(buf.dirty, true);
    assert.equal(editorValueCalls, beforeCalls);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
