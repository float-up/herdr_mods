import { View, div, svg } from 'gpui-kit';
import { v_flex, h_flex, v_virtual_list, Scrollbar, VirtualListScrollHandle } from 'gpui-base';
import { exec, readTextFile, spaces, panes, focused, theme, settings, checking, closeOverlay, run, props as modProps, shared, setShared, layout } from 'herdr';
import {
  GIT_READ_FLAGS, location, decideChangesTabAction, token, parseForEachRef, pickBaseCandidates,
  parseStatusZ, parseNameStatusZ, parseNumstatZ, buildChangeEntries, buildBranchEntries,
  filterAndGroup, filterAndGroupBranch, parseDiffRows, buildUntrackedDiffRows, parseCommitInfo,
  resolveDiffRowLine, firstChangedLine,
} from './model.js';
import { openInEditor } from './editor-router.js';

const RETURN_TABS = globalThis[Symbol.for('herdr.gitChanges.returnTab.v1')] ??= new Map();
const PREFS = globalThis[Symbol.for('herdr.gitChanges.prefs.v1')] ??= { hideUntracked: false };

const EMPTY_ENTRIES = { staged: [], unstaged: [], untracked: [], totalAdd: 0, totalDel: 0, limited: false };
const EMPTY_BRANCH_ENTRIES = { files: [], totalAdd: 0, totalDel: 0, untrackedCount: 0, localTrackedCount: 0, withLocalCount: 0, committedOnlyCount: 0, limited: false };
const EMPTY_DIFF = { rows: [], longest: 0, gutterChars: 3, truncated: false };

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
  const green = (dark ? t.ansi10 : null) ?? t.ansi2;
  const red = (dark ? t.ansi9 : null) ?? t.ansi1;
  const amber = (dark ? t.ansi11 : null) ?? t.ansi3 ?? t.blocked;
  const blue = (dark ? t.ansi12 : null) ?? t.ansi4;
  const purple = (dark ? t.ansi13 : null) ?? t.ansi5;
  const cyan = (dark ? t.ansi14 : null) ?? t.ansi6;
  return {
    dark,
    green,
    red,
    amber,
    blue,
    purple,
    cyan,
    greenFill: t.ansi2,
    redFill: t.ansi1,
    amberFill: t.ansi3 ?? t.blocked,
    blueFill: t.ansi4,
    purpleFill: t.ansi5,
    cyanFill: t.ansi6,
    addBg: alpha(t.ansi2, dark ? '28' : '1d'),
    addGutterBg: alpha(t.ansi2, dark ? '42' : '2c'),
    addInlineBg: alpha(t.ansi2, dark ? '68' : '46'),
    addBorder: alpha(t.ansi2, dark ? '55' : '40'),
    delBg: alpha(t.ansi1, dark ? '28' : '1d'),
    delGutterBg: alpha(t.ansi1, dark ? '42' : '2c'),
    delInlineBg: alpha(t.ansi1, dark ? '68' : '46'),
    delBorder: alpha(t.ansi1, dark ? '55' : '40'),
    hunkBg: alpha(t.ansi4, dark ? '24' : '18'),
    hunkBorder: alpha(t.ansi4, dark ? '50' : '38'),
    selectedBg: alpha(t.ansi4, dark ? '2c' : '1f'),
  };
}

function statusStyle(status, p) {
  if (status === '?') return { fg: p.cyan, bg: alpha(p.cyanFill, p.dark ? '2c' : '1e'), border: alpha(p.cyanFill, '66') };
  if (status === 'A') return { fg: p.green, bg: alpha(p.greenFill, p.dark ? '2c' : '1e'), border: alpha(p.greenFill, '66') };
  if (status === 'D' || status === 'U') return { fg: p.red, bg: alpha(p.redFill, p.dark ? '2c' : '1e'), border: alpha(p.redFill, '66') };
  if (status === 'R' || status === 'C') return { fg: p.blue, bg: alpha(p.blueFill, p.dark ? '2c' : '1e'), border: alpha(p.blueFill, '66') };
  return { fg: p.amber, bg: alpha(p.amberFill, p.dark ? '2a' : '1e'), border: alpha(p.amberFill, '66') };
}

function localTagStyle(tag, p) {
  if (tag === '已提交') return { fg: p.blue, bg: alpha(p.blueFill, p.dark ? '24' : '16') };
  if (tag === '含已暂存') return { fg: p.green, bg: alpha(p.greenFill, p.dark ? '24' : '16') };
  if (tag === 'Untracked' || tag === '未跟踪') return { fg: p.cyan, bg: alpha(p.cyanFill, p.dark ? '26' : '16') };
  return { fg: p.amber, bg: alpha(p.amberFill, p.dark ? '24' : '16') };
}

function findLayoutNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findLayoutNode(child, id);
    if (found) return found;
  }
  return null;
}

export default class GitChanges extends View {
  init(props, cx) {
    props = modProps() ?? props ?? {};
    this.props = props;
    this.launcher = Boolean(props.overlay);
    if (this.launcher) {
      if (!checking()) {
        cx.timer.after(0, () => {
          this.toggleTab();
          closeOverlay(props.overlay);
        });
      }
      return;
    }
    const detected = location(spaces(), panes(), focused());
    this.target = props.target?.root ? props.target : detected;
    this.root = '';
    this.branch = '';
    this.scope = props.scope === 'branch' ? 'branch' : 'working';
    this.filter = 'all';
    this.branchFilter = 'all';
    this.hideUntracked = Boolean(props.hideUntracked ?? PREFS.hideUntracked);
    this.baseCandidates = [];
    this.baseRef = '';
    this.mergeBase = '';
    this.aheadCount = 0;
    this.entries = EMPTY_ENTRIES;
    this.branchEntries = EMPTY_BRANCH_ENTRIES;
    this.lastParsedStatus = { entries: [], limited: false };
    this.grouped = filterAndGroup(EMPTY_ENTRIES, 'all');
    this.selectedId = null;
    this.selectedDiffIdx = -1;
    this.diff = EMPTY_DIFF;
    this.fileCommit = null;
    this.loading = false;
    this.branchLoading = false;
    this.branchLoaded = false;
    this.diffLoading = false;
    this.error = null;
    this.branchError = null;
    this.diffError = null;
    this.notice = '';
    this.width = 1120;
    this.height = 760;
    this.listSerial = 0;
    this.branchSerial = 0;
    this.listRevision = 0;
    this.diffSerial = 0;
    this.diffRevision = 0;
    this.diffCache = new Map();
    this.commitCache = new Map();
    this.lastOpenReq = null;
    this.lastRefreshAt = 0;
    this.wasTabActive = true;
    this.handle = cx.focus_handle();
    this.fileScroll = VirtualListScrollHandle.new();
    this.diffScroll = VirtualListScrollHandle.new();
    if (checking()) return;
    this.handle.focus();
    this.refresh(cx);
  }

  close() {
    this._closed = true;
    this.handle?.release();
    this.handle = null;
    this.fileScroll?.release();
    this.fileScroll = null;
    this.diffScroll?.release();
    this.diffScroll = null;
    this.entries = EMPTY_ENTRIES;
    this.branchEntries = EMPTY_BRANCH_ENTRIES;
    this.lastParsedStatus = { entries: [], limited: false };
    this.grouped = filterAndGroup(EMPTY_ENTRIES, 'all');
    this.diff = EMPTY_DIFF;
    this.diffCache?.clear();
    this.commitCache?.clear();
  }

  toggleTab() {
    const allSpaces = spaces();
    const allPanes = panes();
    const active = focused();
    const space = allSpaces.find(s => s.id === active?.space) ?? allSpaces.find(s => s.active);
    const savedReturn = space ? RETURN_TABS.get(space.id) ?? null : null;
    const decision = decideChangesTabAction(allSpaces, allPanes, active, savedReturn);
    if (decision.action === 'noop') return;
    if (decision.action === 'close') {
      RETURN_TABS.delete(decision.space);
      if (decision.selectTabId) run('tab.select', { id: decision.selectTabId });
      run('tab.close', { id: decision.tabId });
      return;
    }
    const tree = layout();
    const panel = findLayoutNode(tree, 'panel');
    const body = findLayoutNode(tree, 'panel-body');
    if (panel && !panel.hidden && body?.active === 'changes') {
      run('layout.hide', { id: 'panel' });
    }
    if (decision.returnTab) RETURN_TABS.set(decision.space, decision.returnTab);
    if (decision.action === 'select') {
      setShared('git-changes.open-target', { id: token(), ...decision.target });
      run('tab.select', { id: decision.tabId });
    } else {
      run('tab.new', { name: 'Changes', space: decision.space, mod: 'git-changes', props: { target: decision.target } });
    }
  }

  git(args, cwd, timeout = 15000) {
    return exec('git', [...GIT_READ_FLAGS, ...args], { cwd, on: this.target.on, timeout });
  }

  currentFile() {
    return this.grouped.files.find(file => file.id === this.selectedId) ?? null;
  }

  regroup() {
    this.grouped = this.scope === 'branch'
      ? filterAndGroupBranch(this.branchEntries, this.branchFilter, this.baseRef, this.hideUntracked)
      : filterAndGroup(this.entries, this.filter, this.hideUntracked);
    this.listRevision++;
  }

  clearDiff() {
    this.selectedId = null;
    this.selectedDiffIdx = -1;
    this.diff = EMPTY_DIFF;
    this.fileCommit = null;
    this.diffError = null;
    this.diffLoading = false;
    this.diffRevision++;
  }

  selectPreferredOrFirst(preferredPath, cx) {
    const next = this.currentFile()
      ?? (preferredPath ? this.grouped.files.find(file => file.path === preferredPath) : null)
      ?? this.grouped.files[0]
      ?? null;
    if (next) this.selectFile(next, cx);
    else {
      this.clearDiff();
      cx.notify();
    }
  }

  setScope(nextScope, cx) {
    if (this.scope === nextScope) return;
    const prevPath = this.currentFile()?.path ?? null;
    this.scope = nextScope;
    if (nextScope === 'branch' && !this.branchLoaded && !this.branchLoading && this.root) {
      this.ensureBranchLoaded(cx, prevPath);
      return;
    }
    this.regroup();
    this.selectPreferredOrFirst(prevPath, cx);
  }

  setFilter(next, cx) {
    const prevPath = this.currentFile()?.path ?? null;
    const scopeChanged = this.scope !== 'working';
    if (!scopeChanged && this.filter === next) return;
    this.scope = 'working';
    this.filter = next;
    this.regroup();
    const active = this.currentFile();
    if (!active) this.selectPreferredOrFirst(prevPath, cx);
    else cx.notify();
  }

  setBranchFilter(next, cx) {
    const prevPath = this.currentFile()?.path ?? null;
    const scopeChanged = this.scope !== 'branch';
    if (!scopeChanged && this.branchFilter === next) return;
    this.scope = 'branch';
    this.branchFilter = next;
    if (!this.branchLoaded && !this.branchLoading && this.root) {
      this.ensureBranchLoaded(cx, prevPath);
      return;
    }
    this.regroup();
    const active = this.currentFile();
    if (!active) this.selectPreferredOrFirst(prevPath, cx);
    else cx.notify();
  }

  toggleHideUntracked(cx) {
    const prevPath = this.currentFile()?.path ?? null;
    this.hideUntracked = !this.hideUntracked;
    PREFS.hideUntracked = this.hideUntracked;
    this.regroup();
    const active = this.currentFile();
    if (!active) this.selectPreferredOrFirst(prevPath, cx);
    else cx.notify();
  }

  cycleBaseRef(cx) {
    if (this.baseCandidates.length < 2 || !this.root) return;
    const idx = this.baseCandidates.indexOf(this.baseRef);
    this.baseRef = this.baseCandidates[(idx + 1) % this.baseCandidates.length];
    this.refreshBranchOnly(cx);
  }

  async loadBranchData(root, baseRef, parsedStatus) {
    if (!baseRef) {
      return {
        mergeBase: '',
        aheadCount: 0,
        branchEntries: EMPTY_BRANCH_ENTRIES,
        branchError: '未检测到基线分支（main / master）',
      };
    }
    const mbRes = await this.git(['merge-base', baseRef, 'HEAD'], root, 10000).catch(() => null);
    if (!mbRes || mbRes.code !== 0 || !mbRes.stdout.trim()) {
      return {
        mergeBase: '',
        aheadCount: 0,
        branchEntries: EMPTY_BRANCH_ENTRIES,
        branchError: `无法计算与基线 ${baseRef} 的共同祖先（可能尚未有提交或无共同历史）`,
      };
    }
    const mergeBase = mbRes.stdout.trim();
    const [aheadRes, nameStatusRes, numstatRes] = await Promise.all([
      this.git(['rev-list', '--count', `${mergeBase}..HEAD`], root, 8000).catch(() => null),
      this.git(['diff', '--name-status', '-z', '--no-renames', mergeBase], root, 15000),
      this.git(['diff', '--numstat', '-z', '--no-renames', mergeBase], root, 15000).catch(() => null),
    ]);
    if (nameStatusRes.code !== 0) {
      throw new Error(nameStatusRes.stderr || `读取相对 ${baseRef} 的改动失败`);
    }
    const aheadCount = aheadRes?.code === 0 ? (Number(aheadRes.stdout.trim()) || 0) : 0;
    const parsedNS = parseNameStatusZ(nameStatusRes.stdout);
    const branchStats = numstatRes?.code === 0 ? parseNumstatZ(numstatRes.stdout) : {};
    return {
      mergeBase,
      aheadCount,
      branchEntries: buildBranchEntries(parsedNS, branchStats, parsedStatus),
      branchError: null,
    };
  }

  async resolveBaseRefs(root, branch) {
    const [originHeadRes, refsRes] = await Promise.all([
      this.git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], root, 5000).catch(() => null),
      this.git(['for-each-ref', '--format=%(refname:short)%09%(objectname)',
        'refs/heads/main', 'refs/heads/master', 'refs/remotes/origin/main', 'refs/remotes/origin/master'], root, 5000).catch(() => null),
    ]);
    const originHead = originHeadRes?.code === 0 ? originHeadRes.stdout.trim() : '';
    const refMap = refsRes?.code === 0 ? parseForEachRef(refsRes.stdout) : {};
    if (originHead && refMap[originHead] === undefined) {
      const extraRefs = [originHead, ...(originHead.startsWith('origin/') ? [originHead.slice('origin/'.length)] : [])];
      for (const ref of extraRefs) {
        const rev = await this.git(['rev-parse', '--verify', '--quiet', ref], root, 4000).catch(() => null);
        if (rev?.code === 0 && rev.stdout.trim()) refMap[ref] = rev.stdout.trim();
      }
    }
    const baseCandidates = pickBaseCandidates(branch, originHead, refMap);
    const baseRef = baseCandidates.includes(this.baseRef) ? this.baseRef : (baseCandidates[0] ?? '');
    return { baseCandidates, baseRef };
  }

  ensureBranchLoaded(cx, prevPath = null) {
    const root = this.root;
    const branch = this.branch;
    const serial = ++this.branchSerial;
    const listSerial = this.listSerial;
    this.branchLoading = true;
    this.branchError = null;
    this.regroup();
    cx.spawn(async cx => {
      try {
        const { baseCandidates, baseRef } = await this.resolveBaseRefs(root, branch);
        if (serial !== this.branchSerial || listSerial !== this.listSerial) return;
        this.baseCandidates = baseCandidates;
        this.baseRef = baseRef;
        const data = await this.loadBranchData(root, baseRef, this.lastParsedStatus);
        if (serial !== this.branchSerial || listSerial !== this.listSerial) return;
        this.mergeBase = data.mergeBase;
        this.aheadCount = data.aheadCount;
        this.branchEntries = data.branchEntries;
        this.branchError = data.branchError;
        this.branchLoaded = true;
        this.regroup();
        if (this.scope === 'branch') this.selectPreferredOrFirst(prevPath, cx);
      } catch (err) {
        if (serial === this.branchSerial && listSerial === this.listSerial) {
          this.branchError = String(err);
          this.branchEntries = EMPTY_BRANCH_ENTRIES;
          this.regroup();
          if (this.scope === 'branch') this.clearDiff();
        }
      } finally {
        if (serial === this.branchSerial && listSerial === this.listSerial) {
          this.branchLoading = false;
          cx.notify();
        }
      }
    });
    cx.notify();
  }

  refreshBranchOnly(cx) {
    const root = this.root;
    const baseRef = this.baseRef;
    const prevPath = this.currentFile()?.path ?? null;
    const serial = ++this.branchSerial;
    const listSerial = this.listSerial;
    this.diffCache?.clear();
    this.branchLoading = true;
    this.branchError = null;
    cx.spawn(async cx => {
      try {
        const data = await this.loadBranchData(root, baseRef, this.lastParsedStatus);
        if (serial !== this.branchSerial || listSerial !== this.listSerial) return;
        this.mergeBase = data.mergeBase;
        this.aheadCount = data.aheadCount;
        this.branchEntries = data.branchEntries;
        this.branchError = data.branchError;
        this.branchLoaded = true;
        this.regroup();
        if (this.scope === 'branch') this.selectPreferredOrFirst(prevPath, cx);
      } catch (err) {
        if (serial === this.branchSerial && listSerial === this.listSerial) {
          this.branchError = String(err);
          this.branchEntries = EMPTY_BRANCH_ENTRIES;
          this.regroup();
          if (this.scope === 'branch') this.clearDiff();
        }
      } finally {
        if (serial === this.branchSerial && listSerial === this.listSerial) {
          this.branchLoading = false;
          cx.notify();
        }
      }
    });
    cx.notify();
  }

  refresh(cx) {
    const cwd = this.target.root;
    if (!cwd) {
      this.error = '未检测到当前目录';
      cx.notify();
      return;
    }
    const prevPath = this.currentFile()?.path ?? null;
    const serial = ++this.listSerial;
    this.branchSerial++;
    this.diffCache?.clear();
    this.commitCache?.clear();
    this.loading = true;
    this.branchLoaded = false;
    this.lastRefreshAt = Date.now();
    this.error = null;
    this.branchError = null;
    this.notice = '';
    cx.spawn(async cx => {
      try {
        const top = await this.git(['rev-parse', '--show-toplevel'], cwd, 10000);
        if (serial !== this.listSerial) return;
        if (top.code !== 0) {
          this.root = '';
          this.branch = '';
          this.baseCandidates = [];
          this.baseRef = '';
          this.mergeBase = '';
          this.aheadCount = 0;
          this.entries = EMPTY_ENTRIES;
          this.branchEntries = EMPTY_BRANCH_ENTRIES;
          this.regroup();
          this.clearDiff();
          this.error = '当前目录不是 Git 仓库';
          return;
        }
        const root = top.stdout.trim();
        const [branchRes, statusRes, stagedStatRes, unstagedStatRes] = await Promise.all([
          this.git(['branch', '--show-current'], root, 5000).catch(() => null),
          this.git(['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'], root, 15000),
          this.git(['diff', '--cached', '--numstat', '-z', '--no-renames'], root, 15000).catch(() => null),
          this.git(['diff', '--numstat', '-z', '--no-renames'], root, 15000).catch(() => null),
        ]);
        if (serial !== this.listSerial) return;
        if (statusRes.code !== 0) throw new Error(statusRes.stderr || '读取 git status 失败');
        let branch = branchRes?.code === 0 ? branchRes.stdout.trim() : '';
        if (!branch) {
          const headRes = await this.git(['rev-parse', '--short', 'HEAD'], root, 5000).catch(() => null);
          if (serial !== this.listSerial) return;
          branch = headRes?.code === 0 ? `detached@${headRes.stdout.trim()}` : '未提交分支';
        }

        const parsed = parseStatusZ(statusRes.stdout);
        const stagedStats = stagedStatRes?.code === 0 ? parseNumstatZ(stagedStatRes.stdout) : {};
        const unstagedStats = unstagedStatRes?.code === 0 ? parseNumstatZ(unstagedStatRes.stdout) : {};

        this.root = root;
        this.branch = branch;
        this.lastParsedStatus = parsed;
        this.entries = buildChangeEntries(parsed, stagedStats, unstagedStats);

        if (this.scope === 'branch') {
          const { baseCandidates, baseRef } = await this.resolveBaseRefs(root, branch);
          if (serial !== this.listSerial) return;
          this.baseCandidates = baseCandidates;
          this.baseRef = baseRef;
          const branchData = await this.loadBranchData(root, baseRef, parsed).catch(err => ({
            mergeBase: '',
            aheadCount: 0,
            branchEntries: EMPTY_BRANCH_ENTRIES,
            branchError: String(err),
          }));
          if (serial !== this.listSerial) return;
          this.mergeBase = branchData.mergeBase;
          this.aheadCount = branchData.aheadCount;
          this.branchEntries = branchData.branchEntries;
          this.branchError = branchData.branchError;
          this.branchLoaded = true;
        }
        this.regroup();
        this.selectPreferredOrFirst(prevPath, cx);
      } catch (err) {
        if (serial === this.listSerial) this.error = String(err);
      } finally {
        if (serial === this.listSerial) {
          this.loading = false;
          cx.notify();
        }
      }
    });
    cx.notify();
  }

  diffCacheKey(file) {
    return `${this.scope}\0${this.mergeBase}\0${file.section}\0${file.path}\0${file.untracked ? 1 : 0}`;
  }

  putBoundedCache(map, key, value, limit) {
    if (!map) return;
    if (map.has(key)) map.delete(key);
    else if (map.size >= limit) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, value);
  }

  selectFile(file, cx) {
    if (!file || !this.root) return;
    this.selectedId = file.id;
    this.diff = EMPTY_DIFF;
    this.fileCommit = null;
    this.diffError = null;
    this.notice = '';
    this.selectedDiffIdx = -1;
    const serial = ++this.diffSerial;
    const listSerial = this.listSerial;
    this.diffRevision++;
    const itemIndex = this.grouped.items.findIndex(item => item.kind === 'file' && item.file.id === file.id);
    if (itemIndex >= 0) this.fileScroll.scroll_to_item(itemIndex);
    const root = this.root;
    const on = this.target.on;
    const mergeBase = this.mergeBase;
    const cacheKey = this.diffCacheKey(file);
    const cachedDiff = this.diffCache?.get(cacheKey);
    if (cachedDiff) {
      // Refresh LRU recency
      this.diffCache.delete(cacheKey);
      this.diffCache.set(cacheKey, cachedDiff);
      if (file.untracked && typeof cachedDiff.add === 'number') file.add = cachedDiff.add;
      this.diff = cachedDiff;
      this.diffLoading = false;
      this.diffRevision++;
    } else {
      this.diffLoading = true;
      cx.spawn(async cx => {
        try {
          if (file.untracked) {
            const text = await readTextFile(`${root}/${file.path}`, { on }).catch(() => null);
            if (serial !== this.diffSerial || listSerial !== this.listSerial) return;
            const result = buildUntrackedDiffRows(text);
            file.add = result.add;
            this.diff = result;
            this.putBoundedCache(this.diffCache, cacheKey, result, 16);
          } else {
            const args = file.section === 'branch'
              ? ['diff', '--no-ext-diff', '--no-textconv', '--no-color', mergeBase, '--', file.path]
              : ['diff', ...(file.section === 'staged' ? ['--cached'] : []),
                '--no-ext-diff', '--no-textconv', '--no-color', '--', file.path];
            const res = await this.git(args, root, 15000);
            if (serial !== this.diffSerial || listSerial !== this.listSerial) return;
            if (res.code !== 0) throw new Error(res.stderr || '读取 git diff 失败');
            const parsed = parseDiffRows(res.stdout, file.binary);
            this.diff = parsed;
            this.putBoundedCache(this.diffCache, cacheKey, parsed, 16);
          }
          this.diffRevision++;
        } catch (err) {
          if (serial === this.diffSerial) {
            const msg = String(err?.message ?? err);
            this.diffError = /8\s*mib|output.*limit|too large|buffer/i.test(msg)
              ? '该文件 Diff 超过 8 MiB 输出上限，请点击右上角「在 Files 打开」或在终端查看'
              : `无法加载 diff：${msg}`;
          }
        } finally {
          if (serial === this.diffSerial) {
            this.diffLoading = false;
            cx.notify();
          }
        }
      });
    }
    if (!file.untracked) {
      if (this.commitCache?.has(file.path)) {
        this.fileCommit = this.commitCache.get(file.path);
      } else {
        cx.spawn(async cx => {
          try {
            const res = await this.git(['log', '-n', '1', '--format=%h%x1f%an%x1f%ar%x1f%s', '--', file.path], root, 5000);
            if (serial !== this.diffSerial || listSerial !== this.listSerial) return;
            const info = res.code === 0 ? parseCommitInfo(res.stdout) : null;
            this.fileCommit = info;
            this.putBoundedCache(this.commitCache, file.path, info, 32);
          } catch {
            if (serial === this.diffSerial) this.fileCommit = null;
          } finally {
            if (serial === this.diffSerial) cx.notify();
          }
        });
      }
    } else {
      this.fileCommit = { committed: false };
    }
    cx.notify();
  }

  myPaneInfo() {
    const allPanes = panes();
    const active = focused();
    const activeSpace = spaces().find(s => s.active);
    const activeTabId = active?.tab ?? activeSpace?.tabs?.find(t => t.active)?.id ?? null;
    return (activeTabId ? allPanes.find(p => p.tab === activeTabId && p.mod === 'git-changes') : null)
      ?? allPanes.find(p => p.mod === 'git-changes')
      ?? null;
  }

  hasEditorSibling() {
    const mine = this.myPaneInfo();
    if (!mine) return false;
    return panes().some(p => p.tab === mine.tab && p.mod === 'code-search-files');
  }

  stepSelection(delta, cx) {
    const files = this.grouped.files;
    if (!files.length) return;
    const currentIdx = files.findIndex(file => file.id === this.selectedId);
    const nextIdx = currentIdx < 0
      ? 0
      : Math.max(0, Math.min(files.length - 1, currentIdx + delta));
    const next = files[nextIdx];
    if (next && next.id !== this.selectedId) this.selectFile(next, cx);
  }

  openInFiles(file, cx, { line = null, focus = true } = {}) {
    if (!file || !this.root || !this.target.space || file.status === 'D') return;
    const active = focused();
    const mine = this.myPaneInfo();
    const space = active?.space ?? this.target.space;
    const tab = mine?.tab ?? active?.tab ?? this.target.tab;
    const gitPaneId = mine?.pane ?? active?.pane ?? null;
    const preSplitWidth = this.width ?? 1120;
    const targetLine = Number.isInteger(line) && line >= 1 ? line : firstChangedLine(this.diff.rows);
    const opened = openInEditor({
      id: token(),
      action: 'open',
      kind: 'file',
      space,
      tab,
      pane: gitPaneId,
      on: this.target.on,
      cwd: this.root,
      path: `${this.root}/${file.path}`,
      line: targetLine,
      column: 1,
      focus,
    }, { spaces, panes, focused, run, setShared });
    if (!opened.ok) {
      this.notice = '无法在当前工作区打开文件';
      cx.notify();
      return;
    }
    // Synchronously nudge the split divider in the same layout pass (no delayed jump)
    // so the full-file editor gets ~58% width while git-changes keeps an unsqueezed
    // left file list (~304px) plus a compact, clickable Diff column (~280px).
    if (opened.mode === 'split-pane' && gitPaneId && preSplitWidth >= 1000) {
      const targetChangesW = Math.min(620, Math.max(540, Math.round(preSplitWidth * 0.42)));
      const deltaPx = Math.round(preSplitWidth / 2 - targetChangesW);
      if (deltaPx > 12) {
        run('pane.resize', { direction: 'left', pane: gitPaneId, px: deltaPx });
      }
    }
  }

  filterButton(id, text, active, accentColor, fn, t = theme(), p = null) {
    const dark = p ? p.dark : isDark(t.background);
    return div().id(id).px(7).h(26).flex_none().flex().items_center().rounded(6)
      .border_1().border_color(active ? alpha(accentColor, '99') : t.border)
      .bg(active ? alpha(accentColor, dark ? '30' : '1f') : t.surface)
      .text_color(active ? accentColor : t.foreground)
      .when(active, el => el.font_semibold())
      .text_size(11).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => fn(cx)).child(text);
  }

  actionButton(id, text, primary, fn, p, t = theme()) {
    return div().id(id).px(10).h(26).flex_none().flex().items_center().rounded(6)
      .border_1().border_color(primary ? alpha(p.blueFill, '88') : t.border)
      .bg(primary ? alpha(p.blueFill, p.dark ? '2c' : '1c') : t.raised)
      .text_color(primary ? p.blue : t.foreground)
      .font_semibold().text_size(11).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => fn(cx)).child(text);
  }

  statPill(text, fg, fill, p) {
    return div().px(6).py(1).rounded(5).flex_none().font_semibold().text_size(11)
      .bg(alpha(fill, p.dark ? '28' : '1a')).text_color(fg).child(text);
  }

  fileListRow(item, t, p) {
    if (item.kind === 'section') {
      const accent = item.id === 'staged' ? p.green
        : item.id === 'untracked' ? p.cyan
        : item.id === 'branch' ? p.blue : p.amber;
      const fill = item.id === 'staged' ? p.greenFill
        : item.id === 'untracked' ? p.cyanFill
        : item.id === 'branch' ? p.blueFill : p.amberFill;
      return h_flex().h(32).pr(12).gap(8).items_center()
        .bg(alpha(fill, p.dark ? '1c' : '12'))
        .border_t(1).border_b(1).border_color(alpha(fill, p.dark ? '38' : '2a'))
        .child(div().w(3).h_full().flex_none().bg(accent))
        .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(accent).child(item.title))
        .child(div().px(7).py(1).rounded(8).bg(alpha(fill, p.dark ? '30' : '22'))
          .text_size(10).font_semibold().text_color(accent).child(String(item.count)));
    }
    const file = item.file;
    const active = file.id === this.selectedId;
    const parts = file.path.split('/');
    const name = parts.pop();
    const dir = parts.join('/');
    const badge = statusStyle(file.status, p);
    const tagStyle = file.localTag ? localTagStyle(file.localTag, p) : null;

    return h_flex().h(46).pr(12).gap(8).items_center().cursor_pointer()
      .bg(active ? p.selectedBg : t.chrome).hover(s => s.bg(active ? p.selectedBg : t.hover))
      .border_b(1).border_color(alpha(t.border, '55'))
      .child(div().w(3).h_full().flex_none().when(active, el => el.bg(p.blue)))
      .child(div().w(18).h(18).flex_none().flex().items_center().justify_center().rounded(4)
        .border_1().border_color(badge.border).bg(badge.bg)
        .text_size(10).font_semibold().text_color(badge.fg).child(file.status))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().min_w(0).gap(6).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground).child(name)))
        .when(Boolean(dir || file.localTag), el => el.child(h_flex().min_w(0).gap(6).items_center()
          .when(Boolean(file.localTag && tagStyle), e => e.child(div().px(4).rounded(3).flex_none()
            .bg(tagStyle.bg).text_color(tagStyle.fg).text_size(9).font_semibold().child(file.localTag)))
          .when(Boolean(dir), e => e.child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.muted).child(dir))))))
      .when(file.add > 0, el => el.child(div().flex_none().text_size(11).font_semibold().text_color(p.green).child(`+${file.add}`)))
      .when(file.del > 0, el => el.child(div().flex_none().text_size(11).font_semibold().text_color(p.red).child(`−${file.del}`)));
  }

  diffRow(row, index, t, p, fontSize, gutterW, rowH) {
    const synced = index === this.selectedDiffIdx;
    if (row.kind === '@') {
      const m = /^(@@ [^@]+ @@)(.*)$/.exec(row.text);
      return h_flex().w_full().h(rowH).flex_none().items_center().gap(10).pr(12).cursor_pointer()
        .bg(synced ? p.selectedBg : p.hunkBg).border_t(1).border_b(1).border_color(p.hunkBorder)
        .hover(s => s.bg(p.selectedBg))
        .child(div().w(3).h_full().flex_none().bg(p.blue))
        .child(div().flex_none().font_semibold().text_color(p.blue).text_size(Math.max(10, fontSize - 1)).child(m ? m[1] : row.text))
        .when(Boolean(m?.[2]?.trim()), el => el.child(div().flex_1().min_w(0).truncate()
          .text_color(t.muted).text_size(Math.max(10, fontSize - 1)).child(m[2].trim())));
    }
    if (row.kind === 'meta') {
      return div().w_full().h(rowH).px(14).flex().items_center().truncate()
        .bg(t.surface).text_color(t.muted).text_size(Math.max(10, fontSize - 1)).child(row.text);
    }
    const added = row.kind === '+';
    const removed = row.kind === '-';
    const barColor = synced ? p.blue : (added ? p.green : removed ? p.red : null);
    const gutterBg = synced ? alpha(p.blueFill, p.dark ? '34' : '22') : (added ? p.addGutterBg : removed ? p.delGutterBg : t.chrome);
    const gutterDivider = synced ? alpha(p.blueFill, '77') : (added ? p.addBorder : removed ? p.delBorder : t.border);
    const numColor = synced ? p.blue : (added ? p.green : removed ? p.red : t.muted);
    const rowBg = synced ? p.selectedBg : (added ? p.addBg : removed ? p.delBg : t.background);
    const inlineBg = added ? p.addInlineBg : removed ? p.delInlineBg : null;
    const codeColor = added || removed || synced ? t.foreground : t.muted;

    return h_flex().w_full().h(rowH).flex_none().items_center().bg(rowBg).cursor_pointer()
      .hover(s => s.when(!synced, h => h.bg(t.hover)))
      .child(h_flex().h_full().flex_none().items_center().gap(6).pr(6).bg(gutterBg)
        .border_r(1).border_color(gutterDivider)
        .child(div().w(3).h_full().flex_none().when(Boolean(barColor), el => el.bg(barColor)))
        .child(div().w(gutterW).flex_none().text_right().text_size(Math.max(10, fontSize - 1)).text_color(numColor)
          .child(row.oldLine == null ? '' : String(row.oldLine)))
        .child(div().w(gutterW).flex_none().text_right().text_size(Math.max(10, fontSize - 1)).text_color(numColor)
          .child(row.newLine == null ? '' : String(row.newLine)))
        .child(div().w(14).flex_none().flex().items_center().justify_center().font_semibold()
          .text_color(added ? p.green : removed ? p.red : t.dim)
          .child(added ? '+' : removed ? '−' : ' ')))
      .child(row.spans && inlineBg
        ? h_flex().flex_1().min_w(0).h_full().pl(10).items_center().text_color(codeColor)
          .children(row.spans.map(span => div().flex_none().whitespace_nowrap()
            .when(span.changed, el => el.bg(inlineBg).rounded(2).font_semibold())
            .child(span.text)))
        : div().flex_1().min_w(0).pl(10).whitespace_nowrap().text_color(codeColor).child(row.text));
  }

  render(cx) {
    if (this.launcher) return div().w(2).h(2);
    if (!checking()) {
      const req = shared('git-changes.open-target');
      const mySpace = this.target?.space;
      const allSpaces = spaces();
      if (req && req.id !== this.lastOpenReq && (!mySpace || req.space === mySpace) && allSpaces.some(s => s.active && s.id === req.space)) {
        this.lastOpenReq = req.id;
        cx.spawn(async cx => {
          if (shared('git-changes.open-target')?.id !== req.id) return;
          setShared('git-changes.open-target', null);
          if (req.root) this.target = { root: req.root, on: req.on, space: req.space, tab: req.tab };
          this.handle.focus();
          this.refresh(cx);
        });
      } else {
        // Refresh automatically when the user switches back to this Changes tab via the tab strip.
        const activeSpace = allSpaces.find(s => s.active);
        const activeTab = activeSpace?.tabs?.find(tab => tab.active);
        const isActiveHere = Boolean(
          activeSpace && (!mySpace || activeSpace.id === mySpace)
          && activeTab && panes().some(p => p.tab === activeTab.id && p.mod === 'git-changes'),
        );
        if (isActiveHere && !this.wasTabActive && !this.loading && Date.now() - this.lastRefreshAt > 1500) {
          this.wasTabActive = true;
          cx.timer.after(0, cx => { if (!this._closed && !this.loading) this.refresh(cx); });
        } else {
          this.wasTabActive = isActiveHere;
        }
      }
    }
    const t = theme();
    const p = palette(t);
    const cfg = settings();
    const font = cfg.font_family ?? 'JetBrains Mono';
    const fontSize = Math.min(14, Math.max(11, Number(cfg.font_size) || 12));
    const rowH = Math.ceil(fontSize * 1.8);
    const charW = fontSize * 0.64;
    const gutterW = Math.ceil(this.diff.gutterChars * charW) + 6;
    const bodyH = Math.max(160, (this.height ?? 760) - 48 - 30);
    const totalW = this.width ?? 1120;
    const compactTop = totalW < 820;
    // Keep the left Changed Files list unsqueezed (~304px+); only compress the middle Diff column.
    const leftW = Math.min(390, Math.max(304, Math.min(Math.round(totalW * 0.31), Math.max(304, totalW - 200))));
    const rightW = Math.max(180, totalW - leftW - 2);
    const showDiffSectionBadge = rightW >= 540;
    const showDiffLocalTag = rightW >= 450;
    const showDiffStats = rightW >= 340;
    const showTopBranchTag = totalW >= 780;
    const showTopPath = totalW >= 900;
    const compactFilter = leftW < 300;
    const isBranch = this.scope === 'branch';
    const showBranchMeta = isBranch && Boolean(this.baseRef);
    const untrackedCount = isBranch ? this.branchEntries.untrackedCount : this.entries.untracked.length;
    const showHiddenUntrackedBar = this.hideUntracked && untrackedCount > 0
      && ((isBranch && this.branchFilter === 'all') || (!isBranch && this.filter === 'all'));
    const limited = isBranch ? this.branchEntries.limited : this.entries.limited;
    const fileListH = Math.max(100, bodyH - 40 - (showBranchMeta ? 30 : 0) - (showHiddenUntrackedBar ? 28 : 0) - (limited ? 24 : 0));
    const activeFile = this.currentFile();
    const showCommitBar = Boolean(activeFile && this.fileCommit);
    const showNotice = Boolean(this.notice);
    const diffH = Math.max(100, bodyH - 42 - (showCommitBar ? 28 : 0) - (showNotice ? 26 : 0));
    const diffContentW = Math.max(rightW, Math.ceil(this.diff.longest * charW) + gutterW * 2 + 72);
    const { items, heights } = this.grouped;
    const workingCount = this.entries.staged.length + this.entries.unstaged.length + (this.hideUntracked ? 0 : this.entries.untracked.length);
    const branchCount = this.branchEntries.files.length - (this.hideUntracked ? this.branchEntries.untrackedCount : 0);
    const activeTotalAdd = isBranch ? this.branchEntries.totalAdd : this.entries.totalAdd;
    const activeTotalDel = isBranch ? this.branchEntries.totalDel : this.entries.totalDel;
    const listError = isBranch ? (this.error || this.branchError) : this.error;
    const listLoading = this.loading || (isBranch && this.branchLoading);

    const activeFileParts = activeFile ? activeFile.path.split('/') : [];
    const activeFileName = activeFileParts.pop() ?? '';
    const activeFileDir = activeFileParts.join('/');

    return v_flex().id('git-changes').size_full().min_h(0).overflow_hidden().bg(t.background)
      .text_color(t.foreground).text_size(12).track_focus(this.handle)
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
      .on_key_down((event, cx) => {
        const chord = event.keystroke ?? event.key;
        if (chord === 'down') { this.stepSelection(1, cx); cx.stop_propagation(); }
        else if (chord === 'up') { this.stepSelection(-1, cx); cx.stop_propagation(); }
        else if (chord === 'r') { this.refresh(cx); cx.stop_propagation(); }
        else if (chord === '1') { this.setFilter('all', cx); cx.stop_propagation(); }
        else if (chord === '2') { this.setFilter('staged', cx); cx.stop_propagation(); }
        else if (chord === '3') { this.setFilter('unstaged', cx); cx.stop_propagation(); }
        else if (chord === '4' || chord === 'b') { this.setScope('branch', cx); cx.stop_propagation(); }
        else if (chord === 'u') { this.toggleHideUntracked(cx); cx.stop_propagation(); }
      })
      .child(h_flex().h(48).flex_none().px(14).gap(8).items_center().overflow_hidden().bg(t.surface).border_b(1).border_color(t.border)
        .child(svg('mods/changes/changes.svg').size(16).flex_none().text_color(p.blue))
        .child(div().font_semibold().text_size(14).flex_none().text_color(t.foreground).child('Git 改动'))
        .child(h_flex().flex_none().p(3).gap(3).rounded(8).bg(t.background).border_1().border_color(t.border)
          .child(div().id('scope-working').px(compactTop ? 7 : 10).h(24).flex().items_center().rounded(6).cursor_pointer()
            .bg(!isBranch ? t.solid : t.background)
            .text_color(!isBranch ? t.solid_foreground : t.foreground)
            .font_semibold().text_size(11)
            .hover(s => s.when(isBranch, h => h.bg(t.hover)))
            .on_click((_e, cx) => this.setScope('working', cx))
            .child(`工作区 · ${workingCount}`))
          .child(div().id('scope-branch').px(compactTop ? 7 : 10).h(24).flex().items_center().rounded(6).cursor_pointer()
            .bg(isBranch ? p.blueFill : t.background)
            .text_color(isBranch ? '#ffffff' : t.foreground)
            .font_semibold().text_size(11)
            .hover(s => s.when(!isBranch, h => h.bg(t.hover)))
            .on_click((_e, cx) => this.setScope('branch', cx))
            .child(this.branchLoaded
              ? (this.baseRef && !compactTop ? `分支全部 vs ${this.baseRef} · ${branchCount}` : `分支全部 · ${branchCount}`)
              : '分支全部')))
        .when(Boolean(this.branch && showTopBranchTag), el => el.child(div().px(8).py(2).rounded(5).flex_none()
          .border_1().border_color(alpha(p.blueFill, '55')).bg(alpha(p.blueFill, p.dark ? '22' : '14'))
          .text_color(p.blue).font_semibold().text_size(11).child(this.branch)))
        .when(showTopBranchTag, el => el.child(div().px(6).py(2).rounded(5).flex_none().border_1().border_color(t.border).bg(t.raised)
          .text_color(t.foreground).font_semibold().text_size(10).child(this.target.on ? 'SSH' : 'LOCAL')))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).text_size(11).child(showTopPath ? (this.root || this.target.root) : ''))
        .when(activeTotalAdd > 0, el => el.child(this.statPill(`+${activeTotalAdd}`, p.green, p.greenFill, p)))
        .when(activeTotalDel > 0, el => el.child(this.statPill(`−${activeTotalDel}`, p.red, p.redFill, p)))
        .child(this.actionButton('git-refresh', this.loading ? '刷新中…' : '刷新', false, cx => this.refresh(cx), p, t)))
      .child(h_flex().w_full().h(bodyH).flex_none().overflow_hidden()
        .child(v_flex().w(leftW).h_full().flex_none().overflow_hidden().bg(t.chrome)
          .child(h_flex().h(40).flex_none().px(8).gap(4).items_center().overflow_hidden().bg(t.surface).border_b(1).border_color(t.border)
            .when(!isBranch, el => el
              .child(this.filterButton('filter-all', `全部 ${workingCount}`, this.filter === 'all', p.blue, cx => this.setFilter('all', cx), t, p))
              .child(this.filterButton('filter-staged', `${compactFilter ? '暂存' : '已暂存'} ${this.entries.staged.length}`, this.filter === 'staged', p.green, cx => this.setFilter('staged', cx), t, p))
              .child(this.filterButton('filter-unstaged', `${compactFilter ? '未暂' : '未暂存'} ${this.entries.unstaged.length}`, this.filter === 'unstaged', p.amber, cx => this.setFilter('unstaged', cx), t, p)))
            .when(isBranch, el => el
              .child(this.filterButton('bfilter-all', `全部 ${branchCount}`, this.branchFilter === 'all', p.blue, cx => this.setBranchFilter('all', cx), t, p))
              .child(this.filterButton('bfilter-committed', `${compactFilter ? '提交' : '已提交'} ${this.branchEntries.committedOnlyCount}`, this.branchFilter === 'committed', p.purple, cx => this.setBranchFilter('committed', cx), t, p))
              .child(this.filterButton('bfilter-local', `本地 ${this.branchEntries.localTrackedCount}`, this.branchFilter === 'local', p.amber, cx => this.setBranchFilter('local', cx), t, p)))
            .child(div().flex_1().min_w(0))
            .child(div().id('toggle-hide-untracked').px(compactFilter ? 5 : 7).h(26).flex_none().flex().items_center().rounded(6)
              .border_1().border_color(this.hideUntracked ? alpha(p.cyanFill, '99') : t.border)
              .bg(this.hideUntracked ? alpha(p.cyanFill, p.dark ? '30' : '1f') : t.surface)
              .text_color(this.hideUntracked ? p.cyan : t.muted)
              .when(this.hideUntracked, el => el.font_semibold())
              .text_size(11).cursor_pointer().hover(s => s.bg(t.hover))
              .tooltip(this.hideUntracked
                ? `已筛掉 ${untrackedCount} 个 Untracked 未跟踪文件，点击恢复显示 (快捷键 U)`
                : `点击筛掉 ${untrackedCount} 个 Untracked 未跟踪文件 (快捷键 U)`)
              .on_click((_e, cx) => this.toggleHideUntracked(cx))
              .child(compactFilter
                ? (this.hideUntracked ? '✓ 隐未' : '隐未')
                : (this.hideUntracked ? '✓ 隐藏未跟踪' : '隐藏未跟踪'))))
          .when(showBranchMeta, el => el.child(h_flex().h(30).flex_none().px(10).gap(6).items_center()
            .bg(alpha(p.blueFill, p.dark ? '18' : '0f')).border_b(1).border_color(t.border)
            .child(div().text_size(10).text_color(t.muted).flex_none().child('基线'))
            .child(div().id('branch-base-switch').px(6).py(1).rounded(4).flex_none()
              .border_1().border_color(alpha(p.blueFill, '66')).bg(alpha(p.blueFill, p.dark ? '26' : '18'))
              .text_color(p.blue).font_semibold().text_size(10)
              .when(this.baseCandidates.length > 1, e => e.cursor_pointer().hover(s => s.bg(t.hover))
                .tooltip(`点击切换基线分支 (${this.baseCandidates.join(' / ')})`)
                .on_click((_e, cx) => this.cycleBaseRef(cx)))
              .child(this.baseCandidates.length > 1 ? `${this.baseRef} ⇄` : this.baseRef))
            .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.muted)
              .child(this.aheadCount > 0 ? `${this.aheadCount} 个提交 + 本地工作区` : '0 个新提交 · 含本地工作区'))))
          .when(showHiddenUntrackedBar, el => el.child(h_flex().h(28).flex_none().px(10).gap(8).items_center()
            .bg(alpha(p.cyanFill, p.dark ? '18' : '10')).border_b(1).border_color(alpha(p.cyanFill, '38'))
            .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(p.cyan)
              .child(`已筛掉 ${untrackedCount} 个 Untracked 未跟踪文件`))
            .child(div().id('restore-untracked').px(6).py(1).rounded(4).flex_none()
              .border_1().border_color(alpha(p.cyanFill, '66')).bg(alpha(p.cyanFill, p.dark ? '24' : '16'))
              .text_color(p.cyan).font_semibold().text_size(10).cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => this.toggleHideUntracked(cx)).child('恢复显示'))))
          .when(limited, el => el.child(div().h(24).px(12).flex().items_center().text_size(10).text_color(p.amber).child('仅展示前 1,000 个改动文件')))
          .child(div().relative().w_full().h(fileListH).flex_none().overflow_hidden()
            .when(items.length > 0, el => el
              .child(v_virtual_list('git-file-list', items.length, heights,
                i => `${this.listRevision}:${i}`,
                range => items.slice(range.start, range.end).map(item => this.fileListRow(item, t, p)))
                .track_scroll(this.fileScroll).w_full().h(fileListH)
                .on_item_click((key, cx) => {
                  const [rev, idx] = key.split(':').map(Number);
                  if (rev !== this.listRevision) return;
                  const item = items[idx];
                  if (item?.kind === 'file') {
                    this.selectedDiffIdx = -1;
                    this.selectFile(item.file, cx);
                  }
                }))
              .child(Scrollbar.vertical('git-file-list').viewport_from_layout().absolute().inset_0()))
            .when(items.length === 0, el => el.child(v_flex().size_full().items_center().justify_center().px(18).gap(6)
              .child(div().text_size(13).font_semibold().text_color(listError ? p.red : t.foreground)
                .child(listError || (listLoading ? '正在扫描 Git 改动…' : isBranch ? `相对 ${this.baseRef || '基线'} 无改动` : '当前无改动文件')))
              .when(!listError && !listLoading, el => el.child(div().text_size(11).text_color(t.muted)
                .child(isBranch ? '包含分支已提交、已暂存与未暂存改动' : '包含 git add 已暂存与工作区改动')))))))
        .child(div().w(1).h_full().flex_none().bg(t.border))
        .child(v_flex().flex_1().min_w(0).h_full().overflow_hidden().bg(t.background)
          .child(h_flex().h(42).flex_none().px(12).gap(8).items_center().overflow_hidden().bg(t.surface).border_b(1).border_color(t.border)
            .when(Boolean(activeFile), el => el
              .child(svg('mods/files/file.svg').size(14).flex_none().text_color(p.blue))
              .child(h_flex().flex_1().min_w(0).gap(4).items_center().overflow_hidden().tooltip(activeFile.path)
                .when(Boolean(activeFileDir && rightW >= 420), e => e.child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(`${activeFileDir}/`)))
                .child(div().min_w(0).truncate().font_semibold().text_size(13).text_color(t.foreground).child(activeFileName)))
              .when(showDiffSectionBadge, e => e.child(div().px(7).py(2).rounded(5).flex_none().text_size(10).font_semibold()
                .border_1()
                .border_color(activeFile.untracked ? alpha(p.cyanFill, '66')
                  : activeFile.section === 'branch' ? alpha(p.blueFill, '66')
                  : activeFile.section === 'staged' ? alpha(p.greenFill, '66') : alpha(p.amberFill, '66'))
                .bg(activeFile.untracked ? alpha(p.cyanFill, p.dark ? '28' : '18')
                  : activeFile.section === 'branch' ? alpha(p.blueFill, p.dark ? '28' : '18')
                  : activeFile.section === 'staged' ? alpha(p.greenFill, p.dark ? '28' : '18') : alpha(p.amberFill, p.dark ? '28' : '18'))
                .text_color(activeFile.untracked ? p.cyan
                  : activeFile.section === 'branch' ? p.blue
                  : activeFile.section === 'staged' ? p.green : p.amber)
                .child(activeFile.untracked ? '未跟踪 · Untracked'
                  : activeFile.section === 'branch' ? `分支 diff vs ${this.baseRef}`
                  : activeFile.section === 'staged' ? '已暂存 · git add' : '未暂存 · 已跟踪')))
              .when(Boolean(showDiffLocalTag && activeFile.section === 'branch' && !activeFile.untracked && activeFile.localTag), e => {
                const st = localTagStyle(activeFile.localTag, p);
                return e.child(div().px(6).py(2).rounded(5).flex_none().text_size(10).font_semibold()
                  .bg(st.bg).text_color(st.fg).child(activeFile.localTag));
              })
              .when(showDiffStats && activeFile.add > 0, e => e.child(this.statPill(`+${activeFile.add}`, p.green, p.greenFill, p)))
              .when(showDiffStats && activeFile.del > 0, e => e.child(this.statPill(`−${activeFile.del}`, p.red, p.redFill, p)))
              .when(activeFile.status !== 'D', e => e.child(this.actionButton('git-open-file', rightW < 340 ? '打开' : '打开全文', true, cx => this.openInFiles(activeFile, cx), p, t))))
            .when(!activeFile, el => el.child(div().text_size(12).text_color(t.muted).child('从左侧选择文件查看 Diff'))))
          .when(showCommitBar, el => el.child(h_flex().id('git-diff-commit').h(28).flex_none().px(14).gap(8).items_center()
            .bg(t.chrome).border_b(1).border_color(t.border).text_size(11)
            .tooltip(this.fileCommit.committed
              ? [this.fileCommit.hash, this.fileCommit.author, this.fileCommit.date, this.fileCommit.subject].filter(Boolean).join(' · ')
              : '尚未有 Git 提交记录')
            .when(!this.fileCommit.committed, e => e
              .child(div().px(5).py(1).rounded(4).border_1().border_color(alpha(p.greenFill, '66'))
                .bg(alpha(p.greenFill, p.dark ? '26' : '18')).text_color(p.green).font_semibold().text_size(10).child('NEW'))
              .child(div().text_color(t.muted).child('该文件尚未提交到 Git')))
            .when(this.fileCommit.committed, e => e
              .child(div().flex_none().text_color(t.muted).child('最近提交'))
              .child(div().flex_none().px(6).py(1).rounded(4).border_1().border_color(alpha(p.blueFill, '55'))
                .bg(alpha(p.blueFill, p.dark ? '24' : '16')).text_color(p.blue).font_family(font).font_semibold().text_size(10).child(this.fileCommit.hash))
              .child(div().flex_none().font_semibold().text_color(t.foreground).child(this.fileCommit.author))
              .child(div().flex_none().text_color(t.muted).child(this.fileCommit.date))
              .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(this.fileCommit.subject)))))
          .when(showNotice, el => el.child(div().h(26).flex_none().px(14).flex().items_center()
            .bg(alpha(p.amberFill, p.dark ? '24' : '16')).text_size(11).font_semibold().text_color(p.amber).child(this.notice)))
          .child(div().relative().w_full().h(diffH).flex_none().overflow_hidden().font_family(font).text_size(fontSize)
            .when(this.diffLoading, el => el.child(v_flex().size_full().items_center().justify_center()
              .child(div().text_size(13).text_color(t.muted).child('正在加载 Diff…'))))
            .when(!this.diffLoading && Boolean(this.diffError), el => el.child(v_flex().size_full().items_center().justify_center().px(24)
              .child(div().text_size(12).text_color(p.red).child(this.diffError))))
            .when(!this.diffLoading && !this.diffError && this.diff.rows.length > 0, el => el
              .child(div().id('git-diff-x').w_full().h(diffH).overflow_x_scrollbar()
                .child(div().w_full().min_w(diffContentW).h(diffH)
                  .child(v_virtual_list('git-diff-rows', this.diff.rows.length, rowH,
                    i => `${this.diffRevision}:${i}`,
                    range => this.diff.rows.slice(range.start, range.end).map((row, offset) =>
                      this.diffRow(row, range.start + offset, t, p, fontSize, gutterW, rowH)))
                    .track_scroll(this.diffScroll).w_full().h(diffH)
                    .on_item_click((key, cx) => {
                      const [rev, idx] = key.split(':').map(Number);
                      if (rev !== this.diffRevision || !activeFile || activeFile.status === 'D') return;
                      const line = resolveDiffRowLine(this.diff.rows, idx);
                      if (!line) return;
                      this.selectedDiffIdx = idx;
                      this.openInFiles(activeFile, cx, { line, focus: true });
                      cx.notify();
                    }))))
              .child(Scrollbar.vertical('git-diff-rows').viewport_from_layout().absolute().inset_0()))
            .when(!this.diffLoading && !this.diffError && this.diff.rows.length === 0, el => el.child(v_flex().size_full().items_center().justify_center().gap(8)
              .child(svg('mods/changes/changes.svg').size(28).text_color(p.blue))
              .child(div().text_size(14).font_semibold().text_color(t.foreground).child(activeFile ? '没有可显示的文本改动' : '选择左侧文件查看改动 Diff')))))))
      .child(h_flex().h(30).flex_none().px(14).gap(16).items_center().overflow_hidden().bg(t.surface).border_t(1).border_color(t.border).text_size(11).text_color(t.muted)
        .child(div().flex_1().min_w(0).truncate().child('点击 Diff 改动行同步跳转右侧全文  ·  ↑ ↓ 切换文件  ·  1/2/3 工作区  ·  4 / B 分支  ·  U 隐未跟踪'))
        .when(!compactTop, el => el.child(div().flex_none().child(isBranch && this.baseRef ? `PR 视图 · 相对 ${this.baseRef}（U 筛掉 Untracked）` : '工作区视图 · 支持 U 一键筛掉 Untracked'))));
  }
}
