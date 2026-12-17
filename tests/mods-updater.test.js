import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  DAILY_INTERVAL_MS,
  FAILURE_RETRY_MS,
  buildManualUpdateCommand,
  buildUpdateToast,
  checkForUpdates,
  isDailyCheckDue,
  markAttempted,
  markCheckSucceeded,
  markNotified,
  markSkipped,
  markUpdated,
  normalizeMeta,
  parseGitLatestOutput,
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
});
