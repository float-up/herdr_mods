// Pure helpers shared by the native UI and tests.
export function filters(value) {
  // Semicolons preserve brace globs such as *.{cc,h}; newlines also separate filters.
  return value.split(/[;\n]/).map(s => s.trim()).filter(Boolean);
}

export function token() {
  return Array.from({ length: 4 }, () => Math.floor(Math.random() * 0x100000000)
    .toString(16).padStart(8, "0")).join("");
}

export function location(spaces, panes, focused, editorRoots = null) {
  const space = spaces.find(s => s.id === focused?.space) ?? spaces.find(s => s.active);
  const pane = focused?.pane ? panes.find(p => p.pane === focused.pane) : null;
  const tabId = focused?.tab ?? pane?.tab ?? space?.tabs?.find(t => t.active)?.id;
  const editorCtx = pane?.pane && editorRoots && typeof editorRoots === 'object' ? editorRoots[pane.pane] : null;
  const tabCwdPanes = tabId ? panes.filter(p => p.tab === tabId && p.cwd) : [];
  const tabPane = (editorCtx?.root ? tabCwdPanes.find(p => p.cwd === editorCtx.root) : null) ?? tabCwdPanes[0] ?? null;
  const tabIds = new Set((space?.tabs ?? []).map(t => t.id));
  const spacePane = tabIds.size ? panes.find(p => tabIds.has(p.tab) && p.cwd) : null;
  const directCwd = pane?.cwd || focused?.cwd || tabPane?.cwd || "";
  const root = directCwd || editorCtx?.root || spacePane?.cwd || space?.folder || "";
  const on = focused?.pane === null && typeof focused?.terminal === 'string'
    ? (focused.terminal.includes('/') ? focused.terminal.split('/')[0] : null)
    : (!directCwd && editorCtx?.root && editorCtx.on !== undefined
      ? (editorCtx.on ?? null)
      : (space?.machine ?? null));
  return { root, on, space: space?.id, pane: pane?.pane, tab: focused?.tab };
}

export function label(result) {
  if (result.error) return result.error;
  const suffix = { limit: " · 达到结果上限，请缩小范围", timeout: " · 已到 25 秒时限", cancelled: " · 已停止" };
  return `${result.count ?? 0} 个匹配行 · ${result.elapsed ?? 0}s${suffix[result.reason] ?? ""}`;
}

export function groupResults(rows, collapsed = new Set()) {
  const groups = new Map();
  const len = rows.length;
  for (let index = 0; index < len; index++) {
    const path = rows[index].path;
    let list = groups.get(path);
    if (!list) { list = []; groups.set(path, list); }
    list.push(index);
  }
  const items = [];
  const heights = [];
  const rowToItem = new Int32Array(len);
  rowToItem.fill(-1);
  for (const [path, indices] of groups) {
    const cleanPath = path.startsWith('./') ? path.slice(2) : path;
    const slash = cleanPath.lastIndexOf('/');
    const name = slash >= 0 ? cleanPath.slice(slash + 1) : cleanPath;
    const dir = slash >= 0 ? cleanPath.slice(0, slash) : '';
    const dot = name.lastIndexOf('.');
    const ext = (dot >= 0 ? name.slice(dot + 1) : name).toUpperCase().slice(0, 3);
    items.push({ kind: 'file', path, count: indices.length, name, dir, ext });
    heights.push(38);
    if (!collapsed.has(path)) {
      for (let i = 0; i < indices.length; i++) {
        const idx = indices[i];
        rowToItem[idx] = items.length;
        items.push({ kind: 'match', index: idx });
        heights.push(28);
      }
    }
  }
  return { items, files: groups.size, heights, rowToItem };
}

const MAX_LITERAL_PARTS = 24;

export function literalParts(text, query, caseSensitive, regex) {
  if (!query || regex) return [{ text, hit: false }];
  const qLen = query.length;
  const source = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  let at = source.indexOf(needle, 0);
  if (at < 0) return [{ text, hit: false }];
  const parts = [];
  let cursor = 0;
  while (at >= 0 && parts.length < MAX_LITERAL_PARTS) {
    if (at > cursor) parts.push({ text: text.slice(cursor, at), hit: false });
    parts.push({ text: text.slice(at, at + qLen), hit: true });
    cursor = at + qLen;
    at = source.indexOf(needle, cursor);
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), hit: false });
  return parts;
}
