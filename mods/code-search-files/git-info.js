// Pure helpers for parsing lightweight read-only git commit info per file.
export const GIT_READ_FLAGS = ['--no-optional-locks', '-c', 'core.fsmonitor=false'];

export function splitFilePath(absolutePath) {
  if (!absolutePath || typeof absolutePath !== 'string') return null;
  const trimmed = absolutePath.replace(/[\\/]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (idx < 0) return null;
  const dir = idx === 0 ? trimmed[0] : trimmed.slice(0, idx);
  const name = trimmed.slice(idx + 1);
  if (!name) return null;
  return { dir, name };
}

export function parseCommitInfo(stdout) {
  const line = String(stdout ?? '').trim();
  if (!line) return { committed: false };
  const [hash, author = '', date = '', ...rest] = line.split('\x1f');
  if (!hash) return null;
  return {
    committed: true,
    hash: hash.trim(),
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
