import { matchRange } from '../../mods/code-search-files/selection.js';
import { el, button } from './virtual.js';

export class FilePanel {
  constructor({ rpc, notice }) {
    this.rpc = rpc; this.notice = notice; this.revision = 0; this.saved = ''; this.file = null;
    this.node = document.getElementById('files-panel');
    this.node.innerHTML = `<header class="feature-header"><strong>Files</strong><span class="file-machine"></span><button data-action="close" title="关闭 Files">×</button></header>
      <div class="file-tools"><button data-action="tree">目录</button><button data-action="save">保存</button><button data-action="reload">重新加载</button><button data-action="find">查找</button><button data-action="blame">Blame</button></div>
      <div class="file-path"></div><div class="file-alert" hidden></div><div class="file-tree"></div><div class="file-editor" hidden></div><div class="file-info">选择文件</div>`;
    this.tree = this.node.querySelector('.file-tree'); this.mount = this.node.querySelector('.file-editor'); this.alert = this.node.querySelector('.file-alert');
    this.path = this.node.querySelector('.file-path'); this.info = this.node.querySelector('.file-info');
    const actions = { close: () => this.close(), tree: () => this.browse(this.context, this.folder || this.context.root), save: () => this.save(),
      reload: () => this.reload(), find: () => this.find(), blame: () => this.blame() };
    for (const [name, action] of Object.entries(actions)) this.node.querySelector(`[data-action=${name}]`).onclick = () => Promise.resolve(action()).catch(e => this.notice(e.message));
    this.mount.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
    window.addEventListener('beforeunload', event => { if (this.dirty()) { event.preventDefault(); event.returnValue = ''; } });
  }
  dirty() { return this.editor && this.editor.state.doc.toString() !== this.saved; }
  update() {
    this.path.textContent = (this.file?.path || this.folder || '') + (this.dirty() ? ' ●' : '');
    this.path.title = this.path.textContent;
    this.node.querySelector('[data-action=save]').disabled = !this.file || !!this.saving;
    this.info.textContent = this.dirty() ? '未保存修改' : this.file ? `${this.editor.state.doc.lines} 行 · UTF-8` : '选择文件';
  }
  guard(action) {
    if (this.saving) { this.notice('正在保存，请稍后'); return false; }
    if (!this.dirty()) return true;
    this.alert.hidden = false; this.alert.replaceChildren(el('span', '', '当前文件有未保存修改。'),
      button('保存后继续', async () => { if (await this.save()) { this.alert.hidden = true; action(); } }),
      button('放弃修改', () => { this.editor.dispatch({ changes: { from: 0, to: this.editor.state.doc.length, insert: this.saved } }); this.alert.hidden = true; action(); }),
      button('取消', () => { this.alert.hidden = true; }));
    return false;
  }
  show(context) { this.context = { ...context }; this.node.hidden = false; this.node.querySelector('.file-machine').textContent = context.on || '本机'; }
  async browse(context, path = context.root) {
    if (!this.guard(() => this.browse(context, path))) return;
    const rev = ++this.revision; this.show(context); this.folder = path;
    this.editor?.destroy(); this.editor = null; this.file = null;
    this.mount.hidden = true; this.tree.hidden = false; this.tree.replaceChildren(el('div', 'feature-empty', '正在读取目录…')); this.update();
    try {
      const data = await this.rpc('files.list', { target: context, path, hidden: this.hiddenFiles });
      if (rev !== this.revision) return;
      this.tree.replaceChildren();
      const tools = el('div', 'tree-options');
      tools.append(button('↑ 上级目录', () => this.browse(context, data.parent)), button(this.hiddenFiles ? '隐藏点文件' : '显示点文件', () => { this.hiddenFiles = !this.hiddenFiles; this.browse(context, path); })); this.tree.append(tools);
      for (const entry of data.entries) {
        const row = button(`${entry.directory ? '▸' : '·'}  ${entry.name}`, () => entry.directory ? this.browse(context, entry.path) : this.open(context, entry.path), 'tree-row'); row.title = entry.path; this.tree.append(row);
      }
      if (data.limited) this.tree.append(el('p', 'feature-empty', '目录超过 1,500 项，仅显示部分内容；可使用文件搜索。'));
    } catch (e) { if (rev === this.revision) this.tree.replaceChildren(el('p', 'feature-empty', e.message)); }
  }
  async open(context, path, line = 1, column = 1) {
    if (this.file?.path === path && this.context?.on === context.on && this.editor) { this.revision++; this.show(this.context); this.jump(line, column); return; }
    if (!this.guard(() => this.open(context, path, line, column))) return;
    const rev = ++this.revision; this.node.hidden = false; this.info.textContent = '正在读取文件…';
    try {
      const [data, tools] = await Promise.all([this.rpc('files.read', { target: context, path }), import('./editor.js')]);
      const { basicSetup, EditorState, EditorView, keymap, javascript, python, cpp, json, markdown, oneDark } = tools;
      this.tools = tools;
      if (rev !== this.revision) return;
      // The previous document stays editable while remote IO is pending.
      // Recheck it at commit time; a request generation alone cannot detect typing.
      if (!this.guard(() => this.open(context, path, line, column))) { this.update(); return; }
      this.show(context);
      this.editor?.destroy(); this.mount.replaceChildren(); this.file = data; this.saved = data.text;
      const ext = path.split('.').at(-1).toLowerCase();
      const language = /^(js|jsx|ts|tsx)$/.test(ext) ? javascript({ typescript: ext.startsWith('ts'), jsx: ext.endsWith('x') }) : ext === 'py' ? python() : /^(c|cc|cpp|h|hpp)$/.test(ext) ? cpp() : ext === 'json' ? json() : ext === 'md' ? markdown() : [];
      this.tree.hidden = true; this.mount.hidden = false; this.alert.hidden = true;
      this.editor = new EditorView({ parent: this.mount, state: EditorState.create({ doc: data.text, extensions: [basicSetup, oneDark, language,
        EditorState.lineSeparator.of(data.text.includes('\r\n') ? '\r\n' : '\n'),
        EditorView.theme({ '&': { height: '100%', fontSize: '12px', backgroundColor: '#121416' }, '.cm-scroller': { overflow: 'auto', fontFamily: 'Menlo, monospace' } }),
        keymap.of([{ key: 'Mod-s', run: () => { void this.save(); return true; } }]),
        EditorView.updateListener.of(update => { if (update.docChanged) this.update(); }),
      ] }) });
      this.saved = this.editor.state.doc.toString(); this.jump(line, column); this.update();
    } catch (error) { if (rev === this.revision) { this.info.textContent = error.message; this.notice(error.message); } }
  }
  jump(line, column) {
    const range = matchRange(this.editor.state.doc.toString(), line, column);
    this.editor.dispatch({ selection: { anchor: range.start }, effects: this.tools.EditorView.scrollIntoView(range.start, { y: 'center' }) }); this.editor.focus();
  }
  find() { if (this.editor) { this.tools.openSearchPanel(this.editor); } }
  async save(force = false) {
    if (!this.file || this.saving) return false;
    const file = this.file, editor = this.editor, context = { ...this.context }, snapshot = editor.state.doc.toString();
    // CodeMirror keeps logical LF internally; use the original line separator on disk.
    const text = editor.state.sliceDoc(); this.saving = true; this.update();
    try {
      const result = await this.rpc('files.save', { target: context, path: file.path, text, expected: file.sha, force });
      if (this.file === file) { file.sha = result.sha; this.saved = snapshot; this.alert.hidden = true; this.update(); }
      this.notice('已保存'); return true;
    } catch (error) {
      if (error.code === 'CONFLICT') {
        this.alert.hidden = false; this.alert.replaceChildren(el('span', '', '文件已被外部修改。'), button('重新加载', () => this.reload()), button('强制覆盖', () => this.save(true)));
      } else this.notice(error.message);
      return false;
    } finally { this.saving = false; this.update(); }
  }
  async reload() {
    if (!this.file) return;
    const action = () => { const { path } = this.file; this.file = null; return this.open(this.context, path); };
    if (this.guard(action)) return action();
  }
  async blame() {
    if (!this.file) return;
    if (this.dirty()) { this.notice('请先保存或还原修改，再查看磁盘文件的 Blame'); return; }
    const file = this.file, line = this.editor.state.doc.lineAt(this.editor.state.selection.main.head).number;
    this.info.textContent = '正在读取当前行 Blame…';
    try {
      const result = await this.rpc('git.blame', { target: this.context, path: file.path, line });
      if (this.file !== file) return;
      const c = result.info; this.info.replaceChildren(el('span', '', c ? `L${line} · ${c.hash} · ${c.author} · ${c.summary}` : '无 Blame 信息'));
      for (const [url, label] of [[result.commitUrl, '提交 ↗'], [result.reviewUrl, 'MR/PR ↗']]) if (url) {
        const link = el('a', '', label); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; this.info.append(link);
      }
    } catch (error) { if (this.file === file) this.info.textContent = error.message; }
  }
  close() { if (!this.guard(() => this.close())) return; this.revision++; this.node.hidden = true; }
  toggle(context) { if (!this.node.hidden) this.close(); else if (this.file && this.context.on === context.on && this.context.root === context.root) this.show(this.context); else this.browse(context); }
  key(event, mod) {
    if (this.node.hidden || !this.node.contains(event.target)) return false;
    if (mod && event.key.toLowerCase() === 's') { void this.save(); return true; }
    if (mod && !event.shiftKey && event.key.toLowerCase() === 'f') { this.find(); return true; }
    if (mod && event.key.toLowerCase() === 'w') { this.close(); return true; }
    return false;
  }
}
