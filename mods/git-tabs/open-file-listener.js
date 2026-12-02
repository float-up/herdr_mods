// Listens for `herdr.open-file` and `herdr.download-file` terminal labels
// written by the `hopen` / `hget` CLIs (local or SSH remote via herdr-core).
import { spaces, panes, terminals, layout, run, setShared, openOverlay, hc, notify, window, checking } from 'herdr';
import {
  OPEN_FILE_LABEL,
  DOWNLOAD_FILE_LABEL,
  parseOpenFileLabel,
  parseDownloadFileLabel,
  collectPendingOpenRequests,
  collectPendingDownloadRequests,
  resolveTerminalTarget,
  computeContextCwd,
} from './open-file-model.js';

const SEEN_STORAGE_KEY = 'herdr.openFile.seenIds.v1';
const SEEN_LIMIT = 48;
const SEEN_STATE = globalThis[Symbol.for('herdr.terminalOpenFile.seen.v1')] ??= {
  loaded: false,
  ids: new Set(),
};

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function loadSeenIds() {
  if (SEEN_STATE.loaded) return SEEN_STATE.ids;
  SEEN_STATE.loaded = true;
  try {
    const saved = JSON.parse(localStorage.getItem(SEEN_STORAGE_KEY) ?? '[]');
    if (Array.isArray(saved)) {
      for (const id of saved.slice(-SEEN_LIMIT)) {
        if (typeof id === 'string' && id) SEEN_STATE.ids.add(id);
      }
    }
  } catch { /* Ignore corrupt localStorage entries. */ }
  return SEEN_STATE.ids;
}

function markSeen(id) {
  const ids = loadSeenIds();
  ids.add(id);
  while (ids.size > SEEN_LIMIT) {
    const oldest = ids.values().next().value;
    if (oldest === undefined) break;
    ids.delete(oldest);
  }
  try {
    localStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify([...ids]));
  } catch { /* Non-fatal if storage is unavailable. */ }
}

async function clearLabelIfSame(address, expectedId, labelName = OPEN_FILE_LABEL) {
  try {
    // Only clear if the terminal label still holds the exact request we just consumed,
    // preventing a slow SSH clear from wiping a newer consecutive `hopen`/`hget`.
    const live = terminals().find(t => t.address === address);
    const raw = live?.labels?.[labelName];
    if (!raw) return;
    const parsed = labelName === DOWNLOAD_FILE_LABEL
      ? parseDownloadFileLabel(raw)
      : parseOpenFileLabel(raw);
    if (parsed && parsed.id !== expectedId) return;
    await hc(['label', address, `${labelName}=`]);
  } catch { /* Best-effort cleanup; SEEN_IDS prevents replay even if clear fails. */ }
}

async function applyDownloadRequest(term, request) {
  const allSpaces = spaces();
  const target = resolveTerminalTarget(term, terminals(), panes(), allSpaces);
  const machine = target?.on ?? (term.address?.includes('/') ? term.address.split('/')[0] : null);
  const spaceObj = target?.space ? allSpaces.find(s => s.id === target.space) : null;
  const spaceName = spaceObj?.name ?? machine ?? '本机';

  try {
    openOverlay({
      mod: 'remote-download',
      kind: 'dialog',
      modal: true,
      width: 540,
      height: 390,
      props: {
        request,
        machine,
        spaceName,
      },
    });
  } catch (err) {
    notify({
      title: '无法打开下载确认窗口',
      body: `请先运行 python3 scripts/install.py 安装 remote-download 模块：${err?.message ?? err}`,
      level: 'warning',
    });
  }
  await clearLabelIfSame(term.address, request.id, DOWNLOAD_FILE_LABEL);
}

async function applyRequest(term, request, cx) {
  const tree = layout();
  const panel = findNode(tree, 'panel');
  const body = findNode(tree, 'panel-body');
  const files = findNode(tree, 'files');

  if (request.action === 'close') {
    if (panel && !panel.hidden) run('layout.hide', { id: 'panel' });
    await clearLabelIfSame(term.address, request.id, OPEN_FILE_LABEL);
    return;
  }

  if (!panel || !body || files?.content?.mod !== 'code-search-files') {
    notify({
      title: '无法在 Files 打开文件',
      body: '当前布局未启用搜索增强 Files 面板，请切换到 *-code-search 布局或重新运行 scripts/install.py。',
      level: 'warning',
    });
    await clearLabelIfSame(term.address, request.id, OPEN_FILE_LABEL);
    return;
  }

  const allSpaces = spaces();
  const target = resolveTerminalTarget(term, terminals(), panes(), allSpaces);
  if (!target) {
    notify({
      title: '无法定位来源工作区',
      body: `未找到终端 ${term.address} 对应的 Herdr Space。`,
      level: 'warning',
    });
    await clearLabelIfSame(term.address, request.id, OPEN_FILE_LABEL);
    return;
  }

  const activeSpace = allSpaces.find(s => s.active);
  const switchingSpace = Boolean(activeSpace && activeSpace.id !== target.space);
  if (switchingSpace) {
    run('space.select', { id: target.space });
    // Let Tabs.syncPanel settle the target space's stored panel visibility first.
    await cx.sleep(60);
  }
  if (target.tab) {
    const currentSpace = spaces().find(s => s.id === target.space);
    const activeTab = currentSpace?.tabs?.find(t => t.active);
    if (!activeTab || activeTab.id !== target.tab) {
      run('tab.select', { id: target.tab });
    }
  }

  const contextCwd = computeContextCwd(request, target);
  setShared('code-search.files-context', {
    cwd: contextCwd,
    on: target.on,
    space: target.space,
    tab: target.tab,
  });
  setShared('code-search.open-file', {
    id: request.id,
    space: target.space,
    on: target.on,
    path: request.path,
    kind: request.kind,
    line: request.line,
    column: request.col,
    blame: request.blame,
    focus: request.focus,
  });

  run('layout.select', { stack: 'panel-body', child: 'files' });
  run('layout.show', { id: 'panel' });

  if (request.kind === 'file' && !request.blame) {
    const freshPanel = findNode(layout(), 'panel');
    const currentPx = freshPanel?.size?.px ?? 0;
    if (freshPanel?.hidden || currentPx < 720) {
      run('layout.resize', { id: 'panel', px: 780 });
    }
  }

  // Trigger a redraw right after Tabs.syncPanel's 1000ms pending window so the
  // target space persists "files" in localStorage.
  if (switchingSpace) {
    cx.timer.after(1050, cx => cx.notify());
  }

  await clearLabelIfSame(term.address, request.id, OPEN_FILE_LABEL);
}

export function consumeTerminalOpenRequests(cx) {
  if (checking() || !cx) return;
  const seen = loadSeenIds();
  const allTerms = terminals();
  const pendingOpen = collectPendingOpenRequests(allTerms, seen);
  for (const { term, request } of pendingOpen) {
    markSeen(request.id);
    cx.spawn(async cx => applyRequest(term, request, cx));
  }
  const pendingDownload = collectPendingDownloadRequests(allTerms, seen);
  for (const { term, request } of pendingDownload) {
    markSeen(request.id);
    cx.spawn(async () => applyDownloadRequest(term, request));
  }
}

// Arbitrary custom terminal labels update `terminals()` in memory without
// forcing a mod redraw. Poll every 200ms while visible and back off to 2000ms
// while hidden/minimized (labels persist in herdr-core until cleared, and
// Tabs.render() immediately consumes on visibility wakeup).
export function startTerminalOpenWatcher(cx) {
  if (checking() || !cx) return;
  let hiddenTicks = 0;
  cx.timer.every(200, cx => {
    if (window()?.visible === false) {
      hiddenTicks++;
      if (hiddenTicks < 10) return;
      hiddenTicks = 0;
    } else {
      hiddenTicks = 0;
    }
    consumeTerminalOpenRequests(cx);
  });
}
