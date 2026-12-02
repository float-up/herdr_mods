// The installer clones the installed Files mod into upstream.js. Keep its tree,
// watches, Git decorations and navigation; add bounded file-open requests,
// real-time per-line Git Blame, toggleable full-file Blame view, and clickable
// GitLab MR / GitHub PR links.
import Files from './upstream.js';
import { Editor, EditorState, v_flex, h_flex, v_virtual_list, Scrollbar, VirtualListScrollHandle } from 'gpui-base';
import { appHome, layout, run, shared, setShared, spaces, readTextFile, exec, theme, settings, checking } from 'herdr';
import { div, svg } from 'gpui-kit';
import { matchRange } from './selection.js';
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
  const purple = (dark ? t.ansi13 : null) ?? t.ansi5;
  const cyan = (dark ? t.ansi14 : null) ?? t.ansi6;
  return {
    dark,
    blue,
    green,
    amber,
    purple,
    cyan,
    blueFill: t.ansi4,
    greenFill: t.ansi2,
    amberFill: t.ansi3 ?? t.blocked,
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
    this.fileText = null;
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
    if (!path || !request?.blame) this.restorePanelAfterBlame();
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    this.fileText = null;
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
    this.blameTarget = target;
    this.blameOn = on;

    cx.spawn(async cx => {
      try {
        const text = await readTextFile(absolute, { on });
        if (serial !== this.openSerial || !this.current(context)) return;
        if (text === null) throw new Error('文件已不存在');
        if (text.includes('\0')) throw new Error('二进制文件不支持预览');
        this.fileText = text;
        this.lineOffsets = buildLineOffsets(text);
        this.cursorLine = Math.max(1, Math.min(this.lineOffsets.length, this.cursorLine));
        const t = theme(), ext = path.split('.').pop();
        const lang = { ts: 'js', tsx: 'js', jsx: 'js', h: 'cpp', cc: 'cpp', cxx: 'cpp' };
        this.code = EditorState.new({ language: lang[ext] ?? ext, readonly: true,
          value: text, font_family: settings().font_family,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4,
            type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
        if (request) {
          if (request.line != null && Number(request.line) >= 1) {
            this.code.set_selected_range(matchRange(text, Number(request.line), Number(request.column) || 1));
          } else {
            this.code.set_selected_range({ start: 0, end: 0 });
          }
          if (request.focus !== false) this.code.focus();
        }
        if (target) {
          if (this.lineOffsets.length <= MAX_FULL_BLAME_LINES && text.length <= MAX_FULL_BLAME_BYTES) {
            this.loadFullBlame(serial, context, target, on, cx);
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
    let range;
    try { range = this.code.selected_range(); } catch { return; }
    const line = offsetToLine(this.lineOffsets, range?.start ?? 0);
    if (line === this.cursorLine) return;
    this.cursorLine = line;
    this.onCursorLineChanged(cx);
    cx.notify();
  }

  onCursorLineChanged(cx) {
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
        .child(div().text_color(t.muted).child(info.fromLine ? '本地未提交修改' : '未提交到 Git'));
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

  render(cx) {
    if (checking()) return div().child('Files · Search & Blame integration');

    // Let upstream run context-switch detection & folder polling FIRST so
    // `this.context` reflects any updated `code-search.files-context` before
    // consuming `code-search.open-file` (otherwise `refresh()` wipes `this.file`).
    const savedCode = this.file ? this.code : null;
    if (savedCode) this.code = null;
    const upstreamView = super.render(cx);
    if (savedCode && this.file && !this.code) this.code = savedCode;

    const request = shared('code-search.open-file');
    if (request && request.id !== this.lastRequest && spaces().some(s => s.active && s.id === request.space)) {
      this.lastRequest = request.id;
      // Run outside render: EditorState allocation/focus requires a live callback.
      cx.spawn(async cx => {
        if (shared('code-search.open-file')?.id !== request.id) return;
        setShared('code-search.open-file', null);
        if (request.kind === 'dir') {
          this.show(null);
        } else {
          this.show(request.path, cx, request);
        }
        cx.notify();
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
    const bar = this.commitBar(t, p);
    const barH = bar ? 34 : 0;
    const bodyH = Math.max(120, (this.height ?? 720) - 42 - barH);
    const blameColW = Math.min(240, Math.max(180, Math.round((this.width ?? 760) * 0.30)));
    const gutterW = Math.ceil(this.blameRows.gutterChars * charW) + 14;
    const blameContentW = Math.max((this.width ?? 760) - 2, blameColW + gutterW + Math.ceil(this.blameRows.longest * charW) + 32);
    const showBlameBtn = Boolean(this.code && (this.inGitRepo || this.blameData || this.gitCommit?.committed || this.blameLoading));

    const parts = this.file.split('/');
    const fileName = parts.pop() ?? this.file;
    const fileDir = parts.join('/');

    return v_flex().id('files').size_full().min_h(0).rounded(10).overflow_hidden()
      .bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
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
          .on_click((_e, cx) => { setShared('code-search.files-context', null); this.show(null); cx.notify(); }).child('←'))
        .child(div().font_semibold().flex_none().child('Files'))
        .child(h_flex().flex_1().min_w(0).justify_end().gap(3).items_center()
          .when(Boolean(fileDir), el => el.child(div().truncate().text_size(11).text_color(t.muted).child(`${fileDir}/`)))
          .child(div().flex_none().font_semibold().text_size(12).text_color(t.foreground).child(fileName)))
        .when(showBlameBtn, el => el.child(div().id('files-toggle-blame').px(8).h(24).flex_none().flex().items_center().rounded(6)
          .border_1().border_color(this.blameMode ? alpha(p.blueFill, '99') : t.border)
          .bg(this.blameMode ? alpha(p.blueFill, p.dark ? '30' : '1e') : t.raised)
          .text_color(this.blameMode ? p.blue : t.foreground)
          .font_semibold().text_size(11).cursor_pointer().hover(s => s.bg(t.hover))
          .tooltip(this.blameMode ? '切回代码编辑器视图（支持语法高亮与复制）' : '切换整页逐行 Git Blame 视图')
          .on_click((_e, cx) => this.toggleBlameMode(cx))
          .child(this.blameMode ? '✓ Blame' : 'Blame'))))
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
