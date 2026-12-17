// Pure state, git parsing, throttling and update orchestration for Herdr Mods updater.

export const UPDATER_STATE_KEY = 'herdr.modsUpdater.state.v1';
export const META_REL_PATH = 'data/mods-updater/install-meta.json';
export const DAILY_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const FAILURE_RETRY_MS = 2 * 60 * 60 * 1000;
export const MANUAL_REFRESH_STALE_MS = 5 * 60 * 1000;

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

export function markUpdated(rawState, updatedMeta, now = Date.now()) {
  const state = normalizeState(rawState);
  return {
    ...state,
    lastCheckedAt: now,
    lastAttemptAt: now,
    skippedCommit: null,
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

export async function runOneClickUpdate(meta, execFn, onProgress) {
  if (!meta) return { ok: false, error: '未找到安装元数据，无法自动更新。' };
  const { repoPath, remote, branch } = meta;

  onProgress?.('正在检查本地仓库状态…');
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
