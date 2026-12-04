import { FilePanel } from './file-panel.js';
import { SearchPanel } from './search-panel.js';
import { ChangesPanel } from './changes-panel.js';
import { NotesPanel } from './notes-panel.js';
import './features.css';
export class FeatureUI {
  constructor({ send, connected, context, notice }) {
    this.send = send; this.connected = connected; this.context = context; this.notice = notice; this.pending = new Map(); this.serial = 0;
    const options = { rpc: (op, params) => this.rpc(op, params), notice };
    this.files = new FilePanel(options);
    this.search = new SearchPanel({ ...options, files: this.files });
    this.changes = new ChangesPanel({ ...options, files: this.files });
    this.notes = new NotesPanel(options);
    document.getElementById('open-notes').onclick = () => { try { this.notes.open(context()); } catch (error) { notice(error.message); } };
    for (const [id, action] of [['open-files', () => this.files.toggle(context())], ['open-search', () => this.search.open(context())], ['open-file-search', () => this.search.open(context(), 'files')], ['open-changes', () => this.changes.toggle(context())]]) {
      document.getElementById(id).onclick = () => { try { action(); } catch (error) { notice(error.message); } };
    }
  }
  rpc(op, params = {}) {
    if (!this.connected()) return Promise.reject(new Error('连接已断开，请等待重连后重试'));
    if (this.pending.size >= 8) return Promise.reject(new Error('操作过于频繁，请稍后重试'));
    const id = `feature-${++this.serial}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('操作超时，请刷新后重试')); }, 60000);
      this.pending.set(id, { resolve, reject, timer }); this.send({ type: 'feature', id, op, params });
    });
  }
  receive(msg) {
    const pending = this.pending.get(msg.id); if (!pending) return;
    this.pending.delete(msg.id); clearTimeout(pending.timer);
    if (msg.error) pending.reject(Object.assign(new Error(msg.error), { code: msg.code })); else pending.resolve(msg.value);
  }
  disconnect() {
    this.search.generation++; clearTimeout(this.search.timer); this.search.timer = null;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('连接已断开，请重试；未保存文本仍保留在网页')); } this.pending.clear();
  }
  key(event, mod) {
    if (this.notes.key(event, mod)) return true;
    if (this.notes.node.open) return false;
    if (this.files.key(event, mod)) return true;
    const key = event.key.toLowerCase();
    if (mod && event.shiftKey && key === 'n') { this.notes.open(this.context()); return true; }
    if (mod && event.shiftKey && key === 'f') { this.search.open(this.context()); return true; }
    if (mod && !event.shiftKey && key === 'p') { this.search.open(this.context(), 'files'); return true; }
    if (mod && event.shiftKey && key === 'e') { this.files.toggle(this.context()); return true; }
    if (mod && event.shiftKey && key === 'g') { this.changes.toggle(this.context()); return true; }
    return false;
  }
}
