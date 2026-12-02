import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  ZERO_SHA, parseDotEnv, normalizeBaseUrl, applyMrBaseUrl, computeBlamePanelWidth,
  buildLineOffsets, offsetToLine, lineToRange,
  formatRelativeTime, parseBlamePorcelain, parseRemoteInfo,
  buildCommitUrl, buildReviewUrl, extractReviewRef, extractReviewRefFromHistory,
  buildBlameRows,
} from '../mods/code-search-files/git-info.js';

test('parseDotEnv, applyMrBaseUrl, and computeBlamePanelWidth handle private .env config and panel resize', () => {
  const parsed = parseDotEnv([
    '# comment',
    'export HERDR_GIT_MR_BASE_URL="https://git.internal.example/"',
    "OTHER_KEY='value'",
    'INLINE_COMMENT=abc # trailing note',
  ].join('\n'));
  assert.equal(parsed.HERDR_GIT_MR_BASE_URL, 'https://git.internal.example/');
  assert.equal(parsed.OTHER_KEY, 'value');
  assert.equal(parsed.INLINE_COMMENT, 'abc');
  assert.deepEqual(normalizeBaseUrl('https://git.internal.example///'), {
    host: 'git.internal.example',
    origin: 'https://git.internal.example',
  });

  const sshAlias = parseRemoteInfo('ssh://git@ssh-gateway.internal:2222/team/service.git');
  const rewritten = applyMrBaseUrl(sshAlias, parsed.HERDR_GIT_MR_BASE_URL);
  assert.equal(rewritten.webBase, 'https://git.internal.example/team/service');
  assert.equal(buildReviewUrl(rewritten, '3984'), 'https://git.internal.example/team/service/merge_requests/3984');
  assert.equal(buildCommitUrl(rewritten, 'abc1234'), 'https://git.internal.example/team/service/commit/abc1234');

  // GitHub repositories preserve github.com PR URLs even when HERDR_GIT_MR_BASE_URL is set.
  const gh = parseRemoteInfo('git@github.com:owner/repo.git');
  const ghResult = applyMrBaseUrl(gh, parsed.HERDR_GIT_MR_BASE_URL);
  assert.equal(ghResult.webBase, 'https://github.com/owner/repo');
  assert.equal(buildReviewUrl(ghResult, '7'), 'https://github.com/owner/repo/pull/7');

  assert.equal(computeBlamePanelWidth(368, 1200), 1040);
  assert.equal(computeBlamePanelWidth(368, 900), 900);
  assert.equal(computeBlamePanelWidth(1100, 1200), null);
});

test('line offsets map UTF-16 editor cursor positions to 1-based line numbers', () => {
  const text = 'line1\n中文行2\nline3';
  const offsets = buildLineOffsets(text);
  assert.deepEqual(offsets, [0, 6, 11]);
  assert.equal(offsetToLine(offsets, 0), 1);
  assert.equal(offsetToLine(offsets, 5), 1);
  assert.equal(offsetToLine(offsets, 6), 2);
  assert.equal(offsetToLine(offsets, 10), 2);
  assert.equal(offsetToLine(offsets, 11), 3);
  assert.equal(offsetToLine(offsets, 999), 3);
  assert.deepEqual(lineToRange(offsets, 2), { start: 6, end: 6 });
});

test('parseRemoteInfo supports GitHub, GitLab, and self-hosted GitLab-compatible SSH/HTTPS remotes', () => {
  const gh = parseRemoteInfo('git@github.com:owner/repo.git');
  assert.deepEqual(gh, {
    host: 'github.com',
    path: 'owner/repo',
    webBase: 'https://github.com/owner/repo',
    provider: 'github',
  });
  assert.equal(buildCommitUrl(gh, 'abc1234'), 'https://github.com/owner/repo/commit/abc1234');
  assert.equal(buildReviewUrl(gh, '42'), 'https://github.com/owner/repo/pull/42');

  const gl = parseRemoteInfo('git@gitlab.com:org/sub/project.git');
  assert.equal(gl.provider, 'gitlab');
  assert.equal(gl.webBase, 'https://gitlab.com/org/sub/project');
  assert.equal(buildCommitUrl(gl, 'abc1234'), 'https://gitlab.com/org/sub/project/-/commit/abc1234');
  assert.equal(buildReviewUrl(gl, '88'), 'https://gitlab.com/org/sub/project/-/merge_requests/88');

  const selfHosted = parseRemoteInfo('ssh://git@code.example.org:2222/team/service.git');
  assert.equal(selfHosted.provider, 'gitlab-compat');
  assert.equal(selfHosted.webBase, 'https://code.example.org/team/service');
  assert.equal(buildCommitUrl(selfHosted, 'abc1234'), 'https://code.example.org/team/service/commit/abc1234');
  assert.equal(buildReviewUrl(selfHosted, '3984'), 'https://code.example.org/team/service/merge_requests/3984');

  const withCreds = parseRemoteInfo('https://user:secret@gitlab.corp.local/a/b.git');
  assert.equal(withCreds.webBase, 'https://gitlab.corp.local/a/b');
});

test('extractReviewRef detects GitLab MR, Codebase MR, GitHub PR, and direct URLs', () => {
  const gl = parseRemoteInfo('git@gitlab.com:team/app.git');
  const compat = parseRemoteInfo('git@code.example.org:team/app.git');
  const gh = parseRemoteInfo('git@github.com:team/app.git');

  assert.deepEqual(
    extractReviewRef("Merge branch 'feat/x' into 'main'\n\nSee merge request team/app!1234\n", gl),
    { kind: 'MR', number: '1234', label: 'MR !1234', url: 'https://gitlab.com/team/app/-/merge_requests/1234' },
  );

  assert.deepEqual(
    extractReviewRef('feat: optimize query (!567)', compat),
    { kind: 'MR', number: '567', label: 'MR !567', url: 'https://code.example.org/team/app/merge_requests/567' },
  );

  assert.deepEqual(
    extractReviewRef('Merge pull request #12 from team/feat', gh),
    { kind: 'PR', number: '12', label: 'PR #12', url: 'https://github.com/team/app/pull/12' },
  );

  assert.deepEqual(
    extractReviewRef('Details: https://code.example.org/team/app/merge_requests/999)', compat),
    { kind: 'MR', number: '999', label: 'MR !999', url: 'https://code.example.org/team/app/merge_requests/999' },
  );

  const fromMerge = extractReviewRefFromHistory(
    'fix: inner feature commit without mr id',
    "Merge branch 'fix/bug' into 'master'\n\nSee merge request team/app!777\x1eMerge branch 'later' into 'master'\n\nSee merge request team/app!888",
    compat,
  );
  assert.deepEqual(fromMerge, {
    kind: 'MR',
    number: '777',
    label: 'MR !777',
    url: 'https://code.example.org/team/app/merge_requests/777',
  });
});

test('parseBlamePorcelain and buildBlameRows group consecutive lines and handle uncommitted edits', () => {
  const sha1 = '1111111111111111111111111111111111111111';
  const nowSec = 1800000000;
  const porcelain = [
    `${sha1} 1 1 2`,
    'author Alice',
    `author-time ${nowSec - 7200}`,
    'summary feat: initial commit',
    'filename demo.js',
    '\tconst a = 1;',
    `${sha1} 2 2`,
    '\tconst b = 2;',
    `${ZERO_SHA} 3 3 1`,
    'author Not Committed Yet',
    `author-time ${nowSec}`,
    'summary Not Committed Yet',
    'filename demo.js',
    '\tconst c = 3;',
  ].join('\n');

  const blame = parseBlamePorcelain(porcelain);
  assert.equal(blame.lines[1].hash, '1111111');
  assert.equal(blame.lines[1].author, 'Alice');
  assert.equal(blame.lines[2].sha, sha1);
  assert.equal(blame.lines[3].uncommitted, true);
  assert.equal(blame.lines[3].committed, false);

  const built = buildBlameRows('const a = 1;\nconst b = 2;\nconst c = 3;\n', blame, nowSec * 1000);
  assert.equal(built.rows.length, 3);
  assert.equal(built.rows[0].sameAsPrev, false);
  assert.equal(built.rows[0].shortTime, '2h');
  assert.equal(built.rows[1].sameAsPrev, true);
  assert.equal(built.rows[2].sameAsPrev, false);
  assert.equal(built.rows[2].heat, 5);
  assert.equal(formatRelativeTime(nowSec - 7200, nowSec * 1000), '2 小时前');
});

test('real git blame + ancestry-path merge commit resolves GitLab MR URL for feature line', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-git-blame-'));
  try {
    const git = (...args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8' });
    git('init', '-b', 'main');
    git('config', 'user.email', 'dev@example.com');
    git('config', 'user.name', 'Dev');
    git('remote', 'add', 'origin', 'git@gitlab.example.com:group/demo.git');
    fs.writeFileSync(path.join(tmp, 'app.js'), 'const base = 1;\n');
    git('add', 'app.js');
    git('commit', '-m', 'chore: init');

    git('checkout', '-b', 'feat/mr-test');
    fs.writeFileSync(path.join(tmp, 'app.js'), 'const base = 1;\nconst feature = 2;\n');
    git('add', 'app.js');
    git('commit', '-m', 'feat: add feature line');

    git('checkout', 'main');
    git('merge', '--no-ff', 'feat/mr-test', '-m', "Merge branch 'feat/mr-test' into 'main'\n\nSee merge request group/demo!456");

    // Add an uncommitted line 3.
    fs.writeFileSync(path.join(tmp, 'app.js'), 'const base = 1;\nconst feature = 2;\nconst wip = 3;\n');

    const blame = parseBlamePorcelain(git('blame', '--porcelain', '--', 'app.js'));
    assert.equal(blame.lines[2].summary, 'feat: add feature line');
    assert.equal(blame.lines[3].uncommitted, true);

    const remote = parseRemoteInfo(git('remote', 'get-url', 'origin'));
    const commitMsg = git('show', '-s', '--format=%B', blame.lines[2].sha);
    const merges = git('log', '--ancestry-path', '--merges', '--reverse', '-n', '5', '--format=%B%x1e', `${blame.lines[2].sha}..HEAD`);
    const review = extractReviewRefFromHistory(commitMsg, merges, remote);
    assert.deepEqual(review, {
      kind: 'MR',
      number: '456',
      label: 'MR !456',
      url: 'https://gitlab.example.com/group/demo/-/merge_requests/456',
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
