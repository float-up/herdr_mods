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
  rows.forEach((row, index) => {
    if (!groups.has(row.path)) groups.set(row.path, []);
    groups.get(row.path).push(index);
  });
  const items = [];
  for (const [path, indices] of groups) {
    items.push({ kind: 'file', path, count: indices.length });
    if (!collapsed.has(path)) for (const index of indices) items.push({ kind: 'match', index });
  }
  return { items, files: groups.size, heights: items.map(x => x.kind === 'file' ? 38 : 28) };
}

export function literalParts(text, query, caseSensitive, regex) {
  if (!query || regex) return [{ text, hit: false }];
  const source = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const parts = [];
  let cursor = 0, at;
  while (parts.length < 40 && (at = source.indexOf(needle, cursor)) >= 0) {
    if (at > cursor) parts.push({ text: text.slice(cursor, at), hit: false });
    parts.push({ text: text.slice(at, at + query.length), hit: true });
    cursor = at + query.length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), hit: false });
  return parts;
}
