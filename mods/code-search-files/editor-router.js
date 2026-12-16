// Pure, Herdr-API-injected routing helpers for opening/closing/toggling the
// standalone code-search-files Mod Pane / Mod Tab across any layout.

export const EDITOR_MOD = 'code-search-files';
export const OPEN_REQUEST_KEY = 'code-search.open-file';
export const EDITOR_ROOTS_KEY = 'code-search-files.roots';

export function editorToken() {
  return Array.from({ length: 4 }, () => Math.floor(Math.random() * 0x100000000)
    .toString(16).padStart(8, '0')).join('');
}

export function normalizeAbsPath(path) {
  if (typeof path !== 'string' || !path) return '';
  const cleaned = path.length > 1 ? path.replace(/\/+$/, '') : path;
  return cleaned || '/';
}

export function parentDirOf(path) {
  const cleaned = normalizeAbsPath(path);
  if (!cleaned.startsWith('/')) return '';
  if (cleaned === '/') return '/';
  const idx = cleaned.lastIndexOf('/');
  return idx <= 0 ? '/' : cleaned.slice(0, idx);
}

export function baseNameOf(path) {
  const cleaned = normalizeAbsPath(path);
  if (!cleaned || cleaned === '/') return cleaned;
  const idx = cleaned.lastIndexOf('/');
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

export function findLayoutNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findLayoutNode(child, id);
    if (found) return found;
  }
  return null;
}

function resolveTarget(request, { spaces, panes, focused }) {
  const allSpaces = spaces() ?? [];
  const allPanes = panes() ?? [];
  const active = focused?.() ?? null;

  const spaceObj = (request.space ? allSpaces.find(s => s.id === request.space) : null)
    ?? (active?.space ? allSpaces.find(s => s.id === active.space) : null)
    ?? allSpaces.find(s => s.active)
    ?? allSpaces[0]
    ?? null;
  if (!spaceObj) return null;

  const tabs = spaceObj.tabs ?? [];
  const tabObj = (request.tab ? tabs.find(t => t.id === request.tab) : null)
    ?? (active?.tab && tabs.some(t => t.id === active.tab) ? tabs.find(t => t.id === active.tab) : null)
    ?? tabs.find(t => t.active)
    ?? tabs[0]
    ?? null;

  const tabId = tabObj?.id ?? null;
  const tabPanes = tabId ? allPanes.filter(p => p.tab === tabId) : [];

  const sourcePane = (request.pane ? tabPanes.find(p => p.pane === request.pane) : null)
    ?? (active?.pane ? tabPanes.find(p => p.pane === active.pane) : null)
    ?? tabPanes.find(p => p.focused)
    ?? tabPanes.find(p => p.mod !== EDITOR_MOD)
    ?? tabPanes[0]
    ?? null;

  const on = request.on !== undefined
    ? (request.on ?? null)
    : (active?.pane === null && active?.terminal?.includes('/')
      ? active.terminal.split('/')[0]
      : (spaceObj.machine ?? null));

  const cwd = request.cwd
    || (request.kind === 'dir' ? request.path : null)
    || sourcePane?.cwd
    || (tabPanes.find(p => p.cwd)?.cwd)
    || active?.cwd
    || spaceObj.folder
    || (request.path ? parentDirOf(request.path) : '')
    || '/';

  return {
    space: spaceObj.id,
    spaceActive: Boolean(spaceObj.active),
    tab: tabId,
    tabActive: Boolean(tabObj?.active),
    tabPanes,
    sourcePane: sourcePane?.pane ?? null,
    on,
    cwd: normalizeAbsPath(cwd),
  };
}

export function normalizeOpenRequest(request, resolved) {
  const kind = request.kind === 'dir' ? 'dir' : 'file';
  const path = request.path ? normalizeAbsPath(request.path) : (kind === 'dir' ? resolved.cwd : '');
  const line = kind === 'file' && Number.isInteger(Number(request.line)) && Number(request.line) >= 1
    ? Number(request.line)
    : null;
  const column = kind === 'file' && line !== null && Number.isInteger(Number(request.column ?? request.col)) && Number(request.column ?? request.col) >= 1
    ? Number(request.column ?? request.col)
    : (kind === 'file' && line !== null ? 1 : null);
  return {
    id: request.id || editorToken(),
    action: request.action || 'open',
    kind,
    path,
    cwd: normalizeAbsPath(request.cwd || (kind === 'dir' ? path : resolved.cwd || parentDirOf(path) || '/')),
    on: resolved.on ?? null,
    space: resolved.space,
    tab: resolved.tab,
    line,
    column,
    blame: kind === 'file' && Boolean(request.blame),
    focus: request.focus !== false,
    showTree: request.showTree === true || kind === 'dir',
    ...(request.restoreSession ? { restoreSession: true } : {}),
    ...(request.recentFile ? { recentFile: request.recentFile } : {}),
  };
}

export function openInEditor(request, api) {
  const resolved = resolveTarget(request, api);
  if (!resolved) return { ok: false, reason: 'no-space' };

  const normalized = normalizeOpenRequest(request, resolved);
  if (!resolved.spaceActive) {
    api.run('space.select', { id: resolved.space });
  }
  if (resolved.tab && !resolved.tabActive) {
    api.run('tab.select', { id: resolved.tab });
  }

  if (request.openAsTab === true) {
    const tabName = normalized.kind === 'dir'
      ? (baseNameOf(normalized.path) || 'Editor')
      : (baseNameOf(normalized.path) || 'Editor');
    api.run('tab.new', {
      name: tabName,
      space: resolved.space,
      mod: EDITOR_MOD,
      props: { initialRequest: normalized, showTree: normalized.showTree },
    });
    return { ok: true, mode: 'tab', space: resolved.space, request: normalized };
  }

  const existing = resolved.tabPanes.find(p => p.mod === EDITOR_MOD) ?? null;
  if (existing) {
    api.setShared(OPEN_REQUEST_KEY, { ...normalized, targetPane: existing.pane });
    if (normalized.focus !== false) {
      api.run('pane.focus', { pane: existing.pane });
    }
    return { ok: true, mode: 'reuse-pane', pane: existing.pane, tab: resolved.tab, space: resolved.space, request: normalized };
  }

  if (resolved.sourcePane) {
    api.run('pane.split', {
      direction: 'right',
      pane: resolved.sourcePane,
      mod: EDITOR_MOD,
      props: { initialRequest: normalized, showTree: normalized.showTree },
    });
    if (normalized.focus === false) {
      api.run('pane.focus', { pane: resolved.sourcePane });
    }
    return { ok: true, mode: 'split-pane', sourcePane: resolved.sourcePane, tab: resolved.tab, space: resolved.space, request: normalized };
  }

  api.run('tab.new', {
    name: baseNameOf(normalized.path) || 'Editor',
    space: resolved.space,
    mod: EDITOR_MOD,
    props: { initialRequest: normalized, showTree: normalized.showTree },
  });
  return { ok: true, mode: 'tab', space: resolved.space, request: normalized };
}

export function closeEditorInTab(request, api) {
  const resolved = resolveTarget(request ?? {}, api);
  const existing = resolved?.tabPanes.find(p => p.mod === EDITOR_MOD) ?? null;
  if (existing) {
    api.setShared(OPEN_REQUEST_KEY, {
      id: request?.id || editorToken(),
      action: 'close',
      space: resolved.space,
      tab: resolved.tab,
      targetPane: existing.pane,
    });
    return { ok: true, mode: 'close-pane', pane: existing.pane };
  }
  const tree = api.layout?.();
  const panel = findLayoutNode(tree, 'panel');
  if (panel && !panel.hidden) {
    api.run('layout.hide', { id: 'panel' });
    return { ok: true, mode: 'hide-legacy-panel' };
  }
  return { ok: false, mode: 'noop' };
}

export function isEditorOpenInTab({ spaces, panes }) {
  const allSpaces = spaces?.() ?? [];
  const space = allSpaces.find(s => s.active) ?? null;
  const activeTab = space?.tabs?.find(tab => tab.active) ?? null;
  if (!activeTab) return false;
  return (panes?.() ?? []).some(p => p.tab === activeTab.id && p.mod === EDITOR_MOD);
}

export function toggleFilesPanelInTab(api) {
  const resolved = resolveTarget({}, api);
  if (!resolved) return { ok: false, reason: 'no-space' };

  const tree = api.layout?.();
  const panel = findLayoutNode(tree, 'panel');
  const body = findLayoutNode(tree, 'panel-body');
  if (panel && !panel.hidden && body?.active === 'files') {
    api.run('layout.hide', { id: 'panel' });
  }

  const existing = resolved.tabPanes.find(p => p.mod === EDITOR_MOD) ?? null;
  if (existing) {
    api.setShared(OPEN_REQUEST_KEY, {
      id: editorToken(),
      action: 'close',
      space: resolved.space,
      tab: resolved.tab,
      targetPane: existing.pane,
    });
    return { ok: true, mode: 'close-pane', pane: existing.pane };
  }

  return openInEditor({
    action: 'open',
    kind: 'dir',
    path: resolved.cwd,
    cwd: resolved.cwd,
    on: resolved.on,
    space: resolved.space,
    tab: resolved.tab,
    pane: resolved.sourcePane,
    showTree: true,
    focus: true,
    restoreSession: true,
  }, api);
}

export const toggleExplorerInTab = toggleFilesPanelInTab;
