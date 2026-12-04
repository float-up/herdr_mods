import { filterAndGroup, filterAndGroupBranch } from '../../mods/git-changes/model.js';
import { VirtualRows, el, button } from './virtual.js';
export class ChangesPanel {
  constructor({ rpc, files, notice }) {
    this.rpc = rpc; this.files = files; this.notice = notice; this.generation = 0; this.diffGeneration = 0;
    this.node = document.getElementById('changes-panel');
    this.node.innerHTML = `<header class="feature-header"><strong>Changes</strong><span class="changes-target"></span><button data-action="refresh">刷新</button><button data-action="close">返回终端</button></header>
      <div class="changes-controls"><select aria-label="改动视图" class="changes-mode"><option value="work">工作区</option><option value="branch">分支全部改动</option></select><select class="changes-base" aria-label="基线分支" hidden></select><select class="changes-filter" aria-label="改动筛选"></select><label><input type="checkbox" class="hide-untracked" />隐藏未跟踪</label></div>
      <div class="changes-message"></div><div class="changes-columns"><div class="changes-files"></div><div class="diff-pane"><div class="diff-tools"><span class="diff-path"></span><button class="open-full">在 Files 打开全文</button></div><div class="diff-rows"></div></div></div>`;
    this.mode = this.node.querySelector('.changes-mode'); this.base = this.node.querySelector('.changes-base'); this.filter = this.node.querySelector('.changes-filter');
    this.message = this.node.querySelector('.changes-message'); this.hide = this.node.querySelector('.hide-untracked');
    this.list = new VirtualRows(this.node.querySelector('.changes-files'), row => this.renderFile(row), 32);
    this.diff = new VirtualRows(this.node.querySelector('.diff-rows'), row => this.renderDiff(row), 24);
    this.node.querySelector('[data-action=close]').onclick = () => this.close();
    this.node.querySelector('[data-action=refresh]').onclick = () => this.load();
    this.mode.onchange = () => { this.filters(); this.load(); }; this.base.onchange = () => this.load();
    this.filter.onchange = this.hide.onchange = () => this.render();
    this.node.querySelector('.open-full').onclick = () => { if (this.selected) this.files.open(this.context, `${this.data.root}/${this.selected.path}`); };
    this.filters();
  }
  filters() {
    const options = this.mode.value === 'work' ? [['all', '全部'], ['staged', '已暂存'], ['unstaged', '未暂存']] : [['all', '全部'], ['committed', '仅已提交'], ['local', '本地改动']];
    this.filter.replaceChildren(...options.map(([value, label]) => { const option = el('option', '', label); option.value = value; return option; }));
    this.base.hidden = this.mode.value !== 'branch';
  }
  toggle(context) { if (!this.node.hidden) return this.close(); this.context = { ...context }; this.node.hidden = false; document.getElementById('terminal-area').hidden = true; this.load(); }
  close() { this.generation++; this.diffGeneration++; this.node.hidden = true; document.getElementById('terminal-area').hidden = false; }
  async load() {
    const generation = ++this.generation; this.diffGeneration++; this.data = null; this.selected = null; this.list.set([]); this.diff.set([]); this.message.textContent = '正在读取 Git 改动…';
    this.node.querySelector('.changes-target').textContent = `${this.context.on || '本机'} · ${this.context.root}`;
    try {
      const data = await this.rpc('git.changes', { target: this.context, mode: this.mode.value, base: this.base.value });
      if (generation !== this.generation) return;
      this.data = data; this.context.root = data.root;
      this.base.replaceChildren(...data.candidates.map(name => { const option = el('option', '', name); option.value = name; return option; })); this.base.value = data.base || '';
      this.render();
    } catch (error) { if (generation === this.generation) this.message.textContent = error.message; }
  }
  render() {
    if (!this.data) return;
    const { entries, branch, base } = this.data;
    const result = this.mode.value === 'work' ? filterAndGroup(entries, this.filter.value, this.hide.checked) : filterAndGroupBranch(entries, this.filter.value, base, this.hide.checked);
    if (this.mode.value === 'branch' && this.filter.value === 'local' && !this.hide.checked) {
      const untracked = filterAndGroupBranch(entries, 'all', base, false);
      result.items.push(...untracked.items.filter(row => row.kind === 'section' ? row.id === 'untracked' : row.file.untracked));
      result.files.push(...untracked.files.filter(file => file.untracked));
    }
    this.message.textContent = `${branch || 'HEAD'} · ${result.files.length} 项${entries.limited ? ' · 结果已截断' : ''}${this.hide.checked ? ' · 已隐藏未跟踪文件' : ''}`;
    this.list.set(result.items);
    if (!result.files.some(f => f.id === this.selected?.id)) { this.diffGeneration++; this.selected = null; this.diff.set([]); this.node.querySelector('.diff-path').textContent = ''; }
  }
  renderFile(row) {
    if (row.kind === 'section') return el('div', 'change-group', `${row.title} · ${row.count}`);
    const file = row.file, node = button('', () => this.select(file), `change-file ${this.selected?.id === file.id ? 'selected' : ''}`);
    node.append(el('span', `git-status ${file.untracked ? 'untracked' : ''}`, file.status), el('span', 'row-label', file.path), el('small', '', `+${file.add} −${file.del}`)); node.title = file.path; return node;
  }
  async select(file) {
    const generation = ++this.diffGeneration; this.selected = file; this.list.paint(); this.diff.set([]); this.node.querySelector('.diff-path').textContent = file.path;
    try {
      const result = await this.rpc('git.diff', { target: this.context, path: file.path, untracked: file.untracked, section: file.section, mergeBase: this.data.mergeBase });
      if (generation !== this.diffGeneration) return; this.diff.set(result.rows);
    } catch (error) { if (generation === this.diffGeneration) this.diff.set([{ kind: 'meta', text: error.message }]); }
  }
  renderDiff(row) {
    const node = el('div', `diff-row ${row.kind === '+' ? 'added' : row.kind === '-' ? 'removed' : row.kind === '@' ? 'hunk' : ''}`);
    node.append(el('span', 'diff-line', String(row.oldLine ?? '')), el('span', 'diff-line', String(row.newLine ?? '')), el('span', 'diff-sign', ['+', '-'].includes(row.kind) ? row.kind : ''));
    const content = el('span', 'diff-text');
    if (row.spans) for (const span of row.spans) content.append(el(span.changed ? 'mark' : 'span', '', span.text));
    else content.textContent = row.text;
    node.append(content);
    if (row.newLine) node.ondblclick = () => this.files.open(this.context, `${this.data.root}/${this.selected.path}`, row.newLine);
    return node;
  }
}
