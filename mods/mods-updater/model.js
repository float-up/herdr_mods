// Pure state, git parsing, throttling and update orchestration for Herdr Mods updater.

export const UPDATER_STATE_KEY = 'herdr.modsUpdater.state.v1';
export const META_REL_PATH = 'data/mods-updater/install-meta.json';
export const RUN_STATE_REL_PATH = 'data/mods-updater/run-state.json';
export const UPDATER_LABEL_KEY = 'herdr.modsUpdater';
export const UPDATER_LABEL_VALUE = '1';
export const DAILY_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const FAILURE_RETRY_MS = 2 * 60 * 60 * 1000;
export const MANUAL_REFRESH_STALE_MS = 5 * 60 * 1000;

export const UPDATE_TERMINAL_SCRIPT = [
  'RUN_ID="$1"',
  'STATUS_FILE="$2"',
  'REPO_PATH="$3"',
  'REMOTE="$4"',
  'BRANCH="$5"',
  'APP_HOME="$6"',
  'SKIP_REMOTE_CLI="${7:-0}"',
  'WAIT_FOR_ENTER="${8:-1}"',
  'mkdir -p "$(dirname "$STATUS_FILE")"',
  'write_status() {',
  '  tmp="${STATUS_FILE}.tmp.$$"',
  '  printf \'{"runId":"%s","status":"%s","step":"%s","exitCode":%d,"updatedAt":%s000}\\n\' "$RUN_ID" "$1" "$2" "$3" "$(date +%s)" > "$tmp" && mv -f "$tmp" "$STATUS_FILE"',
  '}',
  'wait_to_close() {',
  '  if [ "$WAIT_FOR_ENTER" = "1" ]; then',
  '    IFS= read -r _ || true',
  '  fi',
  '}',
  'printf \'\\033[1;36m==============================================================\\033[0m\\n\'',
  'printf \'\\033[1m  Herdr Mods 一键更新\\033[0m\\n\'',
  'printf \'  仓库: %s\\n\' "$REPO_PATH"',
  'printf \'  目标: %s/%s\\n\' "$REMOTE" "$BRANCH"',
  'printf \'\\033[1;36m==============================================================\\033[0m\\n\\n\'',
  'write_status "running" "pull" 0',
  'printf \'\\033[1;36m==> [1/2] 拉取最新代码\\033[0m\\n\'',
  'printf \'\\033[2m$ git pull --ff-only %s %s\\033[0m\\n\\n\' "$REMOTE" "$BRANCH"',
  'if ! cd "$REPO_PATH"; then',
  '  rc=$?',
  '  write_status "error" "cd" "$rc"',
  '  printf \'\\n\\033[1;31m✗ 无法进入仓库目录 (exit %d)\\033[0m\\n\' "$rc"',
  '  printf \'\\033[2m按 Enter 键，或点击右上角「关闭」退出此窗口…\\033[0m\'',
  '  wait_to_close',
  '  exit "$rc"',
  'fi',
  'git pull --ff-only "$REMOTE" "$BRANCH"',
  'rc=$?',
  'if [ "$rc" -ne 0 ]; then',
  '  write_status "error" "pull" "$rc"',
  '  printf \'\\n\\033[1;31m✗ git pull --ff-only 失败 (exit %d)\\033[0m\\n\' "$rc"',
  '  printf \'\\033[2m请查看上方日志；按 Enter 键或点击右上角「关闭」退出此窗口…\\033[0m\'',
  '  wait_to_close',
  '  exit "$rc"',
  'fi',
  'write_status "running" "install" 0',
  'printf \'\\n\\033[1;36m==> [2/2] 重新安装 Herdr Mods\\033[0m\\n\'',
  'if [ "$SKIP_REMOTE_CLI" = "1" ]; then',
  '  printf \'\\033[2m$ python3 scripts/install.py --skip-remote-cli\\033[0m\\n\\n\'',
  '  HERDR_APP_HOME="$APP_HOME" python3 scripts/install.py --skip-remote-cli',
  'else',
  '  printf \'\\033[2m$ python3 scripts/install.py\\033[0m\\n\\n\'',
  '  HERDR_APP_HOME="$APP_HOME" python3 scripts/install.py',
  'fi',
  'rc=$?',
  'if [ "$rc" -ne 0 ]; then',
  '  write_status "error" "install" "$rc"',
  '  printf \'\\n\\033[1;31m✗ 安装脚本执行失败 (exit %d)\\033[0m\\n\' "$rc"',
  '  printf \'\\033[2m请查看上方日志；按 Enter 键或点击右上角「关闭」退出此窗口…\\033[0m\'',
  '  wait_to_close',
  '  exit "$rc"',
  'fi',
  'write_status "ok" "done" 0',
  'printf \'\\n\\033[1;32m==============================================================\\033[0m\\n\'',
  'printf \'\\033[1;32m  ✓ Herdr Mods 已更新并重新安装完成\\033[0m\\n\'',
  'printf \'  按 Enter 键，或点击右上角「完成并关闭」退出此窗口\\n\'',
  'printf \'\\033[1;32m==============================================================\\033[0m\\n\'',
  'wait_to_close',
  'exit 0',
].join('\n');

const FIELD_SEP = '\x1f';
const GIT_LOG_FORMAT = '%H%x1f%h%x1f%s%x1f%an%x1f%cs%x1f%b';
const MAX_TOAST_BODY_LEN = 120;

export function normalizeState(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    lastCheckedAt: typeof s.lastCheckedAt === 'number' && Number.isFinite(s.lastCheckedAt) ? s.lastCheckedAt : 0,
    lastAttemptAt: typeof s.lastAttemptAt === 'number' && Number.isFinite(s.lastAttemptAt) ? s.lastAttemptAt : 0,
    lastNotifiedAt: typeof s.lastNotifiedAt === 'number' && Number.isFinite(s.lastNotifiedAt) ? s.lastNotifiedAt : 0,
    lastNotifiedCommit: typeof s.lastNotifiedCommit === 'string' && s.lastNotifiedCommit ? s.lastNotifiedCommit : null,
    skippedCommit: typeof s.skippedCommit === 'string' && s.skippedCommit ? s.skippedCommit : null,
    lastCompletedRunId: typeof s.lastCompletedRunId === 'string' && s.lastCompletedRunId ? s.lastCompletedRunId : null,
    latest: s.latest && typeof s.latest === 'object' ? s.latest : null,
  };
}

export function normalizeMeta(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const repoPath = typeof raw.repo_path === 'string' ? raw.repo_path.trim() : '';
  const commit = typeof raw.commit === 'string' ? raw.commit.trim() : '';
  if (!repoPath || !commit) return null;
  const branch = typeof raw.branch === 'string' && raw.branch.trim() ? raw.branch.trim() : 'main';
  const remote = typeof raw.remote === 'string' && raw.remote.trim() ? raw.remote.trim() : 'origin';
  return {
    repoPath,
    commit,
    shortCommit: typeof raw.short_commit === 'string' && raw.short_commit.trim()
      ? raw.short_commit.trim()
      : commit.slice(0, 7),
    subject: typeof raw.subject === 'string' ? raw.subject.trim() : '',
    branch,
    remote,
    installedAt: typeof raw.installed_at === 'number' && Number.isFinite(raw.installed_at) ? raw.installed_at : 0,
  };
}

export function isDailyCheckDue(rawState, now = Date.now()) {
  const state = normalizeState(rawState);
  if (state.lastCheckedAt > 0 && now - state.lastCheckedAt < DAILY_INTERVAL_MS) {
    return false;
  }
  if (state.lastAttemptAt > 0 && now - state.lastAttemptAt < FAILURE_RETRY_MS) {
    return false;
  }
  return true;
}

export function shouldNotifyUpdate(rawState, info, now = Date.now()) {
  if (!info || !info.hasUpdate || !info.latestCommit) return false;
  const state = normalizeState(rawState);
  if (state.skippedCommit && state.skippedCommit === info.latestCommit) return false;
  if (state.lastNotifiedAt > 0 && now - state.lastNotifiedAt < DAILY_INTERVAL_MS) return false;
  return true;
}

export function parseGitLatestOutput(stdout) {
  if (typeof stdout !== 'string' || !stdout.trim()) return null;
  const parts = stdout.split(FIELD_SEP);
  if (parts.length < 5) return null;
  const commit = parts[0].trim();
  if (!commit) return null;
  const shortCommit = parts[1].trim() || commit.slice(0, 7);
  const subject = parts[2].trim();
  const author = parts[3].trim();
  const date = parts[4].trim();
  const body = parts.slice(5).join(FIELD_SEP).trim();
  return { commit, shortCommit, subject, author, date, body };
}

export function truncateText(text, maxLen = MAX_TOAST_BODY_LEN) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
}

export function buildUpdateToast(info) {
  const summary = truncateText(info?.latestSubject || `新版本 ${info?.latestShort ?? ''}`);
  return {
    title: 'Herdr Mods 有可用更新',
    body: summary,
    level: 'info',
    timeout: 12000,
    action: {
      name: 'mod.open',
      args: { name: 'mods-updater' },
    },
  };
}

export function shellQuote(value) {
  return `'${String(value ?? '').replace(/'/g, `'\\''`)}'`;
}

export function buildManualUpdateCommand(info) {
  const repo = info?.repoPath ? shellQuote(info.repoPath) : '<herdr_mods 路径>';
  return `cd ${repo} && git pull --ff-only && python3 scripts/install.py`;
}

export function markAttempted(rawState, now = Date.now()) {
  const state = normalizeState(rawState);
  return { ...state, lastAttemptAt: now };
}

export function markCheckSucceeded(rawState, info, now = Date.now()) {
  const state = normalizeState(rawState);
  return {
    ...state,
    lastCheckedAt: now,
    lastAttemptAt: now,
    latest: info,
  };
}

export function markNotified(rawState, info, now = Date.now()) {
  const state = normalizeState(rawState);
  return {
    ...state,
    lastNotifiedAt: now,
    lastNotifiedCommit: info?.latestCommit ?? state.lastNotifiedCommit,
  };
}

export function markSkipped(rawState, commit) {
  const state = normalizeState(rawState);
  if (!commit) return state;
  return {
    ...state,
    skippedCommit: commit,
  };
}

export function markUpdated(rawState, updatedMeta, now = Date.now(), runId = null) {
  const state = normalizeState(rawState);
  return {
    ...state,
    lastCheckedAt: now,
    lastAttemptAt: now,
    skippedCommit: null,
    lastCompletedRunId: typeof runId === 'string' && runId ? runId : state.lastCompletedRunId,
    latest: updatedMeta
      ? {
          hasUpdate: false,
          repoPath: updatedMeta.repoPath,
          remote: updatedMeta.remote,
          branch: updatedMeta.branch,
          installedCommit: updatedMeta.commit,
          installedShort: updatedMeta.shortCommit,
          installedSubject: updatedMeta.subject,
          latestCommit: updatedMeta.commit,
          latestShort: updatedMeta.shortCommit,
          latestSubject: updatedMeta.subject,
          latestBody: '',
          latestAuthor: '',
          latestDate: '',
          behindCount: 0,
          checkedAt: now,
        }
      : null,
  };
}

export async function readInstallMeta(readTextFile, appHomeDir) {
  if (!appHomeDir) return null;
  try {
    const raw = await readTextFile(`${appHomeDir}/${META_REL_PATH}`);
    if (!raw) return null;
    return normalizeMeta(JSON.parse(raw));
  } catch {
    return null;
  }
}

async function safeExec(execFn, cmd, args, opts) {
  try {
    return { ok: true, res: await execFn(cmd, args, opts) };
  } catch (err) {
    return { ok: false, error: String(err?.message || err || `${cmd} 执行失败`) };
  }
}

export async function checkForUpdates(meta, execFn, now = Date.now()) {
  if (!meta) return { ok: false, reason: 'no-meta', error: '未找到安装元数据，请先运行 python3 scripts/install.py。' };
  const { repoPath, remote, branch, commit: installedCommit, shortCommit: installedShort, subject: installedSubject } = meta;
  const remoteRef = `${remote}/${branch}`;

  const fetchCall = await safeExec(execFn, 'git', ['-C', repoPath, 'fetch', '--quiet', remote, branch], { timeout: 15000 });
  if (!fetchCall.ok) {
    return { ok: false, reason: 'fetch-failed', error: fetchCall.error || `无法拉取 ${remoteRef}` };
  }
  const fetchRes = fetchCall.res;
  if (!fetchRes || fetchRes.code !== 0) {
    const detail = (fetchRes?.stderr || fetchRes?.stdout || '').trim();
    return { ok: false, reason: 'fetch-failed', error: detail || `无法拉取 ${remoteRef}` };
  }

  const latestCall = await safeExec(execFn, 'git', ['-C', repoPath, 'log', '-1', `--format=${GIT_LOG_FORMAT}`, remoteRef], { timeout: 5000 });
  if (!latestCall.ok) {
    return { ok: false, reason: 'log-failed', error: latestCall.error || `无法读取 ${remoteRef} 提交信息` };
  }
  const latestRes = latestCall.res;
  if (!latestRes || latestRes.code !== 0) {
    return { ok: false, reason: 'log-failed', error: (latestRes?.stderr || '').trim() || `无法读取 ${remoteRef} 提交信息` };
  }
  const latest = parseGitLatestOutput(latestRes.stdout);
  if (!latest) {
    return { ok: false, reason: 'parse-failed', error: '解析远端最新提交失败' };
  }

  let behindCount = 0;
  if (latest.commit !== installedCommit) {
    const countCall = await safeExec(execFn, 'git', ['-C', repoPath, 'rev-list', '--count', `${installedCommit}..${remoteRef}`], { timeout: 5000 });
    const countRes = countCall.ok ? countCall.res : null;
    if (countRes && countRes.code === 0) {
      const parsed = Number.parseInt(String(countRes.stdout || '').trim(), 10);
      behindCount = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } else {
      // Installed commit may not be an ancestor (e.g. force-push/rebase); still treat distinct HEAD as update.
      behindCount = 1;
    }
  }

  const hasUpdate = behindCount > 0 && latest.commit !== installedCommit;
  return {
    ok: true,
    info: {
      hasUpdate,
      repoPath,
      remote,
      branch,
      installedCommit,
      installedShort,
      installedSubject,
      latestCommit: latest.commit,
      latestShort: latest.shortCommit,
      latestSubject: latest.subject,
      latestBody: latest.body,
      latestAuthor: latest.author,
      latestDate: latest.date,
      behindCount,
      checkedAt: now,
    },
  };
}

export function createRunId(now = Date.now()) {
  return `${now}-${Math.random().toString(36).slice(2, 8)}`;
}

export function parseRunAddress(stdout) {
  const lines = String(stdout ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  let data;
  try {
    data = JSON.parse(lines[lines.length - 1]);
  } catch {
    return null;
  }
  const raw = typeof data?.address === 'string' ? data.address.trim() : '';
  return raw || null;
}

export function parseRunState(raw, expectedRunId = null) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const runId = typeof data.runId === 'string' ? data.runId.trim() : '';
  if (!runId) return null;
  if (expectedRunId && runId !== expectedRunId) return null;
  const status = data.status === 'ok' || data.status === 'error' || data.status === 'running'
    ? data.status
    : 'running';
  const step = typeof data.step === 'string' ? data.step.trim() : '';
  const exitCode = Number.isInteger(data.exitCode) ? data.exitCode : 0;
  const updatedAt = typeof data.updatedAt === 'number' && Number.isFinite(data.updatedAt) ? data.updatedAt : 0;
  return { runId, status, step, exitCode, updatedAt };
}

export function buildUpdateTerminalRunArgs({
  meta,
  runId,
  statusFile,
  appHomeDir,
  skipRemoteCli = false,
  waitForEnter = true,
}) {
  const repoPath = meta?.repoPath ?? '';
  const remote = meta?.remote || 'origin';
  const branch = meta?.branch || 'main';
  return [
    'run',
    '--json',
    '--bg',
    '--rm',
    '--no-parent',
    '--no-notify',
    '--cwd',
    repoPath,
    '--label',
    `${UPDATER_LABEL_KEY}=${UPDATER_LABEL_VALUE}`,
    '--label',
    `${UPDATER_LABEL_KEY}.run=${runId}`,
    '--',
    '/bin/sh',
    '-c',
    UPDATE_TERMINAL_SCRIPT,
    'mods-updater',
    String(runId),
    String(statusFile),
    String(repoPath),
    String(remote),
    String(branch),
    String(appHomeDir ?? ''),
    skipRemoteCli ? '1' : '0',
    waitForEnter ? '1' : '0',
  ];
}

export function describeRunnerStep({ status, step, exitCode, remote = 'origin', branch = 'main', shortCommit = '' }) {
  if (status === 'ok') {
    return {
      badge: '更新完成',
      tone: 'green',
      detail: shortCommit
        ? `当前版本 ${shortCommit} · 按 Enter 或点击「完成并关闭」退出`
        : '已完成重新安装 · 按 Enter 或点击「完成并关闭」退出',
    };
  }
  if (status === 'error') {
    const failedLabel = step === 'pull'
      ? 'git pull --ff-only 失败'
      : step === 'cd'
        ? '无法进入仓库目录'
        : '安装脚本执行失败';
    return {
      badge: `失败 (${exitCode || 1})`,
      tone: 'red',
      detail: `${failedLabel} · 请查看下方终端日志，按 Enter 或点击「关闭」退出`,
    };
  }
  if (step === 'install') {
    return {
      badge: '安装中',
      tone: 'accent',
      detail: '$ python3 scripts/install.py',
    };
  }
  if (step === 'pull') {
    return {
      badge: '拉取中',
      tone: 'accent',
      detail: `$ git pull --ff-only ${remote} ${branch}`,
    };
  }
  return {
    badge: '启动中',
    tone: 'accent',
    detail: '正在启动更新终端…',
  };
}

export async function checkWorkspaceClean(meta, execFn) {
  if (!meta) return { ok: false, error: '未找到安装元数据，无法自动更新。' };
  const { repoPath } = meta;
  const statusCall = await safeExec(execFn, 'git', ['-C', repoPath, 'status', '--porcelain', '--untracked-files=no'], { timeout: 5000 });
  if (!statusCall.ok) {
    return { ok: false, error: statusCall.error || '无法读取本地 Git 仓库状态' };
  }
  const statusRes = statusCall.res;
  if (!statusRes || statusRes.code !== 0) {
    return { ok: false, error: (statusRes?.stderr || '').trim() || '无法读取本地 Git 仓库状态' };
  }
  if (String(statusRes.stdout || '').trim().length > 0) {
    return {
      ok: false,
      dirty: true,
      error: '本地仓库存在未提交的改动，为避免覆盖，请手动更新。',
    };
  }
  return { ok: true };
}

export async function runOneClickUpdate(meta, execFn, onProgress) {
  if (!meta) return { ok: false, error: '未找到安装元数据，无法自动更新。' };
  const { repoPath, remote, branch } = meta;

  onProgress?.('正在检查本地仓库状态…');
  const cleanRes = await checkWorkspaceClean(meta, execFn);
  if (!cleanRes.ok) return cleanRes;

  onProgress?.(`正在拉取 ${remote}/${branch}…`);
  const pullCall = await safeExec(execFn, 'git', ['-C', repoPath, 'pull', '--ff-only', remote, branch], { timeout: 30000 });
  if (!pullCall.ok) {
    return { ok: false, error: pullCall.error || 'git pull --ff-only 失败（可能存在分叉或网络问题），请手动更新。' };
  }
  const pullRes = pullCall.res;
  if (!pullRes || pullRes.code !== 0) {
    const detail = (pullRes?.stderr || pullRes?.stdout || '').trim();
    return {
      ok: false,
      error: detail || 'git pull --ff-only 失败（可能存在分叉或网络问题），请手动更新。',
    };
  }

  onProgress?.('正在重新安装 Herdr Mods…');
  const installCall = await safeExec(execFn, 'python3', ['scripts/install.py'], { cwd: repoPath, timeout: 120000 });
  if (!installCall.ok) {
    return { ok: false, error: installCall.error || '安装脚本执行失败' };
  }
  const installRes = installCall.res;
  if (!installRes || installRes.code !== 0) {
    const detail = (installRes?.stderr || installRes?.stdout || '').trim();
    const tail = detail ? detail.split('\n').slice(-6).join('\n') : '安装脚本执行失败';
    return { ok: false, error: tail };
  }

  return { ok: true };
}
