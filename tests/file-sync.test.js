import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';
import * as find from '../mods/code-search-files/find.js';
import {
  GIT_READ_FLAGS, MAX_FULL_BLAME_LINES, MAX_FULL_BLAME_BYTES,
  buildLineOffsets, offsetToLine, splitFilePath, parseCommitInfo,
} from '../mods/code-search-files/git-info.js';
import * as router from '../mods/code-search-files/editor-router.js';
import * as explorer from '../mods/code-search-files/explorer.js';
import * as drafts from '../mods/code-search-files/drafts.js';
import * as fileSync from '../mods/code-search-files/file-sync.js';
import * as largeFile from '../mods/code-search-files/large-file.js';
import { findSpotlightMutedColor } from '../mods/code-search-files/syntax.js';

const {
  watchBatchMatchesFile,
  remapCursorRange,
  classifyDiskChange,
  resolvePathFromBase,
  parseGitDirOutput,
  formatGitHeadSig,
  readLocalGitHeadSig,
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
    View: class {}, ...find, ...router, ...explorer, ...drafts, ...fileSync, ...largeFile, findSpotlightMutedColor,
    GIT_READ_FLAGS, MAX_FULL_BLAME_LINES, MAX_FULL_BLAME_BYTES,
    buildLineOffsets, offsetToLine, splitFilePath, parseCommitInfo,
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
    loadSingleLineBlame() {},
    scheduleReviewLookup() {},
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
    gitCommit: null,
    gitDir: null,
    gitCommonDir: null,
    gitHeadSig: null,
    gitHeadStale: false,
    gitHeadCheckInFlight: false,
    nextGitHeadCheckAt: 0,
    gitRefreshInFlight: false,
    blameData: null,
    blameFallbackSingle: false,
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

test('Git dir/HEAD helpers resolve worktrees, loose refs, packed refs, and detached HEAD with zero subprocesses', async () => {
  assert.equal(resolvePathFromBase('/repo/src/sub', '../../.git'), '/repo/.git');
  assert.equal(resolvePathFromBase('/repo', '.git'), '/repo/.git');
  assert.deepEqual(
    parseGitDirOutput('/repo/.git/worktrees/wt1\n/repo/.git\n', '/repo-wt1/src'),
    { gitDir: '/repo/.git/worktrees/wt1', gitCommonDir: '/repo/.git' },
  );
  assert.equal(formatGitHeadSig('ref: refs/heads/main\n', 'abc1234\n'), 'ref:refs/heads/main:abc1234');
  assert.equal(formatGitHeadSig('ref: refs/heads/main\n', null), 'ref:refs/heads/main:?');
  assert.equal(formatGitHeadSig('deadbeef0123456789\n', null), 'detached:deadbeef0123456789');

  const files = new Map([
    ['/repo/.git/worktrees/wt1/HEAD', 'ref: refs/heads/feat/x\n'],
    ['/repo/.git/refs/heads/feat/x', '1111222233334444555566667777888899990000\n'],
  ]);
  const sig = await readLocalGitHeadSig('/repo/.git/worktrees/wt1', '/repo/.git', {
    readTextFile: async p => files.get(p) ?? null,
  });
  assert.equal(sig, 'ref:refs/heads/feat/x:1111222233334444555566667777888899990000');

  // Remote probe piggybacks GIT line without extra SSH execs
  const remoteRes = await probeRemoteFileStat('/repo/a.txt', 'dev', {
    gitDir: '/repo/.git',
    gitCommonDir: '/repo/.git',
    exec: async (_cmd, args) => {
      assert.equal(args[args.length - 2], '/repo/.git');
      return { code: 0, stdout: 'OK 1700000001 42 999\nGIT ref:refs/heads/main:aaaa1111\n' };
    },
  });
  assert.deepEqual(remoteRes, {
    kind: 'stat',
    sig: '1700000001 42 999',
    gitSig: 'ref:refs/heads/main:aaaa1111',
  });
});

test('Local Git HEAD change refreshes blame only when this file commit changed, with zero subprocesses while idle', async () => {
  let headSha = '1111111111111111111111111111111111111111';
  let fileCommitOut = '1111111111111111111111111111111111111111\x1fAlice\x1f1m\x1finit\n';
  let gitExecCalls = 0;
  let fullBlameCalls = 0;
  const h = createHarness({
    readTextFile: async p => {
      if (p === '/repo/.git/HEAD') return 'ref: refs/heads/main\n';
      if (p === '/repo/.git/refs/heads/main') return `${headSha}\n`;
      return null;
    },
    exec: async () => {
      gitExecCalls++;
      return { code: 0, stdout: fileCommitOut, stderr: '' };
    },
  });
  h.view.loadFullBlame = () => { fullBlameCalls++; };
  const { buf } = makeBuffer({
    inGitRepo: true,
    gitDir: '/repo/.git',
    gitCommonDir: '/repo/.git',
    gitHeadSig: `ref:refs/heads/main:${headSha}`,
    gitCommit: parseCommitInfo(fileCommitOut),
  });
  h.view.buffers.push(buf);
  h.view.activeBufferId = buf.id;

  // 1. Idle (HEAD unchanged) -> 0 git subprocesses, 0 blame reloads
  h.view.checkLocalGitHead(buf, h.cx);
  await h.flush();
  assert.equal(gitExecCalls, 0);
  assert.equal(fullBlameCalls, 0);

  // 2. Unrelated commit (HEAD changes, but git log -n 1 for this file still returns old SHA) -> 0 blame reloads
  headSha = '2222222222222222222222222222222222222222';
  h.view.checkLocalGitHead(buf, h.cx);
  await h.flush();
  assert.equal(gitExecCalls, 1);
  assert.equal(fullBlameCalls, 0);

  // 3. Commit touching this file -> updates buf.gitCommit and reloads blame
  headSha = '3333333333333333333333333333333333333333';
  fileCommitOut = '3333333333333333333333333333333333333333\x1fAlice\x1fjust now\x1ffix a.txt\n';
  h.view.checkLocalGitHead(buf, h.cx);
  await h.flush();
  assert.equal(gitExecCalls, 2);
  assert.equal(fullBlameCalls, 1);
  assert.equal(buf.gitCommit.sha, '3333333333333333333333333333333333333333');
});

test('Remote SSH buffer refreshes git blame on commit even when file stat is unchanged', async () => {
  const statSig = '1700000001 2026-12-15 10:00:01.000 +0800 18 1234';
  let reads = 0;
  let fullBlameCalls = 0;
  let singleBlameCalls = 0;
  const h = createHarness({
    readTextFile: async () => { reads++; return 'line1\nline2\nline3\n'; },
    exec: async (cmd) => {
      if (cmd === 'sh') {
        return { code: 0, stdout: `OK ${statSig}\nGIT ref:refs/heads/main:bbbb2222\n` };
      }
      return { code: 0, stdout: 'bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222\x1fBob\x1fnow\x1fcommit over ssh\n', stderr: '' };
    },
  });
  h.view.loadFullBlame = () => { fullBlameCalls++; };
  h.view.loadSingleLineBlame = () => { singleBlameCalls++; };
  const { buf } = makeBuffer({
    on: 'devbox',
    remoteStatSig: statSig,
    inGitRepo: true,
    gitDir: '/repo/.git',
    gitCommonDir: '/repo/.git',
    gitHeadSig: 'ref:refs/heads/main:aaaa1111',
    gitCommit: { committed: false },
  });
  h.view.buffers.push(buf);
  h.view.activeBufferId = buf.id;

  // Outside full blame mode, remote SSH buffers refresh lightweight single-line blame
  h.view.checkBufferExternalChange(buf, h.cx);
  await h.flush();

  assert.equal(reads, 0);
  assert.equal(singleBlameCalls, 1);
  assert.equal(fullBlameCalls, 0);
  assert.equal(buf.gitHeadSig, 'ref:refs/heads/main:bbbb2222');
  assert.equal(buf.gitCommit.sha, 'bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222');

  // Inside full blame mode, remote SSH buffers refresh full-file blame on HEAD change
  h.view.blameMode = true;
  h.view.handleGitHeadSig(buf, 'ref:refs/heads/main:cccc3333', h.cx);
  await h.flush();
  assert.equal(fullBlameCalls, 1);
});

test('Dirty buffer defers Git refresh until clean, and fallback single-line blame invalidates cache', async () => {
  let execCalls = 0;
  let singleBlameCalls = 0;
  const h = createHarness({
    readTextFile: async () => null,
    exec: async () => {
      execCalls++;
      return { code: 0, stdout: 'cccc3333cccc3333cccc3333cccc3333cccc3333\x1fBob\x1fnow\x1flarge file\n', stderr: '' };
    },
  });
  h.view.loadSingleLineBlame = () => { singleBlameCalls++; };
  const largeText = 'x\n'.repeat(MAX_FULL_BLAME_LINES + 5);
  const { buf } = makeBuffer({
    text: largeText,
    savedText: largeText,
    lineOffsets: buildLineOffsets(largeText),
    dirty: true,
    inGitRepo: true,
    gitDir: '/repo/.git',
    gitHeadSig: 'ref:refs/heads/main:aaaa1111',
    gitCommit: { committed: true, sha: 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111' },
    blameData: { commits: new Map(), lines: { 2: { sha: 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111' } } },
    blameFallbackSingle: true,
  });
  h.view.buffers.push(buf);
  h.view.activeBufferId = buf.id;

  // Dirty buffer records stale flag without running git
  h.view.handleGitHeadSig(buf, 'ref:refs/heads/main:cccc3333', h.cx);
  await h.flush();
  assert.equal(execCalls, 0);
  assert.equal(buf.gitHeadStale, true);

  // Once clean, refresh invalidates stale single-line blame cache and reloads current line
  buf.dirty = false;
  h.view.refreshBufferGitInfo(buf, h.cx);
  await h.flush();
  assert.equal(execCalls, 1);
  assert.equal(buf.blameData, null);
  assert.equal(singleBlameCalls, 1);
});

test('probeRemoteFileStat shell script detects real git commit and detached HEAD in POSIX sh', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'herdr-file-sync-git-'));
  try {
    const git = (...args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8' }).trim();
    const runSh = async (cmd, args) => ({
      code: 0,
      stdout: execFileSync(cmd, args, { encoding: 'utf8' }),
    });
    git('init', '-b', 'main');
    git('config', 'user.email', 'dev@example.com');
    git('config', 'user.name', 'Dev');
    const filePath = path.join(tmp, 'demo.txt');
    writeFileSync(filePath, 'hello\n');
    const gitDir = path.join(tmp, '.git');

    // Before first commit (unborn HEAD)
    const before = await probeRemoteFileStat(filePath, 'mock-ssh', { exec: runSh, gitDir, gitCommonDir: gitDir });
    assert.equal(before.kind, 'stat');
    assert.equal(before.gitSig, 'ref:refs/heads/main:?');

    // After git add + git commit (file content unchanged, HEAD changes)
    git('add', 'demo.txt');
    git('commit', '-m', 'init');
    const sha1 = git('rev-parse', 'HEAD');
    const afterCommit = await probeRemoteFileStat(filePath, 'mock-ssh', { exec: runSh, gitDir, gitCommonDir: gitDir });
    assert.equal(afterCommit.kind, 'stat');
    assert.equal(afterCommit.sig, before.sig);
    assert.equal(afterCommit.gitSig, `ref:refs/heads/main:${sha1}`);

    // Detached HEAD
    git('checkout', '--detach', 'HEAD');
    const detached = await probeRemoteFileStat(filePath, 'mock-ssh', { exec: runSh, gitDir, gitCommonDir: gitDir });
    assert.equal(detached.gitSig, `detached:${sha1}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
