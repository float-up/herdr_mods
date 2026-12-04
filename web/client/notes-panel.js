import { el, button } from './virtual.js';
import { noteTitle, previewBody } from '../../mods/sticky-notes/model.js';
export class NotesPanel {
  constructor({ rpc, notice }) {
    this.rpc = rpc; this.notice = notice; this.notes = [];
    this.node = document.getElementById('notes-dialog');
    this.node.innerHTML = `<header class="feature-header"><strong>便签本</strong><span class="notes-target"></span><button class="notes-new">新建</button><button class="notes-close">关闭</button></header><div class="notes-message"></div><div class="notes-grid"></div><div class="note-edit" hidden><textarea aria-label="便签内容" placeholder="写下想法，第一行将作为标题…"></textarea><div class="note-edit-actions"><button class="note-remove">移除卡片</button><span>关闭编辑器时保存 · 文件保留在服务器 Documents</span><button class="note-finish">完成</button></div><div class="note-confirm" hidden>移除卡片会先保存内容，保留文件。<button class="confirm-remove">确认移除</button><button class="cancel-remove">取消</button></div></div>`;
    this.grid = this.node.querySelector('.notes-grid'); this.edit = this.node.querySelector('.note-edit'); this.input = this.node.querySelector('textarea'); this.message = this.node.querySelector('.notes-message'); this.confirm = this.node.querySelector('.note-confirm');
    this.node.querySelector('.notes-new').onclick = () => { if (!this.edit.hidden || this.loading) return; this.editNote({ text: '', space: this.context.space }); };
    this.node.querySelector('.notes-close').onclick = () => this.close(); this.node.querySelector('.note-finish').onclick = () => this.finish();
    this.node.querySelector('.note-remove').onclick = () => { this.confirm.hidden = false; };
    this.node.querySelector('.cancel-remove').onclick = () => { this.confirm.hidden = true; };
    this.node.querySelector('.confirm-remove').onclick = () => this.finish(true);
    this.node.addEventListener('click', event => {
      if (event.target !== this.node) return;
      if (!this.edit.hidden) this.finish(); else this.close();
    });
    this.node.addEventListener('cancel', event => { event.preventDefault(); if (!this.confirm.hidden) this.confirm.hidden = true; else if (!this.edit.hidden) this.finish(); else this.close(); });
    this.node.addEventListener('close', () => { this.revision++; });
    window.addEventListener('beforeunload', event => { if (!this.edit.hidden && this.input.value !== this.current?.text) { event.preventDefault(); event.returnValue = ''; } });
  }
  async open(context) {
    if (this.node.open) return;
    if (this.edit.hidden) this.context = { ...context };
    this.node.showModal(); this.node.querySelector('.notes-target').textContent = this.context.space || '当前空间';
    if (!this.edit.hidden) return; // Retain an unsaved draft after fullscreen exit or disconnection.
    const revision = this.revision = (this.revision || 0) + 1;
    this.loading = true; this.grid.replaceChildren(); this.node.querySelector('.notes-new').disabled = true;
    this.message.textContent = '正在读取…';
    try {
      const data = await this.rpc('notes.list', { space: this.context.space }); if (revision !== this.revision) return;
      this.notes = data.notes; this.message.textContent = data.folder + (data.limited ? ' · 内容过多，仅显示部分便签' : ''); this.render();
    } catch (error) { if (revision === this.revision) this.message.textContent = error.message; }
    finally { if (revision === this.revision) { this.loading = false; this.node.querySelector('.notes-new').disabled = false; } }
  }
  render() {
    this.grid.replaceChildren();
    for (const note of this.notes.filter(n => n.space === this.context.space)) {
      const card = button('', () => this.editNote(note), 'note-card'); card.append(el('strong', '', noteTitle(note.text)), el('p', '', note.unavailable ? '文件不可用' : previewBody(note.text)));
      card.disabled = !!note.unavailable; this.grid.append(card);
    }
    if (!this.grid.childElementCount) this.grid.append(el('p', 'feature-empty', '当前 Space 暂无便签，点击新建。'));
  }
  editNote(note) { this.current = note; this.input.value = note.text; this.edit.hidden = false; this.confirm.hidden = true; this.input.focus(); }
  async finish(remove = false) {
    if (this.saving || this.edit.hidden) return !this.saving;
    this.saving = true; this.input.disabled = true;
    try {
      const note = await this.rpc(remove ? 'notes.remove' : 'notes.save', { id: this.current.id, space: this.current.space, text: this.input.value, expected: this.current.sha });
      this.notes = this.notes.filter(n => n.id !== note.id); if (!remove && note.name) this.notes.push(note);
      this.edit.hidden = true; this.confirm.hidden = true; this.render(); return true;
    } catch (error) { this.notice(error.message); return false; }
    finally { this.saving = false; this.input.disabled = false; }
  }
  async close() { if (!this.edit.hidden && !await this.finish()) return; this.revision++; this.node.close(); }
  key(event, mod) {
    if (!this.node.open) return false;
    const key = event.key.toLowerCase();
    if (mod && key === 'n') { if (this.edit.hidden && !this.loading) this.editNote({ text: '', space: this.context.space }); return true; }
    if (mod && (key === 'w' || key === 'enter')) { if (!this.edit.hidden) this.finish(); else this.close(); return true; }
    return false;
  }
}
