import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { splitFilePath, parseCommitInfo, formatCommitSummary } from '../mods/code-search-files/git-info.js';
import {
  location, findChangesTab, decideChangesTabAction, parseForEachRef, pickBaseCandidates,
  parseStatusZ, parseNameStatusZ, parseNumstatZ, buildChangeEntries, buildBranchEntries,
  filterAndGroup, filterAndGroupBranch, computeIntralineSpans, parseDiffRows, buildUntrackedDiffRows,
  resolveDiffRowLine, firstChangedLine,
} from '../mods/git-changes/model.js';

test('location falls back to a terminal pane in the space and findChangesTab locates existing tab', () => {
  const spaces = [{ id: 's1', active: true, machine: 'devbox', folder: '/fallback', tabs: [{ id: 't1' }, { id: 't2' }] }];
  const panes = [
    { pane: 'p1', tab: 't1', terminal: 'devbox/t1', cwd: '/repo/app' },
    { pane: 'p2', tab: 't2', terminal: null, mod: 'git-changes', cwd: null },
  ];
  assert.deepEqual(location(spaces, panes, { space: 's1', tab: 't2', pane: 'p2', cwd: null }), {
    root: '/repo/app', on: 'devbox', space: 's1', pane: 'p2', tab: 't2',
  });
  assert.equal(findChangesTab(spaces, panes, 's1')?.tab, 't2');
  assert.equal(findChangesTab(spaces, panes, 'other')?.tab, 't2');
});

test('decideChangesTabAction toggles Changes tab open, select, close with returnTab, and guards sole tab', () => {
  const panesNoChanges = [{ pane: 'p1', tab: 't1', terminal: 't1', cwd: '/repo' }];
  const spacesNoChanges = [{ id: 's1', active: true, machine: null, folder: '/repo', tabs: [{ id: 't1', active: true }] }];
  const openNew = decideChangesTabAction(spacesNoChanges, panesNoChanges, { space: 's1', tab: 't1', pane: 'p1', cwd: '/repo' });
  assert.equal(openNew.action, 'new');
  assert.equal(openNew.returnTab, 't1');

  const panesWithChanges = [
    { pane: 'p1', tab: 't1', terminal: 't1', cwd: '/repo' },
    { pane: 'p2', tab: 't2', terminal: null, mod: 'git-changes', cwd: null },
    { pane: 'p3', tab: 't3', terminal: 't3', cwd: '/repo/sub' },
  ];
  const spacesInactiveChanges = [{
    id: 's1', active: true, machine: null, folder: '/repo',
    tabs: [{ id: 't1', active: false }, { id: 't2', active: false }, { id: 't3', active: true }],
  }];
  const selectExisting = decideChangesTabAction(spacesInactiveChanges, panesWithChanges, { space: 's1', tab: 't3', pane: 'p3', cwd: '/repo/sub' });
  assert.equal(selectExisting.action, 'select');
  assert.equal(selectExisting.tabId, 't2');
  assert.equal(selectExisting.returnTab, 't3');

  const spacesActiveChanges = [{
    id: 's1', active: true, machine: null, folder: '/repo',
    tabs: [{ id: 't1', active: false }, { id: 't2', active: true }, { id: 't3', active: false }],
  }];
  const toggleOff = decideChangesTabAction(spacesActiveChanges, panesWithChanges, { space: 's1', tab: 't2', pane: 'p2', cwd: null }, 't3');
  assert.deepEqual(toggleOff, { action: 'close', space: 's1', tabId: 't2', selectTabId: 't3' });

  const spacesOnlyChanges = [{ id: 's1', active: true, machine: null, folder: '/repo', tabs: [{ id: 't2', active: true }] }];
  const soleTab = decideChangesTabAction(spacesOnlyChanges, [panesWithChanges[1]], { space: 's1', tab: 't2', pane: 'p2', cwd: null }, 't1');
  assert.deepEqual(soleTab, { action: 'noop' });
});

test('splitFilePath handles nested, root, and unicode paths', () => {
  assert.deepEqual(splitFilePath('/repo/src/中文 文件.js'), { dir: '/repo/src', name: '中文 文件.js' });
  assert.deepEqual(splitFilePath('/README.md'), { dir: '/', name: 'README.md' });
  assert.equal(splitFilePath('relative.js'), null);
});

test('parseCommitInfo parses git log output and handles uncommitted files', () => {
  const info = parseCommitInfo('8dccb97abcdef1234567890\x1ffloat-up\x1f2 hours ago\x1ffeat: add git changes\n');
  assert.deepEqual(info, {
    committed: true,
    sha: '8dccb97abcdef1234567890',
    hash: '8dccb97',
    author: 'float-up',
    date: '2 hours ago',
    subject: 'feat: add git changes',
  });
  assert.equal(formatCommitSummary(info), '8dccb97 · float-up · 2 hours ago · feat: add git changes');
  assert.deepEqual(parseCommitInfo(''), { committed: false });
  assert.equal(formatCommitSummary({ committed: false }), '未提交到 Git');
});

test('pickBaseCandidates chooses base branches and deduplicates identical remote/local refs', () => {
  const sameSha = parseForEachRef('main\taaa111\norigin/main\taaa111\n');
  assert.deepEqual(pickBaseCandidates('feat/demo', 'origin/main', sameSha), ['main']);

  const movedOrigin = parseForEachRef('main\taaa111\norigin/main\tbbb222\nmaster\tccc333\n');
  assert.deepEqual(pickBaseCandidates('feat/demo', 'origin/main', movedOrigin), ['origin/main', 'main', 'master']);

  const masterOnly = parseForEachRef('master\tddd444\n');
  assert.deepEqual(pickBaseCandidates('feat/demo', '', masterOnly), ['master']);

  const onMainWithOrigin = parseForEachRef('main\taaa111\norigin/main\tbbb222\n');
  assert.deepEqual(pickBaseCandidates('main', 'origin/main', onMainWithOrigin), ['origin/main']);

  const onMainLocalOnly = parseForEachRef('main\taaa111\n');
  assert.deepEqual(pickBaseCandidates('main', '', onMainLocalOnly), ['main']);
});

test('parseStatusZ and buildChangeEntries separate staged (git add), unstaged, and untracked files', () => {
  const statusOut = [
    'A  staged_new.js',
    'MM both_changed.js',
    ' M unstaged_only.js',
    'D  staged_deleted.js',
    '?? untracked dir/新文件.txt',
    '!! ignored.log',
  ].join('\0') + '\0';
  const parsed = parseStatusZ(statusOut);
  const stagedStats = parseNumstatZ('12\t0\tstaged_new.js\x003\t1\tboth_changed.js\x000\t8\tstaged_deleted.js\x00');
  const unstagedStats = parseNumstatZ('4\t2\tboth_changed.js\x001\t1\tunstaged_only.js\x00');
  const entries = buildChangeEntries(parsed, stagedStats, unstagedStats);

  assert.deepEqual(entries.staged.map(f => [f.path, f.status, f.add, f.del]), [
    ['both_changed.js', 'M', 3, 1],
    ['staged_deleted.js', 'D', 0, 8],
    ['staged_new.js', 'A', 12, 0],
  ]);
  assert.deepEqual(entries.unstaged.map(f => [f.path, f.status, f.untracked, f.add, f.del]), [
    ['both_changed.js', 'M', false, 4, 2],
    ['unstaged_only.js', 'M', false, 1, 1],
  ]);
  assert.deepEqual(entries.untracked.map(f => [f.path, f.status, f.section, f.untracked]), [
    ['untracked dir/新文件.txt', '?', 'untracked', true],
  ]);

  const allGrouped = filterAndGroup(entries, 'all');
  assert.equal(allGrouped.files.length, 6);
  assert.deepEqual(allGrouped.items.filter(i => i.kind === 'section').map(s => s.id), ['staged', 'unstaged', 'untracked']);

  const allHideUntracked = filterAndGroup(entries, 'all', true);
  assert.equal(allHideUntracked.files.length, 5);
  assert.deepEqual(allHideUntracked.items.filter(i => i.kind === 'section').map(s => s.id), ['staged', 'unstaged']);
  assert.ok(allHideUntracked.files.every(f => !f.untracked));

  const stagedOnly = filterAndGroup(entries, 'staged');
  assert.equal(stagedOnly.files.length, 3);
  assert.ok(stagedOnly.files.every(f => f.section === 'staged'));
});

test('parseNameStatusZ and buildBranchEntries combine committed, staged, unstaged, and untracked changes', () => {
  const nameStatus = parseNameStatusZ('A\x00committed_only.js\x00M\x00edited_both.js\x00A\x00staged_only.js\x00');
  const stats = parseNumstatZ('20\t0\tcommitted_only.js\x005\t2\tedited_both.js\x008\t0\tstaged_only.js\x00');
  const status = parseStatusZ('MM edited_both.js\x00A  staged_only.js\x00?? brand_new.md\x00');

  const branch = buildBranchEntries(nameStatus, stats, status);
  assert.equal(branch.committedOnlyCount, 1);
  assert.equal(branch.localTrackedCount, 2);
  assert.equal(branch.untrackedCount, 1);
  assert.equal(branch.withLocalCount, 3);
  assert.equal(branch.totalAdd, 33);
  assert.equal(branch.totalDel, 2);
  assert.deepEqual(branch.files.map(f => [f.path, f.status, f.localTag, f.untracked]), [
    ['brand_new.md', '?', 'Untracked', true],
    ['committed_only.js', 'A', '已提交', false],
    ['edited_both.js', 'M', '暂存+未暂存', false],
    ['staged_only.js', 'A', '含已暂存', false],
  ]);

  const allBranch = filterAndGroupBranch(branch, 'all', 'main', false);
  assert.equal(allBranch.files.length, 4);
  assert.deepEqual(allBranch.items.filter(i => i.kind === 'section').map(s => s.id), ['branch', 'untracked']);

  const branchHideUntracked = filterAndGroupBranch(branch, 'all', 'main', true);
  assert.equal(branchHideUntracked.files.length, 3);
  assert.deepEqual(branchHideUntracked.items.filter(i => i.kind === 'section').map(s => s.id), ['branch']);
  assert.ok(branchHideUntracked.files.every(f => !f.untracked));

  assert.equal(filterAndGroupBranch(branch, 'local', 'main').files.length, 2);
  assert.equal(filterAndGroupBranch(branch, 'committed', 'main').files.length, 1);
});

test('real git merge-base diff includes committed + staged + unstaged + untracked while excluding base commits', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-git-branch-'));
  try {
    const git = (...args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8' });
    git('init', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'tester');
    fs.writeFileSync(path.join(tmp, 'base.txt'), 'line1\n');
    git('add', 'base.txt');
    git('commit', '-m', 'init');

    git('checkout', '-b', 'feat/pr');
    fs.writeFileSync(path.join(tmp, 'committed.txt'), 'c1\n');
    git('add', 'committed.txt');
    git('commit', '-m', 'add committed');

    // Advance main after branching; should NOT appear in feat/pr diff.
    git('checkout', 'main');
    fs.writeFileSync(path.join(tmp, 'other_main.txt'), 'main only\n');
    git('add', 'other_main.txt');
    git('commit', '-m', 'advance main');

    git('checkout', 'feat/pr');
    fs.writeFileSync(path.join(tmp, 'staged_new.txt'), 's1\n');
    git('add', 'staged_new.txt');
    fs.writeFileSync(path.join(tmp, 'base.txt'), 'line1\nunstaged edit\n');
    fs.writeFileSync(path.join(tmp, 'untracked.txt'), 'new untracked\n');

    const mergeBase = git('merge-base', 'main', 'HEAD').trim();
    const ns = parseNameStatusZ(git('diff', '--name-status', '-z', '--no-renames', mergeBase));
    const stats = parseNumstatZ(git('diff', '--numstat', '-z', '--no-renames', mergeBase));
    const st = parseStatusZ(git('status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'));
    const entries = buildBranchEntries(ns, stats, st);

    assert.deepEqual(entries.files.map(f => [f.path, f.status, f.localTag]), [
      ['base.txt', 'M', '含未暂存'],
      ['committed.txt', 'A', '已提交'],
      ['staged_new.txt', 'A', '含已暂存'],
      ['untracked.txt', '?', 'Untracked'],
    ]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('parseDiffRows computes dual line numbers, intraline spans, tabs, and binary files', () => {
  const diff = [
    'diff --git a/a.js b/a.js',
    'index 111..222 100644',
    '--- a/a.js',
    '+++ b/a.js',
    '@@ -10,3 +10,3 @@ function demo() {',
    ' const a = 1;',
    '-\tconst oldVal = 2;',
    '+\tconst newVal = 3;',
  ].join('\n');
  const result = parseDiffRows(diff);
  assert.equal(result.rows.length, 4);
  assert.equal(result.rows[0].kind, '@');
  assert.deepEqual(result.rows[1], { kind: ' ', oldLine: 10, newLine: 10, text: 'const a = 1;' });
  assert.equal(result.rows[2].kind, '-');
  assert.equal(result.rows[2].oldLine, 11);
  assert.equal(result.rows[2].text, '    const oldVal = 2;');
  assert.deepEqual(result.rows[2].spans, [
    { text: '    const ', changed: false },
    { text: 'oldVal = 2', changed: true },
    { text: ';', changed: false },
  ]);
  assert.deepEqual(result.rows[3].spans, [
    { text: '    const ', changed: false },
    { text: 'newVal = 3', changed: true },
    { text: ';', changed: false },
  ]);
  assert.equal(computeIntralineSpans('same', 'same'), null);

  const bin = parseDiffRows('Binary files a/img.png and b/img.png differ\n', true);
  assert.equal(bin.rows[0].kind, 'meta');
  assert.match(bin.rows[0].text, /Binary files/);
});

test('buildUntrackedDiffRows renders added lines and detects binary or empty files', () => {
  const textDiff = buildUntrackedDiffRows('line1\n\tline2\n');
  assert.equal(textDiff.add, 2);
  assert.equal(textDiff.rows[0].kind, '@');
  assert.deepEqual(textDiff.rows[1], { kind: '+', oldLine: null, newLine: 1, text: 'line1' });
  assert.deepEqual(textDiff.rows[2], { kind: '+', oldLine: null, newLine: 2, text: '    line2' });

  const binaryDiff = buildUntrackedDiffRows('abc\0def');
  assert.equal(binaryDiff.add, 0);
  assert.match(binaryDiff.rows[0].text, /二进制/);

  const emptyDiff = buildUntrackedDiffRows('');
  assert.equal(emptyDiff.add, 0);
  assert.match(emptyDiff.rows[0].text, /空文件/);
});

test('resolveDiffRowLine and firstChangedLine map added, deleted, context, and hunk rows to target editor lines', () => {
  const diff = parseDiffRows([
    'diff --git a/a.js b/a.js',
    '@@ -10,5 +20,6 @@ function demo() {',
    ' const a = 1;',
    '-const oldLine = 2;',
    '+const newLine = 2;',
    '+const added = 3;',
    ' const tail = 4;',
    '@@ -40,3 +51,2 @@',
    '-removedOnly();',
    ' keepAfter();',
  ].join('\n'));

  // Hunk 1 header -> +20
  assert.equal(resolveDiffRowLine(diff.rows, 0), 20);
  // Context line -> 20
  assert.equal(resolveDiffRowLine(diff.rows, 1), 20);
  // Deleted line maps forward to replacement '+' line 21
  assert.equal(resolveDiffRowLine(diff.rows, 2), 21);
  // Added lines -> 21, 22
  assert.equal(resolveDiffRowLine(diff.rows, 3), 21);
  assert.equal(resolveDiffRowLine(diff.rows, 4), 22);
  // Context tail -> 23
  assert.equal(resolveDiffRowLine(diff.rows, 5), 23);
  // Pure deletion in hunk 2 maps forward to following context line 51
  assert.equal(resolveDiffRowLine(diff.rows, 7), 51);
  // First changed line in the file -> 21
  assert.equal(firstChangedLine(diff.rows), 21);
});
