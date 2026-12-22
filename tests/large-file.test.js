import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  mkdtempSync, writeFileSync, readFileSync, rmSync, chmodSync, statSync,
  existsSync, unlinkSync, readdirSync, mkdirSync,
} from 'node:fs';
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
  LOCAL_LARGE_BRIDGE_PY,
  AUTO_CACHE_MAX_BYTES,
  CACHE_TOTAL_MAX_BYTES,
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
  byteOffsetForUtf16Offset,
  nearestLargeMatchIndex,
  matchRangeInLargeWindow,
  readLargeFileWindow,
  searchLargeFile,
  downloadLargeToCache,
  computeLargeFileSha,
  readLargeFullText,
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
  assert.equal(AUTO_CACHE_MAX_BYTES, 48 * 1024 * 1024);
  assert.equal(CACHE_TOTAL_MAX_BYTES, 2048 * 1024 * 1024);
  assert.ok(AUTO_CACHE_MAX_BYTES >= FULL_EDIT_MAX_BYTES);
  assert.ok(CACHE_TOTAL_MAX_BYTES > AUTO_CACHE_MAX_BYTES);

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

test('LARGE_READ_PY, LARGE_WRITE_PY, and LOCAL_LARGE_BRIDGE_PY are valid Python syntax with rg safety flags', async () => {
  await execFileAsync('python3', ['-c', `compile(${JSON.stringify(LARGE_READ_PY)}, 'large_read.py', 'exec')`]);
  await execFileAsync('python3', ['-c', `compile(${JSON.stringify(LARGE_WRITE_PY)}, 'large_write.py', 'exec')`]);
  await execFileAsync('python3', ['-c', `compile(${JSON.stringify(LOCAL_LARGE_BRIDGE_PY)}, 'local_bridge.py', 'exec')`]);
  assert.ok(LARGE_READ_PY.includes('"--no-mmap"'));
  assert.ok(LARGE_READ_PY.includes('"--threads", "2"'));
  assert.ok(LARGE_READ_PY.includes('"--regex-size-limit", "1M"'));
  assert.ok(LARGE_READ_PY.includes('"--dfa-size-limit", "1M"'));
});

test('read_window maps line highlights accurately after truncated long lines and clamps shrunk files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'herdr-large-trunc-'));
  const exec = makeExec();
  try {
    const p = join(dir, 'trunc.log');
    const longLine = 'A'.repeat(5200) + '\n';
    const hitLine = 'TARGET_LINE_AFTER_LONG\n';
    const tailLine = 'trailing-line\n';
    writeFileSync(p, longLine + hitLine + tailLine, 'utf8');

    const win = await readLargeFileWindow({ path: p, offset: 0, length: 16384, mode: 'head', maxLineBytes: 4000, exec });
    assert.equal(win.hasTruncatedLine, true);
    assert.ok(Array.isArray(win.truncatedSpans) && win.truncatedSpans.length === 1);
    const hitByteOffset = Buffer.byteLength(longLine, 'utf8');
    const range = lineRangeForByteOffset(win, hitByteOffset);
    assert.equal(win.text.slice(range.start, range.end), 'TARGET_LINE_AFTER_LONG');

    // Search on file with stray NUL past 64 KiB raises binary error instead of silently returning 0 hits
    const nulPath = join(dir, 'late-nul.log');
    writeFileSync(nulPath, Buffer.concat([Buffer.from('ok\n'.repeat(30000)), Buffer.from('hit\x00NEEDLE\n')]));
    await assert.rejects(
      () => searchLargeFile({ path: nulPath, query: 'NEEDLE', exec }),
      /空字节|二进制/,
    );

    // Mid-read truncation (stale pre_stat larger than actual file) never claims phantom bytes
    const shrinkPath = join(dir, 'shrunk.log');
    writeFileSync(shrinkPath, 'short\n', 'utf8');
    const probeScript = [
      LARGE_READ_PY.split('\ntry:\n')[0],
      `fake = stat_info(${JSON.stringify(shrinkPath)})`,
      'fake["size"] = 500000',
      `out = read_window(${JSON.stringify(shrinkPath)}, 300000, 65536, "start", 4000, pre_stat=fake)`,
      'print(json.dumps(out))',
    ].join('\n');
    const res = await exec('python3', ['-S', '-c', probeScript, 'probe']);
    assert.equal(res.code, 0, res.stderr);
    const shrunkWin = JSON.parse(res.stdout.trim());
    assert.equal(shrunkWin.byteEnd - shrunkWin.byteStart, Buffer.byteLength(shrunkWin.text, 'utf8'));
    assert.equal(shrunkWin.eof, true);

    // Python fallback search handles CRLF $ anchor and detects NUL bytes
    const pyScript = [
      LARGE_READ_PY.split('\ntry:\n')[0],
      `m, tr, eng = search_with_python({"path": ${JSON.stringify(p)}, "query": "TARGET_LINE_AFTER_LONG$", "regex": True, "maxMatches": 10}, stat_info(${JSON.stringify(p)}))`,
      'print(json.dumps({"matches": m, "truncated": tr, "engine": eng}))',
    ].join('\n');
    const pyRes = await exec('python3', ['-S', '-c', pyScript, 'probe']);
    assert.equal(pyRes.code, 0, pyRes.stderr);
    const pyParsed = JSON.parse(pyRes.stdout.trim());
    assert.equal(pyParsed.engine, 'python');
    assert.equal(pyParsed.matches.length, 1);
    assert.equal(pyParsed.matches[0].line, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readLargeFullText and saveLarge* stage under stageDir (Herdr fs sandbox), verify SHA, and clean up temp files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'herdr-large-stage-'));
  const appHomeDir = join(dir, 'app-home');
  const stageDir = join(appHomeDir, 'data', 'code-editor', 'stage');
  mkdirSync(stageDir, { recursive: true });
  const target = join(dir, 'outside-home.log'); // Outside appHomeDir (simulates /tmp or /var/log)
  const exec = makeExec();

  // Strict sandbox matching Herdr: fs.readFile and fs.writeFile/unlink ONLY allowed inside appHomeDir.
  const ensureInside = (p, op) => {
    if (!p.startsWith(appHomeDir + '/') && !p.startsWith('/private' + appHomeDir + '/')) {
      throw new TypeError(`\`${p}\` is outside every granted ${op} root`);
    }
  };
  const sandboxReadFile = async (p, enc) => { ensureInside(p, 'read'); return readFileSync(p, enc); };
  const sandboxWriteFile = async (p, content) => { ensureInside(p, 'write'); writeFileSync(p, content, 'utf8'); };
  const sandboxUnlink = async p => { ensureInside(p, 'write'); unlinkSync(p); };

  try {
    const content = 'line-1\n你好世界\n' + 'payload-0123456789\n'.repeat(100);
    writeFileSync(target, content, 'utf8');
    const hashInfo = await computeLargeFileSha({ path: target, exec });

    // Staged full read succeeds even though `target` is outside appHomeDir, and validates SHA
    const loaded = await readLargeFullText({
      sourcePath: target,
      stageDir,
      expectedSha: hashInfo.sha,
      exec,
      readFile: sandboxReadFile,
      unlinkFile: sandboxUnlink,
    });
    assert.equal(loaded.text, content);
    assert.equal(loaded.sha, hashInfo.sha);
    assert.deepEqual(readdirSync(stageDir), []);

    // Mismatched expectedSha rejects with CONFLICT and cleans up stage file
    await assert.rejects(
      () => readLargeFullText({
        sourcePath: target,
        stageDir,
        expectedSha: '0'.repeat(64),
        exec,
        readFile: sandboxReadFile,
        unlinkFile: sandboxUnlink,
      }),
      err => err?.code === 'CONFLICT',
    );
    assert.deepEqual(readdirSync(stageDir), []);

    // Staged save succeeds under strict write sandbox and cleans up stage file
    const nextText = 'updated-full-text\n' + 'ok\n'.repeat(50);
    const saved = await saveLargeFullText({
      path: target,
      on: null,
      text: nextText,
      expectedSha: hashInfo.sha,
      stageDir,
      exec,
      writeFile: sandboxWriteFile,
      unlinkFile: sandboxUnlink,
    });
    assert.equal(saved.ok, true);
    assert.equal(readFileSync(target, 'utf8'), nextText);
    assert.deepEqual(readdirSync(stageDir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('downloadLargeToCache rejects mid-download remote file changes instead of committing torn cache', async () => {
  const aborted = [];
  const committed = [];
  const fakeExec = async (_cmd, args) => {
    const op = args?.[3];
    if (op === 'cache_prepare') return { code: 0, stdout: JSON.stringify({ part: '/tmp/herdr-large-preview-test/.dl-1.part' }), stderr: '' };
    if (op === 'cache_chunk') return { code: 0, stdout: JSON.stringify({ written: 1024, eof: true }), stderr: '' };
    if (op === 'stat') {
      return {
        code: 0,
        stdout: JSON.stringify({ size: 1024, mtimeNs: 9999, inode: 2, mode: 0o644, isLink: false, isRegular: true, sig: '1024:9999:2' }),
        stderr: '',
      };
    }
    if (op === 'cache_abort') { aborted.push(args[4]); return { code: 0, stdout: '{"ok":true}', stderr: '' }; }
    if (op === 'cache_commit') { committed.push(args[4]); return { code: 0, stdout: '{"localPath":"/tmp/x","size":1024}', stderr: '' }; }
    return { code: 1, stdout: '', stderr: `unexpected ${op}` };
  };
  await assert.rejects(
    () => downloadLargeToCache({
      machine: 'devbox',
      path: '/srv/app.log',
      sig: '1024:1111:1',
      expectedSize: 1024,
      exec: fakeExec,
    }),
    err => err?.code === 'CHANGED',
  );
  assert.equal(committed.length, 0);
  assert.equal(aborted.length, 1);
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

test('controller regressions: full edit survives render/switch under fs sandbox, cached remote preserves stat, in-flight edits stay dirty, and mode transitions clean up', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'herdr-large-reg-'));
  const appHomeDir = join(dir, 'app-home');
  mkdirSync(join(appHomeDir, 'data', 'code-editor', 'stage'), { recursive: true });
  const bigFile = join(dir, 'full-edit.log');
  const smallFile = join(dir, 'small.txt');
  const bigContent = 'row-alpha-0123456789\n'.repeat(60000); // ~1.26 MiB (> 1 MiB, <= 8 MiB)
  writeFileSync(bigFile, bigContent, 'utf8');
  writeFileSync(smallFile, 'small normal file\n', 'utf8');

  const rawExec = makeExec();
  const execCalls = [];
  const setThemeCalls = [];
  let editorCounter = 0;
  const editors = new Map();
  const makeFakeEditor = (initialValue, opts) => {
    const id = ++editorCounter;
    let val = initialValue ?? '';
    const ed = {
      id,
      opts,
      value: () => val,
      set_value: v => { val = v; },
      selected_range: () => ({ start: 0, end: 0 }),
      set_selected_range: () => {},
      on: () => true,
      focus: () => {},
      blur: () => {},
      set_soft_wrap: () => {},
      set_tab_size: () => {},
      release: () => { editors.delete(id); return true; },
    };
    editors.set(id, ed);
    return ed;
  };

  let shrinkBigFile = false;
  let delayNextSave = null;
  const mainSource = readFileSync(new URL('../mods/code-search-files/main.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?;\n/gm, '')
    .replace('export default class SearchFiles', 'class SearchFiles');
  const tasks = [];
  const ensureInsideAppHome = (p, op) => {
    if (!p.startsWith(appHomeDir + '/') && !p.startsWith('/private' + appHomeDir + '/')) {
      throw new TypeError(`\`${p}\` is outside every granted ${op} root`);
    }
  };
  let curMuted = '#8892a8';
  const sandbox = {
    View: class {}, ...find, ...router, ...explorer, ...drafts, ...fileSync, ...largeFile, findSpotlightMutedColor,
    GIT_READ_FLAGS: ['--no-optional-locks'], MAX_FULL_BLAME_LINES: 3000, MAX_FULL_BLAME_BYTES: 512 * 1024,
    buildLineOffsets, offsetToLine, splitFilePath, parseCommitInfo: () => null,
    parseGitDirOutput: () => ({ gitDir: join(dir, '.git'), gitCommonDir: join(dir, '.git') }),
    readLocalGitHeadSig: async () => 'head-sig-v2',
    checking: () => false,
    appHome: () => appHomeDir,
    set_theme: next => {
      setThemeCalls.push(next?.tokens?.colors?.muted_foreground);
      curMuted = next?.tokens?.colors?.muted_foreground ?? curMuted;
    },
    theme: () => ({ background: '#1a1d24', foreground: '#edf0f7', surface: '#1f232c', muted: '#b2bacb', ansi4: '#4c8dff', ansi2: '#3fb950', ansi3: '#d29922', ansi1: '#f85149', ansi5: '#a371f7', ansi6: '#39c5cf', border: '#30363d', raised: '#252a34', hover: '#2d333f', chrome: '#171a21', dim: '#6e7681' }),
    settings: () => ({ font_size: 12 }),
    window: () => ({ visible: true, active: true }),
    shared: () => null,
    setShared: () => {},
    readTextFile: async p => {
      if (p === smallFile) return 'small normal file\n';
      if (p === bigFile && shrinkBigFile) return 'shrunk-under-1mib\n';
      throw new Error('file exceeds 1 MiB limit');
    },
    exec: async (cmd, args, opts) => {
      const op = args?.[3];
      execCalls.push({ cmd, op, on: opts?.on ?? null });
      if (delayNextSave && (op === 'local_splice' || op === 'local_replace')) {
        const waiter = delayNextSave;
        delayNextSave = null;
        await waiter;
      }
      if (cmd === 'git') {
        if (args.includes('rev-parse')) return { code: 0, stdout: `${join(dir, '.git')}\n${join(dir, '.git')}\n`, stderr: '' };
        return { code: 0, stdout: '', stderr: '' };
      }
      return rawExec(cmd, args, opts);
    },
    fs: {
      readFile: async (p, enc) => { ensureInsideAppHome(p, 'read'); return readFileSync(p, enc); },
      writeFile: async (p, content) => { ensureInsideAppHome(p, 'write'); writeFileSync(p, content, 'utf8'); },
      unlink: async p => { ensureInsideAppHome(p, 'write'); unlinkSync(p); },
    },
    EditorState: { new: opts => makeFakeEditor(opts?.value, opts) },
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
    findQuery: '', findCase: false, findWord: false, findRegex: false,
    root: dir, on: null, treeOpen: false,
    findInput: { value: () => view.findQuery, set_value: v => { view.findQuery = v; }, focus: () => {}, set_selected_range: () => {} },
    largeJumpInput: { value: () => '100%' },
    blameHandle: { focus: () => {} },
    rootHandle: { focus: () => {} },
    isTabVisible: () => true,
    restoreZoomAfterBlame() {}, rememberQuickOpen() {}, syncPaneTitle() {},
    saveSpaceSession() {}, revealFileInTree() {}, syncActiveFileWatch() {},
    startCursorTimer() {}, stopCursorTimer() {},
  });
  const cx = {
    theme: () => ({ appearance: 'dark', is_dark: true, colors: { surface: '#1f232c', foreground: '#edf0f7', muted_foreground: curMuted }, spacing: {}, radius: {} }),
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
    for (let i = 0; i < 8; i++) {
      await Promise.all(tasks.splice(0));
      await new Promise(r => setTimeout(r, 15));
    }
  };

  try {
    // 1. Open > 1 MiB file -> largeMode, gitDir must NOT be populated, and 100% jump lands at EOF tail.
    view.openBuffer({ path: bigFile, cwd: dir, on: null, focus: true }, cx);
    await flush();
    const bigBuf = view.activeBuffer();
    assert.equal(bigBuf.largeMode, true);
    assert.equal(bigBuf.gitDir, null);

    view.submitLargeJump(cx);
    await flush();
    assert.equal(bigBuf.largeWindow.eof, true);
    assert.ok(bigBuf.largeWindow.byteEnd - bigBuf.largeWindow.byteStart > 1000);

    // 2. Enter full edit under strict appHome fs sandbox -> survives selectBuffer/openBuffer/isBufferDehydrated!
    bigBuf.softWrap = true;
    view.confirmLargeFullEdit(bigBuf, cx);
    await flush();
    assert.equal(bigBuf.largeEditMode, 'full');
    assert.equal(bigBuf.text, null);
    assert.ok(bigBuf.editor);
    assert.equal(bigBuf.softWrap, false);
    assert.equal(view.isBufferDehydrated(bigBuf), false);

    // Make unsaved edit in full mode, switch to smallFile and back -> must NOT reload/destroy full edit!
    bigBuf.editor.set_value(bigContent + 'FULL_MODE_EDIT\n');
    view.handleBufferEditorChange(bigBuf, cx);
    assert.equal(bigBuf.dirty, true);
    view.openBuffer({ path: smallFile, cwd: dir, on: null, focus: true }, cx);
    await flush();
    const smallBuf = view.activeBuffer();
    assert.equal(smallBuf.largeMode, false);
    view.selectBuffer(bigBuf.id, cx);
    await flush();
    assert.equal(bigBuf.largeEditMode, 'full');
    assert.equal(bigBuf.dirty, true);
    assert.ok(bigBuf.editor.value().endsWith('FULL_MODE_EDIT\n'));

    // 3. Typing during async full-edit save keeps buf.dirty = true and does NOT execute `after` early!
    let releaseSave;
    delayNextSave = new Promise(resolve => { releaseSave = resolve; });
    view.saveBuffer(bigBuf, cx, { after: { type: 'exit-large-edit', bufferId: bigBuf.id } });
    await new Promise(r => setTimeout(r, 15));
    assert.equal(bigBuf.saving, true);
    bigBuf.editor.set_value(bigContent + 'FULL_MODE_EDIT\nTYPED_MID_SAVE\n');
    view.handleBufferEditorChange(bigBuf, cx);
    releaseSave();
    await flush();
    assert.equal(bigBuf.saving, false);
    assert.equal(bigBuf.dirty, true);
    assert.equal(bigBuf.largeEditMode, 'full');

    // Clean full-edit save succeeds and leaves stage dir empty.
    view.saveBuffer(bigBuf, cx);
    await flush();
    assert.equal(bigBuf.dirty, false);
    assert.ok(readFileSync(bigFile, 'utf8').endsWith('TYPED_MID_SAVE\n'));
    assert.deepEqual(readdirSync(join(appHomeDir, 'data', 'code-editor', 'stage')), []);

    // 4. Exit full edit -> open Find on normal file (acquires spotlight) -> switch to large readonly (releases spotlight)
    //    -> enter fragment edit (re-acquires spotlight & computes findMatches).
    view.exitLargeEditMode(bigBuf, cx);
    await flush();
    assert.equal(bigBuf.largeEditMode, 'readonly');
    view.selectBuffer(smallBuf.id, cx);
    view.findQuery = 'small';
    view.openFind(cx);
    const themeCallsAfterOpen = setThemeCalls.length;
    assert.ok(themeCallsAfterOpen >= 1);
    view.selectBuffer(bigBuf.id, cx);
    assert.ok(setThemeCalls.length > themeCallsAfterOpen, 'spotlight should release on switching to large readonly');
    // Re-opening existing large buffer while blameMode is true exits blameMode.
    view.selectBuffer(smallBuf.id, cx);
    view.blameMode = true;
    view.openBuffer({ path: bigFile, cwd: dir, on: null, focus: true }, cx);
    assert.equal(view.blameMode, false);

    // 5. stepLargeSearch while findOpen === false must openFind instead of firing rg with stale findQuery.
    view.closeFind(cx);
    view.findQuery = 'stale-from-other-tab';
    bigBuf.largeSearchMatches = [];
    const execsBeforeStep = execCalls.length;
    view.stepLargeSearch(1, cx);
    await flush();
    assert.equal(view.findOpen, true);
    assert.equal(execCalls.length, execsBeforeStep);

    // 6. Remote cached buffer: local cache reads & invalid regex search MUST NOT overwrite remote largeStat or clear cache.
    const cacheCopy = join(dir, 'fake-local.cache');
    writeFileSync(cacheCopy, 'cached-line-1\ncached-line-2\n'.repeat(200), 'utf8');
    bigBuf.on = 'devbox';
    const remoteSig = '9999999:123456789:77777';
    bigBuf.largeStat = { size: 9999999, mtimeNs: 123456789, inode: 77777, mode: 0o644, isRegular: true, sig: remoteSig };
    bigBuf.largeCachePath = cacheCopy;
    bigBuf.largeCacheStatus = 'ready';
    view.navigateLargeWindow(bigBuf, { mode: 'start', offset: 0, length: 4096, immediate: true }, cx);
    await flush();
    assert.equal(bigBuf.largeStat.sig, remoteSig);
    assert.equal(bigBuf.largeWindow.stat.sig, remoteSig);

    // Entering fragment edit after cached local paging succeeds because buf.largeStat.sig still matches remote!
    const origExec = sandbox.exec;
    sandbox.exec = async (cmd, args, opts) => {
      if (opts?.on === 'devbox' && args?.[3] === 'hash') {
        return { code: 0, stdout: JSON.stringify({ stat: bigBuf.largeStat, sha: 'a'.repeat(64) }), stderr: '' };
      }
      return origExec(cmd, args, opts);
    };
    view.enterLargeFragmentEdit(bigBuf, cx);
    await flush();
    assert.equal(bigBuf.largeEditMode, 'fragment');
    assert.equal(bigBuf.largeEditBaseSig, remoteSig);
    view.exitLargeEditMode(bigBuf, cx);
    await flush();
    sandbox.exec = origExec;

    // Invalid regex search on cached file must NOT drop local cache or call remote!
    const execsBeforeBadRegex = execCalls.length;
    view.findQuery = '[unclosed';
    view.findRegex = true;
    view.runLargeSearch(bigBuf, cx);
    await flush();
    assert.equal(bigBuf.largeCacheStatus, 'ready');
    assert.equal(bigBuf.largeCachePath, cacheCopy);
    const remoteCallsDuringBadRegex = execCalls.slice(execsBeforeBadRegex).filter(c => c.on === 'devbox');
    assert.equal(remoteCallsDuringBadRegex.length, 0);
    view.findRegex = false;
    bigBuf.on = null;
    bigBuf.largeCachePath = null;
    bigBuf.largeCacheStatus = 'none';

    // 7. Pending `large-nav` with relative:'next' recalculates offset after fragment save changes byte length.
    view.navigateLargeWindow(bigBuf, { mode: 'head', offset: 0, length: 4096, immediate: true }, cx);
    await flush();
    view.enterLargeFragmentEdit(bigBuf, cx);
    await flush();
    assert.equal(bigBuf.largeEditMode, 'fragment');
    const oldByteEnd = bigBuf.largeWindow.byteEnd;
    const grownText = bigBuf.largeWindow.text + 'EXTRA_GROWN_BYTES_1234567890\n'.repeat(20);
    bigBuf.editor.set_value(grownText);
    view.handleBufferEditorChange(bigBuf, cx);
    assert.equal(bigBuf.dirty, true);
    view.navigateLargeWindow(bigBuf, { mode: 'start', offset: oldByteEnd, length: 4096, immediate: true, relative: 'next' }, cx);
    assert.equal(view.pendingAction?.type, 'large-nav');
    view.saveBuffer(bigBuf, cx, { after: view.pendingAction });
    await flush();
    assert.equal(bigBuf.largeEditMode, 'readonly');
    assert.ok(bigBuf.largeWindow.byteStart > oldByteEnd, 'next page should start from resized post-save byteEnd');

    // 8. Dehydrating a loading-cache buffer clears 'loading', and shrinking file <= 1 MiB resets largeMode = false.
    bigBuf.largeCacheStatus = 'loading';
    view.selectBuffer(smallBuf.id, cx);
    assert.equal(view.dehydrateBuffer(bigBuf), true);
    assert.equal(bigBuf.largeCacheStatus, 'none');
    assert.equal(view.isBufferDehydrated(bigBuf), true);
    shrinkBigFile = true;
    view.selectBuffer(bigBuf.id, cx);
    await flush();
    assert.equal(bigBuf.largeMode, false);
    assert.equal(bigBuf.text, 'shrunk-under-1mib\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('large-file search helpers map UTF-16 back to byte offsets, anchor nearest hits, and highlight exact matches', async () => {
  const win = { byteStart: 10, byteEnd: 40, text: '你好\nworld\n🚀ok' };
  assert.equal(byteOffsetForUtf16Offset(win, 0), 10);
  assert.equal(byteOffsetForUtf16Offset(win, 3), 17); // '你好\n' = 7 bytes
  assert.equal(byteOffsetForUtf16Offset(win, 3 + 6 + 2), 17 + 6 + 4); // after '🚀'

  // Truncated long line maps back to line start byte offset, and subsequent lines stay accurate.
  const dir = mkdtempSync(join(tmpdir(), 'herdr-large-anchor-'));
  const exec = makeExec();
  try {
    const p = join(dir, 'anchor.log');
    const longLine = 'A'.repeat(5200) + 'TAIL_HIT\n';
    const secondLine = 'prefix NEEDLE_TOKEN suffix\n';
    writeFileSync(p, longLine + secondLine, 'utf8');
    const longByteLen = Buffer.byteLength(longLine, 'utf8');
    const truncWin = await readLargeFileWindow({ path: p, offset: 0, length: 16384, mode: 'head', maxLineBytes: 4000, exec });
    const needleStart = truncWin.text.indexOf('NEEDLE_TOKEN');
    const line2Start = truncWin.text.indexOf('prefix ');
    assert.equal(byteOffsetForUtf16Offset(truncWin, 200), 0); // inside truncated line -> line start
    assert.equal(byteOffsetForUtf16Offset(truncWin, line2Start), longByteLen);
    assert.equal(byteOffsetForUtf16Offset(truncWin, needleStart), longByteLen + 'prefix '.length);

    // matchRangeInLargeWindow selects exact matched token, and falls back to line start on truncated omitted match.
    const exactRange = matchRangeInLargeWindow(
      truncWin,
      longByteLen,
      { query: 'needle_token', caseSensitive: false, wholeWord: false, regex: false },
      find.findMatches,
    );
    assert.equal(truncWin.text.slice(exactRange.start, exactRange.end), 'NEEDLE_TOKEN');

    const truncatedFallback = matchRangeInLargeWindow(
      truncWin,
      0,
      { query: 'TAIL_HIT', caseSensitive: true, wholeWord: false, regex: false },
      find.findMatches,
    );
    assert.deepEqual(truncatedFallback, { start: 0, end: 0 });

    // nearestLargeMatchIndex picks first match >= target and wraps to 0 past the end.
    const hits = [{ byteOffset: 100 }, { byteOffset: 500 }, { byteOffset: 900 }];
    assert.equal(nearestLargeMatchIndex(hits, 0), 0);
    assert.equal(nearestLargeMatchIndex(hits, 500), 1);
    assert.equal(nearestLargeMatchIndex(hits, 501), 2);
    assert.equal(nearestLargeMatchIndex(hits, 901), 0);
    assert.equal(nearestLargeMatchIndex([], 0), -1);

    // searchLargeFile prioritizes prefetching windows around anchorOffset.
    const multiPath = join(dir, 'multi.log');
    const blocks = [];
    for (let i = 0; i < 12; i++) {
      blocks.push(`BLOCK_${i}_NEEDLE\n` + `filler-${i}-`.repeat(10000) + '\n');
    }
    writeFileSync(multiPath, blocks.join(''), 'utf8');
    const fullStr = blocks.join('');
    const block8Byte = Buffer.byteLength(fullStr.slice(0, fullStr.indexOf('BLOCK_8_NEEDLE')), 'utf8');
    const anchored = await searchLargeFile({
      path: multiPath,
      query: '_NEEDLE',
      anchorOffset: block8Byte,
      prefetchCount: 2,
      exec,
    });
    assert.equal(anchored.matches.length, 12);
    assert.ok(anchored.windows.some(w => w.text.includes('BLOCK_8_NEEDLE')), 'should prefetch around anchorOffset');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('large-file readonly find seeds selected text on Cmd+F, anchors to cursor, highlights exact match, and clears stale state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'herdr-large-find-'));
  const target = join(dir, 'big-find.log');
  const lines = [];
  for (let i = 1; i <= 200; i++) {
    if (i === 5) lines.push('line 5 alpha TARGET_WORD beta');
    else if (i === 120) lines.push('line 120 middle TARGET_WORD end');
    else if (i === 180) lines.push('line 180 late OTHER_TOKEN tail');
    else lines.push(`line ${i} padding-0123456789-abcdef`);
  }
  writeFileSync(target, lines.join('\n') + '\n', 'utf8');

  const rawExec = makeExec();
  const execCalls = [];
  let delayNextSearch = null;
  let editorText = '';
  let editorSel = { start: 0, end: 0 };
  let setValueCalls = 0;
  let findInputVal = '';
  let findInputSel = { start: 0, end: 0 };
  let findInputFocusCalls = 0;

  const makeFakeEditor = initialValue => {
    editorText = initialValue ?? '';
    editorSel = { start: 0, end: 0 };
    return {
      value: () => editorText,
      set_value: v => { setValueCalls++; editorText = v; },
      selected_range: () => ({ ...editorSel }),
      set_selected_range: r => { editorSel = { start: r.start, end: r.end }; },
      on: () => true,
      focus: () => {},
      blur: () => {},
      set_soft_wrap: () => {},
      set_tab_size: () => {},
      release: () => true,
    };
  };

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
      const op = args?.[3];
      execCalls.push({ cmd, op });
      if (delayNextSearch && op === 'search') {
        const waiter = delayNextSearch;
        delayNextSearch = null;
        await waiter;
      }
      return rawExec(cmd, args, opts);
    },
    EditorState: { new: opts => makeFakeEditor(opts?.value) },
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
    findQuery: '', findCase: false, findWord: false, findRegex: false,
    root: dir, on: null, treeOpen: false,
    findInput: {
      value: () => findInputVal,
      set_value: v => { findInputVal = v; },
      focus: () => { findInputFocusCalls++; },
      set_selected_range: r => { findInputSel = { ...r }; },
    },
    blameHandle: { focus: () => {} },
    rootHandle: { focus: () => {} },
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
    assert.equal(buf.largeMode, true);
    assert.equal(buf.largeEditMode, 'readonly');

    // 1. Select text on line 120 and press Cmd+F -> auto-fills findInput, searches, and stays anchored on line 120 (index 1, NOT jumping back to line 5!).
    const line120Pos = editorText.indexOf('line 120 middle TARGET_WORD');
    const tokStart = editorText.indexOf('TARGET_WORD', line120Pos);
    const tokEnd = tokStart + 'TARGET_WORD'.length;
    editorSel = { start: tokStart, end: tokEnd };
    const setValueBefore = setValueCalls;

    view.openFind(cx);
    assert.equal(view.findOpen, true);
    assert.equal(view.findQuery, 'TARGET_WORD');
    assert.equal(findInputVal, 'TARGET_WORD');
    assert.deepEqual(findInputSel, { start: 0, end: 'TARGET_WORD'.length });
    assert.ok(findInputFocusCalls >= 1);
    await flush();

    assert.equal(buf.largeSearchMatches.length, 2);
    assert.equal(buf.largeSearchIndex, 1, 'should anchor to current line 120 match instead of jumping to match 0');
    assert.equal(setValueCalls, setValueBefore, 'staying on current selection must not re-set editor value');
    assert.deepEqual(editorSel, { start: tokStart, end: tokEnd });

    // 2. Pressing Cmd+F again while auto-highlighted does not re-trigger rg or show spurious seed.
    const searchesBeforeRepeat = execCalls.filter(c => c.op === 'search').length;
    assert.equal(view.selectedLargeSeed(buf), null);
    view.openFind(cx);
    await flush();
    assert.equal(execCalls.filter(c => c.op === 'search').length, searchesBeforeRepeat);

    // 3. Stepping to next match wraps to line 5 and highlights the exact token without calling set_value (same window!).
    view.stepLargeSearch(1, cx);
    await flush();
    assert.equal(buf.largeSearchIndex, 0);
    assert.equal(setValueCalls, setValueBefore, 'same-window jump must skip editor.set_value');
    assert.equal(editorText.slice(editorSel.start, editorSel.end), 'TARGET_WORD');
    assert.ok(editorSel.start < line120Pos);

    // 4. Selecting a different token while find bar is open surfaces selectedLargeSeed and Cmd+F replaces + searches it.
    const otherStart = editorText.indexOf('OTHER_TOKEN');
    editorSel = { start: otherStart, end: otherStart + 'OTHER_TOKEN'.length };
    assert.equal(view.selectedLargeSeed(buf), 'OTHER_TOKEN');
    view.openFind(cx);
    await flush();
    assert.equal(view.findQuery, 'OTHER_TOKEN');
    assert.equal(findInputVal, 'OTHER_TOKEN');
    assert.equal(buf.largeSearchMatches.length, 1);
    assert.equal(buf.largeSearchMatches[0].line, 180);

    // 5. Editing findInput clears stale results immediately; stepLargeSearch does not jump to old query's matches.
    findInputVal = 'NON_EXISTENT_QUERY';
    view.handleFindInputChange(cx);
    assert.equal(view.findQuery, 'NON_EXISTENT_QUERY');
    assert.equal(buf.largeSearchMatches.length, 0);
    assert.equal(buf.largeSearchQuery, '');
    assert.equal(view.isLargeSearchResultCurrent(buf), false);

    // 6. Pressing Esc while a search is in-flight cancels it so late results do not populate or jump.
    let releaseSearch;
    delayNextSearch = new Promise(resolve => { releaseSearch = resolve; });
    findInputVal = 'TARGET_WORD';
    view.handleFindInputChange(cx);
    view.handleLargeFindSubmit(1, cx);
    assert.equal(buf.largeSearchLoading, true);
    view.closeFind(cx);
    assert.equal(view.findOpen, false);
    assert.equal(buf.largeSearchLoading, false);
    releaseSearch();
    await flush();
    assert.equal(buf.largeSearchMatches.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
