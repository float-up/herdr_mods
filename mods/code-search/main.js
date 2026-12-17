import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, v_virtual_list, Scrollbar, VirtualListScrollHandle } from "gpui-base";
import { exec, appHome, readTextFile, spaces, panes, focused, keys, theme, settings, checking, closeOverlay, run, nextCommand, props as modProps, shared, setShared, layout } from "herdr";
import { filters, token, location, label, groupResults, literalParts } from "./model.js";
import { sessionHistory, HISTORY_CONTEXT, HISTORY_KEYS } from './history.js';

import { SEARCH_DEBOUNCE_MS, WORKER_TIMEOUT_MS, workerArgs, rpcArgs, parseRpc, launchSearch, pollSearch, cancelSearch } from './task.js';
import { openInEditor, EDITOR_ROOTS_KEY } from './editor-router.js';

const SEARCH_KEY_CONTEXT = 'CodeSearch || (CodeSearch > Input) || (CodeSearch > SearchKeywordHistory > Input)';
const SEARCH_FLAG_SHORTCUTS = [
  ['cmd-alt-c', 'toggle-case'],
  ['cmd-alt-w', 'toggle-word'],
];
let searchBoundKeysSig = null;
const scriptCache = new Map();

function ensureSearchKeysBound(cx, bindings) {
  let sig = 'default';
  try {
    if (typeof keys === 'function') {
      const list = keys();
      sig = Array.isArray(list)
        ? list.map(k => `${k.section}|${k.keys}|${k.action}`).join('\n')
        : 'default';
    }
  } catch { /* test sandbox without keys() */ }
  if (searchBoundKeysSig === sig) return;
  cx.bind_keys(bindings);
  searchBoundKeysSig = sig;
}

export default class CodeSearch extends View {
  init(props, cx) {
    props = modProps() ?? props ?? {};
    this.props = props;
    this.target = props.target ?? location(spaces(), panes(), focused(), shared(EDITOR_ROOTS_KEY));
    this.rows = [];
    this.collapsed = new Set();
    this.grouped = groupResults([]);
    this.filtersOpen = false;
    this.selected = -1;
    this.revision = 0;
    this.message = "输入关键字搜索当前目录；结果只在本次窗口中保留";
    this.flags = { case: false, word: false, regex: false, hidden: false, ignored: false };
    this.handle = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.query = InputState.new({ value: props.query ?? "", placeholder: this.fileMode ? "输入文件名、路径或缩写，例如 src config" : "搜索代码（Enter 立即搜索）" });
    if (!this.fileMode) {
      this.history = sessionHistory('global');
      ensureSearchKeysBound(cx, [
        ...HISTORY_KEYS.map(([keystroke, command]) => ({
          keystroke, action: `search-history.${command}`, context: HISTORY_CONTEXT,
        })),
        ...[['alt-up', 'previous-result'], ['alt-down', 'next-result']].map(([keystroke, command]) => ({
          keystroke, action: `search-history.${command}`, context: HISTORY_CONTEXT,
        })),
        ...SEARCH_FLAG_SHORTCUTS.map(([keystroke, command]) => ({
          keystroke, action: `code-search.${command}`, context: SEARCH_KEY_CONTEXT,
        })),
      ]);
      this.query.on('change', () => this.history.edit(this.query.value()));
      this.root = InputState.new({ value: this.target.root, placeholder: "搜索目录（远端绝对路径）" });
      this.include = InputState.new({ placeholder: "包含文件，例如 *.{cc,h}; src/**" });
      this.exclude = InputState.new({ placeholder: "排除文件，例如 build/**; vendor/**" });
    } else {
      this.root = null;
      this.include = null;
      this.exclude = null;
    }
    const inputs = this.fileMode ? [this.query] : [this.query, this.root, this.include, this.exclude];
    for (const input of inputs) {
      input.on("change", (_e, cx) => this.schedule(cx));
      input.on("submit", (_e, cx) => {
        if (input === this.query && this.selected >= 0 && this.rows[this.selected]) this.openFile(this.selected, cx);
        else this.schedule(cx, 0);
      });
    }
    this.focusTimer = null;
    this.closed = false;
    if (checking()) return;
    const folder = this.fileMode ? 'file-search' : 'code-search';
    const cacheKey = `${appHome()}/mods/${folder}`;
    const cached = scriptCache.get(cacheKey);
    if (cached) {
      this.worker = cached.worker;
      this.rpc = cached.rpc;
      this.ready = true;
      if (this.query.value().trim()) this.schedule(cx);
    } else {
      cx.spawn(async cx => {
        try {
          const [worker, rpc] = await Promise.all([
            readTextFile(`${cacheKey}/worker.py`),
            readTextFile(`${cacheKey}/rpc.py`),
          ]);
          if (this.closed) return;
          if (!worker || !rpc) throw new Error("搜索模块文件不完整，请重新安装");
          scriptCache.set(cacheKey, { worker, rpc });
          this.worker = worker;
          this.rpc = rpc;
          this.ready = true;
          if (this.query.value().trim()) this.schedule(cx);
        } catch (error) {
          if (this.closed) return;
          this.message = String(error);
          cx.notify();
        }
      });
    }
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") this.query?.focus();
      }
    });
    this.query.focus();
    this.focusTimer = cx.timer.after(100, () => {
      this.focusTimer = null;
      this.query?.focus();
    });
  }

  rootPath() {
    return (this.root ? this.root.value() : (this.target?.root ?? '')).trim();
  }

  async call(job, command) {
    const result = await exec("python3", ["-S", ...rpcArgs(this.rpc, job.id, command)], { on: job.on, timeout: 3500 });
    return parseRpc(result);
  }

  stop(cx) {
    this.revision++;
    this.timer?.cancel();
    const job = this.job;
    this.job = null;
    this.busy = false;
    if (job) cx.spawn(async cx => {
      await cancelSearch(job, { call: (job, command) => this.call(job, command), sleep: ms => cx.sleep(ms) });
    });
  }

  schedule(cx, delay = SEARCH_DEBOUNCE_MS) {
    this.stop(cx);
    const revision = this.revision;
    this.rows = []; this.selected = -1;
    this.collapsed.clear(); this.grouped = groupResults([]);
    const hasQuery = Boolean(this.query.value().trim());
    this.message = hasQuery ? "等待搜索（Enter 立即开始）…" : "输入关键字搜索当前目录";
    if (!hasQuery) { cx.notify(); return; }
    this.timer = cx.timer.after(delay, cx => {
      if (revision === this.revision) this.search(cx, revision);
    });
    cx.notify();
  }

  search(cx, revision) {
    if (!this.ready || !this.query.value().trim()) return;
    const root = this.rootPath();
    if (!root.startsWith("/")) { this.message = "请输入目标机器上的绝对目录路径"; cx.notify(); return; }
    const job = { id: token(), on: this.target.on, revision, root, started: Date.now() };
    const options = { ...this.flags, root, query: this.query.value(), mode: this.fileMode ? 'files' : 'content',
      include: filters(this.include ? this.include.value() : ''), exclude: filters(this.exclude ? this.exclude.value() : '') };
    this.resultQuery = options.query; this.resultFlags = { ...this.flags };
    this.history?.remember(options.query);
    this.job = job; this.resultRoot = root; this.busy = true; this.message = "正在搜索…";
    // Keep the long-lived exec separate: the app transport buffers its stdout.
    // This process writes no search output; short RPCs fetch bounded batches.
    cx.spawn(async cx => {
      await launchSearch(job, () => exec("python3", workerArgs(this.worker, job.id, options),
        { on: job.on, timeout: WORKER_TIMEOUT_MS }));
    });
    cx.spawn(async cx => {
      try {
        while (this.job === job) {
          const batch = await pollSearch(job, {
            current: () => this.job === job, sleep: ms => cx.sleep(ms), call: (job, command) => this.call(job, command),
          });
          if (!batch) return;
          if (batch.pending) continue;
          const count = this.rows.length;
          if (this.fileMode) this.acceptFiles(batch);
          else {
            this.rows.push(...batch.rows);
            if (batch.rows.length) this.regroup();
            this.message = batch.done ? label(batch) : `${this.rows.length} 个匹配行 · 正在搜索…`;
          }
          if (batch.done) { this.busy = false; this.job = null; }
          if (this.fileMode || batch.done || count !== this.rows.length) cx.notify();
        }
      } catch (error) {
        if (this.job === job) {
          this.stop(cx);
          this.message = String(error);
          cx.notify();
        }
      }
    });
    cx.notify();
  }

  regroup() {
    this.grouped = groupResults(this.rows, this.collapsed);
  }

  select(index, cx) {
    if (!this.rows[index]) return;
    this.selected = index;
    if (this.collapsed.delete(this.rows[index].path)) this.regroup();
    const rowToItem = this.grouped?.rowToItem;
    const itemIdx = rowToItem && index < rowToItem.length
      ? rowToItem[index]
      : this.grouped.items.findIndex(item => item.index === index);
    if (itemIdx >= 0) this.scroll.scroll_to_item(itemIdx);
    cx.notify();
  }

  openFile(index, cx) {
    if (this.opened) return;
    const row = this.rows[index];
    if (!row || !this.target.space) return;
    this.opened = true;
    // Freeze origin: a later focus change must not reinterpret a remote path.
    const baseRoot = this.resultRoot === '/' ? '' : this.resultRoot.replace(/\/+$/, '');
    const relPath = row.path.replace(/^\.\//, '').replace(/^\/+/, '');
    const opened = openInEditor({
      id: token(),
      action: 'open',
      kind: 'file',
      space: this.target.space,
      tab: this.target.tab,
      pane: this.target.pane,
      on: this.target.on,
      cwd: this.resultRoot === '/' ? '/' : baseRoot,
      path: `${baseRoot}/${relPath}`,
      line: row.line,
      column: row.column,
      focus: true,
      ...(this.fileMode ? {
        recentFile: {
          on: this.target.on ?? null,
          space: this.target.space,
          root: this.resultRoot,
          path: relPath,
        },
      } : {}),
    }, { spaces, panes, focused, run, setShared });
    if (!opened.ok) {
      this.opened = false;
      this.message = '无法定位来源工作区以打开文件';
      cx.notify();
      return;
    }
    if (this.props.overlay) closeOverlay(this.props.overlay);
  }

  async close(cx) {
    this.closed = true;
    this.history?.remember(this.query?.value?.() ?? '');
    this.focusTimer?.cancel();
    this.focusTimer = null;
    this.timer?.cancel();
    this.timer = null;
    const job = this.job; this.job = null;
    for (const input of [this.query, this.root, this.include, this.exclude]) input?.release?.();
    this.query = null; this.root = null; this.include = null; this.exclude = null;
    this.scroll?.release?.();
    this.scroll = null;
    this.handle?.release?.();
    this.handle = null;
    this.rows = [];
    this.grouped = groupResults([]);
    this.collapsed?.clear?.();
    if (job && this.rpc) {
      await cancelSearch(job, {
        call: (job, command) => this.call(job, command),
        sleep: cx?.sleep ? ms => cx.sleep(ms) : null, attempts: 3, delay: 60,
      });
    }
  }

  button(id, text, active, fn, tip = '', t = theme()) {
    return div().id(id).px(10).h(28).flex_none().flex().items_center().rounded(5)
      .bg(active ? t.selected : t.surface).text_color(active ? t.accent : t.muted)
      .cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => fn(cx))
      .when(Boolean(tip), el => el.tooltip(tip))
      .child(text);
  }

  toggleFlag(key, cx) {
    if (!this.flags || !(key in this.flags)) return;
    this.flags[key] = !this.flags[key];
    this.schedule(cx);
    cx?.stop_propagation?.();
  }

  field(input, strong = false, t = theme()) {
    return h_flex().h(strong ? 40 : 32).min_w(0).w_full().px(12).gap(10).items_center().rounded(7).border_1()
      .border_color(strong ? t.accent : t.border).bg(t.background)
      .when(input === this.query && Boolean(this.history), el => el
        .key_context('SearchKeywordHistory').tooltip('↑ ↓ 搜索历史 · Alt+↑/↓ 选择结果')
        .on_action('search-history.previous', (_ev, cx) => this.recallHistory(-1, cx))
        .on_action('search-history.next', (_ev, cx) => this.recallHistory(1, cx))
        .on_action('search-history.previous-result', (_ev, cx) => this.selectResult(-1, cx))
        .on_action('search-history.next-result', (_ev, cx) => this.selectResult(1, cx)))
      .when(strong, el => el.child(svg('mods/workspace-chrome/search.svg').size(16).text_color(t.accent)))
      .child(Input.new(input).flex_1().h_full().text_size(strong ? 14 : 12).text_color(t.foreground));
  }

  recallHistory(direction, cx) {
    const value = this.query.value(), next = this.history.step(value, direction);
    if (next !== value) {
      this.query.set_value(next);
      this.query.set_selected_range({ start: next.length, end: next.length });
      this.schedule(cx);
    }
    cx.stop_propagation();
  }

  selectResult(direction, cx) {
    this.select(Math.max(0, Math.min(this.rows.length - 1, this.selected + direction)), cx);
    cx.stop_propagation();
  }

  resultRow(item, t, font) {
    if (item.kind === 'file') {
      let name = item.name, dir = item.dir, ext = item.ext;
      if (name === undefined) {
        const cleanPath = item.path.startsWith('./') ? item.path.slice(2) : item.path;
        const slash = cleanPath.lastIndexOf('/');
        name = slash >= 0 ? cleanPath.slice(slash + 1) : cleanPath;
        dir = slash >= 0 ? cleanPath.slice(0, slash) : '';
        const dot = name.lastIndexOf('.');
        ext = (dot >= 0 ? name.slice(dot + 1) : name).toUpperCase().slice(0, 3);
      }
      return h_flex().w_full().h(38).px(14).gap(10).items_center().bg(t.raised)
        .border_t(1).border_b(1).border_color(t.border).cursor_pointer()
        .child(div().w(10).text_color(t.dim).child(this.collapsed.has(item.path) ? '▸' : '▾'))
        .child(div().w(30).text_size(10).font_semibold().text_color(t.accent).child(ext.length <= 3 ? ext : 'FILE'))
        .child(div().font_semibold().text_size(13).flex_none().child(name))
        .child(div().min_w(0).flex_1().truncate().text_size(11).text_color(t.dim).child(dir))
        .child(div().rounded(8).px(7).py(2).bg(t.surface).text_color(t.muted).text_size(10).child(String(item.count)));
    }
    const row = this.rows[item.index], active = this.selected === item.index;
    const partsKey = `${this.resultQuery ?? ''}\0${this.resultFlags?.case ? 1 : 0}${this.resultFlags?.regex ? 1 : 0}`;
    let parts = row._partsKey === partsKey ? row._parts : null;
    if (!parts) {
      parts = literalParts(row.text, this.resultQuery, this.resultFlags?.case, this.resultFlags?.regex);
      row._partsKey = partsKey;
      row._parts = parts;
    }
    return h_flex().w_full().h(28).px(14).gap(12).items_center().cursor_pointer()
      .bg(active ? t.selected : t.background).hover(s => s.bg(t.hover))
      .child(div().w(48).flex_none().text_right().font_family(font).text_size(11).text_color(active ? t.accent : t.dim).child(String(row.line)))
      .child(div().w(1).h(14).flex_none().bg(t.border))
      .child(h_flex().flex_1().min_w(0).overflow_hidden().font_family(font).text_size(12)
        .children(parts.map(part => div().flex_none().when(part.hit, el => el.bg(t.selected).text_color(t.accent).font_semibold())
          .when(!part.hit, el => el.text_color(t.muted)).child(part.text))))
      .when(active, el => el.child(div().flex_none().text_color(t.accent).text_size(10).child('Enter ↗')));
  }

  render(cx) {
    const t = theme(), font = settings().font_family ?? 'JetBrains Mono';
    const { items, heights, files } = this.grouped;
    return v_flex().id('code-search').size_full().min_h(0).overflow_hidden().bg(t.background)
      .text_color(t.foreground).text_size(12).key_context('CodeSearch').track_focus(this.handle)
      .on_action('code-search.toggle-case', (_ev, cx) => this.toggleFlag('case', cx))
      .on_action('code-search.toggle-word', (_ev, cx) => this.toggleFlag('word', cx))
      .on_key_down((event, cx) => {
        if ((event.key === 'down' || event.key === 'up') && this.rows.length) {
          this.select(Math.max(0, Math.min(this.rows.length - 1, this.selected + (event.key === 'down' ? 1 : -1))), cx);
          cx.stop_propagation();
        } else if (event.key === 'enter' && this.selected >= 0) {
          this.openFile(this.selected, cx); cx.stop_propagation();
        }
      })
      .child(h_flex().h(44).flex_none().px(18).gap(10).items_center().bg(t.chrome).border_b(1).border_color(t.border)
        .child(svg('mods/workspace-chrome/search.svg').size(16).text_color(t.accent))
        .child(div().font_semibold().text_size(14).child('搜索代码'))
        .child(div().px(7).py(2).rounded(4).bg(t.selected).text_color(t.accent).text_size(10).child(this.target.on ? 'SSH' : 'LOCAL'))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).text_size(11).child(this.root.value()))
        .when(Boolean(this.props.overlay), el => el.child(this.button('search-close', 'Esc  关闭', false, () => closeOverlay(this.props.overlay), '', t))))
      .child(h_flex().h(62).flex_none().px(18).gap(8).items_center()
        .child(div().flex_1().min_w(0).child(this.field(this.query, true, t)))
        .children([
          ['case', 'Aa', '区分大小写 (⌥⌘C)'],
          ['word', '全词', '全词匹配 (⌥⌘W)'],
          ['regex', '.*', '正则表达式'],
        ].map(([key, text, tip]) =>
          this.button(`search-${key}`, text, this.flags[key], cx => this.toggleFlag(key, cx), tip, t)))
        .child(this.button('search-filters', this.filtersOpen ? '筛选 ▴' : '筛选 ▾', this.filtersOpen, cx => {
          this.filtersOpen = !this.filtersOpen; cx.notify();
        }, '', t))
        .child(this.button('search-run', this.busy ? '停止' : '搜索', true, cx => {
          if (this.busy) { this.stop(cx); this.message = `${this.rows.length} 个匹配行 · 已停止`; cx.notify(); }
          else this.schedule(cx, 0);
        }, '', t)))
      .when(this.filtersOpen, el => el.child(v_flex().h(94).flex_none().px(18).gap(6)
        .child(h_flex().h(32).gap(10).items_center().child(div().w(55).text_color(t.dim).child('搜索目录'))
          .child(div().flex_1().min_w(0).child(this.field(this.root, false, t))))
        .child(h_flex().h(32).gap(8).child(div().flex_1().min_w(0).child(this.field(this.include, false, t)))
          .child(div().flex_1().min_w(0).child(this.field(this.exclude, false, t))))
        .child(h_flex().h(24).gap(6).children([['hidden', '隐藏文件'], ['ignored', '忽略 .gitignore']].map(([key, text]) =>
          this.button(`search-${key}`, text, this.flags[key], cx => this.toggleFlag(key, cx), '', t))))))
      .child(h_flex().h(32).flex_none().px(18).gap(10).items_center().border_b(1).border_color(t.border)
        .child(div().text_color(t.accent).font_semibold().child(`${files} 个文件`))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).text_size(11).child(this.message))
        .child(this.button('search-fold', '折叠全部', false, cx => { this.collapsed = new Set(this.rows.map(r => r.path)); this.regroup(); cx.notify(); }, '', t))
        .child(this.button('search-expand', '展开全部', false, cx => { this.collapsed.clear(); this.regroup(); cx.notify(); }, '', t)))
      .child(div().relative().flex_1().min_h(0).w_full().overflow_hidden()
        .when(items.length > 0, el => el.child(v_virtual_list('search-results', items.length, heights,
          i => `${this.revision}:${i}`, range => items.slice(range.start, range.end).map(item => this.resultRow(item, t, font)))
          .track_scroll(this.scroll).size_full().on_item_click((key, cx) => {
            const [revision, index] = key.split(':').map(Number);
            if (revision !== this.revision) return;
            const item = items[index];
            if (item?.kind === 'file') {
              if (this.collapsed.has(item.path)) this.collapsed.delete(item.path); else this.collapsed.add(item.path);
              this.regroup(); cx.notify();
            } else if (item) this.openFile(item.index, cx);
          })).child(Scrollbar.vertical('search-results').viewport_from_layout().absolute().inset_0()))
        .when(items.length === 0, el => el.child(v_flex().size_full().items_center().justify_center().gap(12)
          .child(svg('mods/workspace-chrome/search.svg').size(30).text_color(t.dim))
          .child(div().text_size(15).text_color(t.muted).child(this.busy ? '正在搜索远端代码…' : this.query.value() ? '没有匹配结果' : '搜索整个工作目录'))
          .child(div().text_color(t.dim).child('按文件分组 · 点击匹配行，在 Files 中打开')))))
      .child(h_flex().h(34).flex_none().px(18).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
        .child(div().flex_1().child('搜索框 ↑ ↓ 历史  ·  Alt+↑ ↓ 选择结果  ·  ⌥⌘C 大小写  ·  ⌥⌘W 全词  ·  Enter 搜索 / 打开 Files'))
        .child(div().child('最多 2,000 行  /  2 MiB 文件')));
  }
}
