// The installer clones the installed Files mod into upstream.js. Keep its tree,
// watches, Git decorations and navigation; add a bounded file-open request
// and lightweight last-commit info for the opened file.
import Files from './upstream.js';
import { EditorState, h_flex } from 'gpui-base';
import { shared, setShared, spaces, readTextFile, exec, theme, settings, checking } from 'herdr';
import { div } from 'gpui-kit';
import { matchRange } from './selection.js';
import { GIT_READ_FLAGS, splitFilePath, parseCommitInfo, formatCommitSummary } from './git-info.js';

export default class SearchFiles extends Files {
  init(props, cx) {
    if (!checking()) super.init(props, cx);
  }
  show(path, cx, request = null) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    this.gitCommit = null; this.gitCommitLoading = Boolean(path);
    const serial = this.openSerial = (this.openSerial ?? 0) + 1;
    if (!path || !cx) return;
    const context = this.context, on = request ? request.on : this.on;
    const absolute = path.startsWith('/') ? path : `${this.root}/${path}`;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(absolute, { on });
        if (serial !== this.openSerial || !this.current(context)) return;
        if (text === null) throw new Error('文件已不存在');
        if (text.includes('\0')) throw new Error('二进制文件不支持预览');
        const t = theme(), ext = path.split('.').pop();
        const lang = { ts: 'js', tsx: 'js', jsx: 'js', h: 'cpp', cc: 'cpp', cxx: 'cpp' };
        this.code = EditorState.new({ language: lang[ext] ?? ext, readonly: true,
          value: text, font_family: settings().font_family,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4,
            type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
        if (request) {
          this.code.set_selected_range(matchRange(text, request.line, request.column));
          this.code.focus();
        }
      } catch (error) {
        if (serial === this.openSerial) this.fileError = `无法预览（Files 上限 1 MiB）：${error}`;
      } finally { cx.notify(); }
    });
    const target = splitFilePath(absolute);
    if (target) {
      cx.spawn(async cx => {
        try {
          const result = await exec('git', [...GIT_READ_FLAGS, 'log', '-n', '1',
            '--format=%h%x1f%an%x1f%ar%x1f%s', '--', target.name],
            { cwd: target.dir, on, timeout: 5000 });
          if (serial !== this.openSerial || !this.current(context)) return;
          this.gitCommit = result.code === 0 ? parseCommitInfo(result.stdout) : null;
        } catch {
          if (serial === this.openSerial) this.gitCommit = null;
        } finally {
          if (serial === this.openSerial) {
            this.gitCommitLoading = false;
            cx.notify();
          }
        }
      });
    } else {
      this.gitCommitLoading = false;
    }
  }

  commitBar(t) {
    const info = this.gitCommit;
    const font = settings().font_family ?? 'JetBrains Mono';
    const alpha = (hex, aa) => (typeof hex === 'string' && hex.length === 7 ? hex + aa : hex);
    const dark = typeof t.background === 'string' && t.background.length >= 7
      ? (parseInt(t.background.slice(1, 3), 16) * 299 + parseInt(t.background.slice(3, 5), 16) * 587 + parseInt(t.background.slice(5, 7), 16) * 114) / 1000 < 140
      : true;
    const blue = (dark ? t.ansi12 : null) ?? t.ansi4;
    const green = (dark ? t.ansi10 : null) ?? t.ansi2;
    if (this.gitCommitLoading && !info) {
      return h_flex().h(30).flex_none().px(12).gap(8).items_center().bg(t.surface)
        .border_t(1).border_color(t.border).text_size(11)
        .child(div().text_color(t.muted).child('Git 提交信息加载中…'));
    }
    if (!info) return null;
    if (!info.committed) {
      return h_flex().id('files-git-commit').h(30).flex_none().px(12).gap(8).items_center().bg(t.surface)
        .border_t(1).border_color(t.border).text_size(11).tooltip('尚未有 Git 提交记录')
        .child(div().px(6).py(1).rounded(4).border_1().border_color(alpha(t.ansi2, '66'))
          .bg(alpha(t.ansi2, dark ? '26' : '18')).text_color(green).font_semibold().text_size(10).child('NEW'))
        .child(div().text_color(t.muted).child('未提交到 Git'));
    }
    return h_flex().id('files-git-commit').h(30).flex_none().px(12).gap(8).items_center().bg(t.surface)
      .border_t(1).border_color(t.border).text_size(11).tooltip(formatCommitSummary(info))
      .child(div().flex_none().px(6).py(1).rounded(4).border_1().border_color(alpha(t.ansi4, '55'))
        .bg(alpha(t.ansi4, dark ? '24' : '16')).text_color(blue).font_family(font).font_semibold().text_size(10).child(info.hash))
      .when(Boolean(info.author), el => el.child(div().flex_none().font_semibold().text_color(t.foreground).child(info.author)))
      .when(Boolean(info.date), el => el.child(div().flex_none().text_color(t.muted).child(info.date)))
      .when(Boolean(info.subject), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(info.subject)));
  }

  render(cx) {
    if (checking()) return div().child('Files · Search integration');
    const view = super.render(cx);
    if (this.file) {
      const bar = this.commitBar(theme());
      if (bar) view.child(bar);
    }
    const request = shared('code-search.open-file');
    if (request && request.id !== this.lastRequest && spaces().some(s => s.active && s.id === request.space)) {
      this.lastRequest = request.id;
      // Run outside render: EditorState allocation/focus requires a live callback.
      cx.spawn(async cx => {
        if (shared('code-search.open-file')?.id !== request.id) return;
        setShared('code-search.open-file', null);
        this.show(request.path, cx, request);
        cx.notify();
      });
    }
    return view;
  }
}
