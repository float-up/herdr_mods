import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, chmod, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileOperation, changes, diff } from '../server/features.js';
const core = { async call(method, params) {
  assert.equal(method, 'machine.exec');
  const output = spawnSync(params.argv[0], params.argv.slice(1), { cwd: params.cwd, input: params.input ? Buffer.from(params.input, 'base64') : undefined, maxBuffer: 10 * 1024 * 1024 });
  return { code: output.status, stdout: output.stdout.toString('base64'), stderr: output.stderr.toString('base64'), timed_out: false, truncated: false };
} };

test('bounded file IO preserves UTF-8/CRLF, permissions and symlinks; CAS rejects an external edit and concurrent saves', async () => {
  const root = await mkdtemp(join(tmpdir(), 'herdr-web-files-')), context = { root, on: null };
  const path = join(root, '中文: file.txt'), link = join(root, 'link.txt');
  await writeFile(path, 'hello 中文\r\nsecond\r\n'); await chmod(path, 0o640); await symlink(path, link);
  const file = await fileOperation(core, context, 'read', { path: link });
  assert.equal(file.text, 'hello 中文\r\nsecond\r\n');
  await fileOperation(core, context, 'save', { path: link, text: 'saved\r\n', expected: file.sha });
  assert.equal((await stat(path)).mode & 0o777, 0o640);
  assert.equal(await readFile(path, 'utf8'), 'saved\r\n');
  await assert.rejects(fileOperation(core, context, 'save', { path: link, text: 'stale', expected: file.sha }), { code: 'CONFLICT' });
  const latest = await fileOperation(core, context, 'read', { path });
  const result = await Promise.allSettled(['first', 'second'].map(text => fileOperation(core, context, 'save', { path, text, expected: latest.sha })));
  assert.equal(result.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(result.filter(r => r.status === 'rejected')[0].reason.code, 'CONFLICT');
  await fileOperation(core, context, 'save', { path, text: 'forced', expected: latest.sha, force: true });
  assert.equal(await readFile(path, 'utf8'), 'forced');
  await writeFile(join(root, 'big'), Buffer.alloc(1024 * 1024 + 1, 65));
  await assert.rejects(fileOperation(core, context, 'read', { path: join(root, 'big') }), /1 MiB/);
  await writeFile(join(root, 'binary'), Buffer.from([0, 1]));
  await assert.rejects(fileOperation(core, context, 'read', { path: join(root, 'binary') }), /二进制/);
});

test('Git workspace includes MM twice; branch compares merge base and includes untracked; diff parses exact special paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'herdr-web-git-')), context = { root, on: null };
  const git = (...args) => { const r = spawnSync('git', ['-C', root, ...args]); assert.equal(r.status, 0, r.stderr.toString()); };
  git('init', '-b', 'main'); git('config', 'user.name', 'Web test'); git('config', 'user.email', 'test@example.invalid');
  const path = 'a[1]:中文.txt'; await writeFile(join(root, path), 'base\n'); git('add', '--', path); git('commit', '-m', 'base'); git('checkout', '-b', 'feature');
  await writeFile(join(root, path), 'committed\n'); git('commit', '-am', 'feature');
  await writeFile(join(root, path), 'staged\n'); git('add', '--', path); await writeFile(join(root, path), 'unstaged\n');
  await writeFile(join(root, 'new.txt'), 'untracked\n');
  const work = await changes(core, context, { mode: 'work' });
  assert.equal(work.entries.staged[0].path, path); assert.equal(work.entries.unstaged[0].path, path); assert.equal(work.entries.untracked[0].path, 'new.txt');
  const branch = await changes(core, context, { mode: 'branch' });
  assert.equal(branch.base, 'main'); assert.equal(branch.entries.files.length, 2);
  const result = await diff(core, context, { path, mergeBase: branch.mergeBase });
  assert.ok(result.rows.some(r => r.kind === '-' && r.text === 'base'));
  assert.ok(result.rows.some(r => r.kind === '+' && r.text === 'unstaged'));
});

test('notes persist by Space, preserve external edits and retain files after removing cards', async () => {
  const { Notes } = await import('../server/notes.js');
  const root = await mkdtemp(join(tmpdir(), 'herdr-web-notes-'));
  const notes = new Notes({ stateDir: join(root, 'index'), folder: join(root, 'files') });
  const first = await notes.call('notes.save', { space: 's1', text: 'Title\nfirst' });
  assert.equal((await notes.call('notes.list', { space: 's2' })).notes.length, 0);
  await writeFile(first.path, 'external');
  const second = await notes.call('notes.save', { id: first.id, space: 's1', text: 'Title\nsecond', expected: first.sha });
  assert.notEqual(second.path, first.path); assert.equal(await readFile(first.path, 'utf8'), 'external');
  await notes.call('notes.remove', { id: second.id, space: 's1', text: second.text, expected: second.sha });
  assert.equal((await notes.call('notes.list', { space: 's1' })).notes.length, 0);
  assert.equal(await readFile(second.path, 'utf8'), 'Title\nsecond');
});

test('shared note workflow updates suffixed files in place and retains files when renaming or clearing', async () => {
  const { Notes } = await import('../server/notes.js');
  const root = await mkdtemp(join(tmpdir(), 'herdr-web-notes-shared-'));
  const notes = new Notes({ stateDir: join(root, 'index'), folder: join(root, 'files') });
  const a = await notes.call('notes.save', { space: 's', text: 'Same\nA' });
  const b = await notes.call('notes.save', { space: 's', text: 'Same\nB' });
  assert.notEqual(a.path, b.path);
  const edited = await notes.call('notes.save', { id: b.id, space: 's', text: 'Same\nEdited', expected: b.sha });
  assert.equal(edited.path, b.path);
  const renamed = await notes.call('notes.save', { id: b.id, space: 's', text: 'New title\nEdited', expected: edited.sha });
  assert.notEqual(renamed.path, b.path);
  assert.equal(await readFile(b.path, 'utf8'), edited.text);
  await notes.call('notes.save', { id: b.id, space: 's', text: '  ', expected: renamed.sha });
  assert.equal(await readFile(renamed.path, 'utf8'), renamed.text);
  const index = await notes.call('notes.list', { space: 's' });
  assert.equal(index.notes.length, 2);
});
