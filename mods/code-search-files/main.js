// Standalone Herdr Mod Pane / Mod Tab Code Editor & Explorer.
// Zero dependency on cloning or patching the shipped `files` panel.
// Supports multi-file buffer tabs, collapsible Explorer with drag_paths,
// online editing with local/SSH atomic CAS save + local draft recovery,
// in-file syntax-highlighted find, real-time & full-page Git Blame with
// native pane.zoom expansion, and clickable GitLab MR / GitHub PR links.

import { View, div, svg } from 'gpui-kit';
import {
  Editor, EditorState, Input, InputState, v_flex, h_flex,
  v_virtual_list, Scrollbar, ScrollHandle, VirtualListScrollHandle, set_theme,
} from 'gpui-base';
import {
  appHome, run, shared, setShared, spaces, panes, focused, keys,
  readTextFile, writeTextFile, watchFolder, exec, theme, settings,
  window, checking, nextCommand, props as modProps, notify, closeOverlay,
} from 'herdr';
import * as fs from 'fs/promises';
import { RECENT_FILES_KEY, openedRecentFile, rememberRecentFile } from './recent-files.js';
import { matchRange } from './selection.js';
import { saveTextFile, isLocalConflictError } from './file-save.js';
import {
  REMOTE_SYNC_INTERVAL_MS,
  LOCAL_WATCH_FALLBACK_INTERVAL_MS,
  LOCAL_NOWATCH_INTERVAL_MS,
  LOCAL_GIT_HEAD_INTERVAL_MS,
  MAX_SYNC_BACKOFF_MS,
  watchBatchMatchesFile,
  remapCursorRange,
  classifyDiskChange,
  parseGitDirOutput,
  readLocalGitHeadSig,
  probeRemoteFileStat,
} from './file-sync.js';
import { editorSyntax, editorLanguageFor, findSpotlightMutedColor } from './syntax.js';
import {
  findMatches, nearestMatchIndex, stepMatchIndex, extractSeedQuery, formatMatchCount,
  planFindViewport, nonScrollingMatchRange,
} from './find.js';
import {
  GIT_READ_FLAGS, MAX_FULL_BLAME_LINES, MAX_FULL_BLAME_BYTES, ZERO_SHA,
  parseDotEnv, applyMrBaseUrl, splitFilePath, parseCommitInfo,
  buildLineOffsets, offsetToLine, lineToRange,
  formatRelativeTime, formatIsoDate, parseBlamePorcelain,
  parseRemoteInfo, buildCommitUrl, buildReviewUrl, extractReviewRef, extractReviewRefFromHistory,
  buildBlameRows,
} from './git-info.js';
import { sessionHistory, HISTORY_CONTEXT, HISTORY_KEYS } from './history.js';
import {
  EDITOR_MOD, OPEN_REQUEST_KEY, EDITOR_ROOTS_KEY, editorToken, normalizeAbsPath, parentDirOf, baseNameOf,
} from './editor-router.js';
import {
  PER_FOLDER_LIMIT, TOTAL_ENTRIES_LIMIT, under, relativeToRoot,
  ancestorFolders, findTreeRowIndex, sharedRepoStatus, listDirectory,
} from './explorer.js';
import {
  normalizeDraftStore, upsertDraft, removeDraft, lookupRecoverableDraft, draftKey,
  readDraftIndex, readSingleDraftEntry, persistDraftFiles, MIGRATE_DRAFTS_PY,
} from './drafts.js';
import {
  LARGE_WINDOW_BYTES, JUMP_WINDOW_BYTES, AUTO_CACHE_MAX_BYTES,
  MANUAL_CACHE_MAX_BYTES, FULL_EDIT_MAX_BYTES, FULL_SHA_MAX_BYTES,
  MAX_CACHE_WINDOWS, LARGE_JUMP_DEBOUNCE_MS,
  formatBytes, formatWindowRange, looksLikeTooLargeError, parseJumpOffset,
  isLargeFragmentEditable, isFullEditEligible, createWindowCache, lineRangeForByteOffset,
  byteOffsetForUtf16Offset, nearestLargeMatchIndex, matchRangeInLargeWindow,
  readLargeFileWindow, searchLargeFile, lookupLargeCache, downloadLargeToCache,
  dropLargeCacheFile, computeLargeFileSha, readLargeFullText, saveLargeFragment, saveLargeFullText,
} from './large-file.js';

const MAX_HYDRATED_CLEAN_BUFFERS = 3;
const DRAFT_FLUSH_DEBOUNCE_MS = 5000;
let editorBoundKeysSig = null;

function ensureEditorKeysBound(cx, bindings) {
  let sig = 'default';
  try {
    if (typeof keys === 'function') {
      const list = keys();
      sig = Array.isArray(list)
        ? list.map(k => `${k.section}|${k.keys}|${k.action}`).join('\n')
        : 'default';
    }
  } catch { /* test sandbox without keys() */ }
  if (editorBoundKeysSig === sig) return;
  cx.bind_keys(bindings);
  editorBoundKeysSig = sig;
}

const REMOTE_CACHE = globalThis[Symbol.for('herdr.filesGitRemote.v2')] ??= new Map();
const GIT_DIR_CACHE = globalThis[Symbol.for('herdr.filesGitDir.v1')] ??= new Map();
const REVIEW_CACHE = globalThis[Symbol.for('herdr.filesGitReview.v1')] ??= new Map();
const MR_BASE_URL_CACHE = globalThis[Symbol.for('herdr.filesMrBaseUrl.v1')] ??= { home: null, value: '', at: 0 };
const CLAIMED_PANES = globalThis[Symbol.for('herdr.codeEditor.claimedPanes.v2')] ??= new Map();
const TAB_SESSIONS = globalThis[Symbol.for('herdr.codeEditor.tabSessions.v1')] ??= new Map();
const SPACE_SESSIONS = globalThis[Symbol.for('herdr.codeEditor.spaceSessions.v1')] ??= new Map();
const FIND_SPOTLIGHT = globalThis[Symbol.for('herdr.codeEditor.findSpotlight.v1')] ??= {
  owners: new Set(),
  baseTheme: null,
  herdrSig: null,
  appliedColor: null,
};

function currentHerdrThemeSig() {
  const t = theme();
  return `${t?.background ?? ''}|${t?.foreground ?? ''}|${t?.surface ?? ''}|${t?.muted ?? ''}`;
}

function acquireFindSpotlight(owner, cx) {
  if (checking() || typeof set_theme !== 'function' || typeof cx?.theme !== 'function') return;
  for (const existing of [...FIND_SPOTLIGHT.owners]) {
    if (existing?._closed) FIND_SPOTLIGHT.owners.delete(existing);
  }
  const sig = currentHerdrThemeSig();
  if (FIND_SPOTLIGHT.owners.size > 0 && FIND_SPOTLIGHT.herdrSig === sig) {
    FIND_SPOTLIGHT.owners.add(owner);
    return;
  }
  try {
    const gt = cx.theme();
    if (!gt?.colors) return;
    const isDark = gt.is_dark !== undefined ? Boolean(gt.is_dark) : gt.appearance === 'dark';
    const dimmed = findSpotlightMutedColor(gt.colors.surface, gt.colors.foreground, isDark);
    const baseTheme = {
      appearance: gt.appearance,
      tokens: {
        colors: { ...gt.colors },
        spacing: { ...gt.spacing },
        radius: { ...gt.radius },
      },
    };
    set_theme({
      appearance: gt.appearance,
      tokens: {
        colors: { ...gt.colors, muted_foreground: dimmed },
        spacing: { ...gt.spacing },
        radius: { ...gt.radius },
      },
    });
    FIND_SPOTLIGHT.baseTheme = baseTheme;
    FIND_SPOTLIGHT.herdrSig = sig;
    FIND_SPOTLIGHT.appliedColor = dimmed;
    FIND_SPOTLIGHT.owners.add(owner);
  } catch { /* ignore if host rejects theme override */ }
}

function releaseFindSpotlight(owner, cx) {
  FIND_SPOTLIGHT.owners.delete(owner);
  for (const existing of [...FIND_SPOTLIGHT.owners]) {
    if (existing?._closed) FIND_SPOTLIGHT.owners.delete(existing);
  }
  if (FIND_SPOTLIGHT.owners.size > 0 || !FIND_SPOTLIGHT.baseTheme) return;
  const baseTheme = FIND_SPOTLIGHT.baseTheme;
  const savedSig = FIND_SPOTLIGHT.herdrSig;
  const appliedColor = FIND_SPOTLIGHT.appliedColor;
  FIND_SPOTLIGHT.baseTheme = null;
  FIND_SPOTLIGHT.herdrSig = null;
  FIND_SPOTLIGHT.appliedColor = null;
  if (checking() || typeof set_theme !== 'function') return;
  try {
    if (currentHerdrThemeSig() !== savedSig) return;
    if (typeof cx?.theme === 'function') {
      const cur = cx.theme();
      if (cur?.appearance !== baseTheme.appearance) return;
      if (appliedColor && cur?.colors?.muted_foreground?.toLowerCase() !== appliedColor.toLowerCase()) return;
    }
    set_theme(baseTheme);
  } catch { /* ignore */ }
}
const MAX_TAB_SESSIONS = 32;
const EMPTY_BLAME_ROWS = { rows: [], longest: 0, gutterChars: 3 };
const MAX_BUFFERS = 16;
// EditorState and InputState add a deeper `Input` key context. Bind at that
// depth too so native input::Search / input::Escape does not steal Cmd+F / Esc / Cmd+W.
const FILES_KEY_CONTEXT = 'CodeSearchFiles || (CodeSearchFiles > Input) || (CodeSearchFiles > SearchKeywordHistory > Input)';
const FILES_SHORTCUTS = [
  ['cmd-f', 'find'], ['ctrl-f', 'find'],
  ['cmd-shift-f', 'global-search'], ['ctrl-shift-f', 'global-search'],
  ['cmd-g', 'find-next'], ['f3', 'find-next'], ['shift-f3', 'find-prev'],
  ['escape', 'escape'], ['cmd-s', 'save'], ['ctrl-s', 'save'],
  ['cmd-w', 'close-panel'], ['cmd-l', 'copy-path'], ['cmd-e', 'toggle-explorer'],
  ['alt-c', 'toggle-case'], ['alt-w', 'toggle-word'], ['alt-r', 'toggle-regex'],
];
const FILES_COMMANDS = [...new Set(FILES_SHORTCUTS.map(([, command]) => command))];

function putBounded(map, key, value, limit) {
  if (map.size >= limit && !map.has(key)) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function repoRootFromGitDir(gitDir) {
  if (typeof gitDir !== 'string' || !gitDir.endsWith('/.git')) return null;
  const root = gitDir.slice(0, -5);
  return root || '/';
}

function lookupDirOrRepoCache(cache, on, dir, knownRepoRoot = null) {
  const prefix = `${on ?? ''}\0`;
  const exactKey = `${prefix}${dir}`;
  if (cache.has(exactKey)) return { hit: true, value: cache.get(exactKey) };
  if (knownRepoRoot) {
    const rootKey = `${prefix}${knownRepoRoot}`;
    if (cache.has(rootKey)) return { hit: true, value: cache.get(rootKey) };
  }
  let cur = dir;
  while (cur && cur !== '/') {
    const parent = parentDirOf(cur);
    if (!parent || parent === cur) break;
    cur = parent;
    const key = `${prefix}${cur}`;
    if (cache.has(key)) {
      const val = cache.get(key);
      // Only inherit positive repo-root entries from ancestor directories.
      if (val && typeof val === 'object' && (val._isRepoRoot || val.repoRoot === cur)) {
        return { hit: true, value: val };
      }
    }
  }
  return { hit: false, value: undefined };
}

function alpha(hex, aa) {
  return typeof hex === 'string' && hex.length === 7 ? hex + aa : hex;
}

function isDark(hex) {
  if (typeof hex !== 'string' || hex.length < 7) return true;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 < 140;
}

function palette(t) {
  const dark = isDark(t.background);
  const blue = (dark ? t.ansi12 : null) ?? t.ansi4;
  const green = (dark ? t.ansi10 : null) ?? t.ansi2;
  const amber = (dark ? t.ansi11 : null) ?? t.ansi3 ?? t.blocked;
  const red = (dark ? t.ansi9 : null) ?? t.ansi1;
  const purple = (dark ? t.ansi13 : null) ?? t.ansi5;
  const cyan = (dark ? t.ansi14 : null) ?? t.ansi6;
  return {
    dark, blue, green, amber, red, purple, cyan,
    blueFill: t.ansi4,
    greenFill: t.ansi2,
    amberFill: t.ansi3 ?? t.blocked,
    redFill: t.ansi1,
    purpleFill: t.ansi5,
    cyanFill: t.ansi6,
    selectedBg: alpha(t.ansi4, dark ? '2c' : '1d'),
  };
}

function heatColor(heat, p, t) {
  if (heat === 5) return p.green;
  if (heat === 4) return p.amber;
  if (heat === 3) return p.blue;
  if (heat === 2) return alpha(p.blueFill, p.dark ? 'aa' : '88');
  if (heat === 1) return alpha(p.blueFill, p.dark ? '55' : '44');
  return alpha(t.border, 'aa');
}

function bufferKey(on, absolutePath) {
  return `${on ?? ''}\0${normalizeAbsPath(absolutePath)}`;
}

function normalizeSessionSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const seen = new Set();
  const pinned = [];
  const unpinned = [];
  for (const item of Array.isArray(raw.buffers) ? raw.buffers : []) {
    if (!item || typeof item.path !== 'string' || !item.path) continue;
    const path = normalizeAbsPath(item.path);
    const on = typeof item.on === 'string' && item.on ? item.on : null;
    const key = bufferKey(on, path);
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = {
      path,
      on,
      line: Math.max(1, Number(item.line) || 1),
      pinned: Boolean(item.pinned),
      softWrap: Boolean(item.softWrap),
      tabSize: item.tabSize === 4 ? 4 : 2,
    };
    if (entry.pinned) pinned.push(entry);
    else unpinned.push(entry);
  }
  const buffers = [...pinned, ...unpinned].slice(0, MAX_BUFFERS);
  return {
    root: typeof raw.root === 'string' && raw.root ? normalizeAbsPath(raw.root) : null,
    on: raw.on === undefined ? undefined : (typeof raw.on === 'string' && raw.on ? raw.on : null),
    treeOpen: Boolean(raw.treeOpen),
    blameMode: Boolean(raw.blameMode),
    activeKey: typeof raw.activeKey === 'string' ? raw.activeKey : null,
    buffers,
  };
}

function createBuffer(req, root) {
  const absolute = normalizeAbsPath(req.path);
  return {
    id: editorToken(),
    key: bufferKey(req.on ?? null, absolute),
    path: absolute,
    relPath: relativeToRoot(root, absolute),
    name: baseNameOf(absolute) || absolute,
    on: req.on ?? null,
    target: splitFilePath(absolute),
    serial: 1,
    loading: true,
    error: null,
    editor: null,
    text: null,
    savedText: null,
    dirty: false,
    pinned: false,
    saving: false,
    saveError: null,
    saveConflict: false,
    saveNotice: null,
    saveNoticeTimer: null,
    changeDebounceTimer: null,
    syncInFlight: false,
    syncDebounceTimer: null,
    nextSyncAt: 0,
    remoteStatSig: null,
    externalChange: false,
    externalDiskText: null,
    dismissedExternalText: null,
    deletedOnDisk: false,
    dismissedDeleted: false,
    suppressEditorChange: false,
    recoverableDraft: null,
    lineOffsets: [0],
    cursorLine: Math.max(1, Number(req.line) || 1),
    softWrap: false,
    tabSize: 2,
    gitCommit: null,
    gitCommitLoading: true,
    inGitRepo: false,
    gitDir: null,
    gitCommonDir: null,
    gitHeadSig: null,
    gitHeadStale: false,
    gitHeadCheckInFlight: false,
    nextGitHeadCheckAt: 0,
    gitRefreshInFlight: false,
    remoteInfo: null,
    blameData: null,
    blameRows: EMPTY_BLAME_ROWS,
    blameRevision: 0,
    blameLoading: false,
    blameFallbackSingle: false,
    blameError: null,
    activeReview: null,
    activeReviewSha: null,
    reviewLoading: false,
    singleBlameTimer: null,
    reviewTimer: null,
    largeMode: false,
    largeStat: null,
    largeWindow: null,
    largeWindowCache: null,
    largeCachePath: null,
    largeCacheStatus: 'none',
    largeCacheProgress: null,
    largeCacheSerial: 0,
    largeCacheError: null,
    largeEditMode: 'readonly',
    largeEditSeq: 0,
    largeEditPreparing: false,
    largeEditConfirmFull: false,
    largeEditBaseFileSha: '',
    largeEditBaseSig: '',
    largeEditBaseWindowSha: '',
    largeEditBaseSize: 0,
    largeEditByteStart: 0,
    largeEditByteEnd: 0,
    largeWindowLoading: false,
    largeJumpError: null,
    largeJumpSerial: 0,
    largeJumpDebounceTimer: null,
    largeSearchQuery: '',
    largeSearchMatches: [],
    largeSearchIndex: -1,
    largeSearchTruncated: false,
    largeSearchLoading: false,
    largeSearchError: null,
    largeSearchEngine: null,
    largeSearchOpen: false,
    largeSearchSerial: 0,
    largePrefetchInFlight: false,
    largeHighlightOffset: null,
    largeAutoHighlightRange: null,
    largeReadNotice: null,
    lastUsedAt: Date.now(),
  };
}

export default class SearchFiles extends View {
  init(initialProps, cx) {
    const p = modProps() ?? initialProps ?? {};
    this.props = p;
    this.width = 760;
    this.height = 720;
    this.paneId = p.pane ?? null;
    this.excludePane = p.excludePane ?? null;
    this.sourceTab = p.sourceTab ?? null;
    this.lastPaneTitle = null;
    this.lastRequest = null;

    // Resolve space/tab/root context
    const initReq = p.initialRequest ?? null;
    this.standaloneTab = Boolean(p.standaloneTab || p.sessionSnapshot || p.sourceTab || (!initReq && p.showTree));
    const allSpaces = spaces();
    const allPanes = panes();
    const active = focused();
    const activeSpace = (initReq?.space ? allSpaces.find(s => s.id === initReq.space) : null)
      ?? (p.targetSpace ? allSpaces.find(s => s.id === p.targetSpace) : null)
      ?? (active?.space ? allSpaces.find(s => s.id === active.space) : null)
      ?? allSpaces.find(s => s.active)
      ?? allSpaces[0]
      ?? null;
    const rawTabId = initReq?.tab
      ?? active?.tab
      ?? activeSpace?.tabs?.find(t => t.active)?.id
      ?? activeSpace?.tabs?.[0]?.id
      ?? null;
    const activeTabId = (this.standaloneTab || (this.sourceTab && rawTabId === this.sourceTab))
      ? null
      : rawTabId;
    const refPane = allPanes.find(x => x.tab === rawTabId && x.cwd) ?? null;

    this.targetSpace = initReq?.space ?? p.targetSpace ?? activeSpace?.id ?? null;
    this.targetTab = activeTabId;
    this.on = initReq ? (initReq.on ?? null) : (activeSpace?.machine ?? null);
    this.root = normalizeAbsPath(
      initReq?.cwd
      || (initReq?.kind === 'dir' ? initReq.path : null)
      || (initReq?.path ? parentDirOf(initReq.path) : null)
      || refPane?.cwd
      || active?.cwd
      || activeSpace?.folder
      || '/',
    );

    // Explorer tree state
    this.treeOpen = Boolean(p.showTree || initReq?.showTree || initReq?.kind === 'dir' || !initReq?.path);
    this.treeEntries = new Map();
    this.treeFolders = new Set();
    this.treePending = new Set();
    this.treeMarks = {};
    this.treeError = null;
    this.treeLoading = false;
    this.treeLimited = false;
    this.treeContext = null;
    this.treeScroll = VirtualListScrollHandle.new();
    this.flatTreeRows = [];
    this.treeRowByRel = new Map();
    this.treeIndexByAbs = new Map();
    this.flatTreeDirty = true;
    this.treeRevision = 0;
    this._flatEntriesRef = null;
    this._flatFoldersRef = null;
    this._flatMarksRef = null;
    this._flatRoot = null;
    this._flatOn = null;
    this.revealSerial = 0;
    this.windowActive = true;
    this.fileWatch = null;

    // Multi-file buffers
    this.buffers = [];
    this.activeBufferId = null;
    this.pendingAction = null;
    this.skipSessionSave = false;
    this._closed = false;
    this.copyToastId = null;
    this.drafts = {};
    this.draftIndex = {};
    this.draftsLoaded = false;
    this.cursorTimer = null;
    this.pollTimer = null;
    this.inactiveSince = null;
    this.tabWasHidden = false;
    this.lastTreeFingerprint = '';

    // Blame view state
    this.blameMode = false;
    this.zoomedByBlame = false;
    this.blameScroll = VirtualListScrollHandle.new();
    this.blameHandle = cx.focus_handle();
    this.rootHandle = cx.focus_handle();

    // Find state (shared across active buffer)
    this.findOpen = false;
    this.findQuery = '';
    this.findCase = false;
    this.findWord = false;
    this.findRegex = false;
    this.resetFindResults();
    this.findDebounceTimer = null;
    this.findHistoryTimer = null;
    this.findInput = null;
    this.largeJumpInput = null;
    this.largeSearchScroll = VirtualListScrollHandle.new();
    this.lastEditorSelKey = '';

    if (checking()) return;

    this.claimPaneId();
    this.findInput = InputState.new({ placeholder: '在当前文件中查找…' });
    this.largeJumpInput = InputState.new({ placeholder: '42% / 10M / 字节' });
    this.largeJumpInput.on('submit', (_ev, cx) => this.submitLargeJump(cx));
    this.findHistory = sessionHistory('file');
    this.findInput.on('blur', () => this.findHistory.remember(this.findInput.value()));
    ensureEditorKeysBound(cx, [
      ...HISTORY_KEYS.map(([keystroke, command]) => ({
        keystroke, action: `search-history.${command}`, context: HISTORY_CONTEXT,
      })),
      ...FILES_SHORTCUTS.map(([keystroke, command]) => ({
        keystroke, action: `code-search-files.${command}`, context: FILES_KEY_CONTEXT,
      })),
    ]);
    this.findInput.on('change', (_ev, cx) => this.handleFindInputChange(cx));
    this.findInput.on('submit', (ev, cx) => {
      const buf = this.activeBuffer();
      if (buf?.largeMode && buf.largeEditMode === 'readonly') {
        this.handleLargeFindSubmit(ev?.shift ? -1 : 1, cx);
      } else {
        this.stepFind(ev?.shift ? -1 : 1, cx);
      }
    });

    cx.spawn(async cx => {
      for (;;) this.handleCommand(await nextCommand(), cx);
    });

    this.ensurePollTimer(cx);

    this.loadDraftStore(cx);

    const explicitSnapshot = normalizeSessionSnapshot(p.sessionSnapshot);
    const savedTabSession = !explicitSnapshot && !this.standaloneTab && this.targetTab
      ? TAB_SESSIONS.get(this.targetTab) ?? null
      : null;
    const rawSpaceSession = !explicitSnapshot && !savedTabSession && this.targetSpace
      ? SPACE_SESSIONS.get(this.targetSpace) ?? null
      : null;
    const savedSpaceSession = rawSpaceSession && (rawSpaceSession.on ?? null) === (this.on ?? null)
      ? rawSpaceSession
      : null;
    const savedSession = savedTabSession ?? savedSpaceSession;

    if (explicitSnapshot) {
      this.restoreSessionSnapshot(explicitSnapshot, cx, { activate: true, focus: true });
      this.saveSpaceSession();
    } else if (initReq) {
      this.lastRequest = initReq.id ?? null;
      if (initReq.kind === 'dir') {
        if (initReq.restoreSession && savedSession) {
          if (savedTabSession && this.targetTab) TAB_SESSIONS.delete(this.targetTab);
          this.restoreSessionSnapshot(savedSession, cx, { activate: true, focus: initReq.focus !== false });
          this.saveSpaceSession();
        } else {
          if (savedTabSession?.buffers?.length) {
            TAB_SESSIONS.delete(this.targetTab);
            this.restoreSessionSnapshot(savedTabSession, cx, { activate: false, focus: false });
          }
          this.root = normalizeAbsPath(initReq.path || this.root);
          this.treeOpen = true;
        }
      } else if (initReq.path) {
        if (savedTabSession?.buffers?.length) {
          TAB_SESSIONS.delete(this.targetTab);
          this.restoreSessionSnapshot(savedTabSession, cx, { activate: false, focus: false });
        }
        this.openBuffer(initReq, cx);
      }
    } else if (savedSession) {
      if (savedTabSession && this.targetTab) TAB_SESSIONS.delete(this.targetTab);
      this.restoreSessionSnapshot(savedSession, cx, { activate: true, focus: true });
      this.saveSpaceSession();
    }
    if (this.treeOpen && !this.treeContext) {
      this.refreshTree(cx, true);
    }
    this.syncPaneTitle();
    if (!this.paneId) {
      cx.timer.after(80, () => {
        if (this._closed) return;
        if (this.claimPaneId()) this.syncPaneTitle();
      });
    }
  }

  claimPaneId(all = null) {
    const list = all ?? panes();
    if (this.paneId && this.paneId !== this.excludePane) {
      const fastLive = list.find(p => p.pane === this.paneId && p.mod === EDITOR_MOD);
      if (fastLive) {
        CLAIMED_PANES.set(this.paneId, this);
        if (fastLive.tab) this.targetTab = fastLive.tab;
        return this.paneId;
      }
    }
    const liveIds = new Set(list.filter(p => p.mod === EDITOR_MOD).map(p => p.pane));
    for (const [id, owner] of [...CLAIMED_PANES.entries()]) {
      if (!liveIds.has(id) || owner?._closed) CLAIMED_PANES.delete(id);
    }
    this.paneId = null;
    const isEligible = p => p.mod === EDITOR_MOD
      && (!this.excludePane || p.pane !== this.excludePane)
      && (!this.sourceTab || p.tab !== this.sourceTab);
    const unclaimed = list.filter(p => isEligible(p) && (!CLAIMED_PANES.has(p.pane) || CLAIMED_PANES.get(p.pane) === this));
    const candidates = unclaimed.length
      ? unclaimed
      : (!this.standaloneTab && this.targetTab
        ? list.filter(p => isEligible(p) && p.tab === this.targetTab)
        : []);
    const match = candidates.find(p => this.targetTab && p.tab === this.targetTab && p.focused)
      ?? candidates.find(p => this.targetTab && p.tab === this.targetTab)
      ?? candidates.find(p => p.focused)
      ?? candidates[0]
      ?? null;
    if (match) {
      this.paneId = match.pane;
      this.targetTab = match.tab;
      CLAIMED_PANES.set(match.pane, this);
    }
    return this.paneId;
  }

  livePane(all = null) {
    const list = all ?? panes();
    const id = this.paneId ?? this.claimPaneId(list);
    if (!id) return null;
    return list.find(p => p.pane === id) ?? null;
  }

  isTabVisible() {
    if (!this.targetTab) return true;
    const f = focused();
    if (f?.tab) return f.tab === this.targetTab;
    const activeSpace = spaces().find(s => s.active);
    if (!activeSpace) return false;
    return Boolean(activeSpace.tabs?.some(t => t.active && t.id === this.targetTab));
  }

  startCursorTimer(cx) {
    if (this._closed || this.cursorTimer || this.blameMode || !cx?.timer || window()?.visible === false) return;
    this.cursorTimer = cx.timer.every(160, cx => this.syncCursorLine(cx));
  }

  stopCursorTimer() {
    if (!this.cursorTimer) return;
    this.cursorTimer.cancel();
    this.cursorTimer = null;
  }

  ensurePollTimer(cx, delayMs = 1000) {
    if (this._closed || this.pollTimer || !cx?.timer || checking() || window()?.visible === false) return;
    this.pollTimer = cx.timer.after(delayMs, cx => {
      this.pollTimer = null;
      this.pollTick(cx);
    });
  }

  stopPollTimer() {
    if (!this.pollTimer) return;
    this.pollTimer.cancel();
    this.pollTimer = null;
  }

  isPaneFocused() {
    const p = this.livePane();
    return Boolean(p?.focused);
  }

  activeBuffer() {
    if (!this.activeBufferId) return null;
    return this.buffers.find(b => b.id === this.activeBufferId) ?? null;
  }

  // Compatibility accessors used by unit tests and find helpers.
  get file() { return this.activeBuffer()?.relPath ?? this._testFile ?? null; }
  set file(v) { this._testFile = v; }
  get fileText() { return this.activeBuffer()?.text ?? this._testFileText ?? null; }
  set fileText(v) {
    const b = this.activeBuffer();
    if (b) b.text = v;
    else this._testFileText = v;
  }
  get lineOffsets() { return this.activeBuffer()?.lineOffsets ?? this._testLineOffsets ?? [0]; }
  set lineOffsets(v) {
    const b = this.activeBuffer();
    if (b) b.lineOffsets = v;
    else this._testLineOffsets = v;
  }
  get cursorLine() { return this.activeBuffer()?.cursorLine ?? this._testCursorLine ?? 1; }
  set cursorLine(v) {
    const b = this.activeBuffer();
    if (b) b.cursorLine = v;
    else this._testCursorLine = v;
  }
  get code() { return this.activeBuffer()?.editor ?? this._testCode ?? null; }
  set code(v) {
    const b = this.activeBuffer();
    if (b) b.editor = v;
    else this._testCode = v;
  }
  get dirty() {
    const b = this.activeBuffer();
    return b ? b.dirty : Boolean(this._testDirty);
  }
  set dirty(v) {
    const b = this.activeBuffer();
    if (b) b.dirty = Boolean(v);
    else this._testDirty = Boolean(v);
  }
  get openSerial() { return this.activeBuffer()?.serial ?? this._testOpenSerial ?? 0; }
  set openSerial(v) {
    const b = this.activeBuffer();
    if (b) b.serial = v;
    else this._testOpenSerial = v;
  }

  anyDirtyBuffer() {
    return this.buffers.find(b => b.dirty) ?? null;
  }

  draftFilePath() {
    return `${appHome()}/data/code-editor/drafts.json`;
  }

  async readDraftManifest() {
    const path = this.draftFilePath();
    if (!await fs.exists(path)) return null;
    let raw = await fs.readFile(path, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed.version !== 2 || Object.values(parsed.entries ?? {}).some(entry => entry?.draftText !== undefined)) {
      const result = await exec('python3', ['-c', MIGRATE_DRAFTS_PY, `${appHome()}/data/code-editor`], { timeout: 5000 });
      if (result.code !== 0) throw new Error(result.stderr || '无法迁移恢复草稿');
      raw = await fs.readFile(path, 'utf8');
    }
    return raw;
  }

  loadDraftStore(cx) {
    cx.spawn(async cx => {
      try {
        const raw = await this.readDraftManifest();
        const index = raw ? readDraftIndex(JSON.parse(raw)) : {};
        for (const [key, value] of this.draftChanges ?? []) {
          if (value === null) delete index[key];
          else index[key] = value;
        }
        this.draftIndex = index;
      } catch {
        this.draftIndex ??= {};
      } finally {
        this.draftsLoaded = true;
        if (this._closed) return;
        // Lazily load only drafts matching currently open clean buffers.
        for (const buf of this.buffers) {
          if (!buf.dirty && buf.savedText !== null && !buf.recoverableDraft) {
            this.attachRecoverableDraft(buf, cx);
          }
        }
      }
    });
  }

  attachRecoverableDraft(buf, cx) {
    if (!buf || buf.dirty || buf.savedText === null || this._closed) return;
    const key = draftKey(buf.on, buf.path);
    const cached = lookupRecoverableDraft(this.drafts, buf.on, buf.path, buf.savedText);
    if (cached) {
      buf.recoverableDraft = cached;
      cx?.notify?.();
      return;
    }
    const indexEntry = this.draftIndex?.[key];
    if (!indexEntry) return;
    const serial = buf.serial;
    cx?.spawn?.(async cx => {
      const loaded = await readSingleDraftEntry(
        indexEntry,
        file => fs.readFile(`${appHome()}/data/code-editor/entries/${file}`, 'utf8'),
      );
      if (this._closed || serial !== buf.serial || !this.buffers.includes(buf) || buf.dirty || buf.savedText === null) return;
      if (!loaded) {
        if (this.draftIndex) delete this.draftIndex[key];
        return;
      }
      this.drafts[key] = loaded;
      const draft = lookupRecoverableDraft(this.drafts, buf.on, buf.path, buf.savedText);
      if (draft) {
        buf.recoverableDraft = draft;
        cx.notify();
      }
    });
  }

  stageDraft(on, path, savedText, text) {
    const key = draftKey(on, path);
    if (text === null) {
      const hasLoaded = Boolean(this.drafts && Object.prototype.hasOwnProperty.call(this.drafts, key));
      const hasIndexed = Boolean(this.draftIndex && Object.prototype.hasOwnProperty.call(this.draftIndex, key));
      const hasPending = Boolean(this.draftChanges?.has(key));
      if (!hasLoaded && !hasIndexed && !hasPending) return false;
      this.drafts = removeDraft(this.drafts, on, path);
      if (this.draftIndex) delete this.draftIndex[key];
      (this.draftChanges ??= new Map()).set(key, null);
      return true;
    }
    this.drafts = upsertDraft(this.drafts, on, path, savedText, text);
    const entry = this.drafts[key] ?? null;
    if (this.draftIndex) {
      if (entry) this.draftIndex[key] = entry;
      else delete this.draftIndex[key];
    }
    (this.draftChanges ??= new Map()).set(key, entry);
    return true;
  }

  async persistDraftStore() {
    if (!this.draftChanges?.size) return;
    try {
      const dir = `${appHome()}/data/code-editor`;
      await fs.mkdir(`${dir}/entries`, { recursive: true });
      await persistDraftFiles(this.draftChanges, {
        read: () => this.readDraftManifest(),
        write: (text, expected) => writeTextFile(this.draftFilePath(), text, expected),
        conflict: isLocalConflictError,
        token: () => editorToken(),
        // Unique immutable payload: publish its name only after the write ends.
        writeEntry: (file, text) => fs.writeFile(`${dir}/entries/${file}`, text),
        removeEntry: file => fs.unlink(`${dir}/entries/${file}`),
      });
    } catch { /* Keep pending edits for the next flush / close. */ }
  }

  scheduleDraftFlush(cx) {
    this.draftFlushTimer?.cancel();
    this.draftFlushTimer = cx?.timer?.after(DRAFT_FLUSH_DEBOUNCE_MS, cx => {
      this.draftFlushTimer = null;
      cx.spawn(async () => this.persistDraftStore());
    });
  }

  updateDraftFor(buf, cx, text = undefined) {
    if (!buf || buf.savedText === null || buf.largeMode) return;
    if (text === undefined) {
      text = buf.text;
      try { if (buf.editor) text = buf.editor.value(); } catch { /* ignore */ }
    }
    const nextText = buf.dirty && text !== null && text !== buf.savedText ? text : null;
    if (this.stageDraft(buf.on, buf.path, buf.savedText, nextText)) {
      this.scheduleDraftFlush(cx);
    }
  }

  syncRootContext() {
    if (checking()) return;
    const live = this.livePane();
    if (!live || live.pane === this.excludePane || !this.root) return;
    const pane = live.pane;
    const on = this.on ?? null;
    const prev = shared(EDITOR_ROOTS_KEY);
    const map = prev && typeof prev === 'object' ? prev : {};
    const cur = map[pane];
    if (cur && cur.root === this.root && (cur.on ?? null) === on) return;
    const liveIds = new Set(panes().filter(p => p.mod === EDITOR_MOD).map(p => p.pane));
    const next = {};
    for (const [id, entry] of Object.entries(map)) {
      if (liveIds.has(id) && entry && typeof entry.root === 'string') next[id] = entry;
    }
    next[pane] = { root: this.root, on };
    setShared(EDITOR_ROOTS_KEY, next);
  }

  syncPaneTitle() {
    this.syncRootContext();
    const live = this.livePane();
    if (!live || live.pane === this.excludePane) return;
    const pane = live.pane;
    const buf = this.activeBuffer();
    const title = buf ? buf.name : (baseNameOf(this.root) || 'Files');
    if (title === this.lastPaneTitle || live.name === title) {
      this.lastPaneTitle = title;
      return;
    }
    this.lastPaneTitle = title;
    try {
      run('pane.rename', { pane, name: title });
    } catch { /* ignore */ }
  }

  // ---- Commands & Focus ----

  handleCommand(command, cx) {
    command = command.replace(/^code-search-files\./, '');
    if (command === 'focus') {
      if (this.findOpen) this.findInput?.focus();
      else if (this.blameMode) this.blameHandle.focus();
      else if (this.code) this.code.focus();
      else this.rootHandle.focus();
      return true;
    }
    if (command === 'close-panel') {
      this.handleCloseShortcut(cx);
      return true;
    }
    if (command === 'copy-path') {
      return this.copyCurrentPath(cx);
    }
    if (command === 'toggle-pin') {
      return this.activeBufferId ? this.togglePinBuffer(this.activeBufferId, cx) : false;
    }
    if (command === 'toggle-explorer') {
      this.toggleExplorer(cx);
      return true;
    }
    if (command === 'global-search') {
      try { run('mod.open', { name: 'code-search' }); } catch { /* ignore */ }
      return true;
    }
    if (!this.file) return false;
    switch (command) {
      case 'find': this.openFind(cx); return true;
      case 'find-next': {
        const buf = this.activeBuffer();
        if (buf?.largeMode && buf.largeEditMode === 'readonly') this.stepLargeSearch(1, cx);
        else this.stepFind(1, cx);
        return true;
      }
      case 'find-prev': {
        const buf = this.activeBuffer();
        if (buf?.largeMode && buf.largeEditMode === 'readonly') this.stepLargeSearch(-1, cx);
        else this.stepFind(-1, cx);
        return true;
      }
      case 'save': {
        const buf = this.activeBuffer();
        if (this.blameMode || (buf?.largeMode && buf.largeEditMode === 'readonly')) return false;
        this.saveFile(cx);
        return true;
      }
      case 'escape':
        if (this.findOpen) this.closeFind(cx);
        else if (this.blameMode) this.toggleBlameMode(cx);
        else return false;
        return true;
      default: {
        const option = { 'toggle-case': 'findCase', 'toggle-word': 'findWord', 'toggle-regex': 'findRegex' }[command];
        if (!option || !this.findOpen) return false;
        this.toggleFindOption(option, cx);
        return true;
      }
    }
  }

  copyCurrentPath(cx) {
    const buf = this.activeBuffer();
    const path = buf?.path || this._testFile || null;
    if (!path || typeof cx?.write_to_clipboard !== 'function') return false;
    cx.write_to_clipboard(path);
    if (this.copyToastId) {
      try { closeOverlay(this.copyToastId); } catch { /* ignore */ }
      this.copyToastId = null;
    }
    try {
      this.copyToastId = notify({
        title: '已复制路径',
        body: path,
        level: 'success',
        timeout: 1600,
      });
    } catch {
      this.copyToastId = null;
    }
    return true;
  }

  handleCloseShortcut(cx) {
    const active = this.activeBuffer();
    // Like VS Code: keyboard close never drops a pinned tab; unpin first.
    if (active?.pinned) {
      try {
        notify({ title: '标签已固定', body: `${active.name} 已固定，点击标签上的图钉取消固定后再关闭`, level: 'info', timeout: 1800 });
      } catch { /* ignore */ }
      return;
    }
    if (active && this.buffers.length > 1) {
      this.requestCloseBuffer(active.id, cx);
      return;
    }
    if (active) {
      if (active.dirty) {
        this.pendingAction = { type: 'close-panel', bufferId: active.id };
        cx?.notify?.();
        return;
      }
      this.skipSessionSave = true;
      this.clearTabSession();
      this.clearSpaceSession();
      this.closeSelfPane(cx);
      return;
    }
    if (this.dirty) {
      this.pendingAction = { type: 'close-panel' };
      cx?.notify?.();
      return;
    }
    this.skipSessionSave = true;
    this.clearTabSession();
    this.clearSpaceSession();
    this.closeSelfPane(cx);
  }

  buildSessionSnapshot() {
    const active = this.activeBuffer();
    const buffers = this.buffers.slice(0, MAX_BUFFERS).map(b => ({
      path: b.path,
      on: b.on ?? null,
      line: Math.max(1, Number(b.cursorLine) || 1),
      pinned: Boolean(b.pinned),
      softWrap: Boolean(b.softWrap),
      tabSize: b.tabSize === 4 ? 4 : 2,
    }));
    return {
      root: this.root,
      on: this.on ?? null,
      treeOpen: Boolean(this.treeOpen),
      blameMode: Boolean(this.blameMode),
      activeKey: active ? active.key : null,
      buffers,
    };
  }

  saveSpaceSession(spaceId = this.targetSpace) {
    if (!spaceId) return false;
    if (!this.buffers.length) {
      SPACE_SESSIONS.delete(spaceId);
      return false;
    }
    putBounded(SPACE_SESSIONS, spaceId, this.buildSessionSnapshot(), MAX_TAB_SESSIONS);
    return true;
  }

  clearSpaceSession(spaceId = this.targetSpace) {
    if (spaceId) SPACE_SESSIONS.delete(spaceId);
  }

  saveTabSession(tabId = this.targetTab) {
    const savedSpace = this.saveSpaceSession(this.targetSpace);
    if (!tabId) return savedSpace;
    if (!this.buffers.length) {
      TAB_SESSIONS.delete(tabId);
      return false;
    }
    putBounded(TAB_SESSIONS, tabId, this.buildSessionSnapshot(), MAX_TAB_SESSIONS);
    return true;
  }

  clearTabSession(tabId = this.targetTab) {
    if (tabId) TAB_SESSIONS.delete(tabId);
  }

  restoreSessionSnapshot(raw, cx, { activate = true, focus = true } = {}) {
    const snap = normalizeSessionSnapshot(raw);
    if (!snap) return false;
    if (snap.root) this.root = snap.root;
    if (snap.on !== undefined) this.on = snap.on;
    for (const item of snap.buffers) {
      if (this.buffers.length >= MAX_BUFFERS) break;
      const key = bufferKey(item.on, item.path);
      if (this.buffers.some(b => b.key === key)) continue;
      const buf = createBuffer({ path: item.path, on: item.on, line: item.line }, this.root);
      buf.pinned = item.pinned;
      buf.softWrap = item.softWrap;
      buf.tabSize = item.tabSize;
      buf.loading = false;
      buf.gitCommitLoading = false;
      this.buffers.push(buf);
    }
    if (!activate) return this.buffers.length > 0;
    this.treeOpen = this.buffers.length ? snap.treeOpen : true;
    const target = this.buffers.find(b => b.key === snap.activeKey) ?? this.buffers[0] ?? null;
    if (target) {
      this.activeBufferId = target.id;
      if (snap.blameMode) {
        this.blameMode = true;
        this.expandZoomForBlame();
      }
      this.loadBufferContent(target, { on: target.on, line: target.cursorLine, column: 1, focus }, cx);
      if (this.treeOpen) this.revealFileInTree(target, cx);
    } else {
      this.activeBufferId = null;
      this.treeOpen = true;
    }
    this.syncPaneTitle();
    return true;
  }

  closeSelfPane(cx) {
    if (this.findOpen) this.closeFind(cx);
    this.restoreZoomAfterBlame();
    try { this.activeBuffer()?.editor?.blur(); } catch { /* ignore */ }

    const allPanes = panes();
    const pane = this.paneId ?? this.claimPaneId();
    const tabId = this.targetTab ?? focused()?.tab ?? null;
    const tabPanes = tabId ? allPanes.filter(p => p.tab === tabId) : [];
    const siblings = tabPanes.filter(p => p.pane !== pane);

    if (pane && siblings.length > 0) {
      if (!this.skipSessionSave) this.saveTabSession(tabId);
      run('pane.close', { pane });
      run('pane.focus', { pane: siblings[0].pane });
      return;
    }
    if (tabId) {
      const space = spaces().find(s => (s.tabs ?? []).some(t => t.id === tabId));
      const otherTabs = (space?.tabs ?? []).filter(t => t.id !== tabId);
      if (otherTabs.length > 0) {
        if (!this.skipSessionSave && this.buffers.length > 0) {
          this.saveSpaceSession(this.targetSpace);
        }
        this.skipSessionSave = true;
        this.clearTabSession(tabId);
        run('tab.close', { id: tabId });
        return;
      }
    }
    // Fallback for lone pane in lone tab: clear buffers & show explorer
    this.clearTabSession(tabId);
    this.clearSpaceSession(this.targetSpace);
    for (const buf of [...this.buffers]) this.releaseBuffer(buf);
    this.buffers = [];
    this.activeBufferId = null;
    this.treeOpen = true;
    cx?.notify?.();
  }

  async close(cx) {
    this._closed = true;
    this.cursorTimer?.cancel();
    this.cursorTimer = null;
    this.pollTimer?.cancel();
    this.pollTimer = null;
    this.draftFlushTimer?.cancel();
    this.draftFlushTimer = null;
    releaseFindSpotlight(this, cx);
    if (!this.skipSessionSave && this.buffers.length > 0) {
      if (this.targetTab) this.saveTabSession(this.targetTab);
      else this.saveSpaceSession(this.targetSpace);
    }
    if (this.paneId && CLAIMED_PANES.get(this.paneId) === this) CLAIMED_PANES.delete(this.paneId);
    if (this.paneId && !checking()) {
      const prev = shared(EDITOR_ROOTS_KEY);
      if (prev && typeof prev === 'object' && Object.prototype.hasOwnProperty.call(prev, this.paneId)) {
        const next = { ...prev };
        delete next[this.paneId];
        setShared(EDITOR_ROOTS_KEY, Object.keys(next).length ? next : null);
      }
    }
    this.findHistory?.remember(this.findQuery);
    this.findHistoryTimer?.cancel();
    this.cancelFindSearch();
    this.stopTreeWatch();
    this.fileWatch?.pending?.cancel();
    this.fileWatch = null;

    // Flush dirty buffers to local drafts within the 250ms cleanup budget.
    let hasDirty = false;
    for (const buf of this.buffers) {
      if (buf.dirty && buf.savedText !== null && !buf.largeMode) {
        let text = buf.text;
        try { if (buf.editor) text = buf.editor.value(); } catch { /* ignore */ }
        if (text !== null && text !== buf.savedText) {
          this.stageDraft(buf.on, buf.path, buf.savedText, text);
          hasDirty = true;
        }
      }
      this.releaseBuffer(buf);
    }
    this.buffers = [];
    this.activeBufferId = null;
    this.findInput?.release();
    this.findInput = null;
    this.largeJumpInput?.release();
    this.largeJumpInput = null;
    this.largeSearchScroll?.release();
    this.largeSearchScroll = null;
    this.blameScroll?.release();
    this.blameScroll = null;
    this.treeScroll?.release();
    this.treeScroll = null;
    this.blameHandle?.release();
    this.blameHandle = null;
    this.rootHandle?.release();
    this.rootHandle = null;
    this.treeEntries?.clear?.();
    this.treeFolders?.clear?.();
    this.treeMarks = {};
    this.flatTreeRows = [];
    this.treeRowByRel?.clear?.();
    this.treeIndexByAbs?.clear?.();
    this.flatTreeDirty = true;
    this.drafts = {};
    this.draftIndex = {};

    if (hasDirty || this.draftChanges?.size) {
      await this.persistDraftStore();
    }
  }

  dehydrateBuffer(buf) {
    if (!buf || buf.dirty || buf.loading) return false;
    if (!buf.editor && buf.text === null && buf.savedText === null && !buf.blameData) return false;
    buf.singleBlameTimer?.cancel();
    buf.reviewTimer?.cancel();
    buf.changeDebounceTimer?.cancel();
    buf.syncDebounceTimer?.cancel();
    buf.saveNoticeTimer?.cancel();
    buf.singleBlameTimer = null;
    buf.reviewTimer = null;
    buf.changeDebounceTimer = null;
    buf.syncDebounceTimer = null;
    buf.saveNoticeTimer = null;
    buf.serial++;
    buf.editor?.release();
    buf.editor = null;
    buf.text = null;
    buf.savedText = null;
    buf.externalDiskText = null;
    buf.dismissedExternalText = null;
    buf.recoverableDraft = null;
    buf.blameData = null;
    buf.blameRows = EMPTY_BLAME_ROWS;
    buf.blameLoading = false;
    buf.lineOffsets = [0];
    buf.syntaxPalette = null;
    buf.largeWindowCache?.clear?.();
    buf.largeWindow = null;
    buf.largeJumpDebounceTimer?.cancel();
    buf.largeJumpDebounceTimer = null;
    buf.largeCacheSerial++;
    if (buf.largeCacheStatus === 'loading') {
      buf.largeCacheStatus = 'none';
      buf.largeCacheProgress = null;
    }
    buf.largeCacheError = null;
    return true;
  }

  evictExcessHydratedBuffers(keepClean = MAX_HYDRATED_CLEAN_BUFFERS) {
    const cleanHydrated = this.buffers.filter(b =>
      !b.dirty && !b.loading && b.id !== this.activeBufferId && (b.editor !== null || b.text !== null));
    const maxBg = Math.max(0, keepClean - 1);
    if (cleanHydrated.length <= maxBg) return;
    cleanHydrated.sort((a, b) => (a.lastUsedAt || 0) - (b.lastUsedAt || 0));
    const excess = cleanHydrated.length - maxBg;
    for (let i = 0; i < excess; i++) {
      this.dehydrateBuffer(cleanHydrated[i]);
    }
  }

  releaseBuffer(buf) {
    if (!buf) return;
    buf.singleBlameTimer?.cancel();
    buf.reviewTimer?.cancel();
    buf.changeDebounceTimer?.cancel();
    buf.syncDebounceTimer?.cancel();
    buf.saveNoticeTimer?.cancel();
    buf.largeJumpDebounceTimer?.cancel();
    buf.largeJumpDebounceTimer = null;
    buf.largeCacheSerial++;
    buf.largeWindowCache?.clear?.();
    try { buf.editor?.release(); } catch { /* ignore */ }
    buf.editor = null;
  }

  // ---- Native Zoom & Pop-Out ----

  expandZoomForBlame() {
    const p = this.livePane();
    if (!p || p.zoomed) return;
    const siblingCount = panes().filter(x => x.tab === p.tab).length;
    if (siblingCount > 1 && (this.width ?? 760) < 780) {
      this.zoomedByBlame = true;
      run('pane.zoom', { pane: p.pane });
    }
  }

  restoreZoomAfterBlame() {
    if (!this.zoomedByBlame) return;
    this.zoomedByBlame = false;
    const p = this.livePane();
    if (p?.zoomed) run('pane.zoom', { pane: p.pane });
  }

  toggleZoom() {
    const p = this.livePane();
    if (!p) return;
    this.zoomedByBlame = false;
    run('pane.zoom', { pane: p.pane });
  }

  popOutToTab(cx) {
    const dirty = this.anyDirtyBuffer();
    if (dirty) {
      this.activeBufferId = dirty.id;
      this.pendingAction = { type: 'pop-out', bufferId: dirty.id };
      cx.notify();
      return;
    }
    this.runPopOut(cx);
  }

  runPopOut(cx) {
    const snapshot = this.buildSessionSnapshot();
    const p = this.livePane();
    const siblingCount = p ? panes().filter(x => x.tab === p.tab).length : 0;
    if (this.buffers.length > 0) this.saveSpaceSession(this.targetSpace);
    this.skipSessionSave = true;
    this.clearTabSession();
    run('tab.new', {
      name: 'Files',
      space: this.targetSpace,
      mod: EDITOR_MOD,
      props: {
        sessionSnapshot: snapshot,
        showTree: snapshot.treeOpen,
        standaloneTab: true,
        targetSpace: this.targetSpace,
        excludePane: p?.pane ?? null,
        sourceTab: p?.tab ?? null,
      },
    });
    if (p && siblingCount > 1) {
      run('pane.close', { pane: p.pane });
    }
    cx?.notify?.();
  }

  // ---- Explorer Tree ----

  treeKey() {
    return JSON.stringify({ root: this.root, on: this.on });
  }

  isTreeContextCurrent(ctx) {
    return this.treeContext === ctx && this.treeKey() === ctx.key;
  }

  pollTick(cx) {
    if (this._closed) return;
    const w = window();
    const visible = w?.visible !== false;
    if (!visible) {
      this.windowActive = false;
      this.stopCursorTimer();
      this.stopPollTimer();
      return;
    }
    if (!this.isTabVisible()) {
      this.stopCursorTimer();
      const now = Date.now();
      this.inactiveSince ??= now;
      this.tabWasHidden = true;
      if (now - this.inactiveSince >= 60_000) {
        this.stopTreeWatch();
        this.fileWatch?.pending?.cancel();
        this.fileWatch = null;
        for (const buf of this.buffers) {
          if (!buf.dirty && !buf.loading) this.dehydrateBuffer(buf);
        }
        // Stay completely idle once dehydrated; render(cx) wakes this pane when the tab is re-selected.
        this.stopPollTimer();
        return;
      }
      this.ensurePollTimer(cx, 10_000);
      return;
    }
    this.inactiveSince = null;
    const active = w?.active !== false;
    const refocused = (active && this.windowActive === false) || this.tabWasHidden;
    this.windowActive = active;
    this.tabWasHidden = false;
    if (this.treeOpen) {
      this.refreshTreeIfDue(cx, { visible, active, refocused });
    }
    this.syncActiveBufferIfDue(cx, { visible, active, refocused });
    this.ensurePollTimer(cx, active ? 1000 : 2500);
  }

  refreshTreeIfDue(cx, winState = null) {
    if (!this.treeOpen) return;
    const visible = winState ? winState.visible : (window()?.visible !== false);
    const active = winState ? winState.active : (window()?.active !== false);
    const refocused = winState ? winState.refocused : (active && this.windowActive === false);
    if (!winState) this.windowActive = active;
    const ctx = this.treeContext;
    if (!ctx || !visible) return;
    if (refocused && (ctx.dirtyAt || !ctx.watch)) ctx.catchUp = true;
    if (!active || this.treeLoading) return;
    const now = Date.now();
    if (ctx.catchUp || (ctx.dirtyAt && now >= ctx.watchAt) || now >= ctx.pollAt) {
      this.refreshTree(cx, false);
    }
  }

  // ---- External File Sync (Local watchFolder + Refocus + Remote Stat Poll) ----

  syncActiveFileWatch(cx) {
    const buf = this.activeBuffer();
    if (this._closed || !buf || buf.on || buf.largeMode || !buf.target?.dir) {
      this.fileWatch?.pending?.cancel();
      this.fileWatch = null;
      return;
    }
    const dir = buf.target.dir;
    if (this.fileWatch?.dir === dir) return;
    this.fileWatch?.pending?.cancel();
    const watch = { dir, pending: null };
    this.fileWatch = watch;
    cx?.spawn?.(async cx => {
      try {
        while (!this._closed && this.fileWatch === watch) {
          watch.pending = watchFolder(dir);
          const paths = await watch.pending;
          if (!paths?.length || this._closed || this.fileWatch !== watch) continue;
          if (window()?.visible === false) continue;
          const activeBuf = this.activeBuffer();
          if (activeBuf && !activeBuf.on && watchBatchMatchesFile(paths, activeBuf.path, dir)) {
            this.scheduleExternalSync(activeBuf, cx, 100);
          }
        }
      } catch {
        if (this.fileWatch === watch) this.fileWatch = null;
      }
    });
  }

  scheduleExternalSync(buf, cx, delay = 100) {
    if (!buf || this._closed) return;
    const serial = buf.serial;
    buf.syncDebounceTimer?.cancel();
    buf.syncDebounceTimer = cx.timer.after(delay, cx => {
      buf.syncDebounceTimer = null;
      if (this._closed || serial !== buf.serial || !this.buffers.includes(buf)) return;
      this.checkBufferExternalChange(buf, cx);
    });
  }

  syncActiveBufferIfDue(cx, { visible, active, refocused }) {
    if (!visible || this._closed) return;
    const buf = this.activeBuffer();
    if (!buf || buf.largeMode || buf.text === null || buf.loading || buf.saving) return;
    const now = Date.now();
    if (refocused) {
      if (!buf.syncInFlight) this.checkBufferExternalChange(buf, cx);
      if (!buf.on && buf.gitDir) this.checkLocalGitHead(buf, cx);
      return;
    }
    if (!active) return;
    if (!buf.syncInFlight && now >= (buf.nextSyncAt || 0)) {
      this.checkBufferExternalChange(buf, cx);
    }
    if (!buf.on && buf.gitDir && !buf.gitHeadCheckInFlight && now >= (buf.nextGitHeadCheckAt || 0)) {
      this.checkLocalGitHead(buf, cx);
    }
  }

  seedRemoteStatSig(buf, serial, cx) {
    if (!buf?.on || !buf.path) return;
    cx?.spawn?.(async () => {
      const stat = await probeRemoteFileStat(buf.path, buf.on, {
        exec,
        gitDir: buf.gitDir,
        gitCommonDir: buf.gitCommonDir,
      });
      if (this._closed || serial !== buf.serial || !this.buffers.includes(buf)) return;
      if (stat.kind === 'stat') buf.remoteStatSig = stat.sig;
      if (stat.gitSig && buf.gitHeadSig === null) buf.gitHeadSig = stat.gitSig;
    });
  }

  checkLocalGitHead(buf, cx) {
    if (this._closed || !buf || buf.on || buf.largeMode || !buf.gitDir || buf.text === null || buf.loading || buf.saving || buf.gitHeadCheckInFlight) return;
    const serial = buf.serial;
    buf.gitHeadCheckInFlight = true;
    cx?.spawn?.(async cx => {
      try {
        const sig = await readLocalGitHeadSig(buf.gitDir, buf.gitCommonDir, { readTextFile });
        if (this._closed || serial !== buf.serial || !this.buffers.includes(buf) || buf.saving || buf.largeMode) return;
        if (sig) this.handleGitHeadSig(buf, sig, cx);
      } finally {
        if (this.buffers.includes(buf)) {
          buf.gitHeadCheckInFlight = false;
          buf.nextGitHeadCheckAt = Date.now() + LOCAL_GIT_HEAD_INTERVAL_MS;
        }
      }
    });
  }

  handleGitHeadSig(buf, nextSig, cx, { blameAlreadyTriggered = false } = {}) {
    if (!buf || buf.largeMode || !nextSig) return;
    if (buf.gitHeadSig === null) {
      buf.gitHeadSig = nextSig;
      return;
    }
    if (buf.gitHeadSig === nextSig) return;
    buf.gitHeadSig = nextSig;
    if (this.treeContext) {
      this.treeContext.dirtyAt = Date.now() + 1;
    }
    if (buf.dirty) {
      buf.gitHeadStale = true;
      return;
    }
    buf.gitHeadStale = false;
    this.refreshBufferGitInfo(buf, cx, { blameAlreadyTriggered });
  }

  refreshBufferGitInfo(buf, cx, { blameAlreadyTriggered = false, forceBlame = false } = {}) {
    if (this._closed || !buf?.target || buf.largeMode || buf.loading || buf.saving) return;
    if (buf.gitRefreshInFlight) {
      buf.gitHeadStale = true;
      return;
    }
    buf.gitHeadStale = false;
    const serial = buf.serial;
    const prevCommit = buf.gitCommit;
    const prevSha = prevCommit?.committed ? prevCommit.sha : null;
    buf.gitRefreshInFlight = true;
    cx?.spawn?.(async cx => {
      try {
        const result = await exec('git', [
          ...GIT_READ_FLAGS, 'log', '-n', '1', '--format=%H%x1f%an%x1f%ar%x1f%s', '--', buf.target.name,
        ], { cwd: buf.target.dir, on: buf.on, timeout: 5000 });
        if (this._closed || serial !== buf.serial || !this.buffers.includes(buf)) return;
        const nextCommit = result.code === 0 ? parseCommitInfo(result.stdout) : null;
        if (result.code === 0) buf.inGitRepo = true;
        buf.gitCommit = nextCommit;
        const nextSha = nextCommit?.committed ? nextCommit.sha : null;
        const fileCommitChanged = prevSha !== nextSha || (prevCommit === null && nextCommit !== null);
        if (!buf.dirty) {
          const canFullBlame = this.blameMode
            || (!buf.on && buf.lineOffsets.length <= MAX_FULL_BLAME_LINES && (buf.text?.length ?? 0) <= MAX_FULL_BLAME_BYTES);
          if (!blameAlreadyTriggered && (forceBlame || fileCommitChanged || (this.blameMode && !buf.blameData))) {
            if (canFullBlame) {
              this.loadFullBlame(buf, serial, cx, true);
            } else {
              buf.blameData = null;
              buf.blameFallbackSingle = true;
              this.loadSingleLineBlame(buf, buf.cursorLine, serial, cx);
            }
          } else if (blameAlreadyTriggered && buf.blameFallbackSingle && fileCommitChanged) {
            buf.blameData = null;
            this.loadSingleLineBlame(buf, buf.cursorLine, serial, cx);
          }
        }
        if (nextCommit?.committed) this.scheduleReviewLookup(buf, cx, 50);
        cx.notify();
      } catch {
        // Non-fatal: keep existing git info on transient exec error.
      } finally {
        if (this.buffers.includes(buf)) {
          buf.gitRefreshInFlight = false;
          if (buf.gitHeadStale && !buf.dirty && !this._closed && serial === buf.serial) {
            buf.gitHeadStale = false;
            this.refreshBufferGitInfo(buf, cx);
          }
        }
      }
    });
  }

  applyExternalReload(buf, diskText, cx) {
    if (!buf || !buf.editor) return;
    buf.changeDebounceTimer?.cancel();
    buf.changeDebounceTimer = null;

    let oldRange = { start: 0, end: 0 };
    try { oldRange = buf.editor.selected_range() ?? oldRange; } catch { /* ignore */ }
    const newLineOffsets = buildLineOffsets(diskText);
    const remapped = remapCursorRange(buf.text ?? '', buf.lineOffsets, oldRange, diskText, newLineOffsets);

    buf.savedText = diskText;
    buf.text = diskText;
    buf.lineOffsets = newLineOffsets;
    buf.cursorLine = remapped.cursorLine;
    buf.dirty = false;
    buf.externalChange = false;
    buf.externalDiskText = null;
    buf.dismissedExternalText = null;
    buf.deletedOnDisk = false;
    buf.dismissedDeleted = false;
    buf.saveConflict = false;
    buf.saveError = null;
    buf.recoverableDraft = null;

    buf.suppressEditorChange = true;
    try {
      buf.editor.set_value(diskText);
      buf.editor.set_selected_range({ start: remapped.start, end: remapped.end });
    } catch { /* ignore */ }
    finally {
      buf.suppressEditorChange = false;
    }

    this.updateDraftFor(buf, cx, diskText);
    if (this.pendingAction?.bufferId === buf.id) this.pendingAction = null;

    if (this.findOpen && this.activeBufferId === buf.id) {
      this.recomputeFind(cx, { text: diskText, jump: false, skipNotify: true });
    }
    if (buf.inGitRepo && buf.target) {
      if (this.blameMode && this.activeBufferId === buf.id) {
        this.loadFullBlame(buf, buf.serial, cx, true);
      } else if (buf.blameData && !buf.blameFallbackSingle
        && buf.lineOffsets.length <= MAX_FULL_BLAME_LINES && diskText.length <= MAX_FULL_BLAME_BYTES) {
        this.loadFullBlame(buf, buf.serial, cx, false);
      }
    }
    if (this.treeContext && !this.treeContext.watch) {
      this.treeContext.dirtyAt = Date.now() + 1;
    }

    if (this.activeBufferId === buf.id) {
      const serial = buf.serial;
      buf.saveNotice = '已同步';
      buf.saveNoticeTimer?.cancel();
      buf.saveNoticeTimer = cx.timer.after(1800, cx => {
        if (serial === buf.serial && this.buffers.includes(buf) && buf.saveNotice === '已同步') {
          buf.saveNotice = null;
          cx.notify();
        }
      });
    }
    cx.notify();
  }

  checkBufferExternalChange(buf, cx) {
    if (this._closed || !buf || buf.largeMode || buf.text === null || buf.loading || buf.saving || buf.syncInFlight) return;
    const serial = buf.serial;
    const started = Date.now();
    buf.syncInFlight = true;

    cx.spawn(async cx => {
      let backoffMs = null;
      try {
        let diskText;
        let nextRemoteSig;
        let remoteGitSig = null;
        if (buf.on) {
          const stat = await probeRemoteFileStat(buf.path, buf.on, {
            exec,
            gitDir: buf.gitDir,
            gitCommonDir: buf.gitCommonDir,
          });
          if (this._closed || serial !== buf.serial || !this.buffers.includes(buf) || buf.saving) return;
          if (stat.kind === 'error') {
            backoffMs = Math.min(MAX_SYNC_BACKOFF_MS, Math.max(REMOTE_SYNC_INTERVAL_MS * 2, (Date.now() - started) * 3));
            return;
          }
          remoteGitSig = stat.gitSig ?? null;
          if (stat.kind === 'stat' && buf.remoteStatSig !== null && stat.sig === buf.remoteStatSig) {
            if (remoteGitSig) this.handleGitHeadSig(buf, remoteGitSig, cx);
            return;
          }
          if (stat.kind === 'missing') {
            diskText = null;
            nextRemoteSig = null;
          } else {
            diskText = await readTextFile(buf.path, { on: buf.on });
            nextRemoteSig = stat.kind === 'stat' ? stat.sig : null;
          }
        } else {
          diskText = await readTextFile(buf.path, { on: null });
        }

        if (this._closed || serial !== buf.serial || !this.buffers.includes(buf) || buf.saving) return;
        if (buf.on && nextRemoteSig !== undefined) buf.remoteStatSig = nextRemoteSig;

        let liveText = buf.text;
        if (buf.editor) {
          try { liveText = buf.editor.value(); } catch { /* ignore */ }
        }
        const liveDirty = buf.dirty || (buf.savedText !== null && liveText !== buf.savedText);
        const decision = classifyDiskChange({
          savedText: buf.savedText,
          currentText: liveText,
          dirty: liveDirty,
          diskText,
          dismissedExternalText: buf.dismissedExternalText,
        });

        if (decision.action === 'noop') {
          if (buf.deletedOnDisk || buf.externalChange || buf.externalDiskText !== null) {
            buf.deletedOnDisk = false;
            buf.dismissedDeleted = false;
            buf.externalChange = false;
            buf.externalDiskText = null;
            cx.notify();
          }
        } else if (decision.action === 'deleted') {
          buf.externalChange = false;
          buf.externalDiskText = null;
          if (!buf.dismissedDeleted && !buf.deletedOnDisk) {
            buf.deletedOnDisk = true;
            cx.notify();
          }
        } else if (decision.action === 'binary') {
          buf.deletedOnDisk = false;
          if (!buf.saveError) {
            buf.saveError = '磁盘上的文件已变为二进制格式，无法自动同步';
            cx.notify();
          }
        } else if (decision.action === 'auto-reload') {
          this.applyExternalReload(buf, diskText, cx);
        } else if (decision.action === 'converged') {
          buf.savedText = diskText;
          buf.text = diskText;
          buf.lineOffsets = buildLineOffsets(diskText);
          buf.dirty = false;
          buf.externalChange = false;
          buf.externalDiskText = null;
          buf.dismissedExternalText = null;
          buf.deletedOnDisk = false;
          buf.dismissedDeleted = false;
          buf.saveConflict = false;
          buf.saveError = null;
          buf.recoverableDraft = null;
          this.updateDraftFor(buf, cx, diskText);
          if (this.pendingAction?.bufferId === buf.id) this.pendingAction = null;
          cx.notify();
        } else if (decision.action === 'keep-dismissed') {
          buf.deletedOnDisk = false;
          buf.dismissedDeleted = false;
          buf.externalDiskText = diskText;
        } else if (decision.action === 'conflict') {
          buf.deletedOnDisk = false;
          buf.dismissedDeleted = false;
          buf.externalChange = true;
          buf.externalDiskText = diskText;
          cx.notify();
        }
        if (remoteGitSig) {
          this.handleGitHeadSig(buf, remoteGitSig, cx, {
            blameAlreadyTriggered: decision.action === 'auto-reload',
          });
        }
      } catch {
        // Non-fatal: transient read/network error; back off and retry on next due tick.
        backoffMs = Math.min(MAX_SYNC_BACKOFF_MS, Math.max(REMOTE_SYNC_INTERVAL_MS * 2, (Date.now() - started) * 3));
      } finally {
        if (this.buffers.includes(buf)) {
          buf.syncInFlight = false;
          const duration = Date.now() - started;
          const interval = backoffMs ?? (buf.on
            ? Math.min(MAX_SYNC_BACKOFF_MS, Math.max(REMOTE_SYNC_INTERVAL_MS, duration * 3))
            : (this.fileWatch?.dir === buf.target?.dir ? LOCAL_WATCH_FALLBACK_INTERVAL_MS : LOCAL_NOWATCH_INTERVAL_MS));
          buf.nextSyncAt = Date.now() + interval;
        }
      }
    });
  }

  stopTreeWatch(ctx = this.treeContext) {
    if (!ctx?.watch) return;
    const prev = ctx.watch;
    ctx.watch = null;
    prev.pending?.cancel();
  }

  computeTreeFingerprint() {
    const parts = [this.treeError ?? '', this.treeLimited ? '1' : '0'];
    for (const [dir, list] of this.treeEntries) {
      parts.push(`D:${dir}:${list.map(e => `${e.dir ? 1 : 0}${e.name}`).join(',')}`);
    }
    const markKeys = Object.keys(this.treeMarks || {}).sort();
    for (const k of markKeys) parts.push(`M:${k}=${this.treeMarks[k]}`);
    return parts.join('\n');
  }

  watchTreeRoot(root, ctx, cx) {
    if (this._closed || !this.treeOpen || ctx.on || ctx.watch?.root === root) return;
    this.stopTreeWatch(ctx);
    const watch = { root };
    ctx.watch = watch;
    cx.spawn(async cx => {
      try {
        while (!this._closed && this.treeOpen && this.treeContext === ctx && ctx.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (!this._closed && this.treeOpen && paths.length && ctx.watch === watch && this.isTreeContextCurrent(ctx)) {
            const hasRelevant = paths.some(p => !String(p).includes('/.git/objects/'));
            if (!hasRelevant) continue;
            await cx.sleep(350);
            if (this._closed || !this.treeOpen || ctx.watch !== watch || !this.isTreeContextCurrent(ctx)) break;
            if (!this.isTabVisible()) continue;
            ctx.dirtyAt = Date.now() + 1;
            this.refreshTreeIfDue(cx);
          }
        }
      } catch {
        if (ctx.watch === watch) ctx.watch = null;
      }
    });
  }

  async loadTreeFolder(path, ctx) {
    const entries = await listDirectory(path ? under(ctx.root, path) : ctx.root, ctx.on, { exec, window, settings });
    if (!this.isTreeContextCurrent(ctx) || (path && !this.treeFolders.has(path))) return;
    const used = [...this.treeEntries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    const bounded = entries
      .slice(0, Math.max(0, Math.min(PER_FOLDER_LIMIT, TOTAL_ENTRIES_LIMIT - used)))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    this.treeEntries.set(path, bounded);
    this.invalidateFlatTree();
    if (entries.length > PER_FOLDER_LIMIT || used + entries.length > TOTAL_ENTRIES_LIMIT) {
      this.treeLimited = true;
    }
  }

  invalidateFlatTree() {
    this.flatTreeDirty = true;
    this.treeRevision = (this.treeRevision ?? 0) + 1;
  }

  getFlatTreeRows() {
    if (
      !this.flatTreeDirty
      && this._flatEntriesRef === this.treeEntries
      && this._flatFoldersRef === this.treeFolders
      && this._flatMarksRef === this.treeMarks
      && this._flatRoot === this.root
      && this._flatOn === this.on
    ) {
      return this.flatTreeRows;
    }
    const out = [];
    const byRel = new Map();
    const byAbs = new Map();
    const marks = this.treeMarks;
    const isMap = marks instanceof Map;
    const walk = (prefix, depth) => {
      if (out.length >= TOTAL_ENTRIES_LIMIT || depth > 40) return;
      const list = this.treeEntries?.get(prefix) ?? [];
      for (const entry of list) {
        if (out.length >= TOTAL_ENTRIES_LIMIT) break;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const abs = under(this.root, rel);
        const open = Boolean(entry.dir && this.treeFolders?.has(rel));
        const mark = isMap ? (marks.get(abs) ?? marks.get(rel)) : marks?.[abs];
        const row = { rel, abs, name: entry.name, dir: Boolean(entry.dir), depth, open, mark: mark || null };
        const idx = out.length;
        out.push(row);
        byRel.set(rel, row);
        const normAbs = abs === '/' ? '/' : abs.replace(/\/+$/, '');
        if (!byAbs.has(normAbs)) byAbs.set(normAbs, idx);
        if (open) walk(rel, depth + 1);
      }
    };
    walk('', 0);
    this.flatTreeRows = out;
    this.treeRowByRel = byRel;
    this.treeIndexByAbs = byAbs;
    this.flatTreeDirty = false;
    this._flatEntriesRef = this.treeEntries;
    this._flatFoldersRef = this.treeFolders;
    this._flatMarksRef = this.treeMarks;
    this._flatRoot = this.root;
    this._flatOn = this.on;
    return out;
  }

  refreshTree(cx, forceReset = false, { revealPath = null } = {}) {
    const nextKey = this.treeKey();
    const visiting = forceReset || nextKey !== this.treeContext?.key;
    if (visiting) {
      this.stopTreeWatch();
      this.treeContext = { key: nextKey, root: this.root, on: this.on, dirtyAt: 0 };
      this.treeEntries = new Map();
      this.treeFolders = new Set();
      this.treePending = new Set();
      this.treeMarks = {};
      this.treeError = null;
      this.treeLimited = false;
      this.treeLoading = false;
      this.invalidateFlatTree();
    }
    const revealAncestors = revealPath ? ancestorFolders(this.root, revealPath) : null;
    if (revealAncestors) {
      for (const folder of revealAncestors) this.treeFolders.add(folder);
      this.invalidateFlatTree();
    }
    const revealSerial = revealPath ? ++this.revealSerial : null;
    const ctx = this.treeContext;
    const now = Date.now();
    if (!ctx?.root) {
      if (ctx) { ctx.catchUp = false; ctx.dirtyAt = 0; ctx.pollAt = now + 10000; }
      return;
    }
    if (this.treeLoading) return;
    if (ctx.catchUp && !ctx.dirtyAt) ctx.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : ctx.dirtyAt || (ctx.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || ctx.catchUp,
      allowInactive: visiting,
    };
    ctx.catchUp = false;
    ctx.pollAt = ctx.watchAt = now + 10000;
    this.treeLoading = true;
    this.treeLimited = false;

    cx.spawn(async cx => {
      let changed = visiting || Boolean(revealPath);
      try {
        this.watchTreeRoot(ctx.root, ctx, cx);
        const dirtyAtListing = ctx.dirtyAt;
        const targets = ['', ...this.treeFolders];
        for (let i = 0; i < targets.length; i += 6) {
          if (!this.isTreeContextCurrent(ctx)) return;
          await Promise.all(targets.slice(i, i + 6).map(path => this.loadTreeFolder(path, ctx)));
        }
        if (!this.isTreeContextCurrent(ctx)) return;
        if (revealPath) {
          cx.notify();
          this.scrollTreeToPath(revealPath, cx, revealSerial);
        }
        if (ctx.gitRoot === undefined) {
          const top = await exec('git', [...GIT_READ_FLAGS, 'rev-parse', '--show-toplevel'], { cwd: ctx.root, on: ctx.on }).catch(() => null);
          if (!this.isTreeContextCurrent(ctx)) return;
          ctx.gitRoot = top?.code === 0 ? top.stdout.trim() : null;
        }
        const marks = {};
        let covered = dirtyAtListing;
        if (ctx.gitRoot) {
          const gitRoot = ctx.gitRoot;
          const scan = await sharedRepoStatus(gitRoot, ctx.on, request, cx, () => this.treeContext === ctx, { exec, window });
          if (!scan || !this.isTreeContextCurrent(ctx)) return;
          const { status, started, pollAt, watchAt } = scan;
          ctx.lastStatus = started;
          ctx.pollAt = pollAt;
          ctx.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) ctx.catchUp = true;
          if (status?.code === 0) {
            for (const entry of status.stdout.split('\0').filter(Boolean).slice(0, TOTAL_ENTRIES_LIMIT)) {
              const xy = entry.slice(0, 2);
              marks[under(gitRoot, entry.slice(3))] = xy === '??' || xy.includes('A') ? 'A' : xy.includes('U') ? 'U' : xy.includes('D') ? 'D' : 'M';
            }
          }
        } else {
          ctx.watchAt = Date.now() + 800;
        }
        if (!this.isTreeContextCurrent(ctx)) return;
        if (ctx.dirtyAt <= covered) ctx.dirtyAt = 0;
        this.treeMarks = marks;
        this.treeError = null;
        this.invalidateFlatTree();
        const fp = this.computeTreeFingerprint();
        if (fp !== this.lastTreeFingerprint) {
          this.lastTreeFingerprint = fp;
          changed = true;
        }
      } catch (e) {
        if (this.isTreeContextCurrent(ctx)) {
          this.treeError = String(e);
          changed = true;
        }
      } finally {
        if (this.treeContext === ctx) {
          this.treeLoading = false;
          if (changed) cx.notify();
        }
      }
    });
  }

  scrollTreeToPath(targetPath, cx, expectedSerial = this.revealSerial) {
    if (!this.treeOpen || !targetPath || !this.treeScroll) return;
    const normTarget = targetPath === '/' ? '/' : targetPath.replace(/\/+$/, '');
    this.getFlatTreeRows();
    const idx = this.treeIndexByAbs.get(normTarget) ?? findTreeRowIndex(this.treeEntries, this.treeFolders, this.root, targetPath);
    if (idx < 0) return;
    cx.timer.after(20, () => {
      if (expectedSerial !== this.revealSerial || !this.treeOpen || !this.treeScroll) return;
      this.getFlatTreeRows();
      const liveIdx = this.treeIndexByAbs.get(normTarget) ?? findTreeRowIndex(this.treeEntries, this.treeFolders, this.root, targetPath);
      if (liveIdx >= 0) {
        try { this.treeScroll.scroll_to_item(liveIdx); } catch { /* ignore */ }
      }
    });
  }

  revealFileInTree(buf, cx) {
    if (!this.treeOpen || !buf?.path) return;
    const sameMachine = (buf.on ?? null) === (this.on ?? null);
    const ancestors = sameMachine ? ancestorFolders(this.root, buf.path) : null;
    if (!sameMachine || ancestors === null) {
      this.on = buf.on ?? null;
      this.root = normalizeAbsPath(parentDirOf(buf.path) || '/');
      this.syncRootContext();
      this.refreshTree(cx, true, { revealPath: buf.path });
      return;
    }
    if (!this.treeContext || this.treeKey() !== this.treeContext.key) {
      this.refreshTree(cx, false, { revealPath: buf.path });
      return;
    }
    for (const folder of ancestors) this.treeFolders.add(folder);
    this.invalidateFlatTree();
    const missing = ['', ...ancestors].filter(path => !this.treeEntries.has(path));
    const serial = ++this.revealSerial;
    if (!missing.length) {
      cx.notify();
      this.scrollTreeToPath(buf.path, cx, serial);
      return;
    }
    const ctx = this.treeContext;
    cx.notify();
    cx.spawn(async cx => {
      try {
        for (let i = 0; i < missing.length; i += 6) {
          if (!this.isTreeContextCurrent(ctx) || serial !== this.revealSerial) return;
          await Promise.all(missing.slice(i, i + 6).map(path => this.loadTreeFolder(path, ctx)));
        }
        if (!this.isTreeContextCurrent(ctx) || serial !== this.revealSerial) return;
        cx.notify();
        this.scrollTreeToPath(buf.path, cx, serial);
      } catch (e) {
        if (this.isTreeContextCurrent(ctx)) {
          this.treeError = String(e);
          cx.notify();
        }
      }
    });
  }

  toggleTreeFolder(path, cx) {
    if (this.treeFolders.has(path)) {
      for (const folder of [...this.treeFolders]) {
        if (folder === path || folder.startsWith(`${path}/`)) {
          this.treeFolders.delete(folder);
          this.treeEntries.delete(folder);
        }
      }
      this.invalidateFlatTree();
      cx.notify();
      return;
    }
    this.treeFolders.add(path);
    this.invalidateFlatTree();
    if (!this.treeEntries.has(path) && !this.treePending.has(path)) {
      const ctx = this.treeContext;
      this.treePending.add(path);
      cx.spawn(async cx => {
        try { await this.loadTreeFolder(path, ctx); }
        catch (e) { if (this.isTreeContextCurrent(ctx)) this.treeError = String(e); }
        finally {
          if (this.treeContext === ctx) this.treePending.delete(path);
          cx.notify();
        }
      });
    }
    cx.notify();
  }

  toggleExplorer(cx) {
    this.treeOpen = !this.treeOpen;
    if (this.treeOpen) {
      const active = this.activeBuffer();
      if (active?.path) {
        this.revealFileInTree(active, cx);
      } else if (!this.treeContext || !this.treeEntries.size) {
        this.refreshTree(cx, false);
      } else if (this.treeContext?.root && !this.treeContext.on) {
        this.watchTreeRoot(this.treeContext.root, this.treeContext, cx);
      }
    } else {
      this.stopTreeWatch();
    }
    cx.notify();
  }

  // ---- Multi-File Buffer Open / Switch / Close ----

  rememberQuickOpen(request, path, on) {
    const entry = openedRecentFile(request, path, on);
    if (!entry) return;
    const prev = shared(RECENT_FILES_KEY);
    if (Array.isArray(prev) && prev.length > 0) {
      const top = prev[0];
      if (top && (top.on ?? null) === (entry.on ?? null) && top.space === entry.space
        && top.root === entry.root && top.path === entry.path) {
        return;
      }
    }
    setShared(RECENT_FILES_KEY, rememberRecentFile(prev, entry));
  }

  openBuffer(req, cx) {
    if (!req?.path) return;
    const absolute = normalizeAbsPath(req.path);
    const on = req.on !== undefined ? (req.on ?? null) : this.on;
    if (req.cwd && !this.buffers.length) {
      this.root = normalizeAbsPath(req.cwd);
      this.on = on;
    }
    if (req.showTree) {
      this.treeOpen = true;
    }

    const key = bufferKey(on, absolute);
    const existing = this.buffers.find(b => b.key === key);
    if (existing) {
      existing.lastUsedAt = Date.now();
      this.activeBufferId = existing.id;
      this.pendingAction = null;
      this.evictExcessHydratedBuffers();
      if (this.isBufferDehydrated(existing)) {
        if (req.line != null && Number(req.line) >= 1) existing.cursorLine = Number(req.line);
        if (req.blame && !this.blameMode) {
          this.blameMode = true;
          this.expandZoomForBlame();
        }
        if (this.treeOpen) this.revealFileInTree(existing, cx);
        this.syncPaneTitle();
        this.loadBufferContent(existing, req, cx);
        cx.notify();
        return;
      }
      this.rememberQuickOpen(req, existing.path, existing.on);
      if (existing.largeMode) {
        if (this.blameMode) {
          this.blameMode = false;
          this.restoreZoomAfterBlame();
        }
        this.syncFindForActiveBuffer(cx);
        if (req.focus !== false) {
          if (this.findOpen) this.findInput?.focus();
          else existing.editor?.focus();
        }
        if (this.treeOpen) this.revealFileInTree(existing, cx);
        this.syncActiveFileWatch(cx);
        this.saveSpaceSession();
        this.syncPaneTitle();
        cx.notify();
        return;
      }
      if (req.line != null && Number(req.line) >= 1 && existing.editor) {
        const text = existing.text ?? '';
        existing.cursorLine = Math.max(1, Math.min(existing.lineOffsets.length, Number(req.line)));
        existing.editor.set_selected_range(matchRange(text, Number(req.line), Number(req.column ?? req.col) || 1));
        this.syncEstViewportForLine(existing, existing.cursorLine);
        this.onCursorLineChanged(existing, cx);
      }
      if (req.blame && !this.blameMode) {
        this.enterBlameMode(cx);
      } else if (req.focus !== false) {
        if (this.findOpen) this.findInput?.focus();
        else if (this.blameMode) this.blameHandle.focus();
        else existing.editor?.focus();
      }
      if (this.findOpen) {
        this.syncFindForActiveBuffer(cx);
      }
      if (this.treeOpen) this.revealFileInTree(existing, cx);
      this.syncActiveFileWatch(cx);
      this.checkBufferExternalChange(existing, cx);
      this.saveSpaceSession();
      this.syncPaneTitle();
      cx.notify();
      return;
    }

    // Evict oldest clean, unpinned, non-active buffer if at cap.
    if (this.buffers.length >= MAX_BUFFERS) {
      const victimIdx = this.buffers.findIndex(b => !b.dirty && !b.pinned && b.id !== this.activeBufferId);
      if (victimIdx >= 0) {
        const [victim] = this.buffers.splice(victimIdx, 1);
        this.releaseBuffer(victim);
      } else {
        notify({ title: `已达到 ${MAX_BUFFERS} 个文件标签上限`, body: '请先取消固定或保存并关闭部分标签页后再打开新文件', level: 'warning' });
        cx.notify();
        return;
      }
    }

    const buf = createBuffer({ ...req, path: absolute, on }, this.root);
    this.buffers.push(buf);
    this.activeBufferId = buf.id;
    this.evictExcessHydratedBuffers();
    this.pendingAction = null;
    if (req.blame) {
      this.blameMode = true;
      this.expandZoomForBlame();
    } else if (this.blameMode) {
      this.blameMode = false;
      this.restoreZoomAfterBlame();
    }
    if (this.treeOpen) this.revealFileInTree(buf, cx);
    this.saveSpaceSession();
    this.syncPaneTitle();
    this.loadBufferContent(buf, req, cx);
    cx.notify();
  }

  loadBufferContent(buf, req, cx) {
    const serial = ++buf.serial;
    buf.loading = true;
    buf.error = null;
    buf.gitCommitLoading = Boolean(buf.target);
    const shouldFocus = req ? req.focus !== false : true;

    cx.spawn(async cx => {
      try {
        const text = await readTextFile(buf.path, { on: buf.on });
        if (serial !== buf.serial || !this.buffers.includes(buf)) return;
        if (text === null) throw new Error('文件已不存在');
        if (text.includes('\0')) throw new Error('二进制文件不支持预览');

        buf.text = text;
        buf.savedText = text;
        buf.dirty = false;
        buf.loading = false;
        buf.error = null;
        if (buf.largeMode) {
          buf.largeMode = false;
          buf.largeEditMode = 'readonly';
          buf.largeEditPreparing = false;
          buf.largeEditConfirmFull = false;
          buf.largeEditBaseFileSha = '';
          buf.largeEditBaseSig = '';
          buf.largeEditBaseWindowSha = '';
          buf.largeEditBaseSize = 0;
          buf.largeStat = null;
          buf.largeWindow = null;
          buf.largeWindowCache?.clear?.();
          buf.largeCacheSerial++;
          if (buf.largeCacheStatus === 'loading') {
            buf.largeCacheStatus = 'none';
            buf.largeCacheProgress = null;
          }
          buf.largeSearchMatches = [];
          buf.largeSearchIndex = -1;
          buf.largeSearchOpen = false;
          buf.largeReadNotice = null;
          buf.largeJumpError = null;
          buf._largeEditorReadonly = undefined;
        }
        buf.externalChange = false;
        buf.externalDiskText = null;
        buf.dismissedExternalText = null;
        buf.deletedOnDisk = false;
        buf.dismissedDeleted = false;
        buf.saveConflict = false;
        buf.saveError = null;
        buf.remoteStatSig = null;
        buf.gitHeadSig = null;
        buf.gitHeadStale = false;
        buf.gitHeadCheckInFlight = false;
        buf.gitRefreshInFlight = false;
        buf.nextSyncAt = Date.now() + (buf.on ? REMOTE_SYNC_INTERVAL_MS : LOCAL_WATCH_FALLBACK_INTERVAL_MS);
        buf.nextGitHeadCheckAt = Date.now() + LOCAL_GIT_HEAD_INTERVAL_MS;
        if (buf.target) {
          const knownRoot = this.treeContext?.on === buf.on ? this.treeContext?.gitRoot ?? null : null;
          const cachedGit = lookupDirOrRepoCache(GIT_DIR_CACHE, buf.on, buf.target.dir, knownRoot);
          if (cachedGit.hit && cachedGit.value) {
            buf.gitDir = cachedGit.value.gitDir;
            buf.gitCommonDir = cachedGit.value.gitCommonDir;
            buf.inGitRepo = true;
          }
        }
        buf.lineOffsets = buildLineOffsets(text);
        buf.cursorLine = Math.max(1, Math.min(buf.lineOffsets.length, buf.cursorLine));
        buf.lastUsedAt = Date.now();
        buf.recoverableDraft = lookupRecoverableDraft(this.drafts, buf.on, buf.path, text);
        if (!buf.recoverableDraft && this.draftsLoaded) this.attachRecoverableDraft(buf, cx);

        const t = theme();
        buf.editor?.release();
        buf.editor = EditorState.new({
          language: editorLanguageFor(buf.path),
          readonly: false,
          value: text,
          font_family: settings().font_family,
          font_size: Math.min(14, Math.max(11, Number(settings().font_size) || 12)),
          soft_wrap: buf.softWrap,
          tab_size: buf.tabSize,
          syntax: editorSyntax(t),
        });
        buf.editor.on('change', (_ev, cx) => this.handleBufferEditorChange(buf, cx));
        buf.editor.on('focus', (_ev, cx) => this.startCursorTimer(cx));
        buf.editor.on('blur', () => this.stopCursorTimer());
        this.evictExcessHydratedBuffers();
        this.rememberQuickOpen(req, buf.path, buf.on);

        if (req?.line != null && Number(req.line) >= 1) {
          buf.editor.set_selected_range(matchRange(text, Number(req.line), Number(req.column ?? req.col) || 1));
          buf.estViewport = null;
          this.syncEstViewportForLine(buf, Number(req.line));
        } else {
          buf.editor.set_selected_range({ start: 0, end: 0 });
          buf.estViewport = null;
          this.syncEstViewportForLine(buf, 1);
        }

        if (this.activeBufferId === buf.id) {
          this.syncActiveFileWatch(cx);
          if (shouldFocus && this.findOpen) this.findInput?.focus();
          else if (shouldFocus && !this.blameMode) buf.editor.focus();
          if (this.findOpen) {
            this.recomputeFind(cx, { text, skipNotify: true });
          }
        }
        if (buf.on) this.seedRemoteStatSig(buf, serial, cx);

        if (buf.target) {
          // For remote SSH files, use lightweight single-line blame by default so opening a file
          // shows status-bar blame faster without running full-file `git blame --porcelain` over SSH;
          // entering full Blame mode upgrades on demand.
          const canEagerFull = !buf.on && buf.lineOffsets.length <= MAX_FULL_BLAME_LINES && text.length <= MAX_FULL_BLAME_BYTES;
          if (this.blameMode || canEagerFull) {
            this.loadFullBlame(buf, serial, cx, this.blameMode);
          } else {
            buf.blameFallbackSingle = true;
            this.loadSingleLineBlame(buf, buf.cursorLine, serial, cx);
          }
        }
      } catch (error) {
        if (serial === buf.serial && this.buffers.includes(buf)) {
          if (looksLikeTooLargeError(error) && !this._closed) {
            this.enterLargeFileMode(buf, req, serial, cx);
            return;
          }
          buf.editor?.release();
          buf.editor = null;
          buf.loading = false;
          buf.error = `无法预览（上限 1 MiB）：${error}`;
        }
      } finally {
        if (serial === buf.serial && this.buffers.includes(buf) && !buf.largeMode) cx.notify();
      }
    });

    if (buf.target) {
      cx.spawn(async cx => {
        try {
          const result = await exec('git', [
            ...GIT_READ_FLAGS, 'log', '-n', '1', '--format=%H%x1f%an%x1f%ar%x1f%s', '--', buf.target.name,
          ], { cwd: buf.target.dir, on: buf.on, timeout: 5000 });
          if (serial !== buf.serial || !this.buffers.includes(buf) || buf.largeMode) return;
          if (result.code === 0) {
            buf.inGitRepo = true;
            buf.gitCommit = parseCommitInfo(result.stdout);
            if (buf.gitCommit?.committed) this.scheduleReviewLookup(buf, cx, 50);
          } else {
            buf.gitCommit = null;
          }
        } catch {
          if (serial === buf.serial && !buf.largeMode) buf.gitCommit = null;
        } finally {
          if (serial === buf.serial && !buf.largeMode) {
            buf.gitCommitLoading = false;
            cx.notify();
          }
        }
      });
      this.loadRemoteInfo(buf, serial, cx);
      this.loadGitDirAndHead(buf, serial, cx);
    } else {
      buf.gitCommitLoading = false;
    }
  }

  // ---- Large File (> 1 MiB) Preview, Cache, Indexed Search & Editing ----

  isBufferDehydrated(buf) {
    return Boolean(buf && buf.text === null && !buf.editor && !buf.loading && !buf.error);
  }

  largeStageDir() {
    if (typeof appHome !== 'function') return null;
    try {
      const home = appHome();
      return home ? `${home}/data/code-editor/stage` : null;
    } catch {
      return null;
    }
  }

  isMissingLocalCacheError(err) {
    if (!err) return false;
    if (err.code === 'ENOENT') return true;
    const msg = String(err.message ?? err).toLowerCase();
    return msg.includes('no such file') || msg.includes('enoent') || msg.includes('cannot find the file');
  }

  syncFindForActiveBuffer(cx) {
    if (!this.findOpen) return;
    const buf = this.activeBuffer();
    if (!buf) {
      releaseFindSpotlight(this, cx);
      return;
    }
    if (buf.largeMode && buf.largeEditMode === 'full') {
      this.closeFind(cx);
      return;
    }
    if (buf.largeMode && buf.largeEditMode === 'readonly') {
      this.cancelFindSearch();
      releaseFindSpotlight(this, cx);
      return;
    }
    acquireFindSpotlight(this, cx);
    this.recomputeFind(cx, { text: buf.text ?? '', jump: false, skipNotify: true });
  }

  enterLargeFileMode(buf, req, serial, cx) {
    if (!buf || this._closed || serial !== buf.serial || !this.buffers.includes(buf)) return;
    buf.largeMode = true;
    buf.largeEditMode = 'readonly';
    buf.largeEditSeq = 0;
    buf.largeEditPreparing = false;
    buf.largeEditConfirmFull = false;
    buf.largeEditBaseFileSha = '';
    buf.largeEditBaseSig = '';
    buf.largeEditBaseWindowSha = '';
    buf.largeEditBaseSize = 0;
    buf.largeWindowCache ??= createWindowCache(MAX_CACHE_WINDOWS);
    buf.largeWindowCache.clear();
    buf.largeCacheSerial++;
    if (buf.largeCacheStatus === 'loading') {
      buf.largeCacheStatus = 'none';
      buf.largeCacheProgress = null;
    }
    buf.largeCacheError = null;
    buf.largeSearchMatches = [];
    buf.largeSearchIndex = -1;
    buf.largeSearchTruncated = false;
    buf.largeSearchError = null;
    buf.largeSearchOpen = false;
    buf.largeAutoHighlightRange = null;
    buf.largeJumpError = null;
    buf.largeReadNotice = null;
    buf.gitCommitLoading = false;
    buf.gitCommit = null;
    buf.inGitRepo = false;
    buf.gitDir = null;
    buf.gitCommonDir = null;
    buf.gitHeadSig = null;
    buf.gitHeadStale = false;
    buf.remoteInfo = null;
    buf.blameLoading = false;
    buf.blameData = null;
    buf.blameRows = EMPTY_BLAME_ROWS;
    buf.dirty = false;
    buf.saveError = null;
    buf.saveConflict = false;
    buf.externalChange = false;
    buf.deletedOnDisk = false;
    buf.loading = true;
    buf.error = null;
    this.blameMode = false;
    this.restoreZoomAfterBlame();
    if (this.activeBufferId === buf.id) {
      this.syncActiveFileWatch(cx);
      this.syncFindForActiveBuffer(cx);
    }
    cx.notify();

    const shouldFocus = req ? req.focus !== false : true;
    const targetMode = req?.largeNav?.mode || 'head';
    const targetOffset = req?.largeNav?.offset || 0;
    const targetLength = req?.largeNav?.length || LARGE_WINDOW_BYTES;

    cx.spawn(async cx => {
      try {
        const win = await readLargeFileWindow({
          path: buf.path,
          on: buf.on,
          localPath: null,
          offset: targetOffset,
          length: targetLength,
          mode: targetMode,
          exec,
        });
        if (serial !== buf.serial || !this.buffers.includes(buf) || this._closed) return;
        const oldSig = buf.largeStat?.sig ?? null;
        buf.largeStat = win.stat ?? null;
        buf.loading = false;
        buf.error = null;
        buf.largeWindowCache.set(win);
        if (buf.on && win.stat?.sig && oldSig && oldSig !== win.stat.sig && buf.largeCachePath) {
          const prevCache = buf.largeCachePath;
          buf.largeCachePath = null;
          buf.largeCacheStatus = 'none';
          dropLargeCacheFile({ localPath: prevCache, exec });
        }
        this.applyLargeWindow(buf, win, cx, { focus: shouldFocus });
        this.rememberQuickOpen(req, buf.path, buf.on);

        if (buf.on && win.stat?.sig && !win.binary) {
          try {
            const hit = await lookupLargeCache({ machine: buf.on, path: buf.path, sig: win.stat.sig, exec });
            if (serial !== buf.serial || !this.buffers.includes(buf) || this._closed) return;
            if (hit?.hit && hit.localPath) {
              buf.largeCachePath = hit.localPath;
              buf.largeCacheStatus = 'ready';
              buf.largeCacheProgress = null;
              buf.largeCacheError = null;
              cx.notify();
            } else if (win.stat.size <= AUTO_CACHE_MAX_BYTES && buf.largeCacheStatus === 'none') {
              this.startLargeCacheDownload(buf, cx);
            }
          } catch { /* cache lookup failure is non-fatal */ }
        }
      } catch (err) {
        if (serial === buf.serial && this.buffers.includes(buf)) {
          buf.editor?.release();
          buf.editor = null;
          buf.loading = false;
          buf.error = `大文件预览失败：${err?.message ?? err}`;
        }
      } finally {
        if (serial === buf.serial && this.buffers.includes(buf)) cx.notify();
      }
    });
  }

  applyLargeWindow(buf, win, cx, {
    focus = false,
    highlightOffset = null,
    highlightSearch = null,
    preserveSelection = false,
    forceRecreateEditor = false,
    preserveStat = false,
  } = {}) {
    if (!buf || !win) return;
    const prevWin = buf.largeWindow;
    buf.largeWindow = win;
    if (win.stat && !preserveStat) buf.largeStat = win.stat;
    buf.largeHighlightOffset = highlightOffset;
    buf.largeReadNotice = win.binary
      ? '检测到二进制内容，暂不支持文本预览与编辑'
      : (!win.strictUtf8
        ? '包含非 UTF-8 字节，已切换为只读替代显示（禁止片段编辑）'
        : (win.hasTruncatedLine
          ? `检测到 ${win.truncatedLines} 条超长行并已截断显示（为避免误删后半行，当前窗口禁止编辑）`
          : null));

    if (win.binary) {
      buf.editor?.release();
      buf.editor = null;
      buf.text = '';
      buf.savedText = '';
      buf.lineOffsets = [0];
      buf.largeAutoHighlightRange = null;
      return;
    }

    const text = win.text ?? '';
    const editable = buf.largeEditMode === 'fragment';
    const wantRecreate = forceRecreateEditor || !buf.editor || Boolean(buf._largeEditorReadonly) === editable;
    const sameWindow = prevWin === win && !wantRecreate;
    if (!sameWindow) {
      buf.text = text;
      buf.savedText = text;
      buf.dirty = false;
      buf.lineOffsets = buildLineOffsets(text);
    }
    if (wantRecreate) {
      buf.editor?.release();
      buf.editor = EditorState.new({
        language: 'txt',
        readonly: !editable,
        folding: false,
        value: text,
        font_family: settings().font_family,
        font_size: Math.min(14, Math.max(11, Number(settings().font_size) || 12)),
        soft_wrap: buf.softWrap,
        tab_size: buf.tabSize,
      });
      buf._largeEditorReadonly = !editable;
      buf.editor.on('change', (_ev, cx) => this.handleBufferEditorChange(buf, cx));
      buf.editor.on('focus', (_ev, cx) => this.startCursorTimer(cx));
      buf.editor.on('blur', () => this.stopCursorTimer());
    } else if (!sameWindow) {
      buf.suppressEditorChange = true;
      try { buf.editor.set_value(text); } finally { buf.suppressEditorChange = false; }
    }

    if (preserveSelection && sameWindow) {
      if (highlightOffset !== null && buf.editor) {
        try {
          const cur = buf.editor.selected_range();
          buf.largeAutoHighlightRange = cur && cur.end > cur.start
            ? { start: cur.start, end: cur.end, window: win }
            : null;
        } catch { buf.largeAutoHighlightRange = null; }
      }
    } else if (highlightOffset !== null && highlightOffset >= win.byteStart && highlightOffset <= win.byteEnd) {
      const range = matchRangeInLargeWindow(win, highlightOffset, highlightSearch, findMatches);
      try { buf.editor.set_selected_range(range); } catch { /* ignore */ }
      buf.largeAutoHighlightRange = range.end > range.start
        ? { start: range.start, end: range.end, window: win }
        : null;
    } else {
      try { buf.editor.set_selected_range({ start: 0, end: 0 }); } catch { /* ignore */ }
      buf.largeAutoHighlightRange = null;
    }

    if (focus && this.activeBufferId === buf.id && !this.findOpen) {
      buf.editor?.focus();
    }
  }

  navigateLargeWindow(buf, nav, cx) {
    if (!buf?.largeMode || this._closed) return;
    if (buf.dirty && buf.largeEditMode !== 'readonly') {
      this.pendingAction = { type: 'large-nav', bufferId: buf.id, nav };
      cx.notify();
      return;
    }
    const wasEditable = buf.largeEditMode !== 'readonly';
    buf.largeEditPreparing = false;
    if (wasEditable) {
      buf.largeEditMode = 'readonly';
      buf.largeEditConfirmFull = false;
      if (this.activeBufferId === buf.id) this.syncFindForActiveBuffer(cx);
    }

    const mode = nav?.mode || 'start';
    const offset = Math.max(0, Math.floor(Number(nav?.offset) || 0));
    const length = nav?.length || LARGE_WINDOW_BYTES;
    const highlightOffset = nav?.highlightOffset ?? null;
    const highlightSearch = nav?.highlightSearch ?? null;
    const preserveSelection = Boolean(nav?.preserveSelection);
    const immediate = Boolean(nav?.immediate);
    buf.largeJumpError = null;

    // Fast path: prefer the currently displayed window when it already covers `target`,
    // then fall back to the in-memory LRU cache to avoid shrinking/flashing windows.
    if (mode === 'center') {
      const target = highlightOffset ?? offset;
      let cached = null;
      const curWin = buf.largeWindow;
      if (curWin && !curWin.binary) {
        const lo = curWin.byteStart + (curWin.bof ? 0 : 512);
        const hi = curWin.byteEnd - (curWin.eof ? 0 : 512);
        if ((target >= lo && target < Math.max(lo + 1, hi)) || (curWin.eof && target >= lo && target <= curWin.byteEnd)) {
          cached = curWin;
        }
      }
      if (!cached && buf.largeWindowCache) {
        cached = buf.largeWindowCache.findContaining(target, 512);
      }
      if (cached) {
        buf.largeJumpSerial++;
        buf.largeJumpDebounceTimer?.cancel();
        buf.largeJumpDebounceTimer = null;
        buf.largeWindowLoading = false;
        this.applyLargeWindow(buf, cached, cx, {
          focus: !this.findOpen,
          highlightOffset,
          highlightSearch,
          preserveSelection,
          forceRecreateEditor: Boolean(buf._largeEditorReadonly === false),
          preserveStat: Boolean(buf.on && buf.largeStat),
        });
        if (buf.largeSearchMatches.length) this.prefetchNextLargeSearchWindow(buf, cx);
        cx.notify();
        return;
      }
    }

    const jumpSerial = ++buf.largeJumpSerial;
    const serial = buf.serial;
    buf.largeJumpDebounceTimer?.cancel();
    buf.largeJumpDebounceTimer = null;

    const runFetch = () => {
      if (this._closed || serial !== buf.serial || jumpSerial !== buf.largeJumpSerial || !this.buffers.includes(buf)) return;
      buf.largeWindowLoading = true;
      cx.notify();
      cx.spawn(async cx => {
        try {
          const useLocal = Boolean(buf.largeCacheStatus === 'ready' && buf.largeCachePath);
          let usedLocal = useLocal;
          let win;
          try {
            win = await readLargeFileWindow({
              path: buf.path,
              on: buf.on,
              localPath: useLocal ? buf.largeCachePath : null,
              offset,
              length,
              mode,
              exec,
            });
          } catch (localErr) {
            if (!useLocal || !this.isMissingLocalCacheError(localErr)) throw localErr;
            usedLocal = false;
            buf.largeCachePath = null;
            buf.largeCacheStatus = 'none';
            win = await readLargeFileWindow({
              path: buf.path,
              on: buf.on,
              localPath: null,
              offset,
              length,
              mode,
              exec,
            });
          }
          if (this._closed || serial !== buf.serial || jumpSerial !== buf.largeJumpSerial || !this.buffers.includes(buf)) return;
          buf.largeWindowLoading = false;
          if (usedLocal && buf.largeStat) {
            win.stat = buf.largeStat;
          }
          buf.largeWindowCache?.set(win);
          this.applyLargeWindow(buf, win, cx, {
            focus: !this.findOpen,
            highlightOffset,
            highlightSearch,
            preserveSelection: false,
            forceRecreateEditor: Boolean(buf._largeEditorReadonly === false),
            preserveStat: usedLocal,
          });
          if (buf.largeSearchMatches.length) this.prefetchNextLargeSearchWindow(buf, cx);
        } catch (err) {
          if (serial === buf.serial && jumpSerial === buf.largeJumpSerial) {
            buf.largeWindowLoading = false;
            buf.largeJumpError = `读取失败：${err?.message ?? err}`;
          }
        } finally {
          if (serial === buf.serial && jumpSerial === buf.largeJumpSerial) cx.notify();
        }
      });
    };

    if (immediate || (buf.largeCacheStatus === 'ready' && buf.largeCachePath)) {
      runFetch();
    } else {
      buf.largeJumpDebounceTimer = cx.timer.after(LARGE_JUMP_DEBOUNCE_MS, () => {
        buf.largeJumpDebounceTimer = null;
        runFetch();
      });
    }
  }

  submitLargeJump(cx) {
    const buf = this.activeBuffer();
    if (!buf?.largeMode || !this.largeJumpInput) return;
    let raw = '';
    try { raw = this.largeJumpInput.value(); } catch { return; }
    const totalSize = buf.largeStat?.size ?? 0;
    const offset = parseJumpOffset(raw, totalSize);
    if (offset === null) {
      buf.largeJumpError = '请输入有效偏移（如 42%、10M、500K 或字节数）';
      cx.notify();
      return;
    }
    const mode = totalSize > 0 && offset >= totalSize ? 'tail' : 'start';
    this.navigateLargeWindow(buf, { mode, offset, length: LARGE_WINDOW_BYTES, immediate: true }, cx);
  }

  startLargeCacheDownload(buf, cx) {
    if (!buf?.largeMode || !buf.on || !buf.largeStat?.sig || buf.largeCacheStatus === 'loading') return;
    if (buf.largeStat.size > MANUAL_CACHE_MAX_BYTES) {
      notify({
        title: '文件过大，未缓存到本地',
        body: `超过手动缓存上限 ${formatBytes(MANUAL_CACHE_MAX_BYTES)}，请继续使用远端分块预览或终端 less`,
        level: 'warning',
      });
      return;
    }
    const serial = buf.serial;
    const cacheSerial = ++buf.largeCacheSerial;
    const sig = buf.largeStat.sig;
    const total = buf.largeStat.size;
    buf.largeCacheStatus = 'loading';
    buf.largeCacheProgress = { done: 0, total };
    buf.largeCacheError = null;
    cx.notify();

    cx.spawn(async cx => {
      try {
        const res = await downloadLargeToCache({
          machine: buf.on,
          path: buf.path,
          sig,
          expectedSize: total,
          exec,
          isCancelled: () => this._closed || cacheSerial !== buf.largeCacheSerial || serial !== buf.serial || !this.buffers.includes(buf),
          onProgress: prog => {
            if (serial !== buf.serial || cacheSerial !== buf.largeCacheSerial || this._closed) return;
            buf.largeCacheProgress = prog;
            cx.notify();
          },
        });
        if (serial !== buf.serial || cacheSerial !== buf.largeCacheSerial || this._closed || !this.buffers.includes(buf)) return;
        if (res.cancelled) {
          buf.largeCacheStatus = 'none';
          buf.largeCacheProgress = null;
        } else {
          buf.largeCachePath = res.localPath;
          buf.largeCacheStatus = 'ready';
          buf.largeCacheProgress = null;
          buf.largeCacheError = null;
        }
      } catch (err) {
        if (serial === buf.serial && cacheSerial === buf.largeCacheSerial && this.buffers.includes(buf)) {
          buf.largeCacheStatus = 'error';
          buf.largeCacheProgress = null;
          buf.largeCacheError = String(err?.message ?? err);
        }
      } finally {
        if (serial === buf.serial && cacheSerial === buf.largeCacheSerial && this.buffers.includes(buf)) cx.notify();
      }
    });
  }

  cancelLargeCacheDownload(buf, cx) {
    if (!buf || buf.largeCacheStatus !== 'loading') return;
    buf.largeCacheSerial++;
    buf.largeCacheStatus = 'none';
    buf.largeCacheProgress = null;
    cx?.notify?.();
  }

  isLargeSearchResultCurrent(buf) {
    if (!buf?.largeMode || !this.findQuery) return false;
    return (
      buf.largeSearchQuery === this.findQuery
      && Boolean(buf.largeSearchCase) === Boolean(this.findCase)
      && Boolean(buf.largeSearchWord) === Boolean(this.findWord)
      && Boolean(buf.largeSearchRegex) === Boolean(this.findRegex)
    );
  }

  clearLargeSearchState(buf, { keepQuery = false } = {}) {
    if (!buf) return;
    if (buf.largeSearchLoading) {
      buf.largeSearchSerial++;
      buf.largeSearchLoading = false;
    }
    if (!keepQuery) buf.largeSearchQuery = '';
    buf.largeSearchMatches = [];
    buf.largeSearchIndex = -1;
    buf.largeSearchTruncated = false;
    buf.largeSearchError = null;
    buf.largeSearchOpen = false;
    buf.largeAutoHighlightRange = null;
  }

  currentLargeCursorAnchor(buf) {
    const win = buf?.largeWindow;
    if (!win || win.binary) return { lineByteOffset: 0, range: null, window: null };
    const text = typeof buf.text === 'string' ? buf.text : (win.text ?? '');
    let range = null;
    if (buf.editor) {
      try { range = buf.editor.selected_range(); } catch { range = null; }
    }
    const start = Math.max(0, Math.min(text.length, Number(range?.start) || 0));
    const lineStart = start === 0 ? 0 : (text.lastIndexOf('\n', start - 1) + 1);
    return {
      lineByteOffset: byteOffsetForUtf16Offset(win, lineStart),
      range,
      window: win,
    };
  }

  selectedLargeSeed(buf) {
    if (!buf?.largeMode || buf.largeWindow?.binary || this.blameMode || !buf.editor) return null;
    const text = typeof buf.text === 'string' ? buf.text : (buf.largeWindow?.text ?? '');
    if (!text) return null;
    let range;
    try { range = buf.editor.selected_range(); } catch { return null; }
    if (!range || range.end <= range.start) return null;
    const auto = buf.largeAutoHighlightRange;
    if (
      auto
      && auto.window === buf.largeWindow
      && auto.start === range.start
      && auto.end === range.end
      && this.isLargeSearchResultCurrent(buf)
    ) {
      return null;
    }
    return extractSeedQuery(text, range);
  }

  handleLargeFindSubmit(delta, cx) {
    const buf = this.activeBuffer();
    if (!buf?.largeMode || !this.findInput) return;
    let query = '';
    try { query = this.findInput.value(); } catch { return; }
    this.findQuery = query;
    this.findHistory?.remember(query);
    if (!query) {
      this.clearLargeSearchState(buf);
      cx.notify();
      return;
    }
    if (
      this.isLargeSearchResultCurrent(buf)
      && buf.largeSearchMatches.length > 0
      && !buf.largeSearchLoading
    ) {
      this.stepLargeSearch(delta, cx);
      return;
    }
    this.runLargeSearch(buf, cx);
  }

  runLargeSearch(buf, cx) {
    if (!buf?.largeMode || !this.findQuery) return;
    if (buf.largeWindow?.binary) {
      buf.largeSearchQuery = this.findQuery;
      buf.largeSearchCase = this.findCase;
      buf.largeSearchWord = this.findWord;
      buf.largeSearchRegex = this.findRegex;
      buf.largeSearchError = '二进制文件不支持文本搜索';
      cx.notify();
      return;
    }
    const query = this.findQuery;
    const searchSerial = ++buf.largeSearchSerial;
    const serial = buf.serial;
    const caseSensitive = this.findCase;
    const wholeWord = this.findWord;
    const regex = this.findRegex;
    const anchor = this.currentLargeCursorAnchor(buf);
    const highlightSearch = { query, caseSensitive, wholeWord, regex };
    buf.largeSearchQuery = query;
    buf.largeSearchCase = caseSensitive;
    buf.largeSearchWord = wholeWord;
    buf.largeSearchRegex = regex;
    buf.largeSearchLoading = true;
    buf.largeSearchError = null;
    buf.largeSearchMatches = [];
    buf.largeSearchIndex = -1;
    buf.largeSearchTruncated = false;
    buf.largeSearchOpen = true;
    buf.largeAutoHighlightRange = null;
    cx.notify();

    cx.spawn(async cx => {
      try {
        const useLocal = Boolean(buf.largeCacheStatus === 'ready' && buf.largeCachePath);
        let usedLocal = useLocal;
        let res;
        try {
          res = await searchLargeFile({
            path: buf.path,
            on: buf.on,
            localPath: useLocal ? buf.largeCachePath : null,
            query,
            caseSensitive,
            wholeWord,
            regex,
            anchorOffset: anchor.lineByteOffset,
            exec,
          });
        } catch (localErr) {
          if (!useLocal || !this.isMissingLocalCacheError(localErr)) throw localErr;
          usedLocal = false;
          buf.largeCachePath = null;
          buf.largeCacheStatus = 'none';
          res = await searchLargeFile({
            path: buf.path,
            on: buf.on,
            localPath: null,
            query,
            caseSensitive,
            wholeWord,
            regex,
            anchorOffset: anchor.lineByteOffset,
            exec,
          });
        }
        if (this._closed || serial !== buf.serial || searchSerial !== buf.largeSearchSerial || !this.buffers.includes(buf)) return;
        buf.largeSearchLoading = false;
        buf.largeSearchMatches = Array.isArray(res.matches) ? res.matches : [];
        buf.largeSearchTruncated = Boolean(res.truncated);
        buf.largeSearchEngine = res.engine || null;
        if (!usedLocal && res.stat) buf.largeStat = res.stat;
        if (Array.isArray(res.windows) && buf.largeWindowCache) {
          for (const w of res.windows) {
            if (usedLocal && buf.largeStat) w.stat = buf.largeStat;
            buf.largeWindowCache.set(w);
          }
        }
        if (buf.largeSearchMatches.length > 0) {
          const startIdx = nearestLargeMatchIndex(buf.largeSearchMatches, anchor.lineByteOffset);
          buf.largeSearchIndex = startIdx;
          try { this.largeSearchScroll?.scroll_to_item(startIdx); } catch { /* ignore */ }
          const first = buf.largeSearchMatches[startIdx];
          const stayOnCurrentSelection = Boolean(
            anchor.window
            && buf.largeWindow === anchor.window
            && first.byteOffset === anchor.lineByteOffset
            && anchor.range
            && anchor.range.end > anchor.range.start
          );
          if (stayOnCurrentSelection) {
            buf.largeHighlightOffset = first.byteOffset;
            buf.largeAutoHighlightRange = {
              start: anchor.range.start,
              end: anchor.range.end,
              window: buf.largeWindow,
            };
            this.prefetchNextLargeSearchWindow(buf, cx);
          } else {
            this.navigateLargeWindow(buf, {
              mode: 'center',
              offset: first.byteOffset,
              length: JUMP_WINDOW_BYTES,
              highlightOffset: first.byteOffset,
              highlightSearch,
              immediate: true,
            }, cx);
          }
        }
      } catch (err) {
        if (serial === buf.serial && searchSerial === buf.largeSearchSerial) {
          buf.largeSearchLoading = false;
          buf.largeSearchError = String(err?.message ?? err);
        }
      } finally {
        if (serial === buf.serial && searchSerial === buf.largeSearchSerial) cx.notify();
      }
    });
  }

  stepLargeSearch(delta, cx) {
    const buf = this.activeBuffer();
    if (!buf?.largeMode) return;
    const isCurrent = this.isLargeSearchResultCurrent(buf);
    const total = isCurrent ? buf.largeSearchMatches.length : 0;
    if (!total) {
      if (!this.findOpen) {
        this.openFind(cx);
        return;
      }
      if (this.findQuery && !buf.largeSearchLoading) this.runLargeSearch(buf, cx);
      return;
    }
    const nextIdx = stepMatchIndex(total, buf.largeSearchIndex, delta);
    this.selectLargeSearchMatch(buf, nextIdx, cx);
  }

  selectLargeSearchMatch(buf, index, cx) {
    if (!buf?.largeMode || index < 0 || index >= buf.largeSearchMatches.length) return;
    buf.largeSearchIndex = index;
    const hit = buf.largeSearchMatches[index];
    try { this.largeSearchScroll?.scroll_to_item(index); } catch { /* ignore */ }
    this.navigateLargeWindow(buf, {
      mode: 'center',
      offset: hit.byteOffset,
      length: JUMP_WINDOW_BYTES,
      highlightOffset: hit.byteOffset,
      highlightSearch: {
        query: buf.largeSearchQuery,
        caseSensitive: buf.largeSearchCase,
        wholeWord: buf.largeSearchWord,
        regex: buf.largeSearchRegex,
      },
      immediate: false,
    }, cx);
    cx.notify();
  }

  prefetchNextLargeSearchWindow(buf, cx) {
    if (!buf?.largeMode || buf.largePrefetchInFlight || buf.largeCacheStatus === 'ready') return;
    const nextIdx = buf.largeSearchIndex + 1;
    if (nextIdx < 0 || nextIdx >= buf.largeSearchMatches.length) return;
    const nextHit = buf.largeSearchMatches[nextIdx];
    if (buf.largeWindowCache?.findContaining(nextHit.byteOffset, 512)) return;
    const serial = buf.serial;
    const searchSerial = buf.largeSearchSerial;
    buf.largePrefetchInFlight = true;
    cx.spawn(async () => {
      try {
        const w = await readLargeFileWindow({
          path: buf.path,
          on: buf.on,
          localPath: null,
          offset: nextHit.byteOffset,
          length: JUMP_WINDOW_BYTES,
          mode: 'center',
          exec,
        });
        if (!this._closed && serial === buf.serial && searchSerial === buf.largeSearchSerial && this.buffers.includes(buf)) {
          buf.largeWindowCache?.set(w);
        }
      } catch { /* best-effort prefetch */ }
      finally {
        if (this.buffers.includes(buf)) buf.largePrefetchInFlight = false;
      }
    });
  }

  enterLargeFragmentEdit(buf, cx) {
    if (!buf?.largeMode || buf.largeEditPreparing || buf.saving) return;
    const win = buf.largeWindow;
    if (!isLargeFragmentEditable(win)) {
      const reason = win?.binary
        ? '二进制文件不支持编辑'
        : (!win?.strictUtf8
          ? '当前片段含非 UTF-8 字节，为防止写坏文件已禁用编辑'
          : (win?.hasTruncatedLine
            ? '当前片段含截断的超长行，为防止误删后半行已禁用编辑'
            : '当前文件不可编辑'));
      notify({ title: '无法编辑当前片段', body: reason, level: 'warning' });
      return;
    }
    const serial = buf.serial;
    const jumpSerial = buf.largeJumpSerial;
    const size = buf.largeStat?.size ?? win.stat?.size ?? 0;
    const finishEnter = (fileSha) => {
      if (this._closed || serial !== buf.serial || jumpSerial !== buf.largeJumpSerial || buf.largeWindow !== win || !this.buffers.includes(buf)) return;
      buf.largeEditPreparing = false;
      buf.largeEditConfirmFull = false;
      buf.largeEditMode = 'fragment';
      buf.largeEditSeq = 0;
      buf.largeEditByteStart = win.byteStart;
      buf.largeEditByteEnd = win.byteEnd;
      buf.largeEditBaseSize = size;
      buf.largeEditBaseSig = buf.largeStat?.sig ?? win.stat?.sig ?? '';
      buf.largeEditBaseWindowSha = win.windowSha ?? '';
      buf.largeEditBaseFileSha = fileSha || '';
      buf.saveError = null;
      buf.saveConflict = false;
      this.applyLargeWindow(buf, win, cx, { focus: true, forceRecreateEditor: true, preserveStat: true });
      if (this.activeBufferId === buf.id) this.syncFindForActiveBuffer(cx);
      cx.notify();
    };

    if (size <= FULL_SHA_MAX_BYTES) {
      buf.largeEditPreparing = true;
      cx.notify();
      cx.spawn(async cx => {
        try {
          const hashRes = await computeLargeFileSha({ path: buf.path, on: buf.on, exec });
          if (serial !== buf.serial || jumpSerial !== buf.largeJumpSerial || buf.largeWindow !== win || !this.buffers.includes(buf)) return;
          if (hashRes.stat?.sig && buf.largeStat?.sig && hashRes.stat.sig !== buf.largeStat.sig) {
            buf.largeEditPreparing = false;
            notify({ title: '文件已变化', body: '已检测到外部修改，请先刷新当前窗口再进入编辑', level: 'warning' });
            cx.notify();
            return;
          }
          finishEnter(hashRes.sha || '');
        } catch (err) {
          if (serial === buf.serial && this.buffers.includes(buf)) {
            buf.largeEditPreparing = false;
            notify({ title: '无法进入片段编辑', body: String(err?.message ?? err), level: 'error' });
            cx.notify();
          }
        }
      });
    } else {
      finishEnter('');
    }
  }

  requestLargeFullEdit(buf, cx) {
    if (!buf?.largeMode || !isFullEditEligible(buf.largeStat?.size, buf.largeStat)) return;
    buf.largeEditConfirmFull = true;
    cx.notify();
  }

  confirmLargeFullEdit(buf, cx) {
    if (!buf?.largeMode || buf.largeEditPreparing || buf.saving) return;
    if (!isFullEditEligible(buf.largeStat?.size, buf.largeStat)) return;
    const serial = buf.serial;
    const jumpSerial = buf.largeJumpSerial;
    buf.largeEditConfirmFull = false;
    buf.largeEditPreparing = true;
    buf.saveError = null;
    cx.notify();

    cx.spawn(async cx => {
      let ownCacheSerial = null;
      try {
        const readFile = (p, enc) => fs.readFile(p, enc);
        const unlinkFile = typeof fs?.unlink === 'function' ? (p => fs.unlink(p)) : null;
        const stageDir = this.largeStageDir();
        let fullText;
        let baseSha;
        let baseStat;

        if (buf.on) {
          const hashRes = await computeLargeFileSha({ path: buf.path, on: buf.on, exec });
          if (this._closed || serial !== buf.serial || jumpSerial !== buf.largeJumpSerial || !this.buffers.includes(buf)) return;
          if (!hashRes?.stat?.isRegular) throw new Error('只能全量编辑普通文件');
          if (hashRes.stat.size > FULL_EDIT_MAX_BYTES) {
            throw new Error(`文件当前大小为 ${formatBytes(hashRes.stat.size)}，已超过全量编辑上限 ${formatBytes(FULL_EDIT_MAX_BYTES)}`);
          }
          const targetSig = hashRes.stat.sig;
          const targetSize = hashRes.stat.size;
          let localPath = (buf.largeCacheStatus === 'ready' && buf.largeCachePath && buf.largeStat?.sig === targetSig)
            ? buf.largeCachePath
            : null;
          if (!localPath) {
            try {
              const hit = await lookupLargeCache({ machine: buf.on, path: buf.path, sig: targetSig, exec });
              if (this._closed || serial !== buf.serial || jumpSerial !== buf.largeJumpSerial || !this.buffers.includes(buf)) return;
              if (hit?.hit && hit.localPath) {
                localPath = hit.localPath;
                buf.largeCachePath = hit.localPath;
                buf.largeCacheStatus = 'ready';
                buf.largeCacheProgress = null;
              }
            } catch { /* non-fatal lookup */ }
          }
          if (!localPath) {
            const cacheSerial = ++buf.largeCacheSerial;
            ownCacheSerial = cacheSerial;
            buf.largeCacheStatus = 'loading';
            buf.largeCacheProgress = { done: 0, total: targetSize };
            cx.notify();
            const dl = await downloadLargeToCache({
              machine: buf.on,
              path: buf.path,
              sig: targetSig,
              expectedSize: targetSize,
              exec,
              isCancelled: () => this._closed || cacheSerial !== buf.largeCacheSerial || serial !== buf.serial || jumpSerial !== buf.largeJumpSerial || !this.buffers.includes(buf),
              onProgress: prog => {
                if (serial !== buf.serial || cacheSerial !== buf.largeCacheSerial || this._closed) return;
                buf.largeCacheStatus = 'loading';
                buf.largeCacheProgress = prog;
                cx.notify();
              },
            });
            if (serial !== buf.serial || cacheSerial !== buf.largeCacheSerial || this._closed || !this.buffers.includes(buf)) return;
            if (dl.cancelled || jumpSerial !== buf.largeJumpSerial) {
              buf.largeEditPreparing = false;
              buf.largeCacheStatus = 'none';
              buf.largeCacheProgress = null;
              cx.notify();
              return;
            }
            localPath = dl.localPath;
            buf.largeCachePath = dl.localPath;
            buf.largeCacheStatus = 'ready';
            buf.largeCacheProgress = null;
          }
          let loaded;
          try {
            loaded = await readLargeFullText({
              sourcePath: localPath,
              stageDir,
              expectedSha: hashRes.sha || '',
              maxBytes: FULL_EDIT_MAX_BYTES,
              exec,
              readFile,
              unlinkFile,
            });
          } catch (readErr) {
            if (readErr?.code === 'CONFLICT' || this.isMissingLocalCacheError(readErr)) {
              const badCache = buf.largeCachePath;
              buf.largeCachePath = null;
              buf.largeCacheStatus = 'none';
              if (badCache) dropLargeCacheFile({ localPath: badCache, exec });
            }
            throw readErr;
          }
          fullText = loaded.text;
          baseSha = hashRes.sha || loaded.sha || '';
          baseStat = hashRes.stat;
        } else {
          const loaded = await readLargeFullText({
            sourcePath: buf.path,
            stageDir,
            expectedSha: '',
            maxBytes: FULL_EDIT_MAX_BYTES,
            exec,
            readFile,
            unlinkFile,
          });
          fullText = loaded.text;
          baseSha = loaded.sha || '';
          baseStat = loaded.stat ?? buf.largeStat;
        }

        if (this._closed || serial !== buf.serial || jumpSerial !== buf.largeJumpSerial || !this.buffers.includes(buf)) return;
        buf.largeEditPreparing = false;
        buf.largeEditMode = 'full';
        buf.largeEditSeq = 0;
        buf.largeReadNotice = null;
        if (baseStat) buf.largeStat = baseStat;
        buf.largeEditBaseFileSha = baseSha;
        buf.largeEditBaseSig = baseStat?.sig || buf.largeStat?.sig || '';
        buf.largeEditBaseSize = baseStat?.size ?? buf.largeStat?.size ?? 0;
        buf.softWrap = false;
        buf.text = null;
        buf.savedText = null;
        buf.dirty = false;
        buf.editor?.release();
        buf.editor = EditorState.new({
          language: 'txt',
          readonly: false,
          folding: false,
          value: fullText,
          font_family: settings().font_family,
          font_size: Math.min(14, Math.max(11, Number(settings().font_size) || 12)),
          soft_wrap: false,
          tab_size: buf.tabSize,
        });
        buf._largeEditorReadonly = false;
        buf.editor.on('change', (_ev, cx) => this.handleBufferEditorChange(buf, cx));
        if (this.findOpen) this.closeFind(cx);
        buf.editor.focus();
      } catch (err) {
        if (serial === buf.serial && this.buffers.includes(buf)) {
          buf.largeEditPreparing = false;
          buf.largeEditMode = 'readonly';
          if (ownCacheSerial !== null && ownCacheSerial === buf.largeCacheSerial && buf.largeCacheStatus === 'loading') {
            buf.largeCacheStatus = 'error';
            buf.largeCacheProgress = null;
            buf.largeCacheError = String(err?.message ?? err);
          }
          notify({ title: '进入全量编辑失败', body: String(err?.message ?? err), level: 'error' });
        }
      } finally {
        if (serial === buf.serial && this.buffers.includes(buf)) cx.notify();
      }
    });
  }

  exitLargeEditMode(buf, cx) {
    if (!buf?.largeMode || buf.largeEditMode === 'readonly') return;
    if (buf.dirty) {
      this.pendingAction = { type: 'exit-large-edit', bufferId: buf.id };
      cx.notify();
      return;
    }
    const offset = buf.largeEditMode === 'fragment' ? buf.largeEditByteStart : (buf.largeWindow?.byteStart ?? 0);
    buf.largeEditMode = 'readonly';
    buf.largeEditConfirmFull = false;
    buf.saveError = null;
    buf.saveConflict = false;
    if (this.activeBufferId === buf.id) this.syncFindForActiveBuffer(cx);
    this.navigateLargeWindow(buf, { mode: 'start', offset, length: LARGE_WINDOW_BYTES, immediate: true }, cx);
  }

  selectBuffer(bufId, cx) {
    if (this.activeBufferId === bufId) return;
    const prev = this.activeBuffer();
    if (prev && !this.blameMode && prev.blameRows?.rows?.length) {
      prev.blameRows = EMPTY_BLAME_ROWS;
    }
    const buf = this.buffers.find(b => b.id === bufId);
    if (!buf) return;
    buf.lastUsedAt = Date.now();
    this.activeBufferId = buf.id;
    this.pendingAction = null;
    this.evictExcessHydratedBuffers();
    if (this.isBufferDehydrated(buf)) {
      if (this.treeOpen) this.revealFileInTree(buf, cx);
      this.syncPaneTitle();
      this.loadBufferContent(buf, { on: buf.on, line: buf.cursorLine, column: 1, focus: true }, cx);
      cx.notify();
      return;
    }
    if (this.findOpen) {
      this.syncFindForActiveBuffer(cx);
    }
    if (this.blameMode && buf.largeMode) {
      this.blameMode = false;
      this.restoreZoomAfterBlame();
    }
    if (this.blameMode) {
      if (buf.text !== null && buf.blameData && !buf.blameFallbackSingle && !buf.blameRows.rows.length) {
        buf.blameRows = buildBlameRows(buf.text, buf.blameData);
        buf.blameRevision++;
      } else if (buf.target && (!buf.blameData || buf.blameFallbackSingle)) {
        this.loadFullBlame(buf, buf.serial, cx, true);
      }
      this.blameHandle?.focus();
      const targetIdx = Math.max(0, buf.cursorLine - 1);
      cx.timer.after(20, () => {
        if (this._closed || !this.blameMode || !this.blameScroll) return;
        try { this.blameScroll.scroll_to_item(targetIdx); } catch { /* ignore */ }
      });
    } else if (this.findOpen) {
      this.findInput?.focus();
    } else {
      buf.editor?.focus();
    }
    if (this.treeOpen) this.revealFileInTree(buf, cx);
    this.syncActiveFileWatch(cx);
    this.checkBufferExternalChange(buf, cx);
    if (!buf.on && !buf.largeMode && buf.gitDir) this.checkLocalGitHead(buf, cx);
    this.saveSpaceSession();
    this.syncPaneTitle();
    cx.notify();
  }

  // Pinned tabs stay grouped at the front in pin order; unpinning moves the tab
  // to the head of the unpinned group (VS Code ordering).
  togglePinBuffer(bufId, cx) {
    const idx = this.buffers.findIndex(b => b.id === bufId);
    if (idx < 0) return false;
    const [buf] = this.buffers.splice(idx, 1);
    buf.pinned = !buf.pinned;
    const firstUnpinned = this.buffers.findIndex(b => !b.pinned);
    this.buffers.splice(firstUnpinned < 0 ? this.buffers.length : firstUnpinned, 0, buf);
    this.saveSpaceSession();
    cx?.notify?.();
    return true;
  }

  requestCloseBuffer(bufId, cx) {
    const buf = this.buffers.find(b => b.id === bufId);
    if (!buf) return;
    if (buf.dirty) {
      this.activeBufferId = buf.id;
      this.pendingAction = { type: 'close-buffer', bufferId: buf.id };
      cx.notify();
      return;
    }
    this.closeBufferNow(buf.id, cx);
  }

  closeBufferNow(bufId, cx) {
    const idx = this.buffers.findIndex(b => b.id === bufId);
    if (idx < 0) return;
    const [removed] = this.buffers.splice(idx, 1);
    if (this.stageDraft(removed.on, removed.path, null, null)) {
      this.scheduleDraftFlush(cx);
    }
    this.releaseBuffer(removed);

    if (this.activeBufferId === bufId) {
      const next = this.buffers[idx] ?? this.buffers[idx - 1] ?? null;
      this.activeBufferId = next?.id ?? null;
      if (!next) {
        this.findOpen = false;
        releaseFindSpotlight(this, cx);
        this.blameMode = false;
        this.restoreZoomAfterBlame();
        this.clearTabSession();
        this.clearSpaceSession();
        if (!this.treeOpen) {
          this.skipSessionSave = true;
          this.closeSelfPane(cx);
          return;
        }
        this.rootHandle.focus();
      } else if (this.isBufferDehydrated(next)) {
        this.loadBufferContent(next, { on: next.on, line: next.cursorLine, column: 1, focus: true }, cx);
      } else {
        if (this.blameMode && next.largeMode) {
          this.blameMode = false;
          this.restoreZoomAfterBlame();
        }
        if (this.findOpen) this.syncFindForActiveBuffer(cx);
        if (this.blameMode) this.blameHandle.focus();
        else if (this.findOpen) this.findInput?.focus();
        else next.editor?.focus();
      }
    }
    if (this.buffers.length > 0) this.saveSpaceSession();
    this.syncActiveFileWatch(cx);
    this.syncPaneTitle();
    cx?.notify?.();
  }

  // ---- Git Remote, Blame & MR/PR Lookup ----

  async readMrBaseUrl() {
    const home = appHome();
    const now = Date.now();
    if (MR_BASE_URL_CACHE.home === home && now - MR_BASE_URL_CACHE.at < 60_000) {
      return MR_BASE_URL_CACHE.value;
    }
    let found = '';
    for (const candidate of [`${home}/mods/code-search-files/.env`, `${home}/.env`]) {
      const text = await readTextFile(candidate).catch(() => null);
      if (!text) continue;
      const env = parseDotEnv(text);
      if (env.HERDR_GIT_MR_BASE_URL) { found = env.HERDR_GIT_MR_BASE_URL; break; }
    }
    MR_BASE_URL_CACHE.home = home;
    MR_BASE_URL_CACHE.value = found;
    MR_BASE_URL_CACHE.at = now;
    return found;
  }

  loadRemoteInfo(buf, serial, cx) {
    if (!buf?.target || buf.largeMode) return;
    const cacheKey = `${buf.on ?? ''}\0${buf.target.dir}`;
    cx.spawn(async cx => {
      try {
        const mrBaseUrl = await this.readMrBaseUrl();
        if (serial !== buf.serial || !this.buffers.includes(buf) || buf.largeMode) return;
        const treeGitRoot = this.treeContext?.on === buf.on ? this.treeContext?.gitRoot ?? null : null;
        const knownRepoRoot = repoRootFromGitDir(buf.gitDir) ?? treeGitRoot;
        const cached = lookupDirOrRepoCache(REMOTE_CACHE, buf.on, buf.target.dir, knownRepoRoot);
        let rawInfo = cached.hit ? cached.value : undefined;
        if (rawInfo === undefined) {
          let res = await exec('git', [...GIT_READ_FLAGS, 'remote', 'get-url', 'origin'],
            { cwd: buf.target.dir, on: buf.on, timeout: 4000 }).catch(() => null);
          if (serial !== buf.serial || !this.buffers.includes(buf) || buf.largeMode) return;
          if (!res || res.code !== 0 || !res.stdout.trim()) {
            const list = await exec('git', [...GIT_READ_FLAGS, 'remote'],
              { cwd: buf.target.dir, on: buf.on, timeout: 4000 }).catch(() => null);
            const first = list?.code === 0 ? list.stdout.trim().split('\n')[0]?.trim() : '';
            if (first) {
              res = await exec('git', [...GIT_READ_FLAGS, 'remote', 'get-url', first],
                { cwd: buf.target.dir, on: buf.on, timeout: 4000 }).catch(() => null);
            }
          }
          if (serial !== buf.serial || !this.buffers.includes(buf) || buf.largeMode) return;
          rawInfo = res?.code === 0 ? parseRemoteInfo(res.stdout) : null;
          putBounded(REMOTE_CACHE, cacheKey, rawInfo, 64);
          const resolvedRoot = repoRootFromGitDir(buf.gitDir) ?? treeGitRoot;
          if (rawInfo && resolvedRoot) {
            putBounded(REMOTE_CACHE, `${buf.on ?? ''}\0${resolvedRoot}`, { ...rawInfo, _isRepoRoot: true, repoRoot: resolvedRoot }, 64);
          }
        }
        if (buf.largeMode) return;
        const info = applyMrBaseUrl(rawInfo, mrBaseUrl);
        buf.remoteInfo = info;
        if (info) this.scheduleReviewLookup(buf, cx, 20);
        cx.notify();
      } catch { /* Non-fatal */ }
    });
  }

  loadGitDirAndHead(buf, serial, cx) {
    if (!buf?.target || buf.largeMode) return;
    const cacheKey = `${buf.on ?? ''}\0${buf.target.dir}`;
    cx.spawn(async () => {
      try {
        const treeGitRoot = this.treeContext?.on === buf.on ? this.treeContext?.gitRoot ?? null : null;
        const cached = lookupDirOrRepoCache(GIT_DIR_CACHE, buf.on, buf.target.dir, treeGitRoot);
        let info = cached.hit ? cached.value : undefined;
        if (info === undefined) {
          const res = await exec('git', [...GIT_READ_FLAGS, 'rev-parse', '--git-dir', '--git-common-dir'],
            { cwd: buf.target.dir, on: buf.on, timeout: 4000 }).catch(() => null);
          if (this._closed || serial !== buf.serial || !this.buffers.includes(buf) || buf.largeMode) return;
          info = res?.code === 0 ? parseGitDirOutput(res.stdout, buf.target.dir) : null;
          const repoRoot = info ? repoRootFromGitDir(info.gitDir) : null;
          if (info && repoRoot) info = { ...info, repoRoot };
          putBounded(GIT_DIR_CACHE, cacheKey, info, 64);
          if (info && repoRoot) {
            putBounded(GIT_DIR_CACHE, `${buf.on ?? ''}\0${repoRoot}`, { ...info, _isRepoRoot: true, repoRoot }, 64);
            // If loadRemoteInfo finished first for this subdir, promote its cache entry to repoRoot too.
            const dirRemote = REMOTE_CACHE.get(cacheKey);
            if (dirRemote && !REMOTE_CACHE.has(`${buf.on ?? ''}\0${repoRoot}`)) {
              putBounded(REMOTE_CACHE, `${buf.on ?? ''}\0${repoRoot}`, { ...dirRemote, _isRepoRoot: true, repoRoot }, 64);
            }
          }
        }
        if (this._closed || serial !== buf.serial || !this.buffers.includes(buf) || buf.largeMode || !info) return;
        buf.gitDir = info.gitDir;
        buf.gitCommonDir = info.gitCommonDir;
        buf.inGitRepo = true;
        if (!buf.on && buf.gitHeadSig === null) {
          const sig = await readLocalGitHeadSig(info.gitDir, info.gitCommonDir, { readTextFile });
          if (this._closed || serial !== buf.serial || !this.buffers.includes(buf) || buf.largeMode) return;
          if (sig && buf.gitHeadSig === null) buf.gitHeadSig = sig;
        }
      } catch { /* Non-fatal */ }
    });
  }

  loadFullBlame(buf, serial, cx, force = false) {
    if (!buf?.target || (buf.blameLoading && !force)) return;
    buf.blameLoading = true;
    buf.blameError = null;
    cx.spawn(async cx => {
      try {
        const res = await exec('git', [...GIT_READ_FLAGS, 'blame', '--porcelain', '--', buf.target.name],
          { cwd: buf.target.dir, on: buf.on, timeout: force ? 12000 : 6000 });
        if (serial !== buf.serial || !this.buffers.includes(buf)) return;
        if (res.code !== 0) {
          buf.blameError = '当前文件尚无 Git Blame 记录';
          return;
        }
        buf.inGitRepo = true;
        buf.blameData = parseBlamePorcelain(res.stdout);
        buf.blameFallbackSingle = false;
        if (buf.text !== null && this.blameMode && this.activeBufferId === buf.id) {
          buf.blameRows = buildBlameRows(buf.text, buf.blameData);
          buf.blameRevision++;
          const idx = Math.max(0, buf.cursorLine - 1);
          cx.timer.after(20, () => {
            if (this._closed || !this.blameMode || !this.blameScroll) return;
            try { this.blameScroll.scroll_to_item(idx); } catch { /* ignore */ }
          });
        }
        this.scheduleReviewLookup(buf, cx, 20);
      } catch {
        if (serial === buf.serial && this.buffers.includes(buf)) {
          buf.blameFallbackSingle = true;
          buf.blameError = '全文件 Blame 超时，已切换为当前行按需查询';
          this.loadSingleLineBlame(buf, buf.cursorLine, serial, cx);
        }
      } finally {
        if (serial === buf.serial && this.buffers.includes(buf)) {
          buf.blameLoading = false;
          cx.notify();
        }
      }
    });
  }

  loadSingleLineBlame(buf, line, serial, cx) {
    if (!buf?.target || !line) return;
    cx.spawn(async cx => {
      try {
        const res = await exec('git', [...GIT_READ_FLAGS, 'blame', '--porcelain', '-L', `${line},${line}`, '--', buf.target.name],
          { cwd: buf.target.dir, on: buf.on, timeout: 4000 });
        if (serial !== buf.serial || !this.buffers.includes(buf)) return;
        if (res.code !== 0) return;
        const parsed = parseBlamePorcelain(res.stdout);
        if (!buf.blameData) buf.blameData = { commits: new Map(), lines: {} };
        for (const [sha, c] of parsed.commits) buf.blameData.commits.set(sha, c);
        Object.assign(buf.blameData.lines, parsed.lines);
        buf.inGitRepo = true;
        if (line === buf.cursorLine) this.scheduleReviewLookup(buf, cx, 20);
        cx.notify();
      } catch { /* Silent fallback */ }
    });
  }

  activeLineCommit(buf) {
    if (!buf) return null;
    if (buf.dirty) {
      return { committed: false, uncommitted: true, line: buf.cursorLine, fromLine: true, edited: true };
    }
    const lineCommit = buf.blameData?.lines?.[buf.cursorLine] ?? null;
    if (lineCommit) return { ...lineCommit, line: buf.cursorLine, fromLine: true };
    if (buf.gitCommit) return { ...buf.gitCommit, line: buf.cursorLine, fromLine: false };
    return null;
  }

  scheduleReviewLookup(buf, cx, delay = 180) {
    buf.reviewTimer?.cancel();
    const commit = this.activeLineCommit(buf);
    const sha = commit?.committed ? commit.sha : null;
    if (!sha || sha === ZERO_SHA || !buf.target) {
      buf.activeReview = null;
      buf.activeReviewSha = null;
      buf.reviewLoading = false;
      return;
    }
    const summaryText = commit.summary ?? commit.subject ?? '';
    const quick = extractReviewRef(summaryText, buf.remoteInfo);
    if (quick) {
      buf.activeReview = quick;
      buf.activeReviewSha = sha;
      buf.reviewLoading = false;
      return;
    }
    const repoKey = repoRootFromGitDir(buf.gitDir) ?? buf.target.dir;
    const cacheKey = `${buf.on ?? ''}\0${repoKey}\0${sha}`;
    if (REVIEW_CACHE.has(cacheKey)) {
      const cached = REVIEW_CACHE.get(cacheKey);
      buf.activeReview = cached && !cached.url && buf.remoteInfo?.webBase
        ? { ...cached, url: buildReviewUrl(buf.remoteInfo, cached.number, cached.kind) }
        : cached;
      buf.activeReviewSha = sha;
      buf.reviewLoading = false;
      return;
    }
    const serial = buf.serial;
    const remote = buf.remoteInfo;
    buf.activeReview = null;
    buf.activeReviewSha = sha;
    buf.reviewLoading = true;
    buf.reviewTimer = cx.timer.after(delay, cx => {
      if (serial !== buf.serial || !this.buffers.includes(buf)) return;
      cx.spawn(async cx => {
        try {
          // Run cheap `git show` first; skip the heavier `--ancestry-path --merges` graph walk
          // whenever the commit body already references its MR/PR.
          const showRes = await exec('git', [...GIT_READ_FLAGS, 'show', '-s', '--format=%B', sha],
            { cwd: buf.target.dir, on: buf.on, timeout: 4000 }).catch(() => null);
          if (serial !== buf.serial || !this.buffers.includes(buf)) return;
          const commitBody = showRes?.code === 0 ? showRes.stdout : summaryText;
          let review = extractReviewRef(commitBody, remote);
          if (!review) {
            const mergeRes = await exec('git', [...GIT_READ_FLAGS, 'log', '--ancestry-path', '--merges', '--reverse',
              '-n', '5', '--format=%B%x1e', `${sha}..HEAD`],
              { cwd: buf.target.dir, on: buf.on, timeout: 4000 }).catch(() => null);
            if (serial !== buf.serial || !this.buffers.includes(buf)) return;
            review = extractReviewRefFromHistory(
              commitBody,
              mergeRes?.code === 0 ? mergeRes.stdout : '',
              remote,
            );
          }
          putBounded(REVIEW_CACHE, cacheKey, review, 400);
          if (buf.activeReviewSha === sha) {
            buf.activeReview = review;
            buf.reviewLoading = false;
            cx.notify();
          }
        } catch {
          if (serial === buf.serial && buf.activeReviewSha === sha) {
            buf.reviewLoading = false;
            cx.notify();
          }
        }
      });
    });
  }

  syncCursorLine(cx) {
    if (window()?.visible === false || !this.isPaneFocused() || this.blameMode) {
      this.stopCursorTimer();
      return;
    }
    if (this.findCenterTimer) return;
    const buf = this.activeBuffer();
    if (!buf || !buf.editor || this.blameMode) return;
    let range;
    try { range = buf.editor.selected_range(); } catch { return; }
    const selKey = `${range?.start ?? 0}:${range?.end ?? 0}`;
    const line = offsetToLine(buf.lineOffsets, range?.start ?? 0);
    const lineChanged = line !== buf.cursorLine;
    const selChanged = this.findOpen && selKey !== this.lastEditorSelKey;
    this.lastEditorSelKey = selKey;
    if (!lineChanged && !selChanged) return;
    if (lineChanged) {
      buf.cursorLine = line;
      this.syncEstViewportForLine(buf, line);
      this.onCursorLineChanged(buf, cx);
    }
    cx.notify();
  }

  onCursorLineChanged(buf, cx) {
    // Allow 1-arg test calls: onCursorLineChanged(cx)
    if (buf && !('cursorLine' in buf)) {
      cx = buf;
      buf = this.activeBuffer();
    }
    if (!buf || buf.dirty || buf.largeMode) return;
    const line = buf.cursorLine;
    if (buf.blameData?.lines?.[line]) {
      this.scheduleReviewLookup(buf, cx, 160);
      return;
    }
    if (buf.blameFallbackSingle) {
      buf.singleBlameTimer?.cancel();
      const serial = buf.serial;
      buf.singleBlameTimer = cx.timer.after(200, cx => {
        if (serial === buf.serial && this.buffers.includes(buf)) {
          this.loadSingleLineBlame(buf, line, serial, cx);
        }
      });
    }
  }

  enterBlameMode(cx) {
    const buf = this.activeBuffer();
    if (!buf) return;
    if (this.findOpen) this.closeFind(cx);
    this.blameMode = true;
    this.expandZoomForBlame();
    if (buf.text !== null && buf.blameData && !buf.blameFallbackSingle && !buf.blameRows.rows.length) {
      buf.blameRows = buildBlameRows(buf.text, buf.blameData);
      buf.blameRevision++;
    } else if (!buf.blameData || buf.blameFallbackSingle) {
      this.loadFullBlame(buf, buf.serial, cx, true);
    }
    this.blameHandle?.focus();
    const targetIdx = Math.max(0, buf.cursorLine - 1);
    cx.timer.after(20, () => {
      if (this._closed || !this.blameMode || !this.blameScroll) return;
      try { this.blameScroll.scroll_to_item(targetIdx); } catch { /* ignore */ }
    });
    cx.notify();
  }

  toggleBlameMode(cx) {
    const buf = this.activeBuffer();
    if (!buf) return;
    if (!this.blameMode) {
      this.enterBlameMode(cx);
      return;
    }
    this.blameMode = false;
    buf.blameRows = EMPTY_BLAME_ROWS;
    this.restoreZoomAfterBlame();
    if (buf.editor) {
      buf.editor.set_selected_range(lineToRange(buf.lineOffsets, buf.cursorLine));
      buf.editor.focus();
    }
    cx.notify();
  }

  stepBlameLine(delta, cx) {
    const buf = this.activeBuffer();
    if (!buf) return;
    const total = buf.blameRows.rows.length;
    if (!total) return;
    const next = Math.max(1, Math.min(total, buf.cursorLine + delta));
    if (next === buf.cursorLine) return;
    buf.cursorLine = next;
    this.blameScroll.scroll_to_item(next - 1);
    this.onCursorLineChanged(buf, cx);
    cx.notify();
  }

  // ---- Editing, Save, Revert, Reload, Draft Recovery ----

  toggleSoftWrap(cx) {
    const buf = this.activeBuffer();
    if (!buf?.editor) return;
    buf.softWrap = !buf.softWrap;
    try { buf.editor.set_soft_wrap(buf.softWrap); } catch { /* ignore */ }
    buf.editor.focus();
    cx.notify();
  }

  cycleTabSize(cx) {
    const buf = this.activeBuffer();
    if (!buf?.editor) return;
    buf.tabSize = buf.tabSize === 2 ? 4 : 2;
    try { buf.editor.set_tab_size(buf.tabSize, false); } catch { /* ignore */ }
    if (this.findOpen) {
      this.recomputeFind(cx, { skipNotify: true });
    } else {
      buf.editor.focus();
    }
    cx.notify();
  }

  handleBufferEditorChange(buf, cx) {
    if (!buf?.editor || buf.suppressEditorChange) return;
    if (buf.largeMode && buf.largeEditMode === 'readonly') return;
    if (buf.largeMode) buf.largeEditSeq = (buf.largeEditSeq || 0) + 1;
    if (buf.largeMode && buf.largeEditMode === 'full') {
      let shouldNotify = false;
      if (!buf.dirty) {
        buf.dirty = true;
        shouldNotify = true;
      }
      if (buf.saveNotice) {
        buf.saveNotice = null;
        buf.saveNoticeTimer?.cancel();
        buf.saveNoticeTimer = null;
        shouldNotify = true;
      }
      if (buf.saveError && !buf.saveConflict) {
        buf.saveError = null;
        shouldNotify = true;
      }
      if (shouldNotify) cx.notify();
      return;
    }
    if (!buf.dirty && buf.savedText !== null) {
      try {
        if (buf.editor.value() === buf.savedText) return;
      } catch { /* ignore */ }
    }
    let shouldNotify = false;
    if (!buf.dirty && buf.savedText !== null) {
      buf.dirty = true;
      shouldNotify = true;
    }
    if (buf.recoverableDraft) {
      buf.recoverableDraft = null;
      shouldNotify = true;
    }
    if (buf.saveNotice) {
      buf.saveNotice = null;
      buf.saveNoticeTimer?.cancel();
      buf.saveNoticeTimer = null;
      shouldNotify = true;
    }
    if (buf.saveError && !buf.saveConflict) {
      buf.saveError = null;
      shouldNotify = true;
    }
    if (shouldNotify) cx.notify();

    const serial = buf.serial;
    const editor = buf.editor;
    buf.changeDebounceTimer?.cancel();
    buf.changeDebounceTimer = cx.timer.after(120, cx => {
      buf.changeDebounceTimer = null;
      if (serial !== buf.serial || buf.editor !== editor) return;
      let value;
      try { value = editor.value(); } catch { return; }
      buf.text = value;
      buf.lineOffsets = buildLineOffsets(value);
      const wasDirty = buf.dirty;
      const nextDirty = buf.savedText !== null && value !== buf.savedText;
      buf.dirty = nextDirty;
      this.updateDraftFor(buf, cx, value);
      let notify = wasDirty !== nextDirty;
      if (this.pendingAction?.bufferId === buf.id && !nextDirty) {
        this.pendingAction = null;
        notify = true;
      }
      if (wasDirty && !nextDirty && buf.gitHeadStale) {
        buf.gitHeadStale = false;
        this.refreshBufferGitInfo(buf, cx);
      }
      if (this.findOpen && this.activeBufferId === buf.id) {
        this.recomputeFind(cx, { text: value, skipNotify: true });
        notify = true;
      }
      if (notify) cx.notify();
    });
  }

  saveFile(cx, opts) {
    const buf = this.activeBuffer();
    if (buf) this.saveBuffer(buf, cx, opts);
  }

  saveBuffer(buf, cx, { force = false, after = null } = {}) {
    if (!buf?.editor || !buf.path || buf.saving) return;
    if (buf.largeMode && buf.largeEditMode === 'readonly') return;
    if (buf.largeMode && (buf.largeEditMode === 'fragment' || buf.largeEditMode === 'full')) {
      this.saveLargeBuffer(buf, cx, { after });
      return;
    }
    let currentText;
    try { currentText = buf.editor.value(); } catch { return; }
    if (!force && currentText === buf.savedText) {
      buf.dirty = false;
      buf.saveError = null;
      buf.saveConflict = false;
      this.updateDraftFor(buf, cx);
      if (after) this.runPendingAction(after, cx);
      else cx.notify();
      return;
    }
    const serial = buf.serial;
    const expected = buf.savedText;
    buf.saving = true;
    buf.saveError = null;
    buf.saveConflict = false;
    buf.saveNotice = null;
    buf.saveNoticeTimer?.cancel();
    buf.saveNoticeTimer = null;
    cx.notify();

    cx.spawn(async cx => {
      try {
        await saveTextFile({
          path: buf.path,
          text: currentText,
          expected,
          on: buf.on,
          force,
          readTextFile,
          writeTextFile,
          exec,
        });
        if (serial !== buf.serial || !this.buffers.includes(buf)) return;
        buf.saving = false;
        buf.savedText = currentText;
        let latest = currentText;
        try { if (buf.editor) latest = buf.editor.value(); } catch { /* ignore */ }
        buf.dirty = latest !== buf.savedText;
        buf.saveError = null;
        buf.saveConflict = false;
        buf.externalChange = false;
        buf.externalDiskText = null;
        buf.dismissedExternalText = null;
        buf.deletedOnDisk = false;
        buf.dismissedDeleted = false;
        buf.remoteStatSig = null;
        buf.nextSyncAt = Date.now() + (buf.on ? REMOTE_SYNC_INTERVAL_MS : LOCAL_WATCH_FALLBACK_INTERVAL_MS);
        buf.recoverableDraft = null;
        this.updateDraftFor(buf, cx);
        if (buf.on) this.seedRemoteStatSig(buf, serial, cx);
        buf.saveNotice = '已保存';
        buf.saveNoticeTimer?.cancel();
        buf.saveNoticeTimer = cx.timer.after(2200, cx => {
          if (serial === buf.serial && this.buffers.includes(buf)) {
            buf.saveNotice = null;
            cx.notify();
          }
        });
        if (this.treeContext) this.treeContext.dirtyAt = Date.now() + 1;
        if (buf.inGitRepo && buf.target && !buf.dirty) {
          buf.gitHeadStale = false;
          if (buf.lineOffsets.length <= MAX_FULL_BLAME_LINES && currentText.length <= MAX_FULL_BLAME_BYTES) {
            this.loadFullBlame(buf, serial, cx, true);
          } else {
            buf.blameData = null;
            this.loadSingleLineBlame(buf, buf.cursorLine, serial, cx);
          }
        }
        if (after && !buf.dirty) {
          this.pendingAction = null;
          this.runPendingAction(after, cx);
          return;
        }
        cx.notify();
      } catch (err) {
        if (serial !== buf.serial || !this.buffers.includes(buf)) return;
        buf.saving = false;
        if (err?.code === 'CONFLICT') {
          buf.saveConflict = true;
          buf.saveError = err.message || '文件已被外部修改，请重新加载或选择强制覆盖';
        } else {
          buf.saveConflict = false;
          buf.saveError = String(err?.message ?? err);
        }
        cx.notify();
      }
    });
  }

  saveLargeBuffer(buf, cx, { after = null } = {}) {
    let currentText;
    try { currentText = buf.editor.value(); } catch { return; }
    if (buf.largeEditMode === 'fragment' && currentText === buf.savedText) {
      buf.dirty = false;
      buf.saveError = null;
      buf.saveConflict = false;
      if (after) this.runPendingAction(after, cx);
      else cx.notify();
      return;
    }
    const serial = buf.serial;
    const mode = buf.largeEditMode;
    const saveEditSeq = buf.largeEditSeq || 0;
    buf.saving = true;
    buf.saveError = null;
    buf.saveConflict = false;
    buf.saveNotice = null;
    buf.saveNoticeTimer?.cancel();
    buf.saveNoticeTimer = null;
    cx.notify();

    cx.spawn(async cx => {
      try {
        const writeFile = (p, t) => fs.writeFile(p, t);
        const unlinkFile = typeof fs?.unlink === 'function' ? (p => fs.unlink(p)) : null;
        const stageDir = this.largeStageDir();
        let result;
        if (mode === 'fragment') {
          const returnFileSha = Boolean(buf.largeEditBaseFileSha);
          result = await saveLargeFragment({
            path: buf.path,
            on: buf.on,
            byteStart: buf.largeEditByteStart,
            byteEnd: buf.largeEditByteEnd,
            text: currentText,
            expectedSize: buf.largeEditBaseSize,
            expectedSig: buf.largeEditBaseSig,
            expectedWindowSha: buf.largeEditBaseWindowSha,
            expectedFileSha: buf.largeEditBaseFileSha,
            returnFileSha,
            stageDir,
            exec,
            writeFile,
            unlinkFile,
          });
        } else {
          result = await saveLargeFullText({
            path: buf.path,
            on: buf.on,
            text: currentText,
            expectedSha: buf.largeEditBaseFileSha,
            stageDir,
            exec,
            writeFile,
            unlinkFile,
          });
        }
        if (serial !== buf.serial || !this.buffers.includes(buf)) return;
        buf.saving = false;
        buf.saveError = null;
        buf.saveConflict = false;
        if (result?.stat) {
          buf.largeStat = result.stat;
          buf.largeEditBaseSig = result.stat.sig || '';
          buf.largeEditBaseSize = result.stat.size ?? buf.largeEditBaseSize;
        }
        if (mode === 'fragment') {
          buf.savedText = currentText;
          let latest = currentText;
          try { if (buf.editor) latest = buf.editor.value(); } catch { /* ignore */ }
          buf.dirty = latest !== currentText;
          buf.text = latest;
          buf.lineOffsets = buildLineOffsets(latest);
          buf.largeEditByteEnd = result?.byteEnd ?? buf.largeEditByteEnd;
          buf.largeEditBaseWindowSha = result?.windowSha ?? '';
          if (result?.fileSha) buf.largeEditBaseFileSha = result.fileSha;
          const updatedWin = {
            ...(buf.largeWindow || {}),
            stat: buf.largeStat,
            byteStart: buf.largeEditByteStart,
            byteEnd: buf.largeEditByteEnd,
            text: currentText,
            strictUtf8: true,
            binary: false,
            hasTruncatedLine: false,
            truncatedLines: 0,
            truncatedSpans: [],
            windowSha: buf.largeEditBaseWindowSha,
            bof: buf.largeEditByteStart === 0,
            eof: buf.largeEditByteEnd >= (buf.largeStat?.size ?? 0),
          };
          buf.largeWindow = updatedWin;
          buf.largeWindowCache?.clear?.();
          buf.largeWindowCache?.set(updatedWin);
        } else {
          buf.dirty = (buf.largeEditSeq || 0) !== saveEditSeq;
          if (result?.sha) buf.largeEditBaseFileSha = result.sha;
          buf.largeWindowCache?.clear?.();
        }
        // Cancel any in-flight cache download and drop stale local cache & search index.
        const hadCache = Boolean(buf.largeCachePath);
        const wasCacheLoading = buf.largeCacheStatus === 'loading';
        if (hadCache || wasCacheLoading) {
          const oldCache = buf.largeCachePath;
          buf.largeCacheSerial++;
          buf.largeCachePath = null;
          buf.largeCacheStatus = 'none';
          buf.largeCacheProgress = null;
          if (oldCache) dropLargeCacheFile({ localPath: oldCache, exec });
          if (buf.on && buf.largeStat?.size <= AUTO_CACHE_MAX_BYTES) {
            this.startLargeCacheDownload(buf, cx);
          }
        }
        buf.largeSearchMatches = [];
        buf.largeSearchIndex = -1;
        buf.largeSearchOpen = false;
        buf.largeSearchQuery = '';
        buf.saveNotice = '已保存';
        buf.saveNoticeTimer?.cancel();
        buf.saveNoticeTimer = cx.timer.after(2200, cx => {
          if (serial === buf.serial && this.buffers.includes(buf)) {
            buf.saveNotice = null;
            cx.notify();
          }
        });
        if (after && !buf.dirty) {
          this.pendingAction = null;
          this.runPendingAction(after, cx);
          return;
        }
        cx.notify();
      } catch (err) {
        if (serial !== buf.serial || !this.buffers.includes(buf)) return;
        buf.saving = false;
        if (err?.code === 'CONFLICT') {
          buf.saveConflict = true;
          buf.saveError = err.message || '文件已被外部修改，请重新加载后再编辑';
        } else {
          buf.saveConflict = false;
          buf.saveError = String(err?.message ?? err);
        }
        cx.notify();
      }
    });
  }

  revertBuffer(buf, cx, { skipReload = false } = {}) {
    if (!buf?.editor || buf.saving) return;
    if (buf.largeMode && buf.largeEditMode === 'full') {
      buf.dirty = false;
      buf.saveError = null;
      buf.saveConflict = false;
      buf.largeEditMode = 'readonly';
      if (this.pendingAction?.bufferId === buf.id) this.pendingAction = null;
      if (!skipReload) {
        this.navigateLargeWindow(buf, { mode: 'start', offset: buf.largeWindow?.byteStart ?? 0, length: LARGE_WINDOW_BYTES, immediate: true }, cx);
      }
      return;
    }
    if (buf.savedText === null) return;
    buf.suppressEditorChange = true;
    try { buf.editor.set_value(buf.savedText); } finally { buf.suppressEditorChange = false; }
    buf.text = buf.savedText;
    buf.lineOffsets = buildLineOffsets(buf.savedText);
    buf.dirty = false;
    buf.saveError = null;
    buf.saveConflict = false;
    buf.externalChange = false;
    buf.externalDiskText = null;
    buf.dismissedExternalText = null;
    buf.recoverableDraft = null;
    this.updateDraftFor(buf, cx);
    if (this.pendingAction?.bufferId === buf.id) this.pendingAction = null;
    buf.editor.focus();
    cx.notify();
  }

  reloadBufferFromDisk(buf, cx) {
    if (!buf || buf.saving) return;
    if (buf.largeMode) {
      const nav = buf.largeEditMode === 'fragment'
        ? { mode: 'start', offset: buf.largeEditByteStart, length: LARGE_WINDOW_BYTES }
        : (buf.largeWindow ? { mode: 'start', offset: buf.largeWindow.byteStart, length: LARGE_WINDOW_BYTES } : { mode: 'head', offset: 0, length: LARGE_WINDOW_BYTES });
      buf.dirty = false;
      buf.saveConflict = false;
      buf.saveError = null;
      if (this.pendingAction?.bufferId === buf.id) this.pendingAction = null;
      this.enterLargeFileMode(buf, { on: buf.on, focus: true, largeNav: nav }, ++buf.serial, cx);
      return;
    }
    buf.recoverableDraft = null;
    if (this.stageDraft(buf.on, buf.path, null, null)) {
      cx.spawn(async () => this.persistDraftStore());
    }
    this.loadBufferContent(buf, { on: buf.on, line: buf.cursorLine, column: 1, focus: true }, cx);
    cx.notify();
  }

  restoreDraft(buf, cx) {
    if (!buf?.editor || !buf.recoverableDraft) return;
    const draftText = buf.recoverableDraft.draftText;
    buf.recoverableDraft = null;
    buf.editor.set_value(draftText);
    buf.text = draftText;
    buf.lineOffsets = buildLineOffsets(draftText);
    buf.dirty = buf.savedText !== null && draftText !== buf.savedText;
    this.updateDraftFor(buf, cx);
    buf.editor.focus();
    cx.notify();
  }

  discardDraft(buf, cx) {
    if (!buf) return;
    buf.recoverableDraft = null;
    this.stageDraft(buf.on, buf.path, null, null);
    cx.spawn(async () => this.persistDraftStore());
    cx.notify();
  }

  requestAction(action, cx) {
    const buf = action?.bufferId
      ? this.buffers.find(b => b.id === action.bufferId)
      : (action?.type === 'close-pane' ? this.anyDirtyBuffer() : this.activeBuffer());
    if (!buf?.dirty) {
      this.runPendingAction(action, cx);
      return;
    }
    this.activeBufferId = buf.id;
    this.pendingAction = { ...action, bufferId: buf.id };
    cx.notify();
  }

  runPendingAction(action, cx) {
    if (!action) return;
    this.pendingAction = null;
    if (action.type === 'close-panel' || action.type === 'close-pane') {
      const nextDirty = this.anyDirtyBuffer();
      if (nextDirty) {
        this.activeBufferId = nextDirty.id;
        this.pendingAction = { type: action.type, bufferId: nextDirty.id };
        cx?.notify?.();
        return;
      }
      if (action.type === 'close-panel') {
        this.skipSessionSave = true;
        this.clearTabSession();
      }
      this.closeSelfPane(cx);
    } else if (action.type === 'close-buffer') {
      this.closeBufferNow(action.bufferId, cx);
    } else if (action.type === 'large-nav') {
      const target = this.buffers.find(b => b.id === action.bufferId);
      if (target) {
        target.dirty = false;
        const nav = { ...(action.nav || {}) };
        if (nav.relative === 'next' && target.largeWindow) {
          nav.offset = Math.max(0, target.largeWindow.byteEnd);
        } else if (nav.relative === 'prev' && target.largeWindow) {
          nav.offset = Math.max(0, target.largeWindow.byteStart);
        }
        this.navigateLargeWindow(target, nav, cx);
      }
    } else if (action.type === 'exit-large-edit') {
      const target = this.buffers.find(b => b.id === action.bufferId);
      if (target) {
        target.dirty = false;
        if (target.largeEditMode === 'readonly') {
          this.navigateLargeWindow(target, { mode: 'start', offset: target.largeWindow?.byteStart ?? 0, length: LARGE_WINDOW_BYTES, immediate: true }, cx);
        } else {
          this.exitLargeEditMode(target, cx);
        }
      }
    } else if (action.type === 'blame') {
      this.toggleBlameMode(cx);
    } else if (action.type === 'pop-out') {
      const nextDirty = this.anyDirtyBuffer();
      if (nextDirty) {
        this.activeBufferId = nextDirty.id;
        this.pendingAction = { type: 'pop-out', bufferId: nextDirty.id };
        cx?.notify?.();
        return;
      }
      this.runPopOut(cx);
    }
  }

  // ---- In-File Find ----

  openFind(cx) {
    if (!this.file || !this.findInput) return;
    const active = this.activeBuffer();
    if (active?.largeMode && active.largeEditMode === 'full') {
      notify({
        title: '降级全量编辑暂不支持实时查找',
        body: '请先保存或退出到只读分块视图后再使用索引搜索',
        level: 'info',
      });
      return;
    }
    const wasOpen = this.findOpen;
    if (!wasOpen) this.findHistory?.reset();
    if (active?.largeMode && active.largeEditMode === 'readonly') {
      const seed = this.selectedLargeSeed(active);
      if (seed) {
        if (wasOpen && this.findQuery && this.findQuery !== seed) this.findHistory?.remember(this.findQuery);
        this.findQuery = seed;
        this.findInput.set_value(seed);
      }
      this.findOpen = true;
      this.findInput.focus();
      if (this.findQuery.length > 0) {
        try { this.findInput.set_selected_range({ start: 0, end: this.findQuery.length }); } catch { /* ignore */ }
      }
      if (seed && !active.largeWindow?.binary) {
        if (this.isLargeSearchResultCurrent(active) && !active.largeSearchError && !active.largeSearchLoading) {
          if (active.largeSearchMatches.length > 0) {
            const anchor = this.currentLargeCursorAnchor(active);
            const idx = nearestLargeMatchIndex(active.largeSearchMatches, anchor.lineByteOffset);
            active.largeSearchIndex = idx;
            active.largeSearchOpen = true;
            try { this.largeSearchScroll?.scroll_to_item(idx); } catch { /* ignore */ }
            if (anchor.range && anchor.range.end > anchor.range.start && anchor.window === active.largeWindow) {
              active.largeAutoHighlightRange = { start: anchor.range.start, end: anchor.range.end, window: active.largeWindow };
            }
          }
        } else {
          this.runLargeSearch(active, cx);
          return;
        }
      }
      cx.notify();
      return;
    }
    const text = this.currentSearchText(true);
    if (!this.blameMode && this.code) {
      try {
        const range = this.code.selected_range();
        const seed = extractSeedQuery(text, range);
        if (seed) {
          if (wasOpen && this.findQuery && this.findQuery !== seed) this.findHistory?.remember(this.findQuery);
          this.findQuery = seed;
          this.findInput.set_value(seed);
        }
      } catch { /* ignore */ }
    }
    this.findOpen = true;
    acquireFindSpotlight(this, cx);
    this.recomputeFind(cx, { text, jump: true, skipNotify: true });
    this.findInput.focus();
    const len = this.findQuery.length;
    if (len > 0) {
      try { this.findInput.set_selected_range({ start: 0, end: len }); } catch { /* ignore */ }
    }
    cx.notify();
  }

  closeFind(cx) {
    this.findHistory?.remember(this.findQuery);
    this.findHistoryTimer?.cancel();
    this.cancelFindCenter(true);
    this.cancelFindSearch();
    if (!this.findOpen) return;
    this.findOpen = false;
    const active = this.activeBuffer();
    if (active?.largeMode) {
      active.largeSearchOpen = false;
      if (active.largeSearchLoading) {
        active.largeSearchSerial++;
        active.largeSearchLoading = false;
      }
    }
    releaseFindSpotlight(this, cx);
    if (this.blameMode) this.blameHandle.focus();
    else if (this.code) this.code.focus();
    cx.notify();
  }

  currentSearchText(forceRead = false) {
    if (!forceRead && typeof this.fileText === 'string') {
      return this.fileText;
    }
    if (!this.blameMode && this.code) {
      try {
        const text = this.code.value();
        if (text !== this.fileText) {
          this.fileText = text;
          this.lineOffsets = buildLineOffsets(text);
        }
        return text;
      } catch { /* fall back to cached fileText */ }
    }
    return this.fileText ?? '';
  }

  handleFindInputChange(cx) {
    if (!this.findInput) return;
    let nextQuery = '';
    try { nextQuery = this.findInput.value(); } catch { return; }
    if (nextQuery === this.findQuery) return;
    this.findHistory?.edit(nextQuery);
    this.findHistoryTimer?.cancel();
    if (this.findHistory && nextQuery.trim()) {
      this.findHistoryTimer = cx.timer.after(800, () => this.findHistory.remember(nextQuery));
    }
    this.findQuery = nextQuery;
    this.cancelFindSearch();

    const active = this.activeBuffer();
    if (active?.largeMode && active.largeEditMode === 'readonly') {
      if (!nextQuery || !this.isLargeSearchResultCurrent(active)) {
        this.clearLargeSearchState(active);
      }
      cx.notify();
      return;
    }

    const textLen = (this.fileText ?? '').length;
    if (!nextQuery || textLen < 200_000) {
      this.recomputeFind(cx, { jump: true });
    } else {
      this.resetFindResults();
      const serial = this.openSerial;
      this.findDebounceTimer = cx.timer.after(60, cx => {
        this.findDebounceTimer = null;
        if (serial !== this.openSerial || !this.findOpen) return;
        this.recomputeFind(cx, { jump: true });
      });
      cx.notify();
    }
  }

  cancelFindCenter(commitPending = false) {
    this.findCenterTimer?.cancel();
    this.findCenterTimer = null;
    this.findCenterSerial = (this.findCenterSerial ?? 0) + 1;
    const pending = this.findCenterPending;
    this.findCenterPending = null;
    if (commitPending && pending && !this.blameMode && this.code && pending.openSerial === this.openSerial) {
      try { this.code.set_selected_range({ start: pending.start, end: pending.end }); } catch { /* ignore */ }
    }
  }

  cancelFindSearch() {
    this.findDebounceTimer?.cancel();
    this.findDebounceTimer = null;
    this.cancelFindCenter(false);
  }

  resetFindResults() {
    this.findMatches = [];
    this.findIndex = -1;
    this.findTruncated = false;
    this.findError = null;
  }

  toggleFindOption(key, cx) {
    this[key] = !this[key];
    const active = this.activeBuffer();
    if (active?.largeMode && active.largeEditMode === 'readonly') {
      if (this.findInput) this.findInput.focus();
      if (this.findQuery && active.largeSearchQuery === this.findQuery) {
        this.runLargeSearch(active, cx);
      } else {
        cx.notify();
      }
      return;
    }
    this.recomputeFind(cx, { jump: true, skipNotify: true });
    if (this.findInput) this.findInput.focus();
    cx.notify();
  }

  recomputeFind(cx, { text, jump = false, skipNotify = false } = {}) {
    this.cancelFindSearch();
    if (!this.findQuery) {
      this.resetFindResults();
      if (!skipNotify) cx.notify();
      return;
    }
    text ??= this.currentSearchText();
    const res = findMatches(text, this.findQuery, {
      caseSensitive: this.findCase,
      wholeWord: this.findWord,
      regex: this.findRegex,
    });
    this.findMatches = res.matches;
    this.findTruncated = res.truncated;
    this.findError = res.error;

    let cursorOffset = 0;
    if (!this.blameMode && this.code) {
      try { cursorOffset = this.code.selected_range()?.start ?? 0; } catch { /* ignore */ }
    } else {
      cursorOffset = this.lineOffsets[Math.max(0, this.cursorLine - 1)] ?? 0;
    }
    this.findIndex = nearestMatchIndex(this.findMatches, cursorOffset);
    if (jump && this.findIndex >= 0) {
      this.jumpToFindMatch(this.findIndex, cx);
    }
    if (!skipNotify) cx.notify();
  }

  stepFind(delta, cx) {
    this.findHistory?.remember(this.findQuery);
    if (!this.findOpen) {
      this.openFind(cx);
      return;
    }
    if (this.findDebounceTimer) {
      this.recomputeFind(cx, { jump: true });
      return;
    }
    if (!this.findQuery || this.findMatches.length === 0) return;
    this.findIndex = stepMatchIndex(this.findMatches.length, this.findIndex, delta);
    this.jumpToFindMatch(this.findIndex, cx);
    cx.notify();
  }

  editorVisibleLines() {
    const fontSize = Math.max(9, Math.min(28, Number((typeof settings === 'function' ? settings()?.font_size : null) ?? 12)));
    const rowH = Math.max(14, Math.round(fontSize * 1.58));
    const bodyH = this.editorBodyH ?? Math.max(120, (this.height ?? 720) - 70);
    return Math.max(6, Math.floor(bodyH / rowH));
  }

  editorSafeCols() {
    const fontSize = Math.max(9, Math.min(28, Number((typeof settings === 'function' ? settings()?.font_size : null) ?? 12)));
    const width = this.editorContentW ?? this.width ?? 760;
    const textPx = Math.max(120, width - 96);
    const charW = fontSize * 0.65;
    return Math.max(16, Math.floor(textPx / charW) - 4);
  }

  syncEstViewportForLine(buf, line) {
    const target = buf ?? this;
    const total = target.lineOffsets?.length ?? this.lineOffsets?.length ?? 1;
    const visible = this.editorVisibleLines();
    const clamped = Math.max(1, Math.min(total, Number(line) || 1));
    const cur = target.estViewport;
    if (!cur) {
      if (clamped <= visible) {
        target.estViewport = { top: 1, bottom: Math.min(total, visible) };
      } else {
        target.estViewport = { top: Math.max(1, clamped - visible + 1), bottom: clamped };
      }
      return;
    }
    if (clamped < cur.top) {
      target.estViewport = { top: clamped, bottom: Math.min(total, clamped + visible - 1) };
    } else if (clamped > cur.bottom) {
      target.estViewport = { top: Math.max(1, clamped - visible + 1), bottom: clamped };
    }
  }

  jumpToFindMatch(index, cx) {
    const match = this.findMatches[index];
    if (!match) return;
    const line = offsetToLine(this.lineOffsets, match.start);
    if (!this.blameMode && this.code) {
      this.cancelFindCenter(false);
      const totalLines = this.lineOffsets?.length ?? 1;
      const buf = this.activeBuffer();
      const target = buf ?? this;
      const targetRange = nonScrollingMatchRange(this.fileText, this.lineOffsets, match, {
        softWrap: Boolean(buf?.softWrap),
        safeCols: this.editorSafeCols(),
        tabSize: buf?.tabSize ?? 2,
      });
      if (!target.estViewport) this.syncEstViewportForLine(target, this.cursorLine);
      const plan = planFindViewport(line, totalLines, this.editorVisibleLines(), target.estViewport);
      target.estViewport = plan.viewport;
      if (!plan.peekLine || !cx?.timer?.after) {
        try { this.code.set_selected_range(targetRange); } catch { /* ignore */ }
      } else {
        const serial = this.findCenterSerial;
        const openSerial = this.openSerial;
        const peekPos = this.lineOffsets[Math.max(0, Math.min(totalLines - 1, plan.peekLine - 1))] ?? 0;
        this.findCenterPending = { start: targetRange.start, end: targetRange.end, openSerial };
        try { this.code.set_selected_range({ start: peekPos, end: peekPos }); } catch { /* ignore */ }
        this.findCenterTimer = cx.timer.after(32, nextCx => {
          this.findCenterTimer = null;
          if (serial !== this.findCenterSerial || openSerial !== this.openSerial || !this.findOpen || this.blameMode || !this.code) {
            return;
          }
          this.findCenterPending = null;
          try { this.code.set_selected_range(targetRange); } catch { /* ignore */ }
          nextCx?.notify?.();
        });
      }
      if (line !== this.cursorLine) {
        this.cursorLine = line;
        this.onCursorLineChanged(this.activeBuffer(), cx);
      }
    } else if (this.blameMode) {
      this.cursorLine = line;
      this.blameScroll.scroll_to_item(Math.max(0, line - 1));
      this.onCursorLineChanged(this.activeBuffer(), cx);
    }
  }

  recallFindHistory(direction, cx) {
    const value = this.findInput.value();
    const next = this.findHistory.step(value, direction);
    if (next !== value) {
      this.findInput.set_value(next);
      this.findInput.set_selected_range({ start: next.length, end: next.length });
      this.handleFindInputChange(cx);
    }
    cx.stop_propagation();
  }

  // ---- UI Builders ----

  renderTreeRow(row, t, activePath) {
    const isSelected = !row.dir && activePath === row.abs;
    return h_flex().id(`tree-${row.rel}`).w_full().h(26).flex_none().pl(6 + row.depth * 14).pr(8).gap(6).items_center()
      .rounded(6).cursor_pointer()
      .bg(isSelected ? t.selected : '#00000000')
      .hover(s => s.when(!isSelected, h => h.bg(t.hover)))
      .drag_paths([row.abs], { on: this.on })
      .child(row.dir
        ? svg(`mods/code-search-files/chevron-${row.open ? 'down' : 'right'}.svg`).size(12).flex_none().text_color(t.dim)
        : div().w(12).flex_none())
      .child(svg(`mods/code-search-files/${row.dir ? 'folder' : 'file'}.svg`).size(13).flex_none()
        .text_color(isSelected ? t.accent : t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(12)
        .text_color(t.foreground).when(isSelected, e => e.font_medium())
        .child(row.name))
      .when(Boolean(row.mark), el => el.child(div().text_size(10.5).font_semibold()
        .text_color(row.mark === 'A' ? t.ansi2 : row.mark === 'D' || row.mark === 'U' ? t.ansi1 : t.blocked)
        .child(row.mark)));
  }

  explorerSidebar(t, widthPx, totalH = 720, headerH = 38) {
    const activeBuf = this.activeBuffer();
    const activePath = activeBuf?.path ?? null;
    const rootName = baseNameOf(this.root) || this.root || 'Files';
    const flatRows = this.getFlatTreeRows();
    const rev = this.treeRevision ?? 0;
    const listH = Math.max(120, totalH - headerH - 30 - 10 - (this.treeLimited ? 30 : 0));
    return v_flex().id('editor-tree').w(widthPx).h_full().flex_none().min_h(0)
      .bg(t.chrome).border_r(1).border_color(t.border)
      .on_mouse_down('left', () => { if (!activeBuf) this.rootHandle.focus(); })
      .child(h_flex().h(30).flex_none().px(10).gap(4).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(t.muted)
          .tooltip(this.on ? `${this.on}:${this.root}` : this.root)
          .child(rootName))
        .when(Boolean(this.on), el => el.child(div().px(4).py(1).rounded(4).bg(t.raised)
          .text_size(9.5).text_color(t.dim).child(this.on)))
        .when(Boolean(activeBuf?.path), el => el.child(div().id('tree-reveal').w(20).h(20).flex().items_center().justify_center().rounded(4)
          .text_size(11).text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip('定位当前打开的文件')
          .on_click((_e, cx) => this.revealFileInTree(activeBuf, cx))
          .child('◎')))
        .child(div().id('tree-refresh').w(20).h(20).flex().items_center().justify_center().rounded(4)
          .text_size(11).text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip('刷新目录')
          .on_click((_e, cx) => this.refreshTree(cx, false))
          .child('↻')))
      .child(v_flex().id('editor-tree-list').relative().flex_1().min_h(0).p(5)
        .when(flatRows.length > 0, el => el
          .child(v_virtual_list('editor-tree-rows', flatRows.length, 26,
            i => `${rev}:${flatRows[i]?.rel ?? i}`,
            range => flatRows.slice(range.start, range.end).map(row => this.renderTreeRow(row, t, activePath)))
            .track_scroll(this.treeScroll).w_full().h(listH)
            .on_item_click((key, cx) => {
              const sep = key.indexOf(':');
              const rel = sep >= 0 ? key.slice(sep + 1) : key;
              const row = this.treeRowByRel.get(rel);
              if (!row) return;
              if (row.dir) this.toggleTreeFolder(row.rel, cx);
              else this.openBuffer({ path: row.abs, cwd: this.root, on: this.on, space: this.targetSpace, focus: true }, cx);
            }))
          .child(Scrollbar.vertical('editor-tree-rows').viewport_from_layout().absolute().inset_0()))
        .when(Boolean(this.treeError) || !flatRows.length, el =>
          el.child(div().p(8).text_size(11.5).text_color(t.dim)
            .child(this.treeError || (this.treeLoading ? '加载目录…' : this.root ? '空目录' : '未指定目录'))))
        .when(this.treeLimited, el =>
          el.child(div().px(8).py(4).flex_none().text_size(10.5).text_color(t.dim).child('目录已截断（单目录 500 项，总计 5,000 项）'))));
  }

  blameRow(row, buf, t, p, fontSize, gutterW, blameColW, rowH) {
    const selected = row.line === buf.cursorLine;
    const c = row.commit;
    const showMeta = !row.sameAsPrev || selected;
    const barColor = heatColor(row.heat, p, t);
    const rowBg = selected ? p.selectedBg : t.background;
    const gutterBg = selected ? alpha(p.blueFill, p.dark ? '34' : '22') : t.chrome;

    return h_flex().w_full().h(rowH).flex_none().items_center().bg(rowBg).cursor_pointer()
      .when(!row.sameAsPrev && row.line > 1, el => el.border_t(1).border_color(alpha(t.border, '77')))
      .hover(s => s.when(!selected, h => h.bg(t.hover)))
      .child(h_flex().w(blameColW).h_full().flex_none().items_center().gap(6).pr(8).bg(gutterBg)
        .border_r(1).border_color(selected ? alpha(p.blueFill, '66') : t.border)
        .child(div().w(3).h_full().flex_none().bg(barColor))
        .when(Boolean(c && showMeta), el => el
          .child(div().w(52).flex_none().truncate().text_size(10).font_semibold()
            .text_color(c.uncommitted ? p.green : p.blue).child(c.hash))
          .child(div().flex_1().min_w(0).truncate().text_size(11)
            .text_color(selected ? t.foreground : t.muted).child(c.author || '—'))
          .when(Boolean(row.shortTime), e => e.child(div().flex_none().text_size(10)
            .text_color(selected ? t.foreground : t.dim).child(row.shortTime))))
        .when(!c, el => el.child(div().text_size(10).text_color(t.dim).child('—'))))
      .child(div().w(gutterW).h_full().flex_none().pr(8).flex().items_center().justify_end()
        .bg(selected ? alpha(p.blueFill, p.dark ? '22' : '14') : t.background)
        .border_r(1).border_color(t.border).text_size(Math.max(10, fontSize - 1))
        .text_color(selected ? p.blue : t.muted).when(selected, el => el.font_semibold())
        .child(String(row.line)))
      .child(div().flex_1().min_w(0).pl(10).whitespace_nowrap()
        .text_color(t.foreground).child(row.text));
  }

  commitBar(buf, t, p) {
    if (!buf) return null;
    const info = this.activeLineCommit(buf);
    const font = settings().font_family ?? 'JetBrains Mono';
    if ((buf.gitCommitLoading || (buf.blameLoading && !info)) && !info) {
      return h_flex().h(32).flex_none().px(12).gap(8).items_center().bg(t.surface)
        .border_t(1).border_color(t.border).text_size(11)
        .child(div().text_color(t.muted).child('Git Blame 加载中…'));
    }
    if (!info) return null;

    const lineBadge = div().px(5).py(1).rounded(4).flex_none().font_family(font).text_size(10)
      .bg(t.chrome).border_1().border_color(t.border).text_color(t.muted)
      .child(`L${info.line}`);

    if (!info.committed || info.uncommitted) {
      return h_flex().id('files-git-commit').h(32).flex_none().px(10).gap(8).items_center().bg(t.surface)
        .border_t(1).border_color(t.border).text_size(11)
        .tooltip(info.fromLine ? `第 ${info.line} 行为尚未提交的本地修改` : '尚未有 Git 提交记录')
        .child(lineBadge)
        .child(div().px(6).py(1).rounded(4).border_1().border_color(alpha(p.greenFill, '66'))
          .bg(alpha(p.greenFill, p.dark ? '26' : '18')).text_color(p.green).font_semibold().text_size(10).child('NEW'))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted)
          .child(info.edited ? '本地未提交修改（保存后更新 Blame）' : info.fromLine ? '本地未提交修改' : '未提交到 Git'))
        .child(div().id('editor-tabsize').px(5).py(1).rounded(4).cursor_pointer()
          .text_size(10).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip('点击切换缩进宽度 (2 / 4 空格)')
          .on_click((_e, cx) => this.cycleTabSize(cx))
          .child(`${buf.tabSize} 空格`));
    }

    const timeText = info.authorTime ? formatRelativeTime(info.authorTime) : (info.date || '');
    const exactDate = info.authorTime ? formatIsoDate(info.authorTime) : '';
    const subject = info.summary ?? info.subject ?? '';
    const commitUrl = buildCommitUrl(buf.remoteInfo, info.sha);
    const review = buf.activeReviewSha === info.sha ? buf.activeReview : null;
    const tipParts = [
      `L${info.line} · ${info.sha ?? info.hash}`,
      [info.author, exactDate || timeText].filter(Boolean).join(' · '),
      subject,
      review?.url ? `${review.label}: ${review.url}` : commitUrl ? `Commit: ${commitUrl}` : '',
    ].filter(Boolean);

    return h_flex().id('files-git-commit').h(32).flex_none().px(10).gap(7).items_center().bg(t.surface)
      .border_t(1).border_color(t.border).text_size(11).tooltip(tipParts.join('\n'))
      .child(lineBadge)
      .child(div().id('files-git-hash').flex_none().px(6).py(1).rounded(4)
        .border_1().border_color(alpha(p.blueFill, '66'))
        .bg(alpha(p.blueFill, p.dark ? '26' : '16')).text_color(p.blue)
        .font_family(font).font_semibold().text_size(10).cursor_pointer()
        .hover(s => s.bg(t.hover))
        .tooltip(commitUrl ? `在浏览器打开提交 ${commitUrl}` : `点击复制提交哈希 ${info.sha ?? info.hash}`)
        .on_click((_e, cx) => {
          if (commitUrl) cx.open_url(commitUrl);
          else if (info.sha) cx.write_to_clipboard(info.sha);
        })
        .child(commitUrl ? `${info.hash} ↗` : info.hash))
      .when(Boolean(review), el => el.child(div().id('files-git-review').flex_none().px(6).py(1).rounded(4)
        .border_1().border_color(alpha(review.kind === 'MR' ? p.amberFill : p.purpleFill, '77'))
        .bg(alpha(review.kind === 'MR' ? p.amberFill : p.purpleFill, p.dark ? '28' : '18'))
        .text_color(review.kind === 'MR' ? p.amber : p.purple)
        .font_semibold().text_size(10).when(Boolean(review.url), e => e.cursor_pointer().hover(s => s.bg(t.hover))
          .tooltip(`在浏览器打开 ${review.url}`)
          .on_click((_e, cx) => cx.open_url(review.url)))
        .child(review.url ? `${review.label} ↗` : review.label)))
      .when(Boolean(info.author), el => el.child(div().flex_none().font_semibold().text_color(t.foreground).child(info.author)))
      .when(Boolean(timeText), el => el.child(div().flex_none().text_color(t.muted).child(timeText)))
      .when(Boolean(subject), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(subject)))
      .child(div().id('editor-tabsize').flex_none().px(5).py(1).rounded(4).cursor_pointer()
        .text_size(10).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip('点击切换缩进宽度 (2 / 4 空格)')
        .on_click((_e, cx) => this.cycleTabSize(cx))
        .child(`${buf.tabSize} 空格`));
  }

  findBar(t, p, editorW = 760) {
    if (!this.findOpen || !this.findInput) return null;
    const activeBuf = this.activeBuffer();
    const isLargeReadonly = Boolean(activeBuf?.largeMode && activeBuf.largeEditMode === 'readonly');
    if (isLargeReadonly) {
      const resultCurrent = this.isLargeSearchResultCurrent(activeBuf);
      const searchLoading = Boolean(activeBuf.largeSearchLoading && resultCurrent);
      const searchError = resultCurrent ? activeBuf.largeSearchError : null;
      const hits = resultCurrent ? (activeBuf.largeSearchMatches || []) : [];
      const countText = searchLoading
        ? '索引中…'
        : searchError
          ? '搜索错误'
          : (resultCurrent && !hits.length
            ? '无结果'
            : (hits.length
              ? `${Math.max(1, activeBuf.largeSearchIndex + 1)} / ${activeBuf.largeSearchTruncated ? `${hits.length}+` : hits.length}`
              : ''));
      const noHit = Boolean(resultCurrent && !searchLoading && !searchError && hits.length === 0);
      const hasMatches = hits.length > 0;
      const selectedSeed = this.selectedLargeSeed(activeBuf);
      const showSearchSelected = Boolean(selectedSeed && selectedSeed !== this.findQuery);
      const barW = Math.min(560, Math.max(280, editorW - 28));
      const listH = Math.min(220, hits.length * 26);
      const optBtn = (id, label, active, tip, key) => div().id(id).h(22).px(5).flex_none()
        .flex().items_center().justify_center().rounded(5).text_size(11).font_semibold().cursor_pointer()
        .border_1().border_color(active ? alpha(p.blueFill, '99') : t.border)
        .bg(active ? alpha(p.blueFill, p.dark ? '30' : '1e') : t.raised)
        .text_color(active ? p.blue : t.muted)
        .hover(s => s.bg(t.hover).when(!active, h => h.text_color(t.foreground)))
        .tooltip(tip)
        .on_click((_e, cx) => this.toggleFindOption(key, cx))
        .child(label);

      return v_flex().id('files-large-find-wrap').absolute().top(8).right(16).w(barW).gap(4)
        .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
        .child(h_flex().id('files-find-bar').w_full().h(36).px(8).gap(5).items_center()
          .rounded(8).bg(t.surface).border_1().border_color(t.border).shadow_lg().text_size(12)
          .child(div().flex_1().min_w(72).h(24).rounded(5).overflow_hidden()
            .key_context('SearchKeywordHistory').tooltip('输入后按 Enter 搜索全文件（选中正文按 ⌘F 自动填入并搜索）')
            .on_action('search-history.previous', (_ev, cx) => this.recallFindHistory(-1, cx))
            .on_action('search-history.next', (_ev, cx) => this.recallFindHistory(1, cx))
            .bg(t.background).border_1()
            .border_color(searchError ? alpha(p.redFill, 'aa') : noHit ? alpha(p.amberFill, '88') : t.border)
            .child(Input.new(this.findInput).w_full().h_full().text_size(12)))
          .when(showSearchSelected, el => el.child(div().id('files-find-search-selected').h(22).px(6).flex_none()
            .flex().items_center().justify_center().rounded(5).text_size(10.5).font_semibold().cursor_pointer()
            .border_1().border_color(alpha(p.blueFill, '99'))
            .bg(alpha(p.blueFill, p.dark ? '30' : '1e'))
            .text_color(p.blue).hover(s => s.bg(t.hover))
            .tooltip(`搜索选中文字「${selectedSeed}」(⌘F)`)
            .on_click((_e, cx) => this.openFind(cx))
            .child('搜选中')))
          .child(div().id('files-large-find-run').h(22).px(7).flex_none()
            .flex().items_center().justify_center().rounded(5).text_size(11).font_semibold().cursor_pointer()
            .border_1().border_color(alpha(p.blueFill, '88'))
            .bg(alpha(p.blueFill, p.dark ? '30' : '1e'))
            .text_color(p.blue).hover(s => s.bg(t.hover))
            .tooltip('执行全文件索引搜索 (Enter)')
            .on_click((_e, cx) => this.handleLargeFindSubmit(1, cx))
            .child('搜索'))
          .child(optBtn('files-find-case', 'Aa', this.findCase, '区分大小写 (Alt+C)', 'findCase'))
          .child(optBtn('files-find-word', 'ab', this.findWord, '全词匹配 (Alt+W)', 'findWord'))
          .child(optBtn('files-find-regex', '.*', this.findRegex, '正则表达式 (Alt+R)', 'findRegex'))
          .when(Boolean(countText), el => el.child(div().id('files-find-count').flex_none().px(3)
            .text_size(10.5).font_semibold()
            .text_color(searchError ? p.red : noHit ? p.amber : t.muted)
            .when(Boolean(searchError), e => e.tooltip(searchError))
            .child(countText)))
          .when(hasMatches, el => el.child(div().id('files-large-find-list-toggle').h(22).px(5).flex_none()
            .flex().items_center().justify_center().rounded(5).text_size(10.5).font_semibold().cursor_pointer()
            .border_1().border_color(activeBuf.largeSearchOpen ? alpha(p.blueFill, '88') : t.border)
            .bg(activeBuf.largeSearchOpen ? alpha(p.blueFill, p.dark ? '2c' : '18') : t.raised)
            .text_color(activeBuf.largeSearchOpen ? p.blue : t.muted)
            .hover(s => s.bg(t.hover))
            .tooltip(activeBuf.largeSearchOpen ? '收起命中列表' : '展开命中列表')
            .on_click((_e, cx) => { activeBuf.largeSearchOpen = !activeBuf.largeSearchOpen; cx.notify(); })
            .child('列表')))
          .child(div().id('files-find-prev').w(22).h(22).flex_none().flex().items_center().justify_center().rounded(5)
            .border_1().border_color(t.border).bg(t.raised)
            .text_color(hasMatches ? t.foreground : t.dim)
            .when(hasMatches, e => e.cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => this.stepLargeSearch(-1, cx)))
            .tooltip('上一个命中 (Shift+Enter / Shift+F3)')
            .child('↑'))
          .child(div().id('files-find-next').w(22).h(22).flex_none().flex().items_center().justify_center().rounded(5)
            .border_1().border_color(t.border).bg(t.raised)
            .text_color(hasMatches ? t.foreground : t.dim)
            .when(hasMatches, e => e.cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => this.stepLargeSearch(1, cx)))
            .tooltip('下一个命中 (Enter / F3 / ⌘G)')
            .child('↓'))
          .child(div().id('files-find-close').w(22).h(22).flex_none().flex().items_center().justify_center().rounded(5)
            .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
            .tooltip('关闭查找 (Esc)')
            .on_click((_e, cx) => { activeBuf.largeSearchOpen = false; this.closeFind(cx); })
            .child('✕')))
        .when(resultCurrent && activeBuf.largeSearchOpen && hasMatches, el => el.child(
          v_flex().id('files-large-find-results').relative().w_full().h(listH + 2)
            .rounded(8).bg(t.surface).border_1().border_color(t.border).shadow_lg().overflow_hidden()
            .child(v_virtual_list('files-large-hits', hits.length, 26,
              i => `${activeBuf.id}:${activeBuf.largeSearchSerial}:${i}`,
              range => hits.slice(range.start, range.end).map((hit, idx) => {
                const realIdx = range.start + idx;
                const selected = realIdx === activeBuf.largeSearchIndex;
                return h_flex().w_full().h(26).px(8).gap(8).items_center().cursor_pointer()
                  .bg(selected ? p.selectedBg : t.surface)
                  .hover(s => s.when(!selected, h => h.bg(t.hover)))
                  .child(div().w(62).flex_none().text_size(10.5).font_semibold()
                    .text_color(selected ? p.blue : t.muted).child(`L${hit.line}`))
                  .child(div().flex_1().min_w(0).truncate().text_size(11)
                    .text_color(hit.omitted ? t.dim : t.foreground)
                    .child(hit.snippet || '（空行）'))
                  .child(div().flex_none().text_size(9.5).text_color(t.dim)
                    .child(formatBytes(hit.byteOffset)));
              }))
              .track_scroll(this.largeSearchScroll).w_full().h(listH)
              .on_item_click((key, cx) => {
                const parts = key.split(':');
                const idx = Number(parts[parts.length - 1]);
                const ser = Number(parts[parts.length - 2]);
                const bufId = parts.slice(0, -2).join(':');
                const cur = this.activeBuffer();
                if (!cur || cur.id !== bufId || ser !== cur.largeSearchSerial) return;
                this.selectLargeSearchMatch(cur, idx, cx);
              }))
            .child(Scrollbar.vertical('files-large-hits').viewport_from_layout().absolute().inset_0())));
    }
    const countText = this.findDebounceTimer ? '…' : formatMatchCount(this.findMatches, this.findIndex, {
      query: this.findQuery,
      truncated: this.findTruncated,
      error: this.findError,
    });
    const noHit = Boolean(this.findQuery && !this.findDebounceTimer && !this.findError && this.findMatches.length === 0);
    const hasMatches = this.findMatches.length > 0;
    let selectedSeed = null;
    if (!this.blameMode && this.code && !this.findCenterTimer && typeof this.fileText === 'string') {
      try {
        selectedSeed = extractSeedQuery(this.fileText, this.code.selected_range());
      } catch { /* ignore */ }
    }
    const showSearchSelected = Boolean(selectedSeed && selectedSeed !== this.findQuery);
    const barW = Math.min(460, Math.max(260, editorW - 28));
    const optBtn = (id, label, active, tip, key) => div().id(id).h(22).px(5).flex_none()
      .flex().items_center().justify_center().rounded(5).text_size(11).font_semibold().cursor_pointer()
      .border_1().border_color(active ? alpha(p.blueFill, '99') : t.border)
      .bg(active ? alpha(p.blueFill, p.dark ? '30' : '1e') : t.raised)
      .text_color(active ? p.blue : t.muted)
      .hover(s => s.bg(t.hover).when(!active, h => h.text_color(t.foreground)))
      .tooltip(tip)
      .on_click((_e, cx) => this.toggleFindOption(key, cx))
      .child(label);

    return h_flex().id('files-find-bar').absolute().top(8).right(16).w(barW).h(36).px(8).gap(5).items_center()
      .rounded(8).bg(t.surface).border_1().border_color(t.border).shadow_lg().text_size(12)
      .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
      .child(div().flex_1().min_w(72).h(24).rounded(5).overflow_hidden()
        .key_context('SearchKeywordHistory').tooltip('↑ ↓ 搜索历史 · Enter / Shift+Enter 切换匹配')
        .on_action('search-history.previous', (_ev, cx) => this.recallFindHistory(-1, cx))
        .on_action('search-history.next', (_ev, cx) => this.recallFindHistory(1, cx))
        .bg(t.background).border_1()
        .border_color(this.findError ? alpha(p.redFill, 'aa') : noHit ? alpha(p.amberFill, '88') : t.border)
        .child(Input.new(this.findInput).w_full().h_full().text_size(12)))
      .when(showSearchSelected, el => el.child(div().id('files-find-search-selected').h(22).px(6).flex_none()
        .flex().items_center().justify_center().rounded(5).text_size(10.5).font_semibold().cursor_pointer()
        .border_1().border_color(alpha(p.blueFill, '99'))
        .bg(alpha(p.blueFill, p.dark ? '30' : '1e'))
        .text_color(p.blue).hover(s => s.bg(t.hover))
        .tooltip(`搜索选中文字「${selectedSeed}」(⌘F)`)
        .on_click((_e, cx) => this.openFind(cx))
        .child('搜选中')))
      .child(optBtn('files-find-case', 'Aa', this.findCase, '区分大小写 (Alt+C)', 'findCase'))
      .child(optBtn('files-find-word', 'ab', this.findWord, '全词匹配 (Alt+W)', 'findWord'))
      .child(optBtn('files-find-regex', '.*', this.findRegex, '正则表达式 (Alt+R)', 'findRegex'))
      .when(Boolean(countText), el => el.child(div().id('files-find-count').flex_none().px(3)
        .text_size(10.5).font_semibold()
        .text_color(this.findError ? p.red : noHit ? p.amber : t.muted)
        .when(Boolean(this.findError), e => e.tooltip(this.findError))
        .child(countText)))
      .child(div().id('files-find-prev').w(22).h(22).flex_none().flex().items_center().justify_center().rounded(5)
        .border_1().border_color(t.border).bg(t.raised)
        .text_color(hasMatches ? t.foreground : t.dim)
        .when(hasMatches, e => e.cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.stepFind(-1, cx)))
        .tooltip('上一个匹配 (Shift+Enter / Shift+F3)')
        .child('↑'))
      .child(div().id('files-find-next').w(22).h(22).flex_none().flex().items_center().justify_center().rounded(5)
        .border_1().border_color(t.border).bg(t.raised)
        .text_color(hasMatches ? t.foreground : t.dim)
        .when(hasMatches, e => e.cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.stepFind(1, cx)))
        .tooltip('下一个匹配 (Enter / F3 / ⌘G)')
        .child('↓'))
      .child(div().id('files-find-close').w(22).h(22).flex_none().flex().items_center().justify_center().rounded(5)
        .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip('关闭查找 (Esc)')
        .on_click((_e, cx) => this.closeFind(cx))
        .child('✕'));
  }

  largeFileBar(buf, t, p, editorW = 760) {
    if (!buf?.largeMode) return null;
    const win = buf.largeWindow;
    const stat = buf.largeStat;
    const size = stat?.size ?? 0;
    const isFull = buf.largeEditMode === 'full';
    const isFrag = buf.largeEditMode === 'fragment';
    const compact = editorW < 600;
    const badgeLabel = isFull ? '全量降级' : isFrag ? '编辑片段' : (compact ? '大文件' : '大文件只读');
    const badgeColor = isFull || isFrag ? p.amber : p.blue;
    const badgeFill = isFull || isFrag ? p.amberFill : p.blueFill;
    const rangeText = isFull
      ? `${formatBytes(size)} · 关闭高亮/折叠/自动同步`
      : formatWindowRange(win, size);
    const cacheText = (() => {
      if (!buf.on) return null;
      if (buf.largeCacheStatus === 'ready') return compact ? '⚡' : '⚡ 已缓存';
      if (buf.largeCacheStatus === 'loading') {
        const prog = buf.largeCacheProgress;
        const pct = prog?.total > 0 ? Math.min(99, Math.round((prog.done / prog.total) * 100)) : 0;
        return compact ? `${pct}%` : `缓存 ${pct}%`;
      }
      if (buf.largeCacheStatus === 'error') return compact ? '重试' : '重试缓存';
      return compact ? '缓存' : '本地缓存';
    })();
    const navBtn = (id, label, disabled, tip, onClick) => div().id(id).h(22).px(compact ? 5 : 6).flex_none()
      .flex().items_center().justify_center().rounded(5).text_size(10.5).font_semibold()
      .border_1().border_color(t.border).bg(t.raised)
      .text_color(disabled ? t.dim : t.foreground)
      .when(!disabled, e => e.cursor_pointer().hover(s => s.bg(t.hover)).on_click(onClick))
      .tooltip(tip).child(label);

    return h_flex().id('files-large-bar').h(32).flex_none().px(8).gap(6).items_center()
      .bg(t.surface).border_b(1).border_color(t.border).text_size(11).overflow_hidden()
      .child(div().px(6).py(1).rounded(4).flex_none().font_semibold().text_size(10)
        .border_1().border_color(alpha(badgeFill, '66'))
        .bg(alpha(badgeFill, p.dark ? '26' : '16'))
        .text_color(badgeColor).child(badgeLabel))
      .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.muted)
        .tooltip(buf.largeJumpError || buf.largeReadNotice || rangeText)
        .child(buf.largeEditPreparing ? '准备编辑中…' : (buf.largeWindowLoading ? '读取窗口中…' : rangeText)))
      .child(h_flex().id('files-large-controls').min_w(0).flex_none().max_w(Math.max(180, editorW - 96)).gap(compact ? 4 : 6).items_center().overflow_x_scroll()
        .when(!isFull && Boolean(win), el => el
          .child(navBtn('large-head', compact ? '⏮' : '开头', Boolean(win?.bof), '跳到文件开头',
            (_e, cx) => this.navigateLargeWindow(buf, { mode: 'head', offset: 0, length: LARGE_WINDOW_BYTES, immediate: true }, cx)))
          .child(navBtn('large-prev', compact ? '←' : '← 上页', Boolean(win?.bof), '向上翻一页',
            (_e, cx) => this.navigateLargeWindow(buf, { mode: 'end', offset: Math.max(0, win.byteStart), length: LARGE_WINDOW_BYTES, immediate: true, relative: 'prev' }, cx)))
          .child(navBtn('large-next', compact ? '→' : '下页 →', Boolean(win?.eof), '向下翻一页',
            (_e, cx) => this.navigateLargeWindow(buf, { mode: 'start', offset: Math.max(0, win.byteEnd), length: LARGE_WINDOW_BYTES, immediate: true, relative: 'next' }, cx)))
          .child(navBtn('large-tail', compact ? '⏭' : '末尾', Boolean(win?.eof), '跳到文件末尾',
            (_e, cx) => this.navigateLargeWindow(buf, { mode: 'tail', offset: size, length: LARGE_WINDOW_BYTES, immediate: true }, cx)))
          .when(Boolean(this.largeJumpInput), e => e
            .child(div().w(compact ? 78 : 112).h(22).px(4).flex_none().flex().items_center().rounded(5).overflow_hidden()
              .bg(t.background).border_1().border_color(buf.largeJumpError ? alpha(p.redFill, 'aa') : t.input || t.border)
              .tooltip('输入 42% / 10M / 500K / 字节偏移后按 Enter 跳转')
              .child(Input.new(this.largeJumpInput).w_full().h_full().text_size(10.5)))
            .child(navBtn('large-jump', compact ? '跳' : '跳转', false, '按百分比或字节偏移跳转', (_e, cx) => this.submitLargeJump(cx))))
          .child(div().id('large-refresh').w(22).h(22).flex_none()
            .flex().items_center().justify_center().rounded(5).text_size(12).font_semibold()
            .border_1().border_color(t.border).bg(t.raised).text_color(t.foreground)
            .cursor_pointer().hover(s => s.bg(t.hover))
            .tooltip('刷新文件最新大小与当前窗口')
            .on_click((_e, cx) => this.reloadBufferFromDisk(buf, cx))
            .child('↻')))
        .when(Boolean(buf.on && cacheText && size <= MANUAL_CACHE_MAX_BYTES), el => el
          .child(div().id('large-cache-btn').h(22).px(compact ? 5 : 7).flex_none().flex().items_center().gap(4).rounded(5)
            .border_1().border_color(buf.largeCacheStatus === 'ready' ? alpha(p.greenFill, '66') : t.border)
            .bg(buf.largeCacheStatus === 'ready' ? alpha(p.greenFill, p.dark ? '22' : '14') : t.raised)
            .text_size(10).font_semibold()
            .text_color(buf.largeCacheStatus === 'ready' ? p.green : buf.largeCacheStatus === 'error' ? p.red : t.muted)
            .when(buf.largeCacheStatus !== 'ready' && buf.largeCacheStatus !== 'loading', b => b
              .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => this.startLargeCacheDownload(buf, cx)))
            .tooltip(buf.largeCacheStatus === 'ready'
              ? '已缓存至本机私有临时目录，翻页与 rg 搜索均为纯本地速度'
              : (buf.largeCacheError || '拉取到本地临时目录，加速后续搜索和跨偏移跳转'))
            .child(cacheText)
            .when(buf.largeCacheStatus === 'loading', b => b.child(div().id('large-cache-cancel')
              .px(3).rounded(3).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
              .tooltip('取消下载缓存')
              .on_click((_e, cx) => { cx.stop_propagation(); this.cancelLargeCacheDownload(buf, cx); })
              .child('×'))))));
  }

  editBanner(buf, t, p) {
    if (!buf) return null;
    if (buf.largeEditConfirmFull) {
      return h_flex().id('files-large-full-confirm').h(36).flex_none().px(12).gap(8).items_center()
        .bg(alpha(p.amberFill, p.dark ? '24' : '16')).border_b(1).border_color(alpha(p.amberFill, '66')).text_size(11)
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(p.amber)
          .child('全量编辑（降级模式）将关闭语法高亮、折叠、自动同步与草稿兜底，仅手动 ⌘S 保存'))
        .child(div().id('files-large-full-ok').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(alpha(p.blueFill, p.dark ? '34' : '20')).border_1().border_color(alpha(p.blueFill, '88'))
          .text_color(p.blue).font_semibold().cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.confirmLargeFullEdit(buf, cx)).child('确认进入'))
        .child(div().id('files-large-full-cancel').px(6).h(22).flex_none().flex().items_center().rounded(5)
          .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { buf.largeEditConfirmFull = false; cx.notify(); }).child('取消'));
    }
    if (buf.saveConflict) {
      return h_flex().id('files-conflict-banner').h(36).flex_none().px(12).gap(8).items_center()
        .bg(alpha(p.amberFill, p.dark ? '24' : '16')).border_b(1).border_color(alpha(p.amberFill, '66')).text_size(11)
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(p.amber)
          .child(buf.saveError || '文件已被外部修改，是否重新加载或强制覆盖？'))
        .child(div().id('files-conflict-reload').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(t.raised).border_1().border_color(t.border).text_color(t.foreground).cursor_pointer()
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.reloadBufferFromDisk(buf, cx)).child('重新加载'))
        .when(!buf.largeMode, el => el.child(div().id('files-conflict-force').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(alpha(p.redFill, p.dark ? '34' : '20')).border_1().border_color(alpha(p.redFill, '88'))
          .text_color(p.red).font_semibold().cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.saveBuffer(buf, cx, { force: true, after: this.pendingAction })).child('强制覆盖')))
        .child(div().id('files-conflict-dismiss').px(6).h(22).flex_none().flex().items_center().rounded(5)
          .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { buf.saveConflict = false; buf.saveError = null; cx.notify(); }).child('✕'));
    }
    if (buf.saveError) {
      return h_flex().id('files-save-error').h(36).flex_none().px(12).gap(8).items_center()
        .bg(alpha(p.redFill, p.dark ? '22' : '14')).border_b(1).border_color(alpha(p.redFill, '66')).text_size(11)
        .child(div().flex_1().min_w(0).truncate().text_color(p.red).child(buf.saveError))
        .child(div().id('files-save-retry').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(t.raised).border_1().border_color(t.border).text_color(t.foreground).cursor_pointer()
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.saveBuffer(buf, cx, { after: this.pendingAction })).child('重试'))
        .child(div().id('files-save-dismiss').px(6).h(22).flex_none().flex().items_center().rounded(5)
          .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { buf.saveError = null; cx.notify(); }).child('✕'));
    }
    if (this.pendingAction) {
      const action = this.pendingAction;
      return h_flex().id('files-unsaved-banner').h(36).flex_none().px(12).gap(8).items_center()
        .bg(alpha(p.amberFill, p.dark ? '24' : '16')).border_b(1).border_color(alpha(p.amberFill, '66')).text_size(11)
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(p.amber)
          .child(`「${buf.name}」有未保存修改`))
        .child(div().id('files-pending-save').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(alpha(p.blueFill, p.dark ? '34' : '20')).border_1().border_color(alpha(p.blueFill, '88'))
          .text_color(p.blue).font_semibold().cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.saveBuffer(buf, cx, { after: action })).child('保存并继续'))
        .child(div().id('files-pending-discard').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(t.raised).border_1().border_color(t.border).text_color(p.red).cursor_pointer()
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => {
            const skipReload = action.type !== 'blame';
            this.revertBuffer(buf, cx, { skipReload });
            this.runPendingAction(action, cx);
          }).child('放弃修改'))
        .child(div().id('files-pending-cancel').px(6).h(22).flex_none().flex().items_center().rounded(5)
          .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.pendingAction = null; cx.notify(); }).child('取消'));
    }
    if (buf.externalChange && buf.dirty) {
      return h_flex().id('files-external-change-banner').h(36).flex_none().px(12).gap(8).items_center()
        .bg(alpha(p.amberFill, p.dark ? '24' : '16')).border_b(1).border_color(alpha(p.amberFill, '66')).text_size(11)
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(p.amber)
          .child('磁盘上的文件已被外部修改，当前有未保存更改'))
        .child(div().id('files-external-reload').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(t.raised).border_1().border_color(t.border).text_color(t.foreground).cursor_pointer()
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.reloadBufferFromDisk(buf, cx)).child('重新加载'))
        .child(div().id('files-external-overwrite').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(alpha(p.redFill, p.dark ? '34' : '20')).border_1().border_color(alpha(p.redFill, '88'))
          .text_color(p.red).font_semibold().cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.saveBuffer(buf, cx, { force: true })).child('强制覆盖'))
        .child(div().id('files-external-dismiss').px(6).h(22).flex_none().flex().items_center().rounded(5)
          .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => {
            buf.externalChange = false;
            buf.dismissedExternalText = buf.externalDiskText;
            cx.notify();
          }).child('✕'));
    }
    if (buf.deletedOnDisk) {
      return h_flex().id('files-deleted-banner').h(36).flex_none().px(12).gap(8).items_center()
        .bg(alpha(p.amberFill, p.dark ? '24' : '16')).border_b(1).border_color(alpha(p.amberFill, '66')).text_size(11)
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(p.amber)
          .child(buf.dirty
            ? '文件已在磁盘上被删除（有未保存修改，保存可重新创建）'
            : '文件已在磁盘上被删除，可保存以重新创建或关闭标签'))
        .child(div().id('files-deleted-save').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(alpha(p.blueFill, p.dark ? '34' : '20')).border_1().border_color(alpha(p.blueFill, '88'))
          .text_color(p.blue).font_semibold().cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.saveBuffer(buf, cx, { force: true })).child('重新保存'))
        .child(div().id('files-deleted-close').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(t.raised).border_1().border_color(t.border).text_color(t.foreground).cursor_pointer()
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.closeBufferNow(buf.id, cx)).child('关闭标签'))
        .child(div().id('files-deleted-dismiss').px(6).h(22).flex_none().flex().items_center().rounded(5)
          .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => {
            buf.deletedOnDisk = false;
            buf.dismissedDeleted = true;
            cx.notify();
          }).child('✕'));
    }
    if (buf.recoverableDraft && !buf.dirty) {
      return h_flex().id('files-draft-banner').h(36).flex_none().px(12).gap(8).items_center()
        .bg(alpha(p.blueFill, p.dark ? '22' : '14')).border_b(1).border_color(alpha(p.blueFill, '66')).text_size(11)
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(p.blue)
          .child(buf.recoverableDraft.matchesDiskBase
            ? '检测到上次未保存的本地草稿，是否恢复？'
            : '检测到上次未保存草稿（原文件已变更），是否覆盖恢复？'))
        .child(div().id('files-draft-restore').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(alpha(p.blueFill, p.dark ? '34' : '20')).border_1().border_color(alpha(p.blueFill, '88'))
          .text_color(p.blue).font_semibold().cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.restoreDraft(buf, cx)).child('恢复草稿'))
        .child(div().id('files-draft-discard').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(t.raised).border_1().border_color(t.border).text_color(t.muted).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.discardDraft(buf, cx)).child('丢弃'));
    }
    if (buf.largeMode && (buf.largeJumpError || buf.largeReadNotice)) {
      const msg = buf.largeJumpError || buf.largeReadNotice;
      return h_flex().id('files-large-notice').h(30).flex_none().px(12).gap(8).items_center()
        .bg(alpha(p.amberFill, p.dark ? '18' : '10')).border_b(1).border_color(alpha(p.amberFill, '44')).text_size(11)
        .child(div().flex_1().min_w(0).truncate().text_color(p.amber).child(msg))
        .when(Boolean(buf.largeJumpError), el => el.child(div().id('files-large-notice-close')
          .px(5).rounded(4).text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { buf.largeJumpError = null; cx.notify(); }).child('✕')));
    }
    return null;
  }

  consumeSharedRequest(cx) {
    const req = shared(OPEN_REQUEST_KEY);
    if (!req || !req.id || req.id === this.lastRequest) return;
    const myPane = this.paneId ?? this.claimPaneId();
    if (req.targetPane) {
      if (myPane !== req.targetPane) return;
    } else {
      const myLive = this.livePane();
      const activeSpace = spaces().find(s => s.active);
      if (!activeSpace || (req.space && activeSpace.id !== req.space)) return;
      const activeTab = activeSpace.tabs?.find(t => t.active);
      if (myLive && activeTab && myLive.tab !== activeTab.id) return;
    }

    this.lastRequest = req.id;
    cx.spawn(async cx => {
      if (shared(OPEN_REQUEST_KEY)?.id !== req.id) return;
      setShared(OPEN_REQUEST_KEY, null);
      if (req.action === 'close') {
        this.requestAction({ type: 'close-pane' }, cx);
        if (this.pendingAction && this.paneId) {
          try { run('pane.focus', { pane: this.paneId }); } catch { /* ignore */ }
        }
        return;
      }
      if (req.action === 'toggle-explorer') {
        if (!this.buffers.length) {
          this.closeSelfPane(cx);
          return;
        }
        if (req.cwd && !this.root) this.root = normalizeAbsPath(req.cwd);
        this.toggleExplorer(cx);
        return;
      }
      if (req.kind === 'dir') {
        if (req.path) this.root = normalizeAbsPath(req.path);
        if (req.on !== undefined) this.on = req.on ?? null;
        this.treeOpen = true;
        this.refreshTree(cx, true);
        this.syncPaneTitle();
        cx.notify();
        return;
      }
      this.openBuffer(req, cx);
    });
  }

  render(cx) {
    if (checking()) return div().child('Code Editor & Explorer');
    const visible = window()?.visible !== false;
    if (visible) {
      if (this.tabWasHidden && this.isTabVisible()) {
        this.stopPollTimer();
        this.ensurePollTimer(cx, 50);
      } else if (!this.pollTimer) {
        this.ensurePollTimer(cx, 1000);
      }
    }
    const allPanes = panes();
    const hadPane = Boolean(this.paneId);
    this.claimPaneId(allPanes);
    if (!hadPane && this.paneId) {
      cx.timer.after(0, () => this.syncPaneTitle());
    }
    this.consumeSharedRequest(cx);

    const t = theme();
    const p = palette(t);
    const cfg = settings();
    const font = cfg.font_family ?? 'JetBrains Mono';
    const fontSize = Math.min(14, Math.max(11, Number(cfg.font_size) || 12));
    const buf = this.activeBuffer();
    if (visible && this.isBufferDehydrated(buf) && this.isTabVisible()) {
      this.loadBufferContent(buf, { on: buf.on, line: buf.cursorLine, column: 1, focus: false }, cx);
    }
    const live = this.livePane(allPanes);
    const siblingCount = live ? allPanes.filter(x => x.tab === live.tab).length : 0;

    const totalW = this.width ?? 760;
    const totalH = this.height ?? 720;
    const showTree = this.treeOpen && (totalW >= 420 || !buf);
    const treeW = showTree ? (buf ? Math.min(240, Math.max(175, Math.round(totalW * 0.28))) : totalW) : 0;
    const editorW = Math.max(200, totalW - treeW);

    const headerH = 38;
    const findBar = buf ? this.findBar(t, p, editorW) : null;
    const banner = this.editBanner(buf, t, p);
    const bannerH = banner ? (buf?.largeMode && !buf.saveConflict && !buf.saveError && !this.pendingAction && !buf.largeEditConfirmFull && (buf.largeJumpError || buf.largeReadNotice) ? 30 : 36) : 0;
    const largeBar = buf?.largeMode ? this.largeFileBar(buf, t, p, editorW) : null;
    const largeBarH = largeBar ? 32 : 0;
    const bar = buf && !buf.largeMode ? this.commitBar(buf, t, p) : null;
    const barH = bar ? 32 : 0;
    const bodyH = Math.max(120, totalH - headerH - bannerH - largeBarH - barH);
    this.editorBodyH = bodyH;
    this.editorContentW = editorW;

    const rowH = Math.ceil(fontSize * 1.75);
    const charW = fontSize * 0.64;
    const blameColW = Math.min(240, Math.max(176, Math.round(editorW * 0.30)));
    const gutterW = Math.ceil((buf?.blameRows?.gutterChars ?? 3) * charW) + 14;
    const blameContentW = Math.max(editorW - 2, blameColW + gutterW + Math.ceil((buf?.blameRows?.longest ?? 0) * charW) + 32);
    const showBlameBtn = Boolean(!buf?.largeMode && buf?.editor && (buf.inGitRepo || buf.blameData || buf.gitCommit?.committed || buf.blameLoading));

    const toolBtn = (id, label, active, tip, onClick) => div().id(id).px(7).h(24).flex_none()
      .flex().items_center().justify_center().rounded(6)
      .border_1().border_color(active ? alpha(p.blueFill, '99') : t.border)
      .bg(active ? alpha(p.blueFill, p.dark ? '30' : '1e') : t.raised)
      .text_color(active ? p.blue : t.muted)
      .font_semibold().text_size(11).cursor_pointer()
      .hover(s => s.bg(t.hover).when(!active, h => h.text_color(t.foreground)))
      .tooltip(tip)
      .on_click(onClick)
      .child(label);

    let root = v_flex().id('code-editor').size_full().min_h(0).overflow_hidden()
      .bg(t.background).text_color(t.foreground).text_size(13)
      .key_context('CodeSearchFiles').track_focus(this.rootHandle);
    for (const command of FILES_COMMANDS) {
      root = root.on_action(`code-search-files.${command}`, (_ev, cx) => {
        if (this.handleCommand(command, cx)) cx.stop_propagation();
        else cx.propagate();
      });
    }

    return root
      .on_size_change((size, cx) => {
        const zoom = settings().zoom ?? 1;
        const height = Math.round(size.height / zoom);
        const width = Math.round(size.width / zoom);
        if (height !== this.height || width !== this.width) {
          this.height = height;
          this.width = width;
          cx.notify();
        }
      })
      // Top bar: Explorer toggle + multi-file buffer tabs + compact action buttons
      .child(h_flex().h(headerH).flex_none().px(8).gap(6).items_center()
        .bg(t.surface).border_b(1).border_color(t.border)
        .child(div().id('editor-toggle-tree').w(26).h(24).flex_none().flex().items_center().justify_center()
          .rounded(6).cursor_pointer().border_1()
          .border_color(this.treeOpen ? alpha(p.blueFill, '99') : t.border)
          .bg(this.treeOpen ? alpha(p.blueFill, p.dark ? '30' : '1e') : t.raised)
          .hover(s => s.bg(t.hover))
          .tooltip(this.treeOpen ? '收起文件目录树 (⌘E)' : '展开文件目录树 (⌘E)')
          .on_click((_e, cx) => this.toggleExplorer(cx))
          .child(svg('mods/code-search-files/folder.svg').size(13)
            .text_color(this.treeOpen ? p.blue : t.muted)))
        // Buffer tabs strip
        .child(h_flex().id('editor-tabs').flex_1().min_w(0).h_full().gap(4).items_center().overflow_x_scroll()
          .when(!this.buffers.length, el => el.child(div().px(4).truncate().text_size(12).font_medium()
            .text_color(t.muted).child(baseNameOf(this.root) || this.root || 'Explorer')))
          .children(this.buffers.map(b => {
            const active = b.id === this.activeBufferId;
            return h_flex().id(`buf-${b.id}`).h(26).flex_none().max_w(210).pl(9).pr(5).gap(5).items_center()
              .rounded(6).cursor_pointer().border_1()
              .border_color(active ? alpha(p.blueFill, '77') : t.border)
              .bg(active ? t.background : t.chrome)
              .hover(s => s.when(!active, h => h.bg(t.hover)))
              .tooltip(`${b.on ? `${b.on}:${b.path}` : b.path}\n⌘L 复制路径 · 右键${b.pinned ? '取消固定' : '固定标签'}`)
              .on_click((_e, cx) => this.selectBuffer(b.id, cx))
              .on_mouse_down('right', (_e, cx) => { cx.stop_propagation(); this.togglePinBuffer(b.id, cx); })
              .child(div().min_w(0).truncate().text_size(11.5)
                .text_color(active ? t.foreground : t.muted)
                .when(active, e => e.font_semibold())
                .child(b.name))
              .when(b.dirty, e => e.child(div().flex_none().text_size(9).text_color(p.amber)
                .tooltip('有未保存修改（⌘S 保存）').child('●')))
              .when(Boolean(b.saveNotice && !b.dirty && !b.saving), e => e.child(div().flex_none()
                .px(4).rounded(3).bg(alpha(p.greenFill, p.dark ? '26' : '18'))
                .text_size(9.5).font_semibold().text_color(p.green).child(b.saveNotice)))
              .when(!b.pinned && active, e => e.child(div().id(`buf-pin-${b.id}`).w(16).h(16).flex_none()
                .flex().items_center().justify_center().rounded(4).text_color(t.dim)
                .hover(s => s.bg(t.hover).text_color(t.foreground))
                .tooltip('固定标签（固定后置前、不被自动回收、⌘W 不关闭）')
                .on_click((_e, cx) => { cx.stop_propagation(); this.togglePinBuffer(b.id, cx); })
                .child(svg('mods/code-search-files/pin.svg').size(11).text_color(t.dim))))
              .child(b.pinned
                ? div().id(`buf-unpin-${b.id}`).w(16).h(16).flex_none().flex().items_center().justify_center()
                  .rounded(4).hover(s => s.bg(t.hover))
                  .tooltip('取消固定')
                  .on_click((_e, cx) => { cx.stop_propagation(); this.togglePinBuffer(b.id, cx); })
                  .child(svg('mods/code-search-files/pin.svg').size(11).text_color(p.blue))
                : div().id(`buf-close-${b.id}`).w(16).h(16).flex_none().flex().items_center().justify_center()
                  .rounded(4).text_size(10).text_color(t.dim)
                  .hover(s => s.bg(t.hover).text_color(t.foreground))
                  .tooltip('关闭标签 (⌘W)')
                  .on_click((_e, cx) => { cx.stop_propagation(); this.requestCloseBuffer(b.id, cx); })
                  .child('×'));
          })))
        // Right action group
        .when(Boolean(buf && (buf.dirty || buf.saving)), el => el
          .child(div().id('files-save').px(8).h(24).flex_none().flex().items_center().rounded(6)
            .border_1().border_color(alpha(p.blueFill, '88'))
            .bg(alpha(p.blueFill, p.dark ? '30' : '1e'))
            .text_color(p.blue).font_semibold().text_size(11)
            .when(!buf.saving, b => b.cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => this.saveBuffer(buf, cx)))
            .tooltip('保存修改 (⌘S / Ctrl+S)')
            .child(buf.saving ? '保存中…' : '保存'))
          .when(!buf.saving, e => e.child(div().id('files-revert').px(7).h(24).flex_none().flex().items_center().rounded(6)
            .border_1().border_color(t.border).bg(t.raised).text_color(t.muted).text_size(11)
            .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
            .tooltip('放弃未保存修改并恢复到上次保存内容')
            .on_click((_e, cx) => this.revertBuffer(buf, cx))
            .child('还原'))))
        .when(Boolean(buf?.largeMode && buf.largeEditMode === 'readonly' && buf.largeWindow), el => {
          const canFrag = isLargeFragmentEditable(buf.largeWindow);
          const canFull = isFullEditEligible(buf.largeStat?.size, buf.largeStat);
          return el
            .child(div().id('large-edit-fragment').px(7).h(24).flex_none()
              .flex().items_center().justify_center().rounded(6)
              .border_1().border_color(canFrag && !buf.largeEditPreparing ? alpha(p.amberFill, '88') : t.border)
              .bg(canFrag && !buf.largeEditPreparing ? alpha(p.amberFill, p.dark ? '26' : '16') : t.raised)
              .text_color(canFrag && !buf.largeEditPreparing ? p.amber : t.dim)
              .font_semibold().text_size(11)
              .when(canFrag && !buf.largeEditPreparing, b => b.cursor_pointer().hover(s => s.bg(t.hover))
                .on_click((_e, cx) => this.enterLargeFragmentEdit(buf, cx)))
              .tooltip(canFrag
                ? `编辑当前片段 [${formatBytes(buf.largeWindow.byteStart)}–${formatBytes(buf.largeWindow.byteEnd)}]，保存时原子字节区间写回`
                : (buf.largeReadNotice || '当前片段不可编辑'))
              .child(buf.largeEditPreparing ? '准备中…' : '编辑片段'))
            .when(canFull, e => e.child(toolBtn('large-edit-full', '全量编辑', false,
              '进入降级全量编辑模式（≤ 8 MiB，关闭语法高亮、折叠、自动同步与草稿兜底）',
              (_e, cx) => this.requestLargeFullEdit(buf, cx))));
        })
        .when(Boolean(buf?.largeMode && buf.largeEditMode !== 'readonly'), el => el
          .child(toolBtn('large-edit-exit', '退出编辑', false,
            '返回大文件只读分块视图',
            (_e, cx) => this.exitLargeEditMode(buf, cx))))
        .when(Boolean(buf?.editor && !this.blameMode), el =>
          el.child(toolBtn('editor-wrap', '换行', buf.softWrap, '切换自动换行', (_e, cx) => this.toggleSoftWrap(cx))))
        .when(Boolean(buf?.editor && !(buf.largeMode && buf.largeEditMode === 'full')), el =>
          el.child(toolBtn('files-toggle-find', '查找', this.findOpen,
            buf.largeMode && buf.largeEditMode === 'readonly'
              ? '在大文件中执行索引搜索 (⌘F / Enter)'
              : '在当前文件中查找 (⌘F / Ctrl+F)',
            (_e, cx) => this.findOpen ? this.closeFind(cx) : this.openFind(cx))))
        .when(showBlameBtn, el =>
          el.child(toolBtn('files-toggle-blame', this.blameMode ? '✓ Blame' : 'Blame', this.blameMode,
            this.blameMode ? '切回代码编辑器视图' : '切换整页逐行 Git Blame 视图',
            (_e, cx) => this.blameMode ? this.toggleBlameMode(cx) : this.requestAction({ type: 'blame', bufferId: buf.id }, cx))))
        .when(siblingCount > 1, el => el
          .child(toolBtn('editor-zoom', live?.zoomed ? '还原' : '⤢', Boolean(live?.zoomed),
            live?.zoomed ? '退出全屏放大' : '放大当前编辑器窗格 (⌘⇧↩)',
            () => this.toggleZoom()))
          .child(toolBtn('editor-popout', totalW < 460 ? '↗' : '↗ 独立标签', false,
            '将 Files 面板移至独立标签页（保留所有已打开文件与固定状态）',
            (_e, cx) => this.popOutToTab(cx)))))
      // Main split body: optional Explorer sidebar + active Editor / Find / Blame view
      .child(h_flex().flex_1().min_h(0).w_full().overflow_hidden()
        .when(showTree, el => el.child(this.explorerSidebar(t, treeW, totalH, headerH)))
        .when(Boolean(buf) || !showTree, el => el.child(
          v_flex().flex_1().min_w(0).h_full().min_h(0).overflow_hidden()
            .when(Boolean(banner), e => e.child(banner))
            .when(Boolean(largeBar), e => e.child(largeBar))
            .child(v_flex().relative().flex_1().min_h(0).w_full().overflow_hidden()
              .when(!buf, e => e.child(v_flex().flex_1().items_center().justify_center().gap(6).p(20)
                .child(div().text_size(13).font_medium().text_color(t.muted).child('未打开文件'))
                .child(div().text_size(11.5).text_color(t.dim).child('从左侧目录树选择文件，或使用 ⌘P / ⌘⇧F / hopen / 终端 Cmd+点击打开'))))
              .when(Boolean(buf) && !this.blameMode, e => e.child(buf.editor
                ? Editor.new(buf.editor).font_family(font).text_size(fontSize).flex_1().min_h(0)
                : (buf.largeMode && buf.largeWindow?.binary
                  ? v_flex().flex_1().items_center().justify_center().gap(6).p(24)
                    .child(div().text_size(13).font_semibold().text_color(t.foreground).child(buf.name))
                    .child(div().text_size(12).text_color(t.muted)
                      .child(`二进制大文件（${formatBytes(buf.largeStat?.size ?? 0)}），不支持文本预览或编辑`))
                    .child(div().text_size(11).text_color(t.dim)
                      .child('可在终端使用 hget 下载到本地，或使用 xxd / hexdump 查看'))
                  : div().flex_1().p(12).text_color(t.muted).child(buf.error || '正在加载文件…'))))
              .when(Boolean(buf) && this.blameMode, e => e.child(
                div().id('files-blame-view').relative().w_full().h(bodyH).flex_none()
                  .overflow_hidden().font_family(font).text_size(fontSize).track_focus(this.blameHandle)
                  .on_key_down((event, cx) => {
                    const chord = event.keystroke ?? event.key;
                    if (chord === 'down') { this.stepBlameLine(1, cx); cx.stop_propagation(); }
                    else if (chord === 'up') { this.stepBlameLine(-1, cx); cx.stop_propagation(); }
                  })
                  .when(buf.blameLoading && !buf.blameRows.rows.length, b => b.child(v_flex().size_full().items_center().justify_center()
                    .child(div().text_size(13).text_color(t.muted).child('正在加载逐行 Git Blame…'))))
                  .when(!buf.blameLoading && !buf.blameRows.rows.length, b => b.child(v_flex().size_full().items_center().justify_center().px(20).gap(6)
                    .child(div().text_size(13).text_color(t.muted).child(buf.blameError || '暂无逐行 Blame 数据'))))
                  .when(buf.blameRows.rows.length > 0, b => b
                    .child(div().id('files-blame-x').w_full().h(bodyH).overflow_x_scrollbar()
                      .child(div().w_full().min_w(blameContentW).h(bodyH)
                        .child(v_virtual_list('files-blame-rows', buf.blameRows.rows.length, rowH,
                          i => `${buf.id}:${buf.blameRevision}:${i}`,
                          range => buf.blameRows.rows.slice(range.start, range.end)
                            .map(row => this.blameRow(row, buf, t, p, fontSize, gutterW, blameColW, rowH)))
                          .track_scroll(this.blameScroll).w_full().h(bodyH)
                          .on_item_click((key, cx) => {
                            const parts = key.split(':');
                            const idx = Number(parts[parts.length - 1]);
                            const rev = Number(parts[parts.length - 2]);
                            if (rev !== buf.blameRevision) return;
                            const row = buf.blameRows.rows[idx];
                            if (!row) return;
                            buf.cursorLine = row.line;
                            this.onCursorLineChanged(buf, cx);
                            cx.notify();
                          }))))
                    .child(Scrollbar.vertical('files-blame-rows').viewport_from_layout().absolute().inset_0()))))
              .when(Boolean(findBar), e => e.child(findBar)))
            .when(Boolean(bar), e => e.child(bar)))));
  }
}
