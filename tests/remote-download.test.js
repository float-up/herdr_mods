import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  DOWNLOAD_FILE_LABEL,
  parseDownloadFileLabel,
  collectPendingDownloadRequests,
} from '../mods/git-tabs/open-file-model.js';
import {
  formatBytes,
  shortenHome,
  computeProgressPercent,
  sanitizeSaveName,
  totalKnownBytes,
} from '../mods/remote-download/model.js';
import { downloadItem } from '../mods/remote-download/downloader.js';

const execFileAsync = promisify(execFile);

async function realExec(cmd, args) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, { maxBuffer: 8 * 1024 * 1024 });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? String(err.message ?? err),
    };
  }
}

test('parseDownloadFileLabel validates items, sanitizes names, and collectPendingDownloadRequests deduplicates', () => {
  const valid = JSON.stringify({
    v: 1,
    id: 'dl-1',
    action: 'download',
    cwd: '/work/app',
    items: [
      { path: '/work/app/report.pdf', name: 'report.pdf', kind: 'file', size: 2048 },
      { path: '/work/app/logs', name: '../bad/name', kind: 'dir', size: null },
    ],
  });
  const parsed = parseDownloadFileLabel(valid);
  assert.equal(parsed.id, 'dl-1');
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].size, 2048);
  assert.equal(parsed.items[1].name, 'logs.tar.gz');

  assert.equal(parseDownloadFileLabel('not-json'), null);
  assert.equal(parseDownloadFileLabel(JSON.stringify({ id: 'x', action: 'download', items: [] })), null);

  const terms = [
    { address: 'box/t1', labels: { [DOWNLOAD_FILE_LABEL]: valid } },
    { address: 'box/t2', labels: { [DOWNLOAD_FILE_LABEL]: valid } },
  ];
  const seen = new Set();
  const pending = collectPendingDownloadRequests(terms, seen);
  assert.equal(pending.length, 2);
  seen.add('dl-1');
  assert.equal(collectPendingDownloadRequests(terms, seen).length, 0);
});

test('remote-download model helpers format sizes, paths, and progress accurately', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KiB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MiB');
  assert.equal(shortenHome('/Users/me/Downloads/a.txt', '/Users/me'), '~/Downloads/a.txt');
  assert.equal(computeProgressPercent(50, 200), 25);
  assert.equal(sanitizeSaveName('a/b\\c.txt'), 'a_b_c.txt');
  assert.equal(totalKnownBytes([{ kind: 'file', size: 100 }, { kind: 'dir', size: null }, { kind: 'file', size: 250 }]), 350);
});

test('downloadItem local file & dir copy preserves bytes and avoids overwriting existing files', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-dl-test-'));
  try {
    const srcFile = path.join(tmp, 'sample.bin');
    const destDir = path.join(tmp, 'Downloads');
    const binaryData = Buffer.from([0, 1, 2, 255, 254, 10, 13, 65, 66]);
    fs.writeFileSync(srcFile, binaryData);

    const first = await downloadItem({
      item: { path: srcFile, name: 'sample.bin', kind: 'file', size: binaryData.length },
      machine: null,
      destDir,
      exec: realExec,
    });
    assert.equal(first.path, path.join(destDir, 'sample.bin'));
    assert.deepEqual(fs.readFileSync(first.path), binaryData);

    // Downloading again creates "sample (1).bin" without overwriting
    const second = await downloadItem({
      item: { path: srcFile, name: 'sample.bin', kind: 'file', size: binaryData.length },
      machine: null,
      destDir,
      exec: realExec,
    });
    assert.equal(second.path, path.join(destDir, 'sample (1).bin'));
    assert.deepEqual(fs.readFileSync(second.path), binaryData);

    // Directory download creates .tar.gz archive
    const srcDir = path.join(tmp, 'myfolder');
    fs.mkdirSync(srcDir);
    fs.writeFileSync(path.join(srcDir, 'note.txt'), 'hello\n');
    const dirRes = await downloadItem({
      item: { path: srcDir, name: 'myfolder.tar.gz', kind: 'dir', size: null },
      machine: null,
      destDir,
      exec: realExec,
    });
    assert.equal(dirRes.path, path.join(destDir, 'myfolder.tar.gz'));
    assert.ok(fs.statSync(dirRes.path).size > 20);

    // Symlinked directory packs actual target contents (not a dangling symlink)
    const linkDir = path.join(tmp, 'logs-link');
    fs.symlinkSync(srcDir, linkDir);
    const linkRes = await downloadItem({
      item: { path: linkDir, name: 'logs-link.tar.gz', kind: 'dir', size: null },
      machine: null,
      destDir,
      exec: realExec,
    });
    const tarList = await realExec('tar', ['-tzf', linkRes.path]);
    assert.equal(tarList.code, 0);
    assert.match(tarList.stdout, /logs-link\/note\.txt/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('downloadItem remote chunked transfer does not truncate growing files', async () => {
  const fullData = Buffer.from('0123456789'.repeat(3)); // 30 bytes
  let partBuf = Buffer.alloc(0);
  let committedPath = null;
  const mockExec = async (_cmd, args) => {
    const op = args[2];
    if (op === 'prepare') return { code: 0, stdout: JSON.stringify({ part: '/tmp/fake.part' }), stderr: '' };
    if (op === 'chunk') {
      const off = Number(args[6]);
      const len = Number(args[7]);
      const slice = fullData.subarray(off, off + len);
      partBuf = Buffer.concat([partBuf, slice]);
      return { code: 0, stdout: JSON.stringify({ written: slice.length, eof: slice.length < len }), stderr: '' };
    }
    if (op === 'commit') {
      committedPath = `${args[4]}/${args[5]}`;
      return { code: 0, stdout: JSON.stringify({ path: committedPath }), stderr: '' };
    }
    return { code: 0, stdout: '{}', stderr: '' };
  };

  // item.size is stale (12 bytes) while remote file grew to 30 bytes
  const res = await downloadItem({
    item: { path: '/remote/train.log', name: 'train.log', kind: 'file', size: 12 },
    machine: 'devbox',
    destDir: '/Users/me/Downloads',
    chunkBytes: 10,
    exec: mockExec,
  });
  assert.equal(res.size, 30);
  assert.deepEqual(partBuf, fullData);
});

test('concurrent downloads publish distinct complete files and preserve dangling symlinks', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-dl-concurrent-'));
  try {
    const destDir = path.join(tmp, 'out'); fs.mkdirSync(destDir);
    fs.symlinkSync(path.join(tmp, 'missing'), path.join(destDir, 'same.txt'));
    const results = await Promise.all(['first', 'second', 'third'].map(async (text, i) => {
      const source = path.join(tmp, `${i}.txt`); fs.writeFileSync(source, text);
      const result = await downloadItem({ item: { path: source, name: 'same.txt', kind: 'file' }, destDir, machine: null, exec: realExec });
      assert.equal(fs.readFileSync(result.path, 'utf8'), text);
      return result.path;
    }));
    assert.equal(new Set(results).size, 3);
    assert.equal(fs.lstatSync(path.join(destDir, 'same.txt')).isSymbolicLink(), true);
    assert.equal(fs.readdirSync(destDir).some(name => name.endsWith('.part')), false);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
