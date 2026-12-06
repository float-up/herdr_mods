// Pure parsing & filtering helpers for terminal Cmd/Ctrl-click file links.

const NON_TEXT_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'icns', 'tif', 'tiff', 'heic', 'avif',
  'pdf', 'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'dmg', 'pkg',
  'mp4', 'mov', 'mkv', 'avi', 'webm', 'mp3', 'wav', 'flac', 'ogg', 'm4a',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'exe', 'dll', 'so', 'dylib', 'a', 'o', 'obj', 'class', 'jar', 'war',
  'pyc', 'pyo', 'wasm', 'sqlite', 'sqlite3', 'db', 'parquet', 'arrow',
]);

const COLON_LOC_RE = /^(.+?):(\d+)(?::(\d+))?:?$/;
const COLON_RANGE_RE = /^(.+?):(\d+)-\d+:?$/;
const HASH_LINE_RE = /^(.+?)#L(\d+)(?:-L?\d+)?$/;

function positiveInt(value) {
  const num = Number(value);
  return Number.isInteger(num) && num >= 1 ? num : null;
}

export function isNonTextFile(path) {
  if (typeof path !== 'string' || !path) return false;
  const name = path.split('/').pop()?.toLowerCase() ?? '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  return NON_TEXT_EXTENSIONS.has(name.slice(dot + 1));
}

export function normalizePosixPath(path) {
  if (typeof path !== 'string' || !path) return '';
  const isAbs = path.startsWith('/');
  const parts = [];
  for (const seg of path.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length && parts[parts.length - 1] !== '..') parts.pop();
      else if (!isAbs) parts.push('..');
    } else {
      parts.push(seg);
    }
  }
  return (isAbs ? '/' : '') + parts.join('/');
}

export function decodeLocalFileUri(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('file://')) return null;
  const rest = raw.slice('file://'.length);
  let pathPart = null;
  if (rest.startsWith('/')) pathPart = rest;
  else if (rest.startsWith('localhost/')) pathPart = rest.slice('localhost'.length);
  else return null;
  try {
    return decodeURIComponent(pathPart);
  } catch {
    return pathPart;
  }
}

export function stripLinkLocation(raw) {
  if (typeof raw !== 'string') return { rawPath: '', line: null, column: null };
  const trimmed = raw.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return { rawPath: '', line: null, column: null };
  const decoded = decodeLocalFileUri(trimmed);
  if (decoded !== null) return { rawPath: decoded, line: null, column: null };
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return { rawPath: '', line: null, column: null };

  for (const re of [COLON_LOC_RE, COLON_RANGE_RE, HASH_LINE_RE]) {
    const m = trimmed.match(re);
    if (m) {
      const line = positiveInt(m[2]);
      const column = m[3] ? positiveInt(m[3]) : null;
      return { rawPath: m[1], line, column };
    }
  }
  return { rawPath: trimmed, line: null, column: null };
}

export function resolveLinkClick(click) {
  if (!click || click.link?.kind !== 'file') return null;
  const { link, source = {} } = click;
  const machine = source.machine ?? null;

  const lineFromHost = positiveInt(link.line);
  const colFromHost = lineFromHost ? positiveInt(link.column) : null;

  if (machine === null) {
    if (typeof link.path !== 'string' || !link.path.startsWith('/')) return null;
    if (isNonTextFile(link.path)) return null;
    return {
      path: normalizePosixPath(link.path),
      needsRemoteResolve: false,
      line: lineFromHost,
      column: colFromHost,
      machine: null,
      cwd: source.cwd ?? null,
      space: source.space ?? null,
      tab: source.tab ?? null,
      pane: source.pane ?? null,
    };
  }

  const stripped = stripLinkLocation(link.raw ?? '');
  const candidate = stripped.rawPath;
  if (!candidate) return null;
  if (isNonTextFile(candidate)) return null;

  let path = candidate;
  let needsTilde = false;
  if (candidate === '~' || candidate.startsWith('~/')) {
    needsTilde = true;
  } else if (candidate.startsWith('/')) {
    path = normalizePosixPath(candidate);
  } else if (source.cwd && source.cwd.startsWith('/')) {
    path = normalizePosixPath(`${source.cwd.replace(/\/+$/, '')}/${candidate}`);
  } else {
    return null;
  }

  const line = lineFromHost ?? stripped.line;
  const column = line ? (colFromHost ?? stripped.column) : null;

  return {
    path,
    needsRemoteResolve: true,
    needsTilde,
    line,
    column,
    machine,
    cwd: source.cwd ?? null,
    space: source.space ?? null,
    tab: source.tab ?? null,
    pane: source.pane ?? null,
  };
}
