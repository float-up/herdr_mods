// Standalone directory listing & shared Git status cache (reusing Herdr's
// official `herdr.repoStatus.v2` cache key so Files / Changes / Editor share
// a single Git status scan per repository).

export const PER_FOLDER_LIMIT = 500;
export const TOTAL_ENTRIES_LIMIT = 5000;

export function under(root, path) {
  if (!root) return path || '';
  if (!path) return root;
  return `${root.endsWith('/') ? root : root + '/'}${path}`;
}

export function relativeToRoot(root, absolutePath) {
  if (!absolutePath) return '';
  if (!root) return absolutePath;
  const normRoot = root === '/' ? '/' : root.replace(/\/+$/, '');
  if (normRoot === '/') return absolutePath.replace(/^\/+/, '');
  if (absolutePath === normRoot) return '';
  if (absolutePath.startsWith(`${normRoot}/`)) return absolutePath.slice(normRoot.length + 1);
  return absolutePath;
}

/**
 * Returns relative ancestor folder paths (shallowest -> deepest) from `root` to
 * `absolutePath`, `[]` if `absolutePath` is a direct child of `root`, or `null`
 * if `absolutePath` is not strictly inside `root`.
 */
export function ancestorFolders(root, absolutePath) {
  if (typeof root !== 'string' || typeof absolutePath !== 'string' || !root || !absolutePath) return null;
  const normRoot = root === '/' ? '/' : root.replace(/\/+$/, '');
  const normAbs = absolutePath === '/' ? '/' : absolutePath.replace(/\/+$/, '');
  let rel;
  if (normRoot === '/') {
    if (!normAbs.startsWith('/') || normAbs === '/') return null;
    rel = normAbs.slice(1);
  } else {
    if (!normAbs.startsWith(`${normRoot}/`)) return null;
    rel = normAbs.slice(normRoot.length + 1);
  }
  const parts = rel.split('/').filter(Boolean);
  if (parts.length <= 1) return [];
  const folders = [];
  for (let i = 0; i < parts.length - 1; i++) {
    folders.push(i === 0 ? parts[0] : `${folders[i - 1]}/${parts[i]}`);
  }
  return folders;
}

/**
 * Computes the 0-based rendered row index of `targetAbsolutePath` in the same
 * pre-order traversal used by `treeRows()`, or `-1` if not currently visible.
 */
export function findTreeRowIndex(entriesMap, expandedSet, root, targetAbsolutePath) {
  if (!entriesMap || !root || !targetAbsolutePath) return -1;
  const normTarget = targetAbsolutePath === '/' ? '/' : targetAbsolutePath.replace(/\/+$/, '');
  let count = 0;
  let found = -1;
  const walk = (prefix, depth) => {
    if (found >= 0 || count >= TOTAL_ENTRIES_LIMIT || depth > 40) return;
    for (const entry of entriesMap.get(prefix) ?? []) {
      if (found >= 0 || count >= TOTAL_ENTRIES_LIMIT) break;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = under(root, rel);
      const normAbs = abs === '/' ? '/' : abs.replace(/\/+$/, '');
      if (normAbs === normTarget) {
        found = count;
        return;
      }
      count++;
      if (entry.dir && expandedSet?.has(rel)) {
        walk(rel, depth + 1);
      }
    }
  };
  walk('', 0);
  return found;
}

const scans = globalThis[Symbol.for('herdr.repoStatus.v2')] ??= new Map();
const MAX_REPO_SCANS = 16;

export async function sharedRepoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current, { exec, window }) {
  const repo = JSON.stringify([on, root]);
  const now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) {
      scan.status = null;
      scans.delete(key);
    }
  }
  while (scans.size > MAX_REPO_SCANS) {
    const oldest = scans.keys().next().value;
    const evicted = scans.get(oldest);
    if (evicted) evicted.status = null;
    scans.delete(oldest);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25);
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec('git', [
            '--no-optional-locks', '-c', 'core.fsmonitor=false',
            'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all',
          ], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now();
          const duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue;
    return scan;
  }
  return null;
}

export async function listDirectory(path, on, { exec, window, settings }) {
  const windowsDirectory = async () => {
    const r = await exec('powershell', [
      '-NoProfile', '-Command',
      "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, '$&$&') + "'",
    ], { on });
    if (r.code !== 0) throw new Error(r.stderr || 'Cannot list this folder');
    const result = JSON.parse(r.stdout || '[]');
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === 'windows' && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try {
    r = await exec('sh', ['-c', script, 'files', path], { on });
  } catch (e) {
    if (on && String(e).includes('cannot start sh: program not found')) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || 'Cannot list this folder');
  const fields = r.stdout.split('\0');
  const out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    out.push({ name: fields[i + 1], dir: fields[i] === 'd' });
  }
  return out;
}
