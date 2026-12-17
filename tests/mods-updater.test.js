import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  DAILY_INTERVAL_MS,
  FAILURE_RETRY_MS,
  UPDATER_LABEL_KEY,
  UPDATER_LABEL_VALUE,
  UPDATE_TERMINAL_SCRIPT,
  buildManualUpdateCommand,
  buildUpdateTerminalRunArgs,
  buildUpdateToast,
  checkForUpdates,
  checkWorkspaceClean,
  describeRunnerStep,
  isDailyCheckDue,
  markAttempted,
  markCheckSucceeded,
  markNotified,
  markSkipped,
  markUpdated,
  normalizeMeta,
  parseGitLatestOutput,
  parseRunAddress,
  parseRunState,
  runOneClickUpdate,
  shouldNotifyUpdate,
} from '../mods/mods-updater/model.js';

test('isDailyCheckDue enforces 24h cadence and 2h failure backoff', () => {
  const t0 = 1_700_000_000_000;
  assert.equal(isDailyCheckDue(null, t0), true);

  const attempted = markAttempted(null, t0);
  assert.equal(isDailyCheckDue(attempted, t0 + FAILURE_RETRY_MS - 1), false);
  assert.equal(isDailyCheckDue(attempted, t0 + FAILURE_RETRY_MS), true);

  const succeeded = markCheckSucceeded(attempted, { hasUpdate: false }, t0);
  assert.equal(isDailyCheckDue(succeeded, t0 + DAILY_INTERVAL_MS - 1), false);
  assert.equal(isDailyCheckDue(succeeded, t0 + DAILY_INTERVAL_MS), true);
});

test('shouldNotifyUpdate limits to once per day and respects skipped commit', () => {
  const t0 = 1_700_000_000_000;
  const infoA = {
    hasUpdate: true,
    latestCommit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    latestSubject: 'feat: add daily updater',
  };
  const infoB = {
    hasUpdate: true,
    latestCommit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    latestSubject: 'fix: polish toast',
  };

  assert.equal(shouldNotifyUpdate(null, infoA, t0), true);
  assert.equal(shouldNotifyUpdate(null, { ...infoA, hasUpdate: false }, t0), false);

  const notified = markNotified(null, infoA, t0);
  assert.equal(shouldNotifyUpdate(notified, infoA, t0 + DAILY_INTERVAL_MS - 1000), false);
  assert.equal(shouldNotifyUpdate(notified, infoB, t0 + 1000), false);
  assert.equal(shouldNotifyUpdate(notified, infoA, t0 + DAILY_INTERVAL_MS), true);

  const skipped = markSkipped(notified, infoA.latestCommit);
  assert.equal(shouldNotifyUpdate(skipped, infoA, t0 + DAILY_INTERVAL_MS * 3), false);
  assert.equal(shouldNotifyUpdate(skipped, infoB, t0 + DAILY_INTERVAL_MS), true);
});

test('parseGitLatestOutput parses fields including multiline body', () => {
  const raw = [
    '0123456789abcdef0123456789abcdef01234567',
    '0123456',
    'feat(updater): 支持每日更新提醒',
    'Alice',
    '2026-12-16',
    '第一行说明\n\n第二行详情',
  ].join('\x1f');

  const parsed = parseGitLatestOutput(raw);
  assert.deepEqual(parsed, {
    commit: '0123456789abcdef0123456789abcdef01234567',
    shortCommit: '0123456',
    subject: 'feat(updater): 支持每日更新提醒',
    author: 'Alice',
    date: '2026-12-16',
    body: '第一行说明\n\n第二行详情',
  });
  assert.equal(parseGitLatestOutput(''), null);
});

test('buildUpdateToast only includes latest commit subject and opens mods-updater', () => {
  const toast = buildUpdateToast({
    latestShort: 'abc1234',
    latestSubject: 'fix: 修复编辑器分屏焦点问题',
    behindCount: 5,
  });
  assert.equal(toast.title, 'Herdr Mods 有可用更新');
  assert.equal(toast.body, 'fix: 修复编辑器分屏焦点问题');
  assert.equal(toast.level, 'info');
  assert.deepEqual(toast.action, { name: 'mod.open', args: { name: 'mods-updater' } });
});

test('checkForUpdates reports update when remote is ahead and handles fetch errors', async () => {
  const meta = normalizeMeta({
    repo_path: '/tmp/herdr_mods',
    commit: '1111111111111111111111111111111111111111',
    short_commit: '1111111',
    subject: 'old commit',
    branch: 'main',
    remote: 'origin',
  });

  const calls = [];
  const execMock = async (cmd, args) => {
    calls.push([cmd, args]);
    if (args.includes('fetch')) return { code: 0, stdout: '', stderr: '' };
    if (args.includes('log')) {
      return {
        code: 0,
        stdout: ['2222222222222222222222222222222222222222', '2222222', 'feat: new feature', 'Bob', '2026-12-16', 'details'].join('\x1f'),
        stderr: '',
      };
    }
    if (args.includes('rev-list')) return { code: 0, stdout: '3\n', stderr: '' };
    throw new Error('unexpected call');
  };

  const res = await checkForUpdates(meta, execMock, 12345);
  assert.equal(res.ok, true);
  assert.equal(res.info.hasUpdate, true);
  assert.equal(res.info.behindCount, 3);
  assert.equal(res.info.latestShort, '2222222');
  assert.equal(res.info.latestSubject, 'feat: new feature');
  assert.equal(calls.length, 3);

  const failRes = await checkForUpdates(meta, async () => ({ code: 128, stdout: '', stderr: 'offline' }), 12345);
  assert.equal(failRes.ok, false);
  assert.equal(failRes.reason, 'fetch-failed');
});

test('runOneClickUpdate refuses dirty tracked workspace and runs pull + install when clean', async () => {
  const meta = normalizeMeta({
    repo_path: "/tmp/my's repo",
    commit: '1111111111111111111111111111111111111111',
    branch: 'main',
    remote: 'origin',
  });

  const dirtyRes = await runOneClickUpdate(meta, async (_cmd, args) => {
    if (args.includes('status')) return { code: 0, stdout: ' M README.md\n', stderr: '' };
    throw new Error('should not pull when dirty');
  });
  assert.equal(dirtyRes.ok, false);
  assert.equal(dirtyRes.dirty, true);

  const steps = [];
  const cleanRes = await runOneClickUpdate(
    meta,
    async (cmd, args) => {
      steps.push(`${cmd} ${args[0]}`);
      return { code: 0, stdout: '', stderr: '' };
    },
    (msg) => steps.push(msg),
  );
  assert.equal(cleanRes.ok, true);
  assert.ok(steps.includes('git -C'));
  assert.ok(steps.includes('python3 scripts/install.py'));

  const cmd = buildManualUpdateCommand(meta);
  assert.equal(cmd, `cd '/tmp/my'\\''s repo' && git pull --ff-only && python3 scripts/install.py`);

  const updated = markUpdated(markSkipped(null, '2222'), meta, 9999);
  assert.equal(updated.skippedCommit, null);
  assert.equal(updated.latest.hasUpdate, false);
});

test('checkForUpdates and runOneClickUpdate handle exec rejection cleanly', async () => {
  const meta = normalizeMeta({
    repo_path: '/tmp/missing-repo',
    commit: '1111111111111111111111111111111111111111',
    branch: 'main',
    remote: 'origin',
  });
  const failingExec = async () => {
    throw new Error('spawn ENOENT');
  };

  const checkRes = await checkForUpdates(meta, failingExec, 12345);
  assert.equal(checkRes.ok, false);
  assert.equal(checkRes.reason, 'fetch-failed');
  assert.match(checkRes.error, /ENOENT/);

  const updateRes = await runOneClickUpdate(meta, failingExec);
  assert.equal(updateRes.ok, false);
  assert.match(updateRes.error, /ENOENT/);
});

test('mods-updater dialog passes live on_click cx to startUpdate and refresh', () => {
  const src = fs.readFileSync(new URL('../mods/mods-updater/main.js', import.meta.url), 'utf8');
  assert.match(src, /renderFooter\s*\(\s*t\s*,\s*p\s*\)/);
  assert.match(src, /btn\('mods-updater-apply'[\s\S]*?\(_e,\s*cx\)\s*=>\s*this\.startUpdate\(cx\)/);
  assert.match(src, /btn\('mods-updater-recheck'[\s\S]*?\(_e,\s*cx\)\s*=>\s*this\.refresh\(cx,\s*true\)/);
  // Runner mode must return early from init() before bootstrap() so hot-reloads never jump back to checking.
  assert.match(src, /if\s*\(this\.mode === 'runner'\)[\s\S]*?return;\s*\}/);
});

test('terminal runner helpers build argv, parse address/state, and guard runId', () => {
  const meta = normalizeMeta({
    repo_path: "/tmp/repo with space's",
    commit: '1111111111111111111111111111111111111111',
    branch: 'main',
    remote: 'origin',
  });
  const args = buildUpdateTerminalRunArgs({
    meta,
    runId: '1700-abc123',
    statusFile: '/tmp/app-home/data/mods-updater/run-state.json',
    appHomeDir: '/tmp/app-home',
  });
  assert.equal(args[0], 'run');
  assert.ok(args.includes('--bg'));
  assert.ok(args.includes('--rm'));
  assert.ok(args.includes(`${UPDATER_LABEL_KEY}=${UPDATER_LABEL_VALUE}`));
  const sepIdx = args.indexOf('--');
  assert.equal(args[sepIdx + 1], '/bin/sh');
  assert.equal(args[sepIdx + 2], '-c');
  assert.equal(args[sepIdx + 3], UPDATE_TERMINAL_SCRIPT);
  assert.equal(args[sepIdx + 4], 'mods-updater');
  assert.equal(args[sepIdx + 5], '1700-abc123');
  assert.equal(args[sepIdx + 7], "/tmp/repo with space's");

  assert.equal(parseRunAddress('{"address":"t9a","state":"live"}\n'), 't9a');
  assert.equal(parseRunAddress('not json'), null);

  const rawState = JSON.stringify({ runId: 'run-2', status: 'running', step: 'install', exitCode: 0, updatedAt: 1234 });
  assert.equal(parseRunState(rawState, 'run-1'), null);
  assert.deepEqual(parseRunState(rawState, 'run-2'), {
    runId: 'run-2',
    status: 'running',
    step: 'install',
    exitCode: 0,
    updatedAt: 1234,
  });

  assert.equal(describeRunnerStep({ status: 'running', step: 'pull', remote: 'origin', branch: 'main' }).detail, '$ git pull --ff-only origin main');
  assert.equal(describeRunnerStep({ status: 'running', step: 'install' }).detail, '$ python3 scripts/install.py');
  assert.equal(describeRunnerStep({ status: 'ok', shortCommit: 'abcdef0' }).tone, 'green');
  assert.equal(describeRunnerStep({ status: 'error', step: 'install', exitCode: 2 }).tone, 'red');

  const updated = markUpdated(null, meta, 9999, 'run-2');
  assert.equal(updated.lastCompletedRunId, 'run-2');
});

test('UPDATE_TERMINAL_SCRIPT executes real git pull + install.py and writes atomic run-state', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-updater-script-'));
  try {
    const bare = path.join(root, 'origin.git');
    const seed = path.join(root, 'seed');
    const repo = path.join(root, 'repo');
    const appHomeDir = path.join(root, 'app-home');
    const statusFile = path.join(appHomeDir, 'data/mods-updater/run-state.json');

    execFileSync('git', ['init', '--bare', bare], { stdio: 'ignore' });
    execFileSync('git', ['clone', bare, seed], { stdio: 'ignore' });
    execFileSync('git', ['-C', seed, 'config', 'user.email', 'test@example.com']);
    execFileSync('git', ['-C', seed, 'config', 'user.name', 'Test']);
    execFileSync('git', ['-C', seed, 'checkout', '-b', 'main'], { stdio: 'ignore' });
    fs.mkdirSync(path.join(seed, 'scripts'), { recursive: true });
    fs.writeFileSync(
      path.join(seed, 'scripts/install.py'),
      'import os, sys\nprint("fake install v1", os.environ.get("HERDR_APP_HOME"))\n',
    );
    execFileSync('git', ['-C', seed, 'add', '.']);
    execFileSync('git', ['-C', seed, 'commit', '-m', 'init v1'], { stdio: 'ignore' });
    execFileSync('git', ['-C', seed, 'push', '-u', 'origin', 'main'], { stdio: 'ignore' });

    execFileSync('git', ['clone', '-b', 'main', bare, repo], { stdio: 'ignore' });

    // Commit v2 on origin with a working install.py
    fs.writeFileSync(
      path.join(seed, 'scripts/install.py'),
      'import os\nprint("fake install v2 home=" + os.environ.get("HERDR_APP_HOME", ""))\n',
    );
    execFileSync('git', ['-C', seed, 'add', '.']);
    execFileSync('git', ['-C', seed, 'commit', '-m', 'feat: v2'], { stdio: 'ignore' });
    execFileSync('git', ['-C', seed, 'push', 'origin', 'main'], { stdio: 'ignore' });

    const out = execFileSync('/bin/sh', [
      '-c',
      UPDATE_TERMINAL_SCRIPT,
      'mods-updater',
      'run-ok-1',
      statusFile,
      repo,
      'origin',
      'main',
      appHomeDir,
      '0',
      '0',
    ], { encoding: 'utf8' });

    assert.match(out, /\$ git pull --ff-only origin main/);
    assert.match(out, /\$ python3 scripts\/install\.py/);
    assert.match(out, new RegExp(`fake install v2 home=${appHomeDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(out, /已更新并重新安装完成/);

    const okState = parseRunState(fs.readFileSync(statusFile, 'utf8'), 'run-ok-1');
    assert.equal(okState.status, 'ok');
    assert.equal(okState.step, 'done');
    assert.equal(okState.exitCode, 0);

    // Commit v3 with a failing install.py and verify error status file
    fs.writeFileSync(path.join(seed, 'scripts/install.py'), 'import sys\nprint("boom")\nsys.exit(2)\n');
    execFileSync('git', ['-C', seed, 'add', '.']);
    execFileSync('git', ['-C', seed, 'commit', '-m', 'chore: broken install'], { stdio: 'ignore' });
    execFileSync('git', ['-C', seed, 'push', 'origin', 'main'], { stdio: 'ignore' });

    let failedExit = 0;
    let failOut = '';
    try {
      execFileSync('/bin/sh', [
        '-c',
        UPDATE_TERMINAL_SCRIPT,
        'mods-updater',
        'run-fail-2',
        statusFile,
        repo,
        'origin',
        'main',
        appHomeDir,
        '0',
        '0',
      ], { encoding: 'utf8' });
    } catch (err) {
      failedExit = err.status;
      failOut = String(err.stdout || '');
    }
    assert.equal(failedExit, 2);
    assert.match(failOut, /安装脚本执行失败 \(exit 2\)/);
    const errState = parseRunState(fs.readFileSync(statusFile, 'utf8'), 'run-fail-2');
    assert.equal(errState.status, 'error');
    assert.equal(errState.step, 'install');
    assert.equal(errState.exitCode, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
