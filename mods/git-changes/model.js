// Pure helpers for the two-column Git Changes viewer (working tree + branch PR/MR diff).
export const GIT_READ_FLAGS = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'diff.autoRefreshIndex=false'];
export const MAX_FILES = 1000;
export const MAX_DIFF_LINES = 4000;
export const MAX_LINE_CHARS = 4000;
const MAX_INTRALINE_BLOCK = 20;
const MAX_INTRALINE_CHARS = 500;

const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

export function location(spaces, panes, focused) {
  const space = spaces.find(s => s.id === focused?.space) ?? spaces.find(s => s.active);
  const pane = focused?.pane ? panes.find(p => p.pane === focused.pane) : null;
  const tabIds = new Set((space?.tabs ?? []).map(tab => tab.id));
  const fallbackPane = panes.find(p => tabIds.has(p.tab) && p.cwd);
  const on = focused?.pane === null
    ? (focused.terminal?.includes('/') ? focused.terminal.split('/')[0] : null)
    : (space?.machine ?? null);
  return {
    root: pane?.cwd || focused?.cwd || fallbackPane?.cwd || space?.folder || '',
    on,
    space: space?.id,
    pane: pane?.pane,
    tab: focused?.tab,
  };
}

export function findChangesTab(spaces, panes, spaceId) {
  const space = spaces.find(s => s.id === spaceId) ?? spaces.find(s => s.active);
  if (!space) return null;
  const tabIds = new Set((space.tabs ?? []).map(tab => tab.id));
  return panes.find(p => p.mod === 'git-changes' && tabIds.has(p.tab)) ?? null;
}

export function decideChangesTabAction(spaces, panes, focused, returnTabId = null) {
  const space = spaces.find(s => s.id === focused?.space) ?? spaces.find(s => s.active);
  if (!space) return { action: 'noop' };
  const tabs = space.tabs ?? [];
  const activeTab = tabs.find(tab => tab.active) ?? null;
  const existing = findChangesTab(spaces, panes, space.id);
  if (existing && activeTab && existing.tab === activeTab.id) {
    const otherTabs = tabs.filter(tab => tab.id !== existing.tab);
    if (!otherTabs.length) return { action: 'noop' };
    const selectTabId = otherTabs.some(tab => tab.id === returnTabId) ? returnTabId : null;
    return { action: 'close', space: space.id, tabId: existing.tab, selectTabId };
  }
  const target = location(spaces, panes, focused);
  const returnTab = activeTab && activeTab.id !== existing?.tab ? activeTab.id : null;
  if (existing) return { action: 'select', space: space.id, tabId: existing.tab, target, returnTab };
  return { action: 'new', space: space.id, target, returnTab };
}

export function token() {
  return Array.from({ length: 4 }, () => Math.floor(Math.random() * 0x100000000)
    .toString(16).padStart(8, '0')).join('');
}

export function parseForEachRef(stdout) {
  const map = {};
  for (const line of String(stdout ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [name, sha = ''] = trimmed.split('\t');
    if (name) map[name] = sha.trim();
  }
  return map;
}

export function pickBaseCandidates(branch, originHead, refMap = {}) {
  const head = String(originHead ?? '').trim();
  const ordered = [];
  const push = ref => {
    if (ref && refMap[ref] !== undefined && !ordered.includes(ref)) ordered.push(ref);
  };

  if (head) push(head);
  for (const ref of ['origin/main', 'origin/master', 'main', 'master']) push(ref);
  if (head.startsWith('origin/')) push(head.slice('origin/'.length));

  // If on a feature branch, deduplicate origin/<name> and <name> when they point to the exact same commit
  // (preferring the shorter local name when identical, keeping origin/<name> first when they differ).
  const isBaseBranch = branch === 'main' || branch === 'master' || (head.startsWith('origin/') && branch === head.slice('origin/'.length));
  const result = [];
  const seenSha = new Map();

  for (const ref of ordered) {
    if (ref === branch && ordered.some(other => other !== branch)) continue;
    const sha = refMap[ref];
    if (!isBaseBranch && ref.startsWith('origin/')) {
      const localName = ref.slice('origin/'.length);
      if (localName !== branch && sha && refMap[localName] === sha) {
        if (!result.includes(localName)) {
          result.push(localName);
          seenSha.set(sha, localName);
        }
        continue;
      }
    }
    if (sha && seenSha.has(sha)) continue;
    result.push(ref);
    if (sha) seenSha.set(sha, ref);
  }

  // Fallback: if currently on main/master with no remote, keep current branch so working tree diff still works.
  if (!result.length && branch && refMap[branch] !== undefined) result.push(branch);
  return result;
}

export function parseStatusZ(stdout) {
  const raw = String(stdout ?? '').split('\0').filter(Boolean);
  const limited = raw.length > MAX_FILES;
  const entries = [];
  for (const record of raw.slice(0, MAX_FILES)) {
    if (record.length < 4) continue;
    const xy = record.slice(0, 2);
    const path = record.slice(3);
    if (!path || xy === '!!') continue;
    if (xy === '??') {
      entries.push({ path, staged: null, unstaged: '?', untracked: true });
      continue;
    }
    const x = xy[0], y = xy[1];
    const conflict = x === 'U' || y === 'U' || xy === 'AA' || xy === 'DD';
    if (conflict) {
      entries.push({ path, staged: null, unstaged: 'U', untracked: false });
      continue;
    }
    const staged = x !== ' ' && x !== '?' ? x : null;
    const unstaged = y !== ' ' && y !== '?' ? y : null;
    if (staged || unstaged) entries.push({ path, staged, unstaged, untracked: false });
  }
  return { entries, limited };
}

export function parseNameStatusZ(stdout) {
  const tokens = String(stdout ?? '').split('\0');
  if (tokens.length && tokens[tokens.length - 1] === '') tokens.pop();
  const entries = [];
  let limited = false;
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    if (entries.length >= MAX_FILES) {
      limited = true;
      break;
    }
    const rawStatus = tokens[i];
    const path = tokens[i + 1];
    if (!rawStatus || !path) continue;
    entries.push({ status: rawStatus[0], path });
  }
  return { entries, limited };
}

export function parseNumstatZ(stdout) {
  const stats = {};
  for (const record of String(stdout ?? '').split('\0')) {
    if (!record) continue;
    const [a, d, ...rest] = record.split('\t');
    if (!rest.length) continue;
    const path = rest.join('\t');
    const prev = stats[path] ?? { add: 0, del: 0, binary: false };
    stats[path] = {
      add: prev.add + (Number(a) || 0),
      del: prev.del + (Number(d) || 0),
      binary: prev.binary || a === '-' || d === '-',
    };
  }
  return stats;
}

export function buildChangeEntries(parsedStatus, stagedStats = {}, unstagedStats = {}) {
  const staged = [];
  const unstaged = [];
  const untracked = [];
  for (const entry of parsedStatus.entries) {
    if (entry.untracked) {
      untracked.push({
        id: `untracked:${entry.path}`,
        section: 'untracked',
        path: entry.path,
        status: '?',
        untracked: true,
        add: 0,
        del: 0,
        binary: false,
      });
      continue;
    }
    if (entry.staged) {
      const stat = stagedStats[entry.path] ?? { add: 0, del: 0, binary: false };
      staged.push({
        id: `staged:${entry.path}`,
        section: 'staged',
        path: entry.path,
        status: entry.staged,
        untracked: false,
        ...stat,
      });
    }
    if (entry.unstaged) {
      const stat = unstagedStats[entry.path] ?? { add: 0, del: 0, binary: false };
      unstaged.push({
        id: `unstaged:${entry.path}`,
        section: 'unstaged',
        path: entry.path,
        status: entry.unstaged,
        untracked: false,
        ...stat,
      });
    }
  }
  const sortByPath = (a, b) => a.path.localeCompare(b.path);
  staged.sort(sortByPath);
  unstaged.sort(sortByPath);
  untracked.sort(sortByPath);
  const totalAdd = [...staged, ...unstaged, ...untracked].reduce((sum, f) => sum + f.add, 0);
  const totalDel = [...staged, ...unstaged, ...untracked].reduce((sum, f) => sum + f.del, 0);
  return { staged, unstaged, untracked, totalAdd, totalDel, limited: Boolean(parsedStatus.limited) };
}

export function buildBranchEntries(parsedNameStatus, branchStats = {}, parsedStatus = { entries: [] }) {
  const localByPath = new Map();
  for (const entry of parsedStatus.entries ?? []) {
    localByPath.set(entry.path, {
      staged: Boolean(entry.staged),
      unstaged: Boolean(entry.unstaged && !entry.untracked),
      untracked: Boolean(entry.untracked),
    });
  }
  const seen = new Set();
  const files = [];
  for (const entry of parsedNameStatus.entries ?? []) {
    seen.add(entry.path);
    const stat = branchStats[entry.path] ?? { add: 0, del: 0, binary: false };
    const local = localByPath.get(entry.path);
    const hasStaged = Boolean(local?.staged);
    const hasUnstaged = Boolean(local?.unstaged);
    const hasLocal = hasStaged || hasUnstaged;
    const localTag = hasStaged && hasUnstaged ? '暂存+未暂存'
      : hasStaged ? '含已暂存'
      : hasUnstaged ? '含未暂存'
      : '已提交';
    files.push({
      id: `branch:${entry.path}`,
      section: 'branch',
      path: entry.path,
      status: entry.status,
      untracked: false,
      hasLocal,
      hasStaged,
      hasUnstaged,
      localTag,
      ...stat,
    });
  }
  let limited = Boolean(parsedNameStatus.limited || parsedStatus.limited);
  for (const entry of parsedStatus.entries ?? []) {
    if (!entry.untracked || seen.has(entry.path)) continue;
    if (files.length >= MAX_FILES) {
      limited = true;
      break;
    }
    seen.add(entry.path);
    files.push({
      id: `branch:${entry.path}`,
      section: 'branch',
      path: entry.path,
      status: '?',
      untracked: true,
      hasLocal: true,
      hasStaged: false,
      hasUnstaged: true,
      localTag: 'Untracked',
      add: 0,
      del: 0,
      binary: false,
    });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  const totalAdd = files.reduce((sum, f) => sum + f.add, 0);
  const totalDel = files.reduce((sum, f) => sum + f.del, 0);
  const untrackedCount = files.filter(f => f.untracked).length;
  const localTrackedCount = files.filter(f => !f.untracked && f.hasLocal).length;
  const committedOnlyCount = files.filter(f => !f.untracked && !f.hasLocal).length;
  const withLocalCount = localTrackedCount + untrackedCount;
  return { files, totalAdd, totalDel, untrackedCount, localTrackedCount, withLocalCount, committedOnlyCount, limited };
}

export function filterAndGroup(entries, filter = 'all', hideUntracked = false) {
  const items = [];
  const files = [];
  const addSection = (id, title, list) => {
    if (!list?.length) return;
    items.push({ kind: 'section', id, title, count: list.length });
    for (const file of list) {
      const index = files.length;
      files.push(file);
      items.push({ kind: 'file', file, index });
    }
  };
  if (filter === 'all' || filter === 'staged') addSection('staged', '已暂存 · git add', entries.staged);
  if (filter === 'all' || filter === 'unstaged') addSection('unstaged', '未暂存 · 已跟踪', entries.unstaged);
  if (filter === 'all' && !hideUntracked) addSection('untracked', '未跟踪 · Untracked', entries.untracked);
  return { items, files, heights: items.map(item => (item.kind === 'section' ? 32 : 46)) };
}

export function filterAndGroupBranch(branchEntries, subFilter = 'all', baseRef = '', hideUntracked = false) {
  const source = branchEntries?.files ?? [];
  const tracked = source.filter(f => !f.untracked);
  const untracked = source.filter(f => f.untracked);
  const items = [];
  const files = [];
  const addSection = (id, title, list) => {
    if (!list.length) return;
    items.push({ kind: 'section', id, title, count: list.length });
    for (const file of list) {
      const index = files.length;
      files.push(file);
      items.push({ kind: 'file', file, index });
    }
  };
  const trackedTitle = baseRef ? `分支改动 · 相对 ${baseRef}` : '分支已跟踪改动';
  if (subFilter === 'all') {
    addSection('branch', trackedTitle, tracked);
    if (!hideUntracked) addSection('untracked', '未跟踪 · Untracked', untracked);
  } else if (subFilter === 'committed') {
    addSection('branch', `${trackedTitle} · 仅已提交`, tracked.filter(f => !f.hasLocal));
  } else if (subFilter === 'local') {
    addSection('branch', `${trackedTitle} · 本地改动`, tracked.filter(f => f.hasLocal));
  }
  return { items, files, heights: items.map(item => (item.kind === 'section' ? 32 : 46)) };
}

export function untab(text) {
  const s = String(text ?? '');
  if (!s.includes('\t')) return s;
  return s.replace(/[^\t]*\t/g, m => m.slice(0, -1).padEnd((m.length - 1) - (m.length - 1) % 4 + 4));
}

export function displayColumns(text) {
  const len = text.length;
  let hasNonAscii = false;
  for (let i = 0; i < len; i++) {
    if (text.charCodeAt(i) >= 0x1100) { hasNonAscii = true; break; }
  }
  if (!hasNonAscii) return len;
  let columns = len;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

export function computeIntralineSpans(oldText, newText) {
  if (!oldText || !newText || oldText === newText) return null;
  if (oldText.length > MAX_INTRALINE_CHARS || newText.length > MAX_INTRALINE_CHARS) return null;
  const minLen = Math.min(oldText.length, newText.length);
  let prefix = 0;
  while (prefix < minLen && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldText.charCodeAt(oldText.length - 1 - suffix) === newText.charCodeAt(newText.length - 1 - suffix)
  ) {
    suffix++;
  }
  if (prefix === 0 && suffix === 0) return null;
  const oldMidEnd = oldText.length - suffix;
  const newMidEnd = newText.length - suffix;
  const toSpans = (text, midEnd) => {
    const spans = [];
    if (prefix > 0) spans.push({ text: text.slice(0, prefix), changed: false });
    if (midEnd > prefix) spans.push({ text: text.slice(prefix, midEnd), changed: true });
    if (suffix > 0) spans.push({ text: text.slice(midEnd), changed: false });
    return spans;
  };
  return {
    oldSpans: toSpans(oldText, oldMidEnd),
    newSpans: toSpans(newText, newMidEnd),
  };
}

function annotateIntraline(rows) {
  let i = 0;
  while (i < rows.length) {
    if (rows[i].kind !== '-') {
      i++;
      continue;
    }
    const minusStart = i;
    while (i < rows.length && rows[i].kind === '-') i++;
    const minusEnd = i;
    const plusStart = i;
    while (i < rows.length && rows[i].kind === '+') i++;
    const plusEnd = i;
    const minusCount = minusEnd - minusStart;
    const plusCount = plusEnd - plusStart;
    const pairCount = Math.min(minusCount, plusCount);
    if (pairCount > 0 && Math.max(minusCount, plusCount) <= MAX_INTRALINE_BLOCK) {
      const equalCounts = minusCount === plusCount;
      for (let k = 0; k < pairCount; k++) {
        const oldText = rows[minusStart + k].text;
        const newText = rows[plusStart + k].text;
        const pair = computeIntralineSpans(oldText, newText);
        if (!pair) continue;
        if (!equalCounts) {
          const shared = pair.oldSpans.filter(s => !s.changed).reduce((n, s) => n + s.text.length, 0);
          const minLen = Math.min(oldText.length, newText.length);
          if (shared < 4 || minLen === 0 || shared / minLen < 0.4) continue;
        }
        rows[minusStart + k].spans = pair.oldSpans;
        rows[plusStart + k].spans = pair.newSpans;
      }
    }
  }
  return rows;
}

function finalizeDiffRows(rows, truncated = false) {
  const finalRows = truncated
    ? [...rows, { kind: 'meta', text: `… diff 已截断，仅显示前 ${MAX_DIFF_LINES} 行` }]
    : rows;
  let longest = 0;
  let maxNum = 0;
  for (let i = 0; i < finalRows.length; i++) {
    const r = finalRows[i];
    const cols = displayColumns(r.text ?? '');
    if (cols > longest) longest = cols;
    if (r.oldLine > maxNum) maxNum = r.oldLine;
    if (r.newLine > maxNum) maxNum = r.newLine;
  }
  const gutterChars = Math.max(3, String(maxNum).length);
  return { rows: finalRows, longest, gutterChars, truncated };
}

function clipLine(line) {
  return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}… (行已截断)` : line;
}

export function parseDiffRows(stdout, binary = false) {
  const raw = typeof stdout === 'string' ? stdout : String(stdout ?? '');
  let len = raw.length;
  if (len > 0 && raw.charCodeAt(len - 1) === 10) len--;
  if (len > 0 && raw.charCodeAt(len - 1) === 13) len--;
  if (len === 0) {
    return finalizeDiffRows([{ kind: 'meta', text: binary ? '二进制文件已改动，无文本 diff' : '无文本改动' }]);
  }
  // Scan line-by-line via indexOf instead of raw.split('\n') so multi-MiB diffs
  // never allocate hundreds of thousands of discarded strings on the UI thread.
  let pos = 0;
  let firstHunkPos = -1;
  const headerMeta = [];
  while (pos <= len) {
    const nl = raw.indexOf('\n', pos);
    const end = nl < 0 || nl > len ? len : nl;
    const line = raw.slice(pos, end);
    if (line.startsWith('@@')) {
      firstHunkPos = pos;
      break;
    }
    if (/^(?:Binary files |new file mode |deleted file mode |old mode |new mode |rename )/.test(line)) {
      headerMeta.push({ kind: 'meta', text: clipLine(line) });
    }
    if (nl < 0 || nl >= len) break;
    pos = nl + 1;
  }
  if (firstHunkPos < 0) {
    const message = headerMeta.length
      ? headerMeta
      : [{ kind: 'meta', text: binary ? '二进制文件已改动，无文本 diff' : '无文本改动' }];
    return finalizeDiffRows(message);
  }

  const rows = [];
  let oldLine = 0, newLine = 0;
  let truncated = false;
  pos = firstHunkPos;
  while (pos <= len) {
    if (rows.length >= MAX_DIFF_LINES) {
      truncated = true;
      break;
    }
    const nl = raw.indexOf('\n', pos);
    const end = nl < 0 || nl > len ? len : nl;
    const line = clipLine(raw.slice(pos, end));
    const firstCh = line.charCodeAt(0);
    if (firstCh === 64 && line.charCodeAt(1) === 64) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
        rows.push({ kind: '@', text: line });
      } else {
        rows.push({ kind: 'meta', text: line });
      }
    } else if (firstCh === 45) {
      rows.push({ kind: '-', oldLine: oldLine++, newLine: null, text: untab(line.slice(1)) || ' ' });
    } else if (firstCh === 43) {
      rows.push({ kind: '+', oldLine: null, newLine: newLine++, text: untab(line.slice(1)) || ' ' });
    } else if (firstCh === 32) {
      rows.push({ kind: ' ', oldLine: oldLine++, newLine: newLine++, text: untab(line.slice(1)) || ' ' });
    } else {
      rows.push({ kind: 'meta', text: line });
    }
    if (nl < 0 || nl >= len) break;
    pos = nl + 1;
  }
  annotateIntraline(rows);
  return finalizeDiffRows(rows, truncated);
}

export function parseHunkNewStart(text) {
  const m = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(String(text ?? ''));
  return m ? Math.max(1, Number(m[1])) : null;
}

export function resolveDiffRowLine(rows, index) {
  if (!Array.isArray(rows) || index < 0 || index >= rows.length) return null;
  const row = rows[index];
  if (!row || row.kind === 'meta') return null;
  if (Number.isInteger(row.newLine) && row.newLine >= 1) return row.newLine;
  if (row.kind === '@') return parseHunkNewStart(row.text);
  // Deleted '-' row: map to the nearest new-file line inside the same hunk.
  for (let i = index + 1; i < rows.length && rows[i].kind !== '@'; i++) {
    if (Number.isInteger(rows[i].newLine) && rows[i].newLine >= 1) return rows[i].newLine;
  }
  for (let i = index - 1; i >= 0; i--) {
    if (Number.isInteger(rows[i].newLine) && rows[i].newLine >= 1) return rows[i].newLine;
    if (rows[i].kind === '@') return parseHunkNewStart(rows[i].text) ?? 1;
  }
  return 1;
}

export function firstChangedLine(rows) {
  if (!Array.isArray(rows)) return 1;
  for (const row of rows) {
    if (row?.kind === '+' && Number.isInteger(row.newLine) && row.newLine >= 1) return row.newLine;
  }
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]?.kind === '-') return resolveDiffRowLine(rows, i) ?? 1;
  }
  for (const row of rows) {
    if (row?.kind === '@') return parseHunkNewStart(row.text) ?? 1;
  }
  return 1;
}

export function buildUntrackedDiffRows(text) {
  if (text === null || text === undefined) {
    return { add: 0, ...finalizeDiffRows([{ kind: 'meta', text: '无法预览该文件（超过 1 MiB、二进制或不可读）' }]) };
  }
  if (text.includes('\0')) {
    return { add: 0, ...finalizeDiffRows([{ kind: 'meta', text: '二进制文件 · 无文本 diff' }]) };
  }
  if (!text.length) {
    return { add: 0, ...finalizeDiffRows([{ kind: 'meta', text: '空文件（未跟踪）' }]) };
  }
  let len = text.length;
  if (text.charCodeAt(len - 1) === 10) len--;
  const rows = [{ kind: '@', text: '' }];
  let total = 0;
  let pos = 0;
  while (pos <= len) {
    const nl = text.indexOf('\n', pos);
    const end = nl < 0 || nl > len ? len : nl;
    total++;
    if (total <= MAX_DIFF_LINES) {
      rows.push({ kind: '+', oldLine: null, newLine: total, text: untab(clipLine(text.slice(pos, end))) || ' ' });
    }
    if (nl < 0 || nl >= len) break;
    pos = nl + 1;
  }
  rows[0].text = `@@ -0,0 +1,${total} @@  (未跟踪新文件)`;
  const truncated = total > MAX_DIFF_LINES;
  return { add: total, ...finalizeDiffRows(rows, truncated) };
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
