// The installer clones the installed Files mod into upstream.js. Keep its tree,
// watches, Git decorations and navigation; add bounded file-open requests,
// real-time per-line Git Blame, toggleable full-file Blame view, and clickable
// GitLab MR / GitHub PR links.
import Files from './upstream.js';
import { Editor, EditorState, v_flex, h_flex, v_virtual_list, Scrollbar, VirtualListScrollHandle } from 'gpui-base';
import { appHome, layout, run, shared, setShared, spaces, readTextFile, writeTextFile, exec, theme, settings, window, checking } from 'herdr';
import { div, svg } from 'gpui-kit';
import { matchRange } from './selection.js';
import { saveTextFile } from './file-save.js';
import {
  GIT_READ_FLAGS, MAX_FULL_BLAME_LINES, MAX_FULL_BLAME_BYTES, ZERO_SHA,
  parseDotEnv, applyMrBaseUrl, computeBlamePanelWidth,
  splitFilePath, parseCommitInfo, formatCommitSummary,
  buildLineOffsets, offsetToLine, lineToRange,
  formatRelativeTime, formatIsoDate, parseBlamePorcelain,
  parseRemoteInfo, buildCommitUrl, extractReviewRef, extractReviewRefFromHistory,
  buildBlameRows,
} from './git-info.js';

const REMOTE_CACHE = globalThis[Symbol.for('herdr.filesGitRemote.v2')] ??= new Map();
const REVIEW_CACHE = globalThis[Symbol.for('herdr.filesGitReview.v1')] ??= new Map();
const EMPTY_BLAME_ROWS = { rows: [], longest: 0, gutterChars: 3 };

function findLayoutNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findLayoutNode(child, id);
    if (found) return found;
  }
  return null;
}

function putBounded(map, key, value, limit) {
  if (map.size >= limit && !map.has(key)) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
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
    dark,
    blue,
    green,
    amber,
    red,
    purple,
    cyan,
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

export default class SearchFiles extends Files {
  init(props, cx) {
    this.width = 760;
    this.height = 720;
    this.fileAbsolute = null;
    this.fileText = null;
    this.savedText = null;
    this.dirty = false;
    this.saving = false;
    this.saveError = null;
    this.saveConflict = false;
    this.saveNotice = null;
    this.saveNoticeTimer = null;
    this.changeDebounceTimer = null;
    this.pendingAction = null;
    this.lineOffsets = [0];
    this.cursorLine = 1;
    this.blameMode = false;
    this.preBlamePanelPx = null;
    this.blameData = null;
    this.blameRows = EMPTY_BLAME_ROWS;
    this.blameRevision = 0;
    this.blameLoading = false;
    this.blameFallbackSingle = false;
    this.blameError = null;
    this.inGitRepo = false;
    this.remoteInfo = null;
    this.activeReview = null;
    this.activeReviewSha = null;
    this.reviewLoading = false;
    this.blameTarget = null;
    this.blameOn = null;
    this.blameScroll = VirtualListScrollHandle.new();
    this.blameHandle = cx.focus_handle();
    if (!checking()) {
      super.init(props, cx);
      cx.timer.every(160, cx => this.syncCursorLine(cx));
    }
  }

  refresh(cx) {
    // Never wipe an open file with unsaved edits when terminal cwd/tab/space changes.
    if (this.file && this.dirty) return;
    super.refresh(cx);
  }

  close() {
    this.clearBlameTimers();
    this.changeDebounceTimer?.cancel();
    this.changeDebounceTimer = null;
    this.saveNoticeTimer?.cancel();
    this.saveNoticeTimer = null;
    this.code?.release();
    this.code = null;
  }

  clearBlameTimers() {
    this.singleBlameTimer?.cancel();
    this.singleBlameTimer = null;
    this.reviewTimer?.cancel();
    this.reviewTimer = null;
  }

  expandPanelForBlame() {
    const panel = findLayoutNode(layout(), 'panel');
    const currentPx = (this.width > 0 ? this.width : null) ?? panel?.size?.px ?? 368;
    const targetPx = computeBlamePanelWidth(currentPx, panel?.max ?? 900);
    if (targetPx) {
      if (this.preBlamePanelPx == null) this.preBlamePanelPx = currentPx;
      run('layout.resize', { id: 'panel', px: targetPx });
    }
  }

  restorePanelAfterBlame() {
    if (this.preBlamePanelPx != null) {
      const prevPx = this.preBlamePanelPx;
      this.preBlamePanelPx = null;
      run('layout.resize', { id: 'panel', px: prevPx });
    }
  }

  async readMrBaseUrl() {
    const home = appHome();
    for (const candidate of [`${home}/mods/code-search-files/.env`, `${home}/.env`]) {
      const text = await readTextFile(candidate).catch(() => null);
      if (!text) continue;
      const env = parseDotEnv(text);
      if (env.HERDR_GIT_MR_BASE_URL) return env.HERDR_GIT_MR_BASE_URL;
    }
    return '';
  }

  show(path, cx, request = null) {
    this.clearBlameTimers();
    this.changeDebounceTimer?.cancel();
    this.changeDebounceTimer = null;
    this.saveNoticeTimer?.cancel();
    this.saveNoticeTimer = null;
    if (!path || !request?.blame) this.restorePanelAfterBlame();
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    this.fileAbsolute = null;
    this.fileText = null;
    this.savedText = null;
    this.dirty = false;
    this.saving = false;
    this.saveError = null;
    this.saveConflict = false;
    this.saveNotice = null;
    this.pendingAction = null;
    this.lineOffsets = [0];
    this.cursorLine = Math.max(1, Number(request?.line) || 1);
    this.blameMode = Boolean(request?.blame);
    if (this.blameMode) this.expandPanelForBlame();
    this.gitCommit = null; this.gitCommitLoading = Boolean(path);
    this.blameData = null;
    this.blameRows = EMPTY_BLAME_ROWS;
    this.blameRevision++;
    this.blameLoading = false;
    this.blameFallbackSingle = false;
    this.blameError = null;
    this.inGitRepo = false;
    this.remoteInfo = null;
    this.activeReview = null;
    this.activeReviewSha = null;
    this.reviewLoading = false;
    this.blameTarget = null;
    this.blameOn = null;
    const serial = this.openSerial = (this.openSerial ?? 0) + 1;
    if (!path || !cx) return;
    const context = this.context, on = request ? request.on : this.on;
    const absolute = path.startsWith('/') ? path : `${this.root}/${path}`;
    const target = splitFilePath(absolute);
    this.fileAbsolute = absolute;
    this.blameTarget = target;
    this.blameOn = on;

    cx.spawn(async cx => {
      try {
        const text = await readTextFile(absolute, { on });
        if (serial !== this.openSerial || !this.current(context)) return;
        if (text === null) throw new Error('文件已不存在');
        if (text.includes('\0')) throw new Error('二进制文件不支持预览');
        this.fileText = text;
        this.savedText = text;
        this.dirty = false;
        this.lineOffsets = buildLineOffsets(text);
        this.cursorLine = Math.max(1, Math.min(this.lineOffsets.length, this.cursorLine));
        const t = theme(), ext = path.split('.').pop();
        const lang = { ts: 'js', tsx: 'js', jsx: 'js', h: 'cpp', cc: 'cpp', cxx: 'cpp' };
        this.code = EditorState.new({ language: lang[ext] ?? ext, readonly: false,
          value: text, font_family: settings().font_family,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4,
            type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
        this.code.on('change', (_ev, cx) => this.handleEditorChange(cx));
        if (request) {
          if (request.line != null && Number(request.line) >= 1) {
            this.code.set_selected_range(matchRange(text, Number(request.line), Number(request.column) || 1));
          } else {
            this.code.set_selected_range({ start: 0, end: 0 });
          }
          if (request.focus !== false) this.code.focus();
        }
        if (target) {
          if (this.blameMode || (this.lineOffsets.length <= MAX_FULL_BLAME_LINES && text.length <= MAX_FULL_BLAME_BYTES)) {
            this.loadFullBlame(serial, context, target, on, cx, this.blameMode);
          } else {
            this.blameFallbackSingle = true;
            this.loadSingleLineBlame(this.cursorLine, serial, context, cx);
          }
        }
      } catch (error) {
        if (serial === this.openSerial) this.fileError = `无法预览（Files 上限 1 MiB）：${error}`;
      } finally { cx.notify(); }
    });

    if (target) {
      cx.spawn(async cx => {
        try {
          const result = await exec('git', [...GIT_READ_FLAGS, 'log', '-n', '1',
            '--format=%H%x1f%an%x1f%ar%x1f%s', '--', target.name],
            { cwd: target.dir, on, timeout: 5000 });
          if (serial !== this.openSerial || !this.current(context)) return;
          if (result.code === 0) {
            this.inGitRepo = true;
            this.gitCommit = parseCommitInfo(result.stdout);
            if (this.gitCommit?.committed) this.scheduleReviewLookup(cx, 50);
          } else {
            this.gitCommit = null;
          }
        } catch {
          if (serial === this.openSerial) this.gitCommit = null;
        } finally {
          if (serial === this.openSerial) {
            this.gitCommitLoading = false;
            cx.notify();
          }
        }
      });
      this.loadRemoteInfo(serial, context, target, on, cx);
    } else {
      this.gitCommitLoading = false;
    }
  }

  loadRemoteInfo(serial, context, target, on, cx) {
    const cacheKey = `${on ?? ''}\0${target.dir}`;
    cx.spawn(async cx => {
      try {
        const mrBaseUrl = await this.readMrBaseUrl();
        if (serial !== this.openSerial || !this.current(context)) return;
        let rawInfo = REMOTE_CACHE.has(cacheKey) ? REMOTE_CACHE.get(cacheKey) : undefined;
        if (rawInfo === undefined) {
          let res = await exec('git', [...GIT_READ_FLAGS, 'remote', 'get-url', 'origin'],
            { cwd: target.dir, on, timeout: 4000 }).catch(() => null);
          if (serial !== this.openSerial || !this.current(context)) return;
          if (!res || res.code !== 0 || !res.stdout.trim()) {
            const list = await exec('git', [...GIT_READ_FLAGS, 'remote'],
              { cwd: target.dir, on, timeout: 4000 }).catch(() => null);
            const first = list?.code === 0 ? list.stdout.trim().split('\n')[0]?.trim() : '';
            if (first) {
              res = await exec('git', [...GIT_READ_FLAGS, 'remote', 'get-url', first],
                { cwd: target.dir, on, timeout: 4000 }).catch(() => null);
            }
          }
          if (serial !== this.openSerial || !this.current(context)) return;
          rawInfo = res?.code === 0 ? parseRemoteInfo(res.stdout) : null;
          putBounded(REMOTE_CACHE, cacheKey, rawInfo, 64);
        }
        const info = applyMrBaseUrl(rawInfo, mrBaseUrl);
        this.remoteInfo = info;
        if (info) this.scheduleReviewLookup(cx, 20);
        cx.notify();
      } catch { /* Non-fatal: commit info still works without remote URL. */ }
    });
  }

  loadFullBlame(serial, context, target, on, cx, force = false) {
    if (!target || (this.blameLoading && !force)) return;
    this.blameLoading = true;
    this.blameError = null;
    cx.spawn(async cx => {
      try {
        const res = await exec('git', [...GIT_READ_FLAGS, 'blame', '--porcelain', '--', target.name],
          { cwd: target.dir, on, timeout: force ? 12000 : 6000 });
        if (serial !== this.openSerial || !this.current(context)) return;
        if (res.code !== 0) {
          this.blameError = '当前文件尚无 Git Blame 记录';
          return;
        }
        this.inGitRepo = true;
        this.blameData = parseBlamePorcelain(res.stdout);
        this.blameFallbackSingle = false;
        if (this.fileText !== null) {
          this.blameRows = buildBlameRows(this.fileText, this.blameData);
          this.blameRevision++;
          if (this.blameMode) {
            const idx = Math.max(0, this.cursorLine - 1);
            cx.timer.after(20, () => this.blameScroll.scroll_to_item(idx));
          }
        }
        this.scheduleReviewLookup(cx, 20);
      } catch {
        if (serial === this.openSerial && this.current(context)) {
          this.blameFallbackSingle = true;
          this.blameError = '全文件 Blame 超时，已切换为当前行按需查询';
          this.loadSingleLineBlame(this.cursorLine, serial, context, cx);
        }
      } finally {
        if (serial === this.openSerial && this.current(context)) {
          this.blameLoading = false;
          cx.notify();
        }
      }
    });
  }

  loadSingleLineBlame(line, serial, context, cx) {
    const target = this.blameTarget;
    if (!target || !line) return;
    const on = this.blameOn;
    cx.spawn(async cx => {
      try {
        const res = await exec('git', [...GIT_READ_FLAGS, 'blame', '--porcelain', '-L', `${line},${line}`, '--', target.name],
          { cwd: target.dir, on, timeout: 4000 });
        if (serial !== this.openSerial || !this.current(context)) return;
        if (res.code !== 0) return;
        const parsed = parseBlamePorcelain(res.stdout);
        if (!this.blameData) this.blameData = { commits: new Map(), lines: {} };
        for (const [sha, c] of parsed.commits) this.blameData.commits.set(sha, c);
        Object.assign(this.blameData.lines, parsed.lines);
        this.inGitRepo = true;
        if (line === this.cursorLine) this.scheduleReviewLookup(cx, 20);
        cx.notify();
      } catch { /* Silent fallback to file-level commit info. */ }
    });
  }

  activeLineCommit() {
    if (this.dirty) {
      return { committed: false, uncommitted: true, line: this.cursorLine, fromLine: true, edited: true };
    }
    const lineCommit = this.blameData?.lines?.[this.cursorLine] ?? null;
    if (lineCommit) return { ...lineCommit, line: this.cursorLine, fromLine: true };
    if (this.gitCommit) return { ...this.gitCommit, line: this.cursorLine, fromLine: false };
    return null;
  }

  scheduleReviewLookup(cx, delay = 180) {
    this.reviewTimer?.cancel();
    const commit = this.activeLineCommit();
    const sha = commit?.committed ? commit.sha : null;
    if (!sha || sha === ZERO_SHA || !this.blameTarget) {
      this.activeReview = null;
      this.activeReviewSha = null;
      this.reviewLoading = false;
      return;
    }
    const summaryText = commit.summary ?? commit.subject ?? '';
    const quick = extractReviewRef(summaryText, this.remoteInfo);
    if (quick) {
      this.activeReview = quick;
      this.activeReviewSha = sha;
      this.reviewLoading = false;
      return;
    }
    const cacheKey = `${this.blameOn ?? ''}\0${this.blameTarget.dir}\0${sha}\0${this.remoteInfo?.webBase ?? ''}`;
    if (REVIEW_CACHE.has(cacheKey)) {
      this.activeReview = REVIEW_CACHE.get(cacheKey);
      this.activeReviewSha = sha;
      this.reviewLoading = false;
      return;
    }
    const serial = this.openSerial;
    const context = this.context;
    const target = this.blameTarget;
    const on = this.blameOn;
    const remote = this.remoteInfo;
    this.activeReview = null;
    this.activeReviewSha = sha;
    this.reviewLoading = true;
    this.reviewTimer = cx.timer.after(delay, cx => {
      if (serial !== this.openSerial || !this.current(context)) return;
      cx.spawn(async cx => {
        try {
          const [showRes, mergeRes] = await Promise.all([
            exec('git', [...GIT_READ_FLAGS, 'show', '-s', '--format=%B', sha],
              { cwd: target.dir, on, timeout: 4000 }).catch(() => null),
            exec('git', [...GIT_READ_FLAGS, 'log', '--ancestry-path', '--merges', '--reverse',
              '-n', '5', '--format=%B%x1e', `${sha}..HEAD`],
              { cwd: target.dir, on, timeout: 4000 }).catch(() => null),
          ]);
          if (serial !== this.openSerial || !this.current(context)) return;
          const review = extractReviewRefFromHistory(
            showRes?.code === 0 ? showRes.stdout : summaryText,
            mergeRes?.code === 0 ? mergeRes.stdout : '',
            remote,
          );
          putBounded(REVIEW_CACHE, cacheKey, review, 400);
          if (this.activeReviewSha === sha) {
            this.activeReview = review;
            this.reviewLoading = false;
            cx.notify();
          }
        } catch {
          if (serial === this.openSerial && this.activeReviewSha === sha) {
            this.reviewLoading = false;
            cx.notify();
          }
        }
      });
    });
  }

  syncCursorLine(cx) {
    if (!this.file || !this.code || this.blameMode) return;
    if (window()?.visible === false) return;
    const panel = findLayoutNode(layout(), 'panel');
    if (panel?.hidden) return;
    let range;
    try { range = this.code.selected_range(); } catch { return; }
    const line = offsetToLine(this.lineOffsets, range?.start ?? 0);
    if (line === this.cursorLine) return;
    this.cursorLine = line;
    this.onCursorLineChanged(cx);
    cx.notify();
  }

  onCursorLineChanged(cx) {
    if (this.dirty) return;
    const line = this.cursorLine;
    if (this.blameData?.lines?.[line]) {
      this.scheduleReviewLookup(cx, 160);
      return;
    }
    if (this.blameFallbackSingle) {
      this.singleBlameTimer?.cancel();
      const serial = this.openSerial;
      const context = this.context;
      this.singleBlameTimer = cx.timer.after(200, cx => {
        if (serial === this.openSerial && this.current(context)) {
          this.loadSingleLineBlame(line, serial, context, cx);
        }
      });
    }
  }

  toggleBlameMode(cx) {
    if (!this.file) return;
    this.blameMode = !this.blameMode;
    if (this.blameMode) {
      this.expandPanelForBlame();
      if (this.fileText !== null && this.blameData && !this.blameRows.rows.length) {
        this.blameRows = buildBlameRows(this.fileText, this.blameData);
        this.blameRevision++;
      } else if (!this.blameData || this.blameFallbackSingle) {
        this.loadFullBlame(this.openSerial, this.context, this.blameTarget, this.blameOn, cx, true);
      }
      this.blameHandle.focus();
      const targetIdx = Math.max(0, this.cursorLine - 1);
      cx.timer.after(20, () => this.blameScroll.scroll_to_item(targetIdx));
    } else {
      this.restorePanelAfterBlame();
      if (this.code) {
        this.code.set_selected_range(lineToRange(this.lineOffsets, this.cursorLine));
        this.code.focus();
      }
    }
    cx.notify();
  }

  stepBlameLine(delta, cx) {
    const total = this.blameRows.rows.length;
    if (!total) return;
    const next = Math.max(1, Math.min(total, this.cursorLine + delta));
    if (next === this.cursorLine) return;
    this.cursorLine = next;
    this.blameScroll.scroll_to_item(next - 1);
    this.onCursorLineChanged(cx);
    cx.notify();
  }

  blameRow(row, t, p, fontSize, gutterW, blameColW, rowH) {
    const selected = row.line === this.cursorLine;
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
        .when(!c, el => el
          .child(div().text_size(10).text_color(t.dim).child('—'))))
      .child(div().w(gutterW).h_full().flex_none().pr(8).flex().items_center().justify_end()
        .bg(selected ? alpha(p.blueFill, p.dark ? '22' : '14') : t.background)
        .border_r(1).border_color(t.border).text_size(Math.max(10, fontSize - 1))
        .text_color(selected ? p.blue : t.muted).when(selected, el => el.font_semibold())
        .child(String(row.line)))
      .child(div().flex_1().min_w(0).pl(10).whitespace_nowrap()
        .text_color(selected ? t.foreground : t.foreground).child(row.text));
  }

  commitBar(t, p) {
    const info = this.activeLineCommit();
    const font = settings().font_family ?? 'JetBrains Mono';
    if ((this.gitCommitLoading || (this.blameLoading && !info)) && !info) {
      return h_flex().h(34).flex_none().px(12).gap(8).items_center().bg(t.surface)
        .border_t(1).border_color(t.border).text_size(11)
        .child(div().text_color(t.muted).child('Git Blame 加载中…'));
    }
    if (!info) return null;

    const lineBadge = div().px(5).py(1).rounded(4).flex_none().font_family(font).text_size(10)
      .bg(t.chrome).border_1().border_color(t.border).text_color(t.muted)
      .child(`L${info.line}`);

    if (!info.committed || info.uncommitted) {
      return h_flex().id('files-git-commit').h(34).flex_none().px(12).gap(8).items_center().bg(t.surface)
        .border_t(1).border_color(t.border).text_size(11)
        .tooltip(info.fromLine ? `第 ${info.line} 行为尚未提交的本地修改` : '尚未有 Git 提交记录')
        .child(lineBadge)
        .child(div().px(6).py(1).rounded(4).border_1().border_color(alpha(p.greenFill, '66'))
          .bg(alpha(p.greenFill, p.dark ? '26' : '18')).text_color(p.green).font_semibold().text_size(10).child('NEW'))
        .child(div().text_color(t.muted).child(info.edited ? '本地未提交修改（保存后更新 Blame）' : info.fromLine ? '本地未提交修改' : '未提交到 Git'));
    }

    const timeText = info.authorTime ? formatRelativeTime(info.authorTime) : (info.date || '');
    const exactDate = info.authorTime ? formatIsoDate(info.authorTime) : '';
    const subject = info.summary ?? info.subject ?? '';
    const commitUrl = buildCommitUrl(this.remoteInfo, info.sha);
    const review = this.activeReviewSha === info.sha ? this.activeReview : null;
    const tipParts = [
      `L${info.line} · ${info.sha ?? info.hash}`,
      [info.author, exactDate || timeText].filter(Boolean).join(' · '),
      subject,
      review?.url ? `${review.label}: ${review.url}` : commitUrl ? `Commit: ${commitUrl}` : '',
    ].filter(Boolean);

    return h_flex().id('files-git-commit').h(34).flex_none().px(10).gap(7).items_center().bg(t.surface)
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
      .when(Boolean(subject), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(subject)));
  }

  handleEditorChange(cx) {
    if (!this.code) return;
    let shouldNotify = false;
    if (!this.dirty && this.savedText !== null) {
      this.dirty = true;
      shouldNotify = true;
    }
    if (this.saveNotice) {
      this.saveNotice = null;
      this.saveNoticeTimer?.cancel();
      this.saveNoticeTimer = null;
      shouldNotify = true;
    }
    if (this.saveError && !this.saveConflict) {
      this.saveError = null;
      shouldNotify = true;
    }
    if (shouldNotify) cx.notify();

    // Debounce full-buffer FFI copy and line-offset rebuild so fast typing in ~1 MiB files stays smooth.
    const serial = this.openSerial;
    const editor = this.code;
    this.changeDebounceTimer?.cancel();
    this.changeDebounceTimer = cx.timer.after(120, cx => {
      this.changeDebounceTimer = null;
      if (serial !== this.openSerial || this.code !== editor) return;
      let value;
      try { value = editor.value(); } catch { return; }
      this.fileText = value;
      this.lineOffsets = buildLineOffsets(value);
      const wasDirty = this.dirty;
      const nextDirty = this.savedText !== null && value !== this.savedText;
      this.dirty = nextDirty;
      let notify = wasDirty !== nextDirty;
      if (this.pendingAction && !nextDirty) {
        this.pendingAction = null;
        notify = true;
      }
      if (notify) cx.notify();
    });
  }

  saveFile(cx, { force = false, after = null } = {}) {
    if (!this.code || !this.file || !this.fileAbsolute || this.saving) return;
    let currentText;
    try { currentText = this.code.value(); } catch { return; }
    if (!force && currentText === this.savedText) {
      this.dirty = false;
      this.saveError = null;
      this.saveConflict = false;
      if (after) this.runPendingAction(after, cx);
      else cx.notify();
      return;
    }
    const serial = this.openSerial;
    const context = this.context;
    const absolute = this.fileAbsolute;
    const on = this.blameOn;
    const expected = this.savedText;
    this.saving = true;
    this.saveError = null;
    this.saveConflict = false;
    this.saveNotice = null;
    this.saveNoticeTimer?.cancel();
    this.saveNoticeTimer = null;
    cx.notify();

    cx.spawn(async cx => {
      try {
        await saveTextFile({
          path: absolute,
          text: currentText,
          expected,
          on,
          force,
          readTextFile,
          writeTextFile,
          exec,
        });
        if (serial !== this.openSerial || !this.current(context)) return;
        this.saving = false;
        this.savedText = currentText;
        let latest = currentText;
        try { if (this.code) latest = this.code.value(); } catch { /* ignore */ }
        this.dirty = latest !== this.savedText;
        this.saveError = null;
        this.saveConflict = false;
        this.saveNotice = '已保存';
        this.saveNoticeTimer?.cancel();
        this.saveNoticeTimer = cx.timer.after(2200, cx => {
          if (serial === this.openSerial) {
            this.saveNotice = null;
            cx.notify();
          }
        });
        if (this.context) this.context.dirtyAt = Date.now() + 1;
        if (this.inGitRepo && this.blameTarget && !this.dirty) {
          if (this.lineOffsets.length <= MAX_FULL_BLAME_LINES && currentText.length <= MAX_FULL_BLAME_BYTES) {
            this.loadFullBlame(serial, context, this.blameTarget, on, cx, true);
          } else {
            this.loadSingleLineBlame(this.cursorLine, serial, context, cx);
          }
        }
        if (after && !this.dirty) {
          this.pendingAction = null;
          this.runPendingAction(after, cx);
          return;
        }
        cx.notify();
      } catch (err) {
        if (serial !== this.openSerial || !this.current(context)) return;
        this.saving = false;
        if (err?.code === 'CONFLICT') {
          this.saveConflict = true;
          this.saveError = err.message || '文件已被外部修改，请重新加载或选择强制覆盖';
        } else {
          this.saveConflict = false;
          this.saveError = String(err?.message ?? err);
        }
        cx.notify();
      }
    });
  }

  revertFile(cx) {
    if (!this.code || this.savedText === null || this.saving) return;
    this.code.set_value(this.savedText);
    this.fileText = this.savedText;
    this.lineOffsets = buildLineOffsets(this.savedText);
    this.dirty = false;
    this.saveError = null;
    this.saveConflict = false;
    this.pendingAction = null;
    this.code.focus();
    cx.notify();
  }

  reloadFromDisk(cx) {
    if (!this.file || this.saving) return;
    this.show(this.file, cx, { on: this.blameOn, line: this.cursorLine, column: 1, focus: true });
    cx.notify();
  }

  requestAction(action, cx) {
    if (!this.dirty) {
      this.runPendingAction(action, cx);
      return;
    }
    this.pendingAction = action;
    cx.notify();
  }

  runPendingAction(action, cx) {
    if (!action) return;
    this.pendingAction = null;
    if (action.type === 'back') {
      setShared('code-search.files-context', null);
      this.show(null);
      cx.notify();
    } else if (action.type === 'blame') {
      this.toggleBlameMode(cx);
    } else if (action.type === 'open') {
      const req = action.request;
      // Now that dirty is cleared, sync upstream context before opening the new target.
      super.refresh(cx);
      if (req.kind === 'dir') this.show(null);
      else this.show(req.path, cx, req);
      cx.notify();
    }
  }

  editBanner(t, p) {
    if (this.saveConflict) {
      return h_flex().id('files-conflict-banner').h(36).flex_none().px(12).gap(8).items_center()
        .bg(alpha(p.amberFill, p.dark ? '24' : '16')).border_b(1).border_color(alpha(p.amberFill, '66')).text_size(11)
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(p.amber)
          .child(this.saveError || '文件已被外部修改，是否重新加载或强制覆盖？'))
        .child(div().id('files-conflict-reload').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(t.raised).border_1().border_color(t.border).text_color(t.foreground).cursor_pointer()
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.reloadFromDisk(cx)).child('重新加载'))
        .child(div().id('files-conflict-force').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(alpha(p.redFill, p.dark ? '34' : '20')).border_1().border_color(alpha(p.redFill, '88'))
          .text_color(p.red).font_semibold().cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.saveFile(cx, { force: true, after: this.pendingAction })).child('强制覆盖'))
        .child(div().id('files-conflict-dismiss').px(6).h(22).flex_none().flex().items_center().rounded(5)
          .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.saveConflict = false; this.saveError = null; cx.notify(); }).child('✕'));
    }
    if (this.saveError) {
      return h_flex().id('files-save-error').h(36).flex_none().px(12).gap(8).items_center()
        .bg(alpha(p.redFill, p.dark ? '22' : '14')).border_b(1).border_color(alpha(p.redFill, '66')).text_size(11)
        .child(div().flex_1().min_w(0).truncate().text_color(p.red).child(this.saveError))
        .child(div().id('files-save-retry').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(t.raised).border_1().border_color(t.border).text_color(t.foreground).cursor_pointer()
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.saveFile(cx, { after: this.pendingAction })).child('重试'))
        .child(div().id('files-save-dismiss').px(6).h(22).flex_none().flex().items_center().rounded(5)
          .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.saveError = null; cx.notify(); }).child('✕'));
    }
    if (this.pendingAction) {
      const action = this.pendingAction;
      return h_flex().id('files-unsaved-banner').h(36).flex_none().px(12).gap(8).items_center()
        .bg(alpha(p.amberFill, p.dark ? '24' : '16')).border_b(1).border_color(alpha(p.amberFill, '66')).text_size(11)
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(p.amber)
          .child('当前文件有未保存修改'))
        .child(div().id('files-pending-save').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(alpha(p.blueFill, p.dark ? '34' : '20')).border_1().border_color(alpha(p.blueFill, '88'))
          .text_color(p.blue).font_semibold().cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.saveFile(cx, { after: action })).child('保存并继续'))
        .child(div().id('files-pending-discard').px(8).h(22).flex_none().flex().items_center().rounded(5)
          .bg(t.raised).border_1().border_color(t.border).text_color(p.red).cursor_pointer()
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => {
            if (action.type === 'blame') this.revertFile(cx);
            this.dirty = false;
            this.runPendingAction(action, cx);
          }).child('放弃修改'))
        .child(div().id('files-pending-cancel').px(6).h(22).flex_none().flex().items_center().rounded(5)
          .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.pendingAction = null; cx.notify(); }).child('取消'));
    }
    return null;
  }

  render(cx) {
    if (checking()) return div().child('Files · Search, Edit & Blame integration');

    // Let upstream run context-switch detection & folder polling FIRST so
    // `this.context` reflects any updated `code-search.files-context` before
    // consuming `code-search.open-file` (otherwise `refresh()` wipes `this.file`).
    const prevSerial = this.openSerial ?? 0;
    const savedCode = this.file ? this.code : null;
    if (savedCode) this.code = null;
    const upstreamView = super.render(cx);
    if (savedCode) {
      if ((this.openSerial ?? 0) === prevSerial && this.file && !this.code) {
        this.code = savedCode;
      } else {
        try { savedCode.release(); } catch { /* ignore */ }
      }
    }

    const request = shared('code-search.open-file');
    if (request && request.id !== this.lastRequest && spaces().some(s => s.active && s.id === request.space)) {
      this.lastRequest = request.id;
      // Run outside render: EditorState allocation/focus requires a live callback.
      cx.spawn(async cx => {
        if (shared('code-search.open-file')?.id !== request.id) return;
        setShared('code-search.open-file', null);
        const sameFile = request.kind !== 'dir'
          && this.file && this.code
          && (request.path === this.file || request.path === this.fileAbsolute)
          && (request.on ?? null) === (this.blameOn ?? null);
        if (sameFile) {
          if (request.line != null && Number(request.line) >= 1) {
            const text = this.fileText ?? '';
            this.cursorLine = Math.max(1, Math.min(this.lineOffsets.length, Number(request.line)));
            this.code.set_selected_range(matchRange(text, Number(request.line), Number(request.column) || 1));
          }
          if (request.blame && !this.blameMode) this.requestAction({ type: 'blame' }, cx);
          else if (request.focus !== false && !this.blameMode) this.code.focus();
          cx.notify();
          return;
        }
        this.requestAction({ type: 'open', request }, cx);
      });
    }

    if (!this.file) return upstreamView;

    const t = theme();
    const p = palette(t);
    const cfg = settings();
    const font = cfg.font_family ?? 'JetBrains Mono';
    const fontSize = Math.min(14, Math.max(11, Number(cfg.font_size) || 12));
    const rowH = Math.ceil(fontSize * 1.75);
    const charW = fontSize * 0.64;
    const banner = this.editBanner(t, p);
    const bannerH = banner ? 36 : 0;
    const bar = this.commitBar(t, p);
    const barH = bar ? 34 : 0;
    const bodyH = Math.max(120, (this.height ?? 720) - 42 - bannerH - barH);
    const blameColW = Math.min(240, Math.max(180, Math.round((this.width ?? 760) * 0.30)));
    const gutterW = Math.ceil(this.blameRows.gutterChars * charW) + 14;
    const blameContentW = Math.max((this.width ?? 760) - 2, blameColW + gutterW + Math.ceil(this.blameRows.longest * charW) + 32);
    const showBlameBtn = Boolean(this.code && (this.inGitRepo || this.blameData || this.gitCommit?.committed || this.blameLoading));

    const parts = this.file.split('/');
    const fileName = parts.pop() ?? this.file;
    const fileDir = parts.join('/');

    return v_flex().id('files').size_full().min_h(0).rounded(10).overflow_hidden()
      .bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .on_key_down((event, cx) => {
        const chord = event.keystroke ?? event.key;
        if ((chord === 'cmd-s' || chord === 'ctrl-s') && this.file && !this.blameMode) {
          cx.stop_propagation();
          this.saveFile(cx);
        }
      })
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
      .child(h_flex().h(42).flex_none().px(12).gap(8).items_center().bg(t.surface).border_b(1).border_color(t.border)
        .child(div().id('files-back').w(22).h(24).flex().items_center().justify_center().rounded(5)
          .cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.requestAction({ type: 'back' }, cx)).child('←'))
        .child(div().font_semibold().flex_none().child('Files'))
        .child(h_flex().flex_1().min_w(0).justify_end().gap(4).items_center()
          .when(Boolean(fileDir), el => el.child(div().truncate().text_size(11).text_color(t.muted).child(`${fileDir}/`)))
          .child(div().flex_none().font_semibold().text_size(12).text_color(t.foreground).child(fileName))
          .when(this.dirty, el => el.child(div().flex_none().text_size(10).text_color(p.amber)
            .tooltip('有未保存修改（⌘S 保存）').child('●')))
          .when(Boolean(this.saveNotice && !this.dirty && !this.saving), el => el.child(div().flex_none()
            .px(6).py(1).rounded(4).bg(alpha(p.greenFill, p.dark ? '26' : '18'))
            .border_1().border_color(alpha(p.greenFill, '66'))
            .text_size(10).font_semibold().text_color(p.green).child(this.saveNotice))))
        .when(this.dirty || this.saving, el => el
          .child(div().id('files-save').px(8).h(24).flex_none().flex().items_center().rounded(6)
            .border_1().border_color(alpha(p.blueFill, '88'))
            .bg(alpha(p.blueFill, p.dark ? '30' : '1e'))
            .text_color(p.blue).font_semibold().text_size(11)
            .when(!this.saving, b => b.cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => this.saveFile(cx)))
            .tooltip('保存修改 (⌘S / Ctrl+S)')
            .child(this.saving ? '保存中…' : '保存'))
          .when(!this.saving, e => e.child(div().id('files-revert').px(7).h(24).flex_none().flex().items_center().rounded(6)
            .border_1().border_color(t.border).bg(t.raised).text_color(t.muted).text_size(11)
            .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
            .tooltip('放弃未保存修改并恢复到上次保存内容')
            .on_click((_e, cx) => this.revertFile(cx))
            .child('还原'))))
        .when(showBlameBtn, el => el.child(div().id('files-toggle-blame').px(8).h(24).flex_none().flex().items_center().rounded(6)
          .border_1().border_color(this.blameMode ? alpha(p.blueFill, '99') : t.border)
          .bg(this.blameMode ? alpha(p.blueFill, p.dark ? '30' : '1e') : t.raised)
          .text_color(this.blameMode ? p.blue : t.foreground)
          .font_semibold().text_size(11).cursor_pointer().hover(s => s.bg(t.hover))
          .tooltip(this.blameMode ? '切回代码编辑器视图（支持编辑与语法高亮）' : '切换整页逐行 Git Blame 视图')
          .on_click((_e, cx) => this.blameMode ? this.toggleBlameMode(cx) : this.requestAction({ type: 'blame' }, cx))
          .child(this.blameMode ? '✓ Blame' : 'Blame'))))
      .when(Boolean(banner), el => el.child(banner))
      .when(!this.blameMode, el => el.child(this.code
        ? Editor.new(this.code).font_family(font).text_size(fontSize).flex_1().min_h(0)
        : div().flex_1().p(12).text_color(t.muted).child(this.fileError || 'Loading file…')))
      .when(this.blameMode, el => el.child(div().id('files-blame-view').relative().w_full().h(bodyH).flex_none()
        .overflow_hidden().font_family(font).text_size(fontSize).track_focus(this.blameHandle)
        .on_key_down((event, cx) => {
          const chord = event.keystroke ?? event.key;
          if (chord === 'down') { this.stepBlameLine(1, cx); cx.stop_propagation(); }
          else if (chord === 'up') { this.stepBlameLine(-1, cx); cx.stop_propagation(); }
          else if (chord === 'escape') { this.toggleBlameMode(cx); cx.stop_propagation(); }
        })
        .when(this.blameLoading && !this.blameRows.rows.length, e => e.child(v_flex().size_full().items_center().justify_center()
          .child(div().text_size(13).text_color(t.muted).child('正在加载逐行 Git Blame…'))))
        .when(!this.blameLoading && !this.blameRows.rows.length, e => e.child(v_flex().size_full().items_center().justify_center().px(20).gap(6)
          .child(div().text_size(13).text_color(t.muted).child(this.blameError || '暂无逐行 Blame 数据'))))
        .when(this.blameRows.rows.length > 0, e => e
          .child(div().id('files-blame-x').w_full().h(bodyH).overflow_x_scrollbar()
            .child(div().w_full().min_w(blameContentW).h(bodyH)
              .child(v_virtual_list('files-blame-rows', this.blameRows.rows.length, rowH,
                i => `${this.blameRevision}:${i}`,
                range => this.blameRows.rows.slice(range.start, range.end)
                  .map(row => this.blameRow(row, t, p, fontSize, gutterW, blameColW, rowH)))
                .track_scroll(this.blameScroll).w_full().h(bodyH)
                .on_item_click((key, cx) => {
                  const [rev, idx] = key.split(':').map(Number);
                  if (rev !== this.blameRevision) return;
                  const row = this.blameRows.rows[idx];
                  if (!row) return;
                  this.cursorLine = row.line;
                  this.onCursorLineChanged(cx);
                  cx.notify();
                }))))
          .child(Scrollbar.vertical('files-blame-rows').viewport_from_layout().absolute().inset_0()))))
      .when(Boolean(bar), el => el.child(bar));
  }
}
