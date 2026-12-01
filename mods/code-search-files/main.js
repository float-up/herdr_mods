// The installer clones the installed Files mod into upstream.js. Keep its tree,
// watches, Git decorations and navigation; add a bounded file-open request.
import Files from './upstream.js';
import { EditorState } from 'gpui-base';
import { shared, setShared, spaces, readTextFile, theme, settings, checking } from 'herdr';
import { div } from 'gpui-kit';
import { matchRange } from './selection.js';

export default class SearchFiles extends Files {
  init(props, cx) {
    if (!checking()) super.init(props, cx);
  }
  show(path, cx, request = null) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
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
  }

  render(cx) {
    if (checking()) return div().child('Files · Search integration');
    const view = super.render(cx);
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
