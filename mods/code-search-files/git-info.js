// Pure helpers for per-file / per-line Git blame, relative dates, and GitLab MR / GitHub PR links.
export const GIT_READ_FLAGS = ['--no-optional-locks', '-c', 'core.fsmonitor=false'];
export const MAX_FULL_BLAME_LINES = 3000;
export const MAX_FULL_BLAME_BYTES = 512 * 1024;
export const ZERO_SHA = '0000000000000000000000000000000000000000';
export const BLAME_TARGET_PANEL_PX = 1040;

const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

export function parseDotEnv(text) {
  const env = {};
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else {
      const commentIdx = value.indexOf(' #');
      if (commentIdx >= 0) value = value.slice(0, commentIdx).trim();
    }
    env[match[1]] = value;
  }
  return env;
}

export function normalizeBaseUrl(rawUrl) {
  const raw = String(rawUrl ?? '').trim().replace(/\/+$/, '');
  const match = /^(https?:\/\/)([^/\s]+)(\/[^\s]*)?$/i.exec(raw);
  if (!match) return null;
  const host = match[2].toLowerCase().replace(/^[^@]+@/, '');
  const prefix = (match[3] ?? '').replace(/\/+$/, '');
  return {
    host,
    origin: `${match[1].toLowerCase()}${host}${prefix}`,
  };
}

export function applyMrBaseUrl(remoteInfo, mrBaseUrl) {
  if (!remoteInfo) return null;
  if (remoteInfo.provider === 'github') return remoteInfo;
  const normalized = normalizeBaseUrl(mrBaseUrl);
  if (!normalized) return remoteInfo;
  const provider = normalized.host.includes('gitlab') ? 'gitlab' : 'gitlab-compat';
  return {
    ...remoteInfo,
    host: normalized.host,
    webBase: `${normalized.origin}/${remoteInfo.path}`,
    provider,
  };
}

export function computeBlamePanelWidth(currentPx, maxPx = 900) {
  const cap = Number(maxPx) > 0 ? Number(maxPx) : 900;
  const target = Math.min(cap, BLAME_TARGET_PANEL_PX);
  const current = Number(currentPx) || 0;
  return current >= target ? null : target;
}

export function splitFilePath(absolutePath) {
  if (typeof absolutePath !== 'string' || !absolutePath.startsWith('/')) return null;
  const idx = absolutePath.lastIndexOf('/');
  if (idx < 0 || idx === absolutePath.length - 1) return null;
  return { dir: idx === 0 ? '/' : absolutePath.slice(0, idx), name: absolutePath.slice(idx + 1) };
}

export function parseCommitInfo(stdout) {
  const line = String(stdout ?? '').trim();
  if (!line) return { committed: false };
  const [hash, author = '', date = '', ...rest] = line.split('\x1f');
  if (!hash) return null;
  const trimmed = hash.trim();
  return {
    committed: true,
    sha: trimmed,
    hash: trimmed.slice(0, 7),
    author: author.trim(),
    date: date.trim(),
    subject: rest.join('\x1f').trim(),
  };
}

export function formatCommitSummary(info) {
  if (!info) return '';
  if (!info.committed) return '未提交到 Git';
  return [info.hash, info.author, info.date, info.subject].filter(Boolean).join(' · ');
}

export function buildLineOffsets(text) {
  const source = String(text ?? '');
  const offsets = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) offsets.push(i + 1);
  }
  return offsets;
}

export function offsetToLine(offsets, utf16Offset) {
  if (!offsets?.length) return 1;
  const target = Math.max(0, Number(utf16Offset) || 0);
  let lo = 0, hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= target) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

export function lineToRange(offsets, lineNumber) {
  if (!offsets?.length) return { start: 0, end: 0 };
  const idx = Math.max(0, Math.min(offsets.length - 1, (Number(lineNumber) || 1) - 1));
  const pos = offsets[idx] ?? 0;
  return { start: pos, end: pos };
}

export function formatRelativeTime(epochSeconds, nowMs = Date.now(), compact = false) {
  const sec = Number(epochSeconds);
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const diff = Math.max(0, Math.floor(nowMs / 1000 - sec));
  if (diff < 60) return compact ? 'now' : '刚刚';
  const mins = Math.floor(diff / 60);
  if (mins < 60) return compact ? `${mins}m` : `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return compact ? `${hours}h` : `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 14) return compact ? `${days}d` : `${days} 天前`;
  const weeks = Math.floor(days / 7);
  if (days < 60) return compact ? `${weeks}w` : `${weeks} 周前`;
  const months = Math.floor(days / 30);
  if (days < 365) return compact ? `${months}mo` : `${months} 个月前`;
  const years = Math.floor(days / 365);
  return compact ? `${years}y` : `${years} 年前`;
}

export function formatIsoDate(epochSeconds) {
  const sec = Number(epochSeconds);
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const d = new Date(sec * 1000);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function parseBlamePorcelain(stdout) {
  const commits = new Map();
  const lines = {};
  const rawLines = String(stdout ?? '').split('\n');
  let i = 0;
  while (i < rawLines.length) {
    const header = rawLines[i];
    const match = /^([0-9a-f]{40}) (\d+) (\d+)(?: (\d+))?$/.exec(header);
    if (!match) {
      i++;
      continue;
    }
    const sha = match[1];
    const finalLine = Number(match[3]);
    let commit = commits.get(sha);
    if (!commit) {
      const uncommitted = sha === ZERO_SHA;
      commit = {
        sha,
        committed: !uncommitted,
        uncommitted,
        hash: uncommitted ? '未提交' : sha.slice(0, 7),
        author: uncommitted ? '本地修改' : '',
        authorTime: 0,
        summary: uncommitted ? '尚未提交到 Git' : '',
      };
      commits.set(sha, commit);
    }
    i++;
    while (i < rawLines.length && !rawLines[i].startsWith('\t')) {
      const meta = rawLines[i];
      if (!commit.uncommitted) {
        if (meta.startsWith('author ')) commit.author = meta.slice(7).trim();
        else if (meta.startsWith('author-time ')) commit.authorTime = Number(meta.slice(12).trim()) || 0;
        else if (meta.startsWith('summary ')) commit.summary = meta.slice(8).trim();
      }
      i++;
    }
    if (i < rawLines.length && rawLines[i].startsWith('\t')) i++;
    lines[finalLine] = commit;
  }
  return { commits, lines };
}

export function parseRemoteInfo(remoteUrl) {
  const raw = String(remoteUrl ?? '').trim();
  if (!raw) return null;
  let host = '';
  let repoPath = '';
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/.exec(raw);
  if (scp && !raw.includes('://')) {
    host = scp[1].toLowerCase();
    repoPath = scp[2];
  } else {
    const uri = /^(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?([^:/\s]+)(?::\d+)?\/(.+)$/i.exec(raw);
    if (!uri) return null;
    host = uri[1].toLowerCase();
    repoPath = uri[2];
  }
  repoPath = repoPath.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '');
  if (!host || !repoPath) return null;
  const provider = host === 'github.com' || host.includes('github')
    ? 'github'
    : host.includes('gitlab')
      ? 'gitlab'
      : 'gitlab-compat';
  return {
    host,
    path: repoPath,
    webBase: `https://${host}/${repoPath}`,
    provider,
  };
}

export function buildCommitUrl(remoteInfo, sha) {
  if (!remoteInfo?.webBase || !sha || sha === ZERO_SHA) return null;
  if (remoteInfo.provider === 'gitlab') return `${remoteInfo.webBase}/-/commit/${sha}`;
  return `${remoteInfo.webBase}/commit/${sha}`;
}

export function buildReviewUrl(remoteInfo, number, forceKind = null) {
  const num = String(number ?? '').trim();
  if (!remoteInfo?.webBase || !/^\d+$/.test(num)) return null;
  const isGithub = forceKind ? forceKind === 'PR' : remoteInfo.provider === 'github';
  if (isGithub) return `${remoteInfo.webBase}/pull/${num}`;
  if (remoteInfo.provider === 'gitlab') return `${remoteInfo.webBase}/-/merge_requests/${num}`;
  return `${remoteInfo.webBase}/merge_requests/${num}`;
}

export function extractReviewRef(text, remoteInfo = null) {
  const message = String(text ?? '');
  if (!message.trim()) return null;

  // 1. Direct MR / PR URL anywhere in commit or merge message.
  const directUrl = /(https?:\/\/[^\s<>()"'\]]+\/(?:-\/)?(merge_requests|pull)\/(\d+))/i.exec(message);
  if (directUrl) {
    const kind = directUrl[2].toLowerCase() === 'pull' ? 'PR' : 'MR';
    const number = directUrl[3];
    return {
      kind,
      number,
      label: kind === 'PR' ? `PR #${number}` : `MR !${number}`,
      url: directUrl[1].replace(/[.,;:]+$/, ''),
    };
  }

  // 2. GitLab / Codebase merge request references.
  const gitlabPatterns = [
    /See merge request\s+(?:[\w./-]+)?!(\d+)/i,
    /Merge\s+(?:merge\s+)?request\s*[:#!]?\s*(?:[\w./-]+)?!(\d+)/i,
    /Merge\s+MR\s*[#!:]?\s*(\d+)/i,
    /(?:^|[\s([:])MR\s*[#!:]\s*(\d+)\b/i,
    /(?:^|[\s([:])MR-(\d+)\b/i,
    /(?:\(|\[|\s)!(\d+)(?:\)|\]|\s|$)/,
  ];
  for (const re of gitlabPatterns) {
    const m = re.exec(message);
    if (m) {
      const number = m[1];
      const url = buildReviewUrl(remoteInfo, number, 'MR');
      return { kind: 'MR', number, label: `MR !${number}`, url };
    }
  }

  // 3. GitHub / squash merge PR references (`Merge pull request #123` or `feat: x (#123)`).
  const prPatterns = [
    /Merge pull request #(\d+)/i,
    /Pull Request #(\d+)/i,
    /(?:^|[\s([:])PR\s*#(\d+)\b/i,
    /\(#(\d+)\)/,
  ];
  for (const re of prPatterns) {
    const m = re.exec(message);
    if (m) {
      const number = m[1];
      const kind = remoteInfo?.provider === 'github' ? 'PR' : 'MR';
      const url = buildReviewUrl(remoteInfo, number, kind);
      return {
        kind,
        number,
        label: kind === 'PR' ? `PR #${number}` : `MR !${number}`,
        url,
      };
    }
  }
  return null;
}

export function extractReviewRefFromHistory(commitMessage, mergeMessagesText, remoteInfo = null) {
  const own = extractReviewRef(commitMessage, remoteInfo);
  if (own) return own;
  for (const msg of String(mergeMessagesText ?? '').split('\x1e')) {
    const found = extractReviewRef(msg, remoteInfo);
    if (found) return found;
  }
  return null;
}

export function untab(text) {
  return String(text ?? '').replace(/[^\t]*\t/g, s => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));
}

export function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

export function computeHeatLevel(authorTime, nowMs = Date.now()) {
  const sec = Number(authorTime);
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  const ageDays = Math.max(0, (nowMs / 1000 - sec) / 86400);
  if (ageDays <= 3) return 4;
  if (ageDays <= 14) return 3;
  if (ageDays <= 60) return 2;
  if (ageDays <= 180) return 1;
  return 0;
}

export function buildBlameRows(text, blameData, nowMs = Date.now()) {
  const raw = String(text ?? '');
  const split = raw.length ? raw.replace(/\r?\n$/, '').split('\n') : [];
  const linesMap = blameData?.lines ?? {};
  const rows = [];
  let prevSha = null;
  let longest = 0;
  for (let i = 0; i < split.length; i++) {
    const lineNum = i + 1;
    const commit = linesMap[lineNum] ?? null;
    const sha = commit?.sha ?? null;
    const sameAsPrev = Boolean(sha && sha === prevSha);
    prevSha = sha;
    const expanded = untab(split[i]);
    const cols = displayColumns(expanded);
    if (cols > longest) longest = cols;
    rows.push({
      line: lineNum,
      text: expanded || ' ',
      commit,
      sameAsPrev,
      heat: commit?.uncommitted ? 5 : computeHeatLevel(commit?.authorTime, nowMs),
      shortTime: commit && !commit.uncommitted ? formatRelativeTime(commit.authorTime, nowMs, true) : '',
    });
  }
  const gutterChars = Math.max(3, String(rows.length).length);
  return { rows, longest, gutterChars };
}
