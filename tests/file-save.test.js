import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  utf8Bytes,
  bytesToBase64,
  sha256Hex,
  splitBase64Chunks,
  saveTextFile,
} from '../mods/code-search-files/file-save.js';

const execFileAsync = promisify(execFile);

async function realExec(cmd, args) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, { maxBuffer: 2 * 1024 * 1024 });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? String(err.message ?? err),
    };
  }
}

test('utf8Bytes, bytesToBase64, and sha256Hex match Node crypto/Buffer for ASCII, CJK, and emoji', () => {
  const samples = [
    '',
    'hello world\n',
    '中文测试：编辑与原子保存 🚀✨\n第二行\t\r\n',
    'a'.repeat(1000) + '测试'.repeat(333),
  ];
  for (const s of samples) {
    const bytes = utf8Bytes(s);
    const buf = Buffer.from(s, 'utf8');
    assert.deepEqual(Buffer.from(bytes), buf);
    assert.equal(bytesToBase64(bytes), buf.toString('base64'));
    assert.equal(sha256Hex(bytes), crypto.createHash('sha256').update(buf).digest('hex'));
  }
});

test('splitBase64Chunks always produces base64-aligned chunks', () => {
  const b64 = bytesToBase64(utf8Bytes('hello world! '.repeat(20)));
  const chunks = splitBase64Chunks(b64, 17); // non-multiple of 4
  assert.ok(chunks.length > 1);
  for (let i = 0; i < chunks.length - 1; i++) {
    assert.equal(chunks[i].length % 4, 0);
  }
  assert.equal(chunks.join(''), b64);
});

test('saveTextFile local: saves with CAS, reports CONFLICT on stale snapshot, and force-overwrites', async () => {
  let disk = 'initial\n';
  const readTextFile = async () => disk;
  const writeTextFile = async (_p, text, expected) => {
    if (expected !== disk) throw new Error('stale snapshot');
    disk = text;
    return null;
  };

  await saveTextFile({ path: '/tmp/a.txt', text: 'v2\n', expected: 'initial\n', on: null, readTextFile, writeTextFile });
  assert.equal(disk, 'v2\n');

  // Simulate external modification
  disk = 'external\n';
  await assert.rejects(
    () => saveTextFile({ path: '/tmp/a.txt', text: 'v3\n', expected: 'v2\n', on: null, readTextFile, writeTextFile }),
    (err) => err.code === 'CONFLICT',
  );
  assert.equal(disk, 'external\n');

  // Force overwrite reads latest snapshot and atomically writes
  await saveTextFile({ path: '/tmp/a.txt', text: 'v3\n', expected: 'v2\n', on: null, force: true, readTextFile, writeTextFile });
  assert.equal(disk, 'v3\n');
});

test('saveTextFile remote (python3): single-chunk, multi-chunk, CAS conflict, force, permissions, and symlink', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-save-test-'));
  try {
    const file = path.join(dir, 'demo.py');
    fs.writeFileSync(file, 'print("hello")\n', { mode: 0o755 });

    // Single-chunk save preserves executable mode
    await saveTextFile({
      path: file,
      text: 'print("你好世界 🚀")\n',
      expected: 'print("hello")\n',
      on: 'remote-box',
      exec: realExec,
    });
    assert.equal(fs.readFileSync(file, 'utf8'), 'print("你好世界 🚀")\n');
    assert.equal(fs.statSync(file).mode & 0o777, 0o755);

    // Multi-chunk save with small chunkSize
    const bigText = 'line with 中文 & emoji ✨\n'.repeat(120);
    await saveTextFile({
      path: file,
      text: bigText,
      expected: 'print("你好世界 🚀")\n',
      on: 'remote-box',
      chunkSize: 128,
      exec: realExec,
    });
    assert.equal(fs.readFileSync(file, 'utf8'), bigText);

    // External modification triggers CONFLICT without leaving temp files
    fs.writeFileSync(file, 'changed externally\n');
    await assert.rejects(
      () => saveTextFile({
        path: file,
        text: 'my edit\n',
        expected: bigText,
        on: 'remote-box',
        chunkSize: 128,
        exec: realExec,
      }),
      (err) => err.code === 'CONFLICT',
    );
    assert.equal(fs.readFileSync(file, 'utf8'), 'changed externally\n');
    assert.deepEqual(fs.readdirSync(dir).filter(n => n.startsWith('.herdr-save-')), []);

    // Force overwrite succeeds
    await saveTextFile({
      path: file,
      text: 'forced edit\n',
      expected: bigText,
      on: 'remote-box',
      force: true,
      exec: realExec,
    });
    assert.equal(fs.readFileSync(file, 'utf8'), 'forced edit\n');

    // Symlink target is updated without breaking the symlink
    const link = path.join(dir, 'link.py');
    fs.symlinkSync(file, link);
    await saveTextFile({
      path: link,
      text: 'via symlink\n',
      expected: 'forced edit\n',
      on: 'remote-box',
      exec: realExec,
    });
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(file, 'utf8'), 'via symlink\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('remote multi-batch append failure aborts owned temp file and leaves original unchanged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-save-abort-'));
  try {
    const file = path.join(dir, 'source.txt'); fs.writeFileSync(file, 'original');
    const ops = [];
    await assert.rejects(saveTextFile({ path: file, text: 'x'.repeat(3000), expected: 'original', on: 'ssh', chunkSize: 64,
      exec: async (cmd, args) => {
        ops.push(args[2]);
        if (args[2] === 'append') return { code: 1, stdout: '', stderr: 'simulated transport error' };
        return realExec(cmd, args);
      },
    }), /simulated transport error/);
    assert.deepEqual(ops, ['begin', 'append', 'abort']);
    assert.equal(fs.readFileSync(file, 'utf8'), 'original');
    assert.deepEqual(fs.readdirSync(dir), ['source.txt']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('remote chunked commit detects a concurrent external edit and cleans the temporary file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-save-commit-'));
  try {
    const file = path.join(dir, 'source.txt'); fs.writeFileSync(file, 'original');
    await assert.rejects(saveTextFile({ path: file, text: 'x'.repeat(1500), expected: 'original', on: 'ssh', chunkSize: 64,
      exec: async (cmd, args) => {
        if (args[2] === 'commit') fs.writeFileSync(file, 'external');
        return realExec(cmd, args);
      },
    }), error => error.code === 'CONFLICT');
    assert.equal(fs.readFileSync(file, 'utf8'), 'external');
    assert.deepEqual(fs.readdirSync(dir), ['source.txt']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('remote save rechecks external writes during fsync before publishing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-save-race-'));
  try {
    const file = path.join(dir, 'source.txt'); fs.writeFileSync(file, 'original');
    await assert.rejects(saveTextFile({ path: file, text: 'mine', expected: 'original', on: 'ssh',
      exec: async (cmd, args) => {
        const prelude = 'import os\nreal_fsync = os.fsync\ndef race(fd):\n    real_fsync(fd)\n    with open(' + JSON.stringify(file) + ', "w") as f: f.write("external")\nos.fsync = race\n';
        return realExec(cmd, ['-c', prelude + args[1], ...args.slice(2)]);
      },
    }), error => error.code === 'CONFLICT');
    assert.equal(fs.readFileSync(file, 'utf8'), 'external');
    assert.deepEqual(fs.readdirSync(dir), ['source.txt']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('two remote writers that both pass initial CAS cannot both publish', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-save-parallel-'));
  try {
    const file = path.join(dir, 'source.txt'); fs.writeFileSync(file, 'original');
    const jobs = ['one', 'two'].map((text, index) => saveTextFile({ path: file, text, expected: 'original', on: 'ssh',
      exec: (cmd, args) => {
        const prelude = `import os, time\nreal_fsync = os.fsync\ndef barrier(fd):\n    real_fsync(fd)\n    open(${JSON.stringify(path.join(dir, String(index)))}, 'w').close()\n    deadline = time.monotonic() + 5\n    while not os.path.exists(${JSON.stringify(path.join(dir, String(1 - index)))}):\n        if time.monotonic() > deadline: raise RuntimeError('barrier timeout')\n        time.sleep(0.01)\nos.fsync = barrier\n`;
        return realExec(cmd, ['-c', prelude + args[1], ...args.slice(2)]);
      },
    }));
    const results = await Promise.allSettled(jobs);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(results.find(r => r.status === 'rejected').reason.code, 'CONFLICT');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
