// Pure helpers for remote-download dialog formatting and path handling.

export function formatBytes(num) {
  if (num === null || num === undefined || !Number.isFinite(Number(num)) || Number(num) < 0) {
    return '';
  }
  const n = Number(num);
  if (n < 1024) return `${Math.floor(n)} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let val = n;
  for (let i = 0; i < units.length; i++) {
    val /= 1024;
    if (val < 1024 || i === units.length - 1) {
      return `${val.toFixed(1)} ${units[i]}`;
    }
  }
  return `${val.toFixed(1)} TiB`;
}

export function shortenHome(path, homeDir) {
  if (!path) return '';
  if (homeDir && path === homeDir) return '~';
  if (homeDir && path.startsWith(`${homeDir}/`)) return `~${path.slice(homeDir.length)}`;
  return path;
}

export function computeProgressPercent(done, total) {
  if (!total || total <= 0) return done > 0 ? 100 : 0;
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)));
}

export function sanitizeSaveName(rawName, fallback = 'download') {
  const cleaned = String(rawName ?? '')
    .trim()
    .replace(/[/\\]/g, '_')
    .replace(/[\x00-\x1f\x7f]/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

export function totalKnownBytes(items) {
  let sum = 0;
  for (const item of items ?? []) {
    if (item?.kind === 'file' && Number.isFinite(Number(item.size)) && Number(item.size) >= 0) {
      sum += Number(item.size);
    }
  }
  return sum;
}
