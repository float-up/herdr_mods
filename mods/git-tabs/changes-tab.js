import { spaces, panes, focused, run, setShared, layout } from 'herdr';

const RETURN_TABS = globalThis[Symbol.for('herdr.gitChanges.returnTab.v1')] ??= new Map();

function token() {
  return Array.from({ length: 4 }, () => Math.floor(Math.random() * 0x100000000)
    .toString(16).padStart(8, '0')).join('');
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

export function isChangesTabActive(activeTabId, allPanes) {
  if (activeTabId !== undefined && Array.isArray(allPanes)) {
    return Boolean(activeTabId) && allPanes.some(p => p.tab === activeTabId && p.mod === 'git-changes');
  }
  const space = spaces().find(s => s.active);
  const activeTab = space?.tabs?.find(tab => tab.active);
  if (!activeTab) return false;
  return panes().some(p => p.tab === activeTab.id && p.mod === 'git-changes');
}

export function openChangesTab() {
  const allSpaces = spaces();
  const allPanes = panes();
  const active = focused();
  const space = allSpaces.find(s => s.id === active?.space) ?? allSpaces.find(s => s.active);
  if (!space) return;
  const tabs = space.tabs ?? [];
  const activeTab = tabs.find(tab => tab.active) ?? null;
  const tabIds = new Set(tabs.map(tab => tab.id));
  const existing = allPanes.find(p => p.mod === 'git-changes' && tabIds.has(p.tab));

  // Toggle OFF when Changes tab is already active (keeping the space alive if it is the only tab).
  if (existing && activeTab && existing.tab === activeTab.id) {
    const otherTabs = tabs.filter(tab => tab.id !== existing.tab);
    if (!otherTabs.length) return;
    const savedReturn = RETURN_TABS.get(space.id) ?? null;
    RETURN_TABS.delete(space.id);
    if (savedReturn && otherTabs.some(tab => tab.id === savedReturn)) {
      run('tab.select', { id: savedReturn });
    }
    run('tab.close', { id: existing.tab });
    return;
  }

  const tree = layout();
  const panel = findNode(tree, 'panel');
  const body = findNode(tree, 'panel-body');
  if (panel && !panel.hidden && body?.active === 'changes') {
    run('layout.hide', { id: 'panel' });
  }
  const pane = active?.pane ? allPanes.find(p => p.pane === active.pane) : null;
  const fallbackPane = allPanes.find(p => tabIds.has(p.tab) && p.cwd);
  const on = active?.pane === null
    ? (active.terminal?.includes('/') ? active.terminal.split('/')[0] : null)
    : (space.machine ?? null);
  const target = {
    root: pane?.cwd || active?.cwd || fallbackPane?.cwd || space.folder || '',
    on,
    space: space.id,
    pane: pane?.pane ?? null,
    tab: active?.tab ?? null,
  };
  if (activeTab && activeTab.id !== existing?.tab) {
    RETURN_TABS.set(space.id, activeTab.id);
  }
  if (existing) {
    setShared('git-changes.open-target', { id: token(), ...target });
    run('tab.select', { id: existing.tab });
  } else {
    run('tab.new', { name: 'Changes', space: space.id, mod: 'git-changes', props: { target } });
  }
}
