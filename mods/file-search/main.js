// The installer bundles the shared search base and worker into this mod.
import CodeSearch from './search-base.js';
import { div, svg } from 'gpui-kit';
import { v_flex, h_flex, v_virtual_list, Scrollbar } from 'gpui-base';
import { theme, settings, closeOverlay, shared } from 'herdr';

import { RECENT_FILES_KEY, recentFileRows } from './recent-files.js';

function enrichFileRow(row) {
  if (row._name !== undefined) return row;
  const clean = row.path.startsWith('./') ? row.path.slice(2) : row.path;
  const slash = clean.lastIndexOf('/');
  row._name = slash >= 0 ? clean.slice(slash + 1) : clean;
  row._dir = slash >= 0 ? clean.slice(0, slash) : '';
  return row;
}

export default class FileSearch extends CodeSearch {
  get fileMode() { return true; }

  init(props, cx) {
    super.init(props, cx);
    if (!this.query.value().trim()) this.showRecentFiles();
  }

  showRecentFiles() {
    this.resultRoot = this.rootPath();
    this.rows = recentFileRows(shared(RECENT_FILES_KEY), { ...this.target, root: this.resultRoot }).map(enrichFileRow);
    this.selected = this.rows.length ? 0 : -1;
    this.message = this.rows.length ? `最近打开 · ${this.rows.length} 个文件 · 最近使用优先` : '暂无最近打开的文件 · 输入文件名开始搜索';
    this.scroll.scroll_to_item(0);
  }

  schedule(cx, delay) {
    super.schedule(cx, delay);
    if (!this.query.value().trim()) { this.showRecentFiles(); cx.notify(); }
  }

  acceptFiles(batch) {
    const selected = this.rows[this.selected]?.path;
    this.rows = (batch.rows ?? []).map(enrichFileRow);
    this.selected = selected ? this.rows.findIndex(row => row.path === selected) : 0;
    if (this.rows.length && this.selected < 0) this.selected = 0;
    if (!this.rows.length) this.selected = -1;
    this.message = batch.error || `${batch.count} 个匹配文件 · 已扫描 ${batch.scanned} 个文件${batch.limited ? ' · 显示最佳 200 项' : ''}${batch.done ? ` · ${batch.elapsed}s` : ' · 扫描中…'}${batch.reason === 'timeout' ? ' · 扫描超时，结果可能不完整' : ''}`;
  }

  select(index, cx) {
    if (!this.rows[index]) return;
    this.selected = index;
    this.scroll.scroll_to_item(index);
    cx.notify();
  }

  render(cx) {
    const t = theme(), height = Math.max(100, (this.height ?? 650) - 164);
    // Capture this snapshot: a click queued before reranking still names its file.
    const rows = this.rows, revision = this.revision;
    return v_flex().id('file-search').size_full().min_h(0).overflow_hidden().bg(t.background)
      .text_color(t.foreground).text_size(12).track_focus(this.handle)
      .on_size_change((size, cx) => {
        const height = Math.round(size.height / (settings().zoom ?? 1));
        if (this.height !== height) { this.height = height; cx.notify(); }
      })
      .on_key_down((event, cx) => {
        if (event.key === 'down' || event.key === 'up') {
          this.select(Math.max(0, Math.min(this.rows.length - 1, this.selected + (event.key === 'down' ? 1 : -1))), cx);
          cx.stop_propagation();
        } else if (event.key === 'enter' && this.selected >= 0) {
          this.openFile(this.selected, cx);
          cx.stop_propagation();
        }
      })
      .child(h_flex().h(42).flex_none().px(18).gap(10).items_center().bg(t.chrome)
        .child(svg('mods/files/file.svg').size(16).text_color(t.accent))
        .child(div().text_size(14).font_semibold().child('快速打开文件'))
        .child(div().text_size(10).text_color(t.accent).child(this.target.on ? 'SSH' : 'LOCAL'))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(this.rootPath()))
        .child(this.button('file-close', 'Esc', false, () => closeOverlay(this.props.overlay), '', t)))
      .child(h_flex().h(56).flex_none().px(18).items_center().gap(8)
        .child(div().flex_1().min_w(0).child(this.field(this.query, true, t)))
        .when(this.busy, el => el.child(this.button('file-stop', '停止', false, cx => {
          this.stop(cx); this.message = `已停止 · 保留 ${this.rows.length} 个候选文件`; cx.notify();
        }, '', t))))
      .child(h_flex().h(32).flex_none().px(18).items_center().border_b(1).border_color(t.border)
        .child(div().truncate().text_color(t.dim).text_size(11).child(this.message)))
      .child(div().relative().h(height).w_full().flex_none().overflow_hidden()
        .when(rows.length > 0, el => el.child(v_virtual_list('file-results', rows.length, 40,
          i => rows[i].path, range => rows.slice(range.start, range.end).map((row, offset) => {
            if (row._name === undefined) enrichFileRow(row);
            const active = range.start + offset === this.selected;
            return h_flex().h(40).px(18).gap(12).items_center().cursor_pointer()
              .bg(active ? t.selected : t.background).hover(s => s.bg(t.hover))
              .child(svg('mods/files/file.svg').size(14).flex_none().text_color(active ? t.accent : t.dim))
              .child(div().max_w(460).truncate().font_semibold().text_size(13).child(row._name))
              .child(div().flex_1().min_w(0).truncate().text_color(t.dim).text_size(11).child(row._dir))
              .when(active, el => el.child(div().text_size(11).text_color(t.accent).child('Enter ↗')));
          })).w_full().h(height).track_scroll(this.scroll).on_item_click((path, cx) => {
            if (revision !== this.revision) return;
            const index = this.rows.findIndex(row => row.path === path);
            if (index >= 0) this.openFile(index, cx);
          })).child(Scrollbar.vertical('file-results').viewport_from_layout().absolute().inset_0()))
        .when(!rows.length, el => el.child(v_flex().size_full().items_center().justify_center().gap(10)
          .child(div().text_size(15).text_color(t.muted).child(this.busy ? '正在查找文件…' : this.query.value().trim() ? '没有匹配文件' : '输入文件名开始搜索'))
          .child(div().text_color(t.dim).child('试试文件名、路径片段或缩写，例如 appcfg / src config')))))
      .child(h_flex().h(34).flex_none().px(18).items_center().bg(t.chrome).text_size(11).text_color(t.dim)
        .child(div().flex_1().child('↑ ↓ 选择  ·  Enter 在 Files 打开  ·  空格分隔多个关键词'))
        .child(div().child('文件名优先 · 模糊匹配')));
  }
}
