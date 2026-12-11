import { SEARCH_DEBOUNCE_MS, POLL_INTERVAL_MS } from '../../mods/code-search/task.js';
import { VirtualRows, el, button } from './virtual.js';
import { literalParts } from '../../mods/code-search/model.js';
export class SearchPanel {
  constructor({ rpc, files, notice }) {
    this.rpc = rpc; this.files = files; this.notice = notice; this.generation = 0; this.rows = []; this.collapsed = new Set(); this.selection = -1;
    this.node = document.getElementById('code-search-dialog');
    this.node.innerHTML = `<header class="feature-header"><strong class="search-title">搜索代码</strong><span class="search-target"></span><button class="search-close">Esc</button></header>
      <input class="search-query" aria-label="搜索关键词" placeholder="输入关键词，Enter 立即搜索" autocomplete="off" />
      <details class="search-options"><summary>高级筛选</summary><div class="search-flags"></div><input class="include" placeholder="包含 glob，以分号分隔" aria-label="包含文件" /><input class="exclude" placeholder="排除 glob，以分号分隔" aria-label="排除文件" /></details>
      <div class="search-message">输入关键词开始搜索</div><div class="search-results"></div>`;
    this.query = this.node.querySelector('.search-query'); this.message = this.node.querySelector('.search-message');
    this.virtual = new VirtualRows(this.node.querySelector('.search-results'), (row, index) => this.renderRow(row, index));
    for (const [key, label] of [['case', '大小写'], ['word', '全词'], ['regex', '正则'], ['hidden', '隐藏文件'], ['ignored', '忽略 ignore']]) {
      const wrapper = el('label', '', label), input = el('input'); input.type = 'checkbox'; input.name = key; wrapper.prepend(input); this.node.querySelector('.search-flags').append(wrapper);
    }
    this.node.addEventListener('input', () => this.schedule());
    this.query.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); if (this.timer) this.start(); else if (this.selection >= 0) this.choose(this.rows[this.selection]); else this.start(); }
      if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault(); const delta = event.key === 'ArrowDown' ? 1 : -1;
        this.selection = Math.max(0, Math.min(this.rows.length - 1, this.selection + delta)); this.rebuild(false);
        const index = this.virtual.rows.findIndex(r => r.result === this.rows[this.selection]); if (index >= 0) this.virtual.reveal(index);
      }
    });
    this.node.querySelector('.search-close').onclick = () => this.node.close();
    this.node.addEventListener('close', () => this.stop());
  }
  open(context, mode = 'text') {
    if (this.node.open) this.node.close();
    this.context = { ...context }; this.mode = mode; this.query.value = ''; this.rows = []; this.collapsed.clear(); this.selection = -1;
    this.node.querySelector('.search-title').textContent = mode === 'files' ? '快速打开文件' : '搜索代码';
    this.node.querySelector('.search-target').textContent = `${context.on || '本机'} · ${context.root}`;
    this.node.querySelector('.search-options').hidden = mode === 'files';
    this.message.textContent = '输入关键词开始搜索'; this.virtual.set([]); this.node.showModal(); this.query.focus();
  }
  stop() { this.generation++; clearTimeout(this.timer); this.timer = null; this.rpc('search.stop', {}).catch(() => {}); }
  schedule() {
    this.stop(); this.rows = []; this.selection = -1; this.virtual.set([]); this.message.textContent = this.query.value.trim() ? '等待搜索…' : '输入关键词开始搜索';
    if (this.query.value.trim()) this.timer = setTimeout(() => this.start(), SEARCH_DEBOUNCE_MS);
  }
  async start() {
    this.stop(); if (!this.query.value.trim()) return;
    const generation = this.generation, context = { ...this.context };
    this.rows = []; this.selection = -1; this.virtual.set([]); this.message.textContent = '搜索中…';
    const params = { target: context, query: this.query.value, mode: this.mode,
      include: this.node.querySelector('.include').value, exclude: this.node.querySelector('.exclude').value };
    for (const input of this.node.querySelectorAll('input[type=checkbox]')) params[input.name] = input.checked;
    this.activeQuery = params;
    try {
      const { token } = await this.rpc('search.start', params); if (generation !== this.generation || !token) return;
      while (generation === this.generation && this.node.open) {
        const data = await this.rpc('search.poll', { target: context, token }); if (generation !== this.generation) return;
        if (data.pending) { await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS)); continue; }
        this.acceptResults(data);
        this.rebuild(false);
        this.message.textContent = data.error || `${this.rows.length} 条结果${data.done ? ' · 完成' : ' · 搜索中…'}${data.reason && data.reason !== 'complete' ? ` · ${data.reason}（结果可能不完整）` : ''}${data.limited ? ' · 仅显示最佳 200 项' : ''}`;
        if (data.done) return;
        await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
      }
    } catch (error) { if (generation === this.generation) this.message.textContent = error.message; }
  }
  acceptResults(data) {
    const selected = this.rows[this.selection];
    this.rows = data.replace ? data.rows : [...this.rows, ...(data.rows || [])].slice(0, 2000);
    this.selection = selected ? this.rows.findIndex(row => row.path === selected.path &&
      (this.mode === 'files' || (row.line === selected.line && row.column === selected.column))) : -1;
    if (this.selection < 0 && this.rows.length) this.selection = 0;
  }
  rebuild(reset) {
    if (this.mode === 'files') { this.virtual.set(this.rows.map(result => ({ result })), reset); return; }
    const groups = new Map(); for (const row of this.rows) { if (!groups.has(row.path)) groups.set(row.path, []); groups.get(row.path).push(row); }
    const rows = []; for (const [path, matches] of groups) { rows.push({ path, count: matches.length }); if (!this.collapsed.has(path)) rows.push(...matches.map(result => ({ result }))); }
    this.virtual.set(rows, reset);
  }
  renderRow(row) {
    if (!row.result) return button(`${this.collapsed.has(row.path) ? '▸' : '▾'} ${row.path}   ${row.count}`, () => { if (this.collapsed.has(row.path)) this.collapsed.delete(row.path); else this.collapsed.add(row.path); this.rebuild(false); }, 'search-group');
    const result = row.result;
    const item = button('', () => this.choose(result), `search-result ${result === this.rows[this.selection] ? 'selected' : ''}`);
    if (this.mode === 'files') item.textContent = result.path;
    else {
      item.append(el('span', 'line-number', String(result.line)));
      const content = el('span', 'search-snippet');
      const query = this.activeQuery;
      for (const part of literalParts(result.text || '', query.query, query.case, query.regex)) content.append(el(part.hit ? 'mark' : 'span', '', part.text));
      item.append(content);
    }
    item.title = `${result.path}:${result.line}`; return item;
  }
  choose(result) {
    if (!result) return;
    const context = { ...this.context }, path = `${context.root.replace(/\/$/, '')}/${result.path.replace(/^\.\//, '')}`;
    this.node.close(); this.files.open(context, path, result.line, result.column);
  }
}
