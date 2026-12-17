// Listens for `herdr.open-file` and `herdr.download-file` terminal labels
// written by the `hopen` / `hget` CLIs (local or SSH remote via herdr-core).
import { spaces, panes, terminals, focused, layout, run, setShared, openOverlay, hc, notify, window, checking } from 'herdr';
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
import { openInEditor, closeEditorInTab } from './editor-router.js';

const SEEN_STORAGE_KEY = 'herdr.openFile.seenIds.v1';
const SEEN_LIMIT = 48;
const SEEN_STATE = globalThis[Symbol.for('herdr.terminalOpenFile.seen.v1')] ??= {
  loaded: false,
  ids: new Set(),
  lastScanAt: 0,
  lastRaw: new Map(),
};
const MIN_SCAN_INTERVAL_MS = 400;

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

async function applyRequest(term, request) {
  const allSpaces = spaces();
  const target = resolveTerminalTarget(term, terminals(), panes(), allSpaces);

  if (request.action === 'close') {
    closeEditorInTab({
      id: request.id,
      space: target?.space,
      tab: target?.tab,
    }, { spaces, panes, focused, layout, run, setShared });
    await clearLabelIfSame(term.address, request.id, OPEN_FILE_LABEL);
    return;
  }

  if (!target) {
    notify({
      title: '无法定位来源工作区',
      body: `未找到终端 ${term.address} 对应的 Herdr Space。`,
      level: 'warning',
    });
    await clearLabelIfSame(term.address, request.id, OPEN_FILE_LABEL);
    return;
  }

  const contextCwd = computeContextCwd(request, target);
  openInEditor({
    id: request.id,
    action: 'open',
    kind: request.kind,
    space: target.space,
    tab: target.tab,
    pane: target.pane,
    on: target.on,
    cwd: contextCwd,
    path: request.path,
    line: request.line,
    column: request.col,
    blame: request.blame,
    focus: request.focus,
    showTree: request.kind === 'dir',
  }, { spaces, panes, focused, run, setShared });

  await clearLabelIfSame(term.address, request.id, OPEN_FILE_LABEL);
}

export function consumeTerminalOpenRequests(cx, options = null) {
  if (checking() || !cx) return;
  const now = Date.now();
  const minIntervalMs = options?.force ? 0 : (options?.minIntervalMs ?? MIN_SCAN_INTERVAL_MS);
  if (minIntervalMs > 0 && now - (SEEN_STATE.lastScanAt ?? 0) < minIntervalMs) return;
  SEEN_STATE.lastScanAt = now;
  const seen = loadSeenIds();
  const allTerms = terminals();
  // Fast pre-check: skip JSON parsing when no terminal has a new/changed open/download label.
  const rawCache = (SEEN_STATE.lastRaw ??= new Map());
  let liveAddrs = null;
  if (rawCache.size > 64) {
    liveAddrs = new Set();
  }
  let changedTerms = null;
  for (const term of allTerms) {
    if (liveAddrs && term?.address) liveAddrs.add(term.address);
    const labels = term?.labels;
    const rawOpen = labels?.[OPEN_FILE_LABEL] ?? '';
    const rawDl = labels?.[DOWNLOAD_FILE_LABEL] ?? '';
    if (!rawOpen && !rawDl) {
      if (term?.address && rawCache.has(term.address)) rawCache.delete(term.address);
      continue;
    }
    const sig = `${rawOpen}\0${rawDl}`;
    if (term?.address && rawCache.get(term.address) === sig) continue;
    if (term?.address) {
      rawCache.set(term.address, sig);
    }
    if (!changedTerms) changedTerms = [];
    changedTerms.push(term);
  }
  if (liveAddrs) {
    for (const addr of rawCache.keys()) {
      if (!liveAddrs.has(addr)) rawCache.delete(addr);
    }
  }
  if (!changedTerms) return;
  const pendingOpen = collectPendingOpenRequests(changedTerms, seen);
  for (const { term, request } of pendingOpen) {
    markSeen(request.id);
    cx.spawn(async cx => applyRequest(term, request, cx));
  }
  const pendingDownload = collectPendingDownloadRequests(changedTerms, seen);
  for (const { term, request } of pendingDownload) {
    markSeen(request.id);
    cx.spawn(async () => applyDownloadRequest(term, request));
  }
}

// Arbitrary custom terminal labels update `terminals()` in memory without
// forcing a mod redraw. Poll every 500ms while visible and self-reschedule
// to 2000ms while hidden/minimized (4x fewer wakeups while keeping exact cadence).
export function startTerminalOpenWatcher(cx) {
  if (checking() || !cx?.timer) return null;
  let timer = null;
  let stopped = false;
  const schedule = (tickCx) => {
    if (stopped) return;
    const delay = window()?.visible === false ? 2000 : 500;
    timer = tickCx.timer.after(delay, (nextCx) => {
      timer = null;
      if (stopped) return;
      consumeTerminalOpenRequests(nextCx, { minIntervalMs: MIN_SCAN_INTERVAL_MS });
      schedule(nextCx);
    });
  };
  schedule(cx);
  return {
    cancel() {
      stopped = true;
      timer?.cancel();
      timer = null;
    },
  };
}
