import { saveNote } from './persistence.js';
import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import { exec, home, appHome, readTextFile, writeTextFile, theme, settings, checking, closeOverlay, nextCommand, props as modProps, focused, spaces, keys } from "herdr";
import {
  COLORS, MAX_NOTES, noteFileName, baseName, parseIndex, serializeIndex,
  assignLegacySpace, visibleNotes, gridColumns, moveGridSelection, firstLine, previewBody, relativeTime, dateStamp, countCodePoints,
} from "./model.js";

const DRAFT_DELAY_MS = 900;
const CARD_HEIGHT = 196;
const GAP = 14;
const LOAD_CONCURRENCY = 8;
let stickyBoundKeysSig = null;

async function mapBounded(items, concurrency, fn) {
  const results = new Array(items.length);
  if (!items.length) return results;
  let next = 0;
  const workers = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx], idx);
    }
  }));
  return results;
}

function getNotePreview(note) {
  if (note.unloaded) {
    return { title: baseName(note.path) || '便签', previewLines: ['加载中…'] };
  }
  if (note.unavailable) {
    return { title: baseName(note.path), previewLines: ['暂不可读 · 打开卡片重试'] };
  }
  if (note._previewText === note.text && note._previewCache) {
    return note._previewCache;
  }
  const title = firstLine(note.text) || '（空白便签）';
  const body = previewBody(note.text);
  const previewLines = body ? body.split('\n') : [''];
  note._previewText = note.text;
  note._previewCache = { title, previewLines };
  return note._previewCache;
}

function ensureStickyKeysBound(cx, bindings) {
  let sig = 'default';
  try {
    if (typeof keys === 'function') {
      const list = keys();
      sig = Array.isArray(list)
        ? list.map(k => `${k.section}|${k.keys}|${k.action}`).join('\n')
        : 'default';
    }
  } catch { /* test sandbox without keys() */ }
  if (stickyBoundKeysSig === sig) return;
  cx.bind_keys(bindings);
  stickyBoundKeysSig = sig;
}

export default class StickyNotes extends View {
  init(props, cx) {
    this.props = modProps() ?? props ?? {};
    this.notes = [];
    const allSpaces = spaces();
    this.space = allSpaces.find(s => s.id === focused()?.space) ?? allSpaces.find(s => s.active) ?? null;
    this.spaceNames = new Map(allSpaces.map(s => [s.id, s.name]));
    this._spaceNamesAt = Date.now();
    this.showOtherSpaces = false;
    this.otherSpacesLoaded = false;
    this.otherSpacesLoading = false;
    this.stateDirEnsured = false;
    this.editing = null;
    this.editor = null;
    this._editorMetaCache = null;
    this.loading = true;
    this.message = '';
    this.size = { width: 1100, height: 760 };
    this.folder = `${home()}/Documents/herdr_sticky_notes`;
    this.stateDir = `${appHome()}/data/sticky-notes`;
    this.indexText = null;
    this.draftText = null;
    this.chain = Promise.resolve();
    this.pendingSaves = new Set();
    this.selectedIndex = null;
    this.selectedNoteId = null;
    this.confirmDeleteId = null;
    this.deletingId = null;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.focusTimer = null;
    ensureStickyKeysBound(cx, [
      { keystroke: 'escape', action: 'sticky-notes.cancel-delete', context: 'StickyNoteDeleteConfirm' },
      { keystroke: 'cmd-w', action: 'sticky-notes.cancel-delete', context: 'StickyNoteDeleteConfirm' },
    ]);
    if (checking()) { this.loading = false; return; }
    cx.spawn(async cx => {
      try { await this.load(); } catch (error) { this.message = `读取便签失败：${error}`; }
      this.loading = false;
      if (typeof this.props.text === 'string' || this.props.create === true) {
        this.newNote(cx, typeof this.props.text === 'string' ? this.props.text : '');
      } else {
        this.handle.focus();
      }
      cx.notify();
    });
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === 'focus') { if (this.confirmDeleteId || this.deletingId) this.handle.focus(); else if (this.editor) this.editor.focus(); else this.handle.focus(); }
        else if (/(^|\.)new$/.test(command) && !this.confirmDeleteId) this.newNote(cx);
        else if (/(^|\.)close-note$/.test(command)) { if (this.confirmDeleteId) this.cancelDelete(cx); else this.closeEditor(cx); }
        else if (/(^|\.)escape$/.test(command)) this.handleEscape(cx);
        cx.notify();
      }
    });
    this.handle.focus();
    this.focusTimer = cx.timer.after(60, () => {
      this.focusTimer = null;
      if (!this.editing) this.handle?.focus();
    });
  }

  // ---------- persistence ----------

  async ensureStateDir() {
    if (this.stateDirEnsured) return;
    await exec('mkdir', ['-p', this.stateDir]).catch(() => null);
    this.stateDirEnsured = true;
  }

  async readNoteEntry(entry) {
    try { return { text: await readTextFile(entry.path) }; }
    catch (error) { return { error: String(error) }; }
  }

  async load() {
    this.indexText = await readTextFile(`${this.stateDir}/index.json`).catch(() => null);
    if (this.indexText !== null) this.stateDirEnsured = true;
    const entries = parseIndex(this.indexText);
    const migrated = assignLegacySpace(entries, this.space);
    // Read crash-recovery draft first so we know if an other-space note needs immediate recovery.
    this.draftText = await readTextFile(`${this.stateDir}/draft.json`).catch(() => null);
    let draft = null;
    try { draft = this.draftText ? JSON.parse(this.draftText) : null; } catch { draft = null; }
    const activeSpaceId = this.space?.id ?? null;
    const eagerEntries = [];
    const deferredEntries = [];
    for (const entry of entries) {
      if (this.showOtherSpaces || !activeSpaceId || entry.space === activeSpaceId || (draft && draft.id === entry.id)) {
        eagerEntries.push(entry);
      } else {
        deferredEntries.push(entry);
      }
    }
    const eagerResults = await mapBounded(eagerEntries, LOAD_CONCURRENCY, entry => this.readNoteEntry(entry));
    const loadedNotes = [];
    let missing = 0;
    for (let i = 0; i < eagerEntries.length; i++) {
      const entry = eagerEntries[i];
      const res = eagerResults[i];
      if (res.error) loadedNotes.push({ ...entry, text: '', saved: null, unavailable: res.error });
      else if (res.text == null) missing++;
      else {
        const note = { ...entry, text: res.text, saved: res.text };
        getNotePreview(note);
        loadedNotes.push(note);
      }
    }
    const deferredNotes = deferredEntries.map(entry => ({ ...entry, text: '', saved: null, unloaded: true }));
    this.otherSpacesLoaded = deferredNotes.length === 0;
    this.notes = [...loadedNotes, ...deferredNotes];
    if (draft && typeof draft.text === 'string') {
      let note = this.notes.find(n => n.id === draft.id);
      if (!note && draft.text.trim()) {
        note = { id: draft.id ?? this.newId(), path: null, created: draft.created ?? Date.now(), updated: Date.now(), color: draft.color ?? 0, space: typeof draft.space === 'string' ? draft.space : null, spaceName: draft.spaceName ?? '', text: '', saved: null };
        assignLegacySpace([note], this.space);
        this.notes.push(note);
      }
      if (note && !note.unavailable && draft.text !== note.text) {
        note.text = draft.text;
        note._previewCache = null;
        await this.save(note);
      }
    }
    if (!this.notes.some(n => n.id === draft?.id && n.unavailable)) await this.clearDraft();
    if (missing || migrated) await this.writeIndex();
    if (missing) this.message = `${missing} 个便签文件已不在原位置，已从列表移除`;
    const unavailable = this.notes.filter(n => n.unavailable).length;
    if (unavailable) this.message = `${unavailable} 个便签暂不可读，已保留卡片；打开卡片可重试`;
  }

  loadOtherSpaceNotes(cx) {
    if (this.otherSpacesLoaded || this.otherSpacesLoading) return;
    const targets = this.notes.filter(n => n.unloaded && n.path);
    if (!targets.length) {
      this.otherSpacesLoaded = true;
      return;
    }
    this.otherSpacesLoading = true;
    cx.spawn(async cx => {
      try {
        const results = await mapBounded(targets, LOAD_CONCURRENCY, note => this.readNoteEntry(note));
        const missingSet = new Set();
        for (let i = 0; i < targets.length; i++) {
          const note = targets[i];
          const res = results[i];
          if (!this.notes.includes(note)) continue;
          note.unloaded = false;
          if (res.error) {
            note.unavailable = res.error;
          } else if (res.text == null) {
            missingSet.add(note);
          } else {
            note.text = res.text;
            note.saved = res.text;
            note._previewCache = null;
            getNotePreview(note);
          }
        }
        if (missingSet.size) {
          this.notes = this.notes.filter(n => !missingSet.has(n));
          await this.writeIndex().catch(() => null);
        }
        this.otherSpacesLoaded = true;
      } finally {
        this.otherSpacesLoading = false;
        cx.notify();
      }
    });
  }

  newId() {
    return `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }

  async writeIndex() {
    const text = serializeIndex(this.notes) + '\n';
    if (text === this.indexText) return;
    await this.ensureStateDir();
    try {
      await writeTextFile(`${this.stateDir}/index.json`, text, this.indexText);
    } catch {
      // Another copy wrote meanwhile: the newest list wins.
      const current = await readTextFile(`${this.stateDir}/index.json`);
      await writeTextFile(`${this.stateDir}/index.json`, text, current);
    }
    this.indexText = text;
  }

  async writeDraft(note, text) {
    const value = JSON.stringify({ id: note.id, created: note.created, color: note.color, space: note.space, spaceName: note.spaceName, text });
    try {
      await this.ensureStateDir();
      const current = await readTextFile(`${this.stateDir}/draft.json`);
      await writeTextFile(`${this.stateDir}/draft.json`, value, current);
      this.draftText = value;
    } catch { /* Draft is a best-effort safety net. */ }
  }

  async clearDraft() {
    if (this.draftText === null || this.draftText === '') {
      this.draftText = '';
      return;
    }
    try {
      const current = await readTextFile(`${this.stateDir}/draft.json`);
      if (current != null && current !== '') await writeTextFile(`${this.stateDir}/draft.json`, '', current);
    } catch { /* ignore */ }
    this.draftText = '';
  }

  /** Serialized: every file operation for all notes runs one at a time. */
  save(note) {
    const run = this.chain.then(() => this.saveNow(note));
    this.chain = run.catch(() => null);
    return run;
  }

  async saveNow(note) {
    return saveNote(note, {
      folder: this.folder,
      removeBlank: async note => {
        this.notes = this.notes.filter(n => n !== note);
        await this.writeIndex();
      },
      ensureFolder: async () => {
        const directory = await exec('mkdir', ['-p', this.folder]);
        if (directory.code !== 0) throw new Error('无法创建 ~/Documents/herdr_sticky_notes');
      },
      read: path => readTextFile(path),
      write: (path, text, expected) => writeTextFile(path, text, expected),
      persist: () => this.writeIndex(),
      removePrevious: path => exec('rm', ['-f', '--', path]),
    });
  }

  // ---------- editing ----------

  newNote(cx, text = '') {
    if (this.loading || !this.space || this.confirmDeleteId || this.deletingId) return;
    if (this.editing) this.closeEditor(cx);
    if (this.notes.length >= MAX_NOTES) { this.message = `最多 ${MAX_NOTES} 个便签，请先删除一些`; cx.notify(); return; }
    const used = this.notes.length ? this.notes.reduce((a, n) => Math.max(a, n.updated), 0) : 0;
    const last = this.notes.find(n => n.updated === used);
    const note = { id: this.newId(), path: null, created: Date.now(), updated: Date.now(), color: ((last?.color ?? -1) + 1) % COLORS.length, text, saved: null, space: this.space.id, spaceName: this.space.name };
    this.notes.push(note);
    this.openEditor(note, cx);
  }

  openEditor(note, cx) {
    if (this.confirmDeleteId || this.deletingId) return;
    if (note.unloaded || note.unavailable) {
      if (note.retrying) return;
      note.retrying = true;
      cx.spawn(async cx => {
        try {
          const text = await readTextFile(note.path);
          if (text === null) throw new Error('文件仍不在原位置');
          if (!this.notes.includes(note)) return;
          note.unloaded = false;
          note.text = note.saved = text;
          let draft;
          try { draft = JSON.parse(this.draftText); } catch { /* No draft. */ }
          if (draft?.id === note.id && typeof draft.text === 'string') note.text = draft.text;
          note.unavailable = null;
          note._previewCache = null;
          getNotePreview(note);
          this.message = '';
          this.openEditor(note, cx);
        } catch (error) {
          note.unloaded = false;
          note.unavailable = String(error);
          this.message = `便签读取失败，可再次打开重试：${error}`;
        } finally { note.retrying = false; cx.notify(); }
      });
      return;
    }
    if (this.editing === note) return;
    if (this.editing) this.closeEditor(cx);
    this.editing = note;
    this._editorMetaCache = null;
    this.editor = TextareaState.new({ value: note.text, rows: this.editorRows(), placeholder: '写点什么… 首行将作为文件名（最多 45 字）' });
    this.editor.set_soft_wrap(true);
    this.editor.set_rows(this.editorRows());
    this.editor.on('change', (_e, cx) => {
      this.draftTimer?.cancel();
      const editor = this.editor;
      this.draftTimer = cx.timer.after(DRAFT_DELAY_MS, cx => {
        if (this.editor !== editor || this.editing !== note) return;
        const text = editor.value();
        cx.spawn(async () => { await this.writeDraft(note, text); });
      });
      cx.notify();
    });
    this.editor.focus();
    this.focusTimer?.cancel();
    this.focusTimer = cx.timer.after(60, () => {
      this.focusTimer = null;
      this.editor?.focus();
    });
    cx.notify();
  }

  closeEditor(cx) {
    if (this.confirmDeleteId || this.deletingId) return;
    const note = this.editing, editor = this.editor;
    if (!note || !editor) return;
    this.draftTimer?.cancel();
    this.draftTimer = null;
    note.text = editor.value();
    note._previewCache = null;
    this._editorMetaCache = null;
    this.selectedNoteId = note.id;
    this.editing = null; this.editor = null;
    this.closedEditorAt = Date.now();
    this.pendingSaves.add(note);
    editor.blur(); editor.release();
    this.handle.focus();
    this.focusTimer?.cancel();
    this.focusTimer = cx.timer.after(40, () => {
      this.focusTimer = null;
      if (!this.editing) this.handle?.focus();
    });
    cx.spawn(async cx => {
      try {
        if (note.text !== note.saved) await this.writeDraft(note, note.text);
        await this.save(note);
        this.pendingSaves.delete(note);
        if (this.pendingSaves.size === 0 && !this.editing) await this.clearDraft();
        this.message = note.path && this.notes.includes(note) ? `已保存 ${baseName(note.path)}` : '';
      } catch (error) {
        this.message = `保存失败：${error}`;
      }
      cx.notify();
    });
    cx.notify();
  }

  handleEscape(cx) {
    if (this.confirmDeleteId) { this.cancelDelete(cx); return; }
    if (this.deletingId) return;
    if (this.editing) {
      this.closeEditor(cx);
      return;
    }
    if (Date.now() - (this.closedEditorAt ?? 0) < 150) return;
    if (this.props.overlay) closeOverlay(this.props.overlay);
  }

  async close() {
    // Closing the notepad (Esc, ✕, backdrop click, app quit) releases editor and saves any open/pending note.
    // Start cleanup directly inside close() (earlier cx.spawn tasks are cancelled on overlay teardown).
    this.confirmDeleteId = null;
    this.focusTimer?.cancel();
    this.focusTimer = null;
    if (this.deletingId) await this.chain;
    this.draftTimer?.cancel();
    this.draftTimer = null;
    const toFlush = [...this.pendingSaves];
    if (this.editing && this.editor) {
      const note = this.editing;
      const editor = this.editor;
      this.editing = null;
      this.editor = null;
      try { note.text = editor.value(); } catch { /* ignore */ }
      try { editor.release(); } catch { /* ignore */ }
      if (!toFlush.includes(note)) toFlush.push(note);
    }
    try { this.scroll?.release(); } catch { /* ignore */ }
    this.scroll = null;
    try { this.handle?.release(); } catch { /* ignore */ }
    this.handle = null;
    if (!toFlush.length) return;
    // Persist the latest note into draft.json first so even a 250ms close timeout never loses edits.
    const latest = toFlush[toFlush.length - 1];
    try { await this.writeDraft(latest, latest.text ?? ''); } catch { /* best effort */ }
    let allSaved = true;
    for (const note of toFlush) {
      try {
        await this.saveNow(note);
        this.pendingSaves.delete(note);
      } catch {
        allSaved = false;
      }
    }
    if (allSaved) {
      try { await this.clearDraft(); } catch { /* ignore */ }
    }
  }

  deleteSelected(note, cx) {
    if (!note?.path || this.loading || this.deletingId || this.confirmDeleteId) return;
    this.confirmDeleteId = note.id;
    this.editor?.blur();
    this.handle.focus();
    cx.notify();
  }

  cancelDelete(cx) {
    if (!this.confirmDeleteId) return;
    this.confirmDeleteId = null;
    if (this.editor) this.editor.focus(); else this.handle.focus();
    cx.notify();
  }

  confirmDelete(cx) {
    const note = this.notes.find(n => n.id === this.confirmDeleteId);
    if (!note || this.deletingId) return;
    this.confirmDeleteId = null;
    this.deletingId = note.id;
    if (this.editing === note && this.editor) {
      note.text = this.editor.value();
      this.draftTimer?.cancel(); this.draftTimer = null;
      this.editor.blur(); this.editor.release();
      this.editing = null; this.editor = null;
    }
    // Capture the note, not the selection. Save edits before removing only the index entry.
    const run = this.chain.then(async () => {
      if (note.text?.trim()) await this.saveNow(note);
      const before = this.notes;
      this.notes = this.notes.filter(n => n !== note);
      try { await this.writeIndex(); }
      catch (error) { this.notes = before; throw error; }
      this.pendingSaves.delete(note);
      await this.clearDraft();
    });
    this.chain = run.catch(() => null);
    cx.spawn(async cx => {
      try { await run; this.message = '已从便签本移除，本地文件已保留'; }
      catch (error) { this.message = `删除失败：${error}`; }
      this.deletingId = null;
      this.handle.focus();
      cx.notify();
    });
    cx.notify();
  }

  deleteLayer(t) {
    const note = this.notes.find(n => n.id === this.confirmDeleteId);
    return div().id('note-delete-backdrop').absolute().inset_0().flex().items_center().justify_center().bg('#000000a6')
      .on_click((_e, cx) => { cx.stop_propagation(); this.cancelDelete(cx); })
      .child(v_flex().id('note-delete-dialog').w(Math.min(440, this.size.width - 48)).p(22).gap(16)
        .rounded(12).bg(t.popover).border_1().border_color(t.border).shadow_lg()
        .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => cx.stop_propagation())
        .child(div().text_size(16).font_semibold().child('删除这张便签？'))
        .child(div().w_full().truncate().text_size(13).text_color(t.foreground).child(firstLine(note?.text) || '便签'))
        .child(div().text_size(12).text_color(t.muted).child('先保存到本地便签文件夹，再移除卡片。文件保留。'))
        .child(h_flex().justify_end().gap(10)
          .child(this.button(t, 'note-delete-cancel', '取消  Esc', cx => this.cancelDelete(cx)))
          .child(this.button(t, 'note-delete-confirm', '确认删除  Enter', cx => this.confirmDelete(cx), { danger: true }))));
  }

  // ---------- UI ----------

  button(t, id, text, fn, { primary = false, danger = false, enabled = true } = {}) {
    return div().id(id).px(12).h(30).flex_none().flex().items_center().rounded(7).text_size(12)
      .bg(primary ? t.solid : danger ? t.blocked : t.surface)
      .text_color(primary ? t.solid_foreground : danger ? t.background : t.muted)
      .when(enabled, el => el.cursor_pointer().hover(s => s.opacity(0.85)).on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }))
      .child(text);
  }

  card(note, width, t, active, selected) {
    const color = COLORS[note.color % COLORS.length];
    const { title, previewLines } = getNotePreview(note);
    const highlighted = active || selected;
    const confirming = this.confirmDeleteId === note.id;
    return v_flex().id(`note-${note.id}`).w(width).h(CARD_HEIGHT).flex_none().overflow_hidden().rounded(10)
      .bg(selected && !this.editing ? t.raised : t.surface)
      .when(highlighted, el => el.border_2().border_color(confirming ? t.blocked : color))
      .when(!highlighted, el => el.border_1().border_color(t.border))
      .when(!this.editing, el => el.cursor_pointer().hover(s => s.border_color(color).bg(t.raised))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (this.confirmDeleteId || this.deletingId) return;
          if (this.selectedNoteId === note.id) this.openEditor(note, cx);
          else { this.selectedNoteId = note.id; this.handle.focus(); cx.notify(); }
        }))
      .child(div().h(5).w_full().flex_none().bg(confirming ? t.blocked : color))
      .child(v_flex().flex_1().min_h(0).px(14).pt(10).pb(8).gap(6)
        .child(div().w_full().truncate().text_size(14).font_semibold().text_color(t.foreground).child(title))
        .when(this.showOtherSpaces, el => el.child(div().w_full().truncate().text_size(10).text_color(t.accent)
          .child(this.spaceNames?.get(note.space) || note.spaceName || '未分配 Space')))
        .child(v_flex().flex_1().min_h(0).overflow_hidden().gap(2).text_size(12).text_color(t.muted)
          .children(previewLines.map(line => div().w_full().truncate().child(line || ' ')))))
      .child(h_flex().h(28).flex_none().px(14).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().w(8).h(8).rounded(4).flex_none().bg(color))
        .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(confirming ? t.blocked : t.dim)
          .child(confirming ? '等待确认删除' : (note.path ? baseName(note.path) : '未保存')))
        .child(div().flex_none().text_size(10).text_color(selected && !this.editing ? t.accent : t.dim)
          .child(selected && !this.editing ? 'Enter 编辑' : relativeTime(note.updated))));
  }

  newCard(width, t, selected) {
    return v_flex().id('note-new').w(width).h(CARD_HEIGHT).flex_none().rounded(10).items_center().justify_center().gap(8)
      .when(selected && !this.editing, el => el.border_2().border_color(t.accent).bg(t.raised).text_color(t.accent))
      .when(!selected || this.editing, el => el.border_1().border_dashed().border_color(t.input).text_color(t.dim))
      .when(!this.editing, el => el.cursor_pointer().hover(s => s.border_color(t.accent).text_color(t.accent))
        .on_click((_e, cx) => { this.selectedIndex = 0; this.selectedNoteId = null; this.newNote(cx); }))
      .child(div().text_size(30).child('＋'))
      .child(div().text_size(12).child(selected && !this.editing ? 'Enter 新建便签' : '新便签  ⌘N'));
  }

  editorBox() {
    return { width: Math.min(640, this.size.width - 64), height: Math.min(500, this.size.height - 64) };
  }

  editorRows() {
    return Math.max(4, Math.floor((this.editorBox().height - 6 - 46 - 34 - 16) / 24));
  }

  editorLayer(t) {
    const note = this.editing, color = COLORS[note.color % COLORS.length];
    const { width, height } = this.editorBox();
    const text = this.editor.value();
    let meta = this._editorMetaCache;
    if (!meta || meta.text !== text || meta.created !== note.created) {
      const hasContent = Boolean(firstLine(text));
      const target = hasContent ? `→ ~/Documents/herdr_sticky_notes/${noteFileName(text, note.created)}` : '空白便签关闭后不保存';
      const chars = countCodePoints(text);
      meta = { text, created: note.created, target, chars };
      this._editorMetaCache = meta;
    }
    const { target, chars } = meta;
    return div().absolute().inset_0().flex().items_center().justify_center().bg('#000000a6')
      .id('note-backdrop').on_click((_e, cx) => this.closeEditor(cx))
      .child(v_flex().id('note-editor').w(width).h(height).rounded(14).overflow_hidden().bg(t.background)
        .border_1().border_color(color).shadow_lg()
        .on_mouse_down('left', (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => cx.stop_propagation())
        .child(div().h(6).w_full().flex_none().bg(color))
        .child(h_flex().h(46).flex_none().px(18).gap(10).items_center()
          .child(div().flex_none().text_size(13).font_semibold().text_color(t.foreground).child(note.path ? '编辑便签' : '新便签'))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(dateStamp(note.created)))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(target))
          .child(h_flex().flex_none().gap(5).children(COLORS.map((c, i) => div().id(`note-color-${i}`).w(14).h(14).rounded(7).bg(c)
            .cursor_pointer().border_2().border_color(i === note.color ? t.foreground : c)
            .on_click((_e, cx) => { note.color = i; cx.spawn(async () => { if (note.path) await this.writeIndex(); }); cx.notify(); }))))
          .when(Boolean(note.path), el => el.child(this.button(t, 'note-delete', '删除', cx => this.deleteSelected(note, cx), { danger: true })))
          .child(this.button(t, 'note-done', '完成  Esc', cx => this.closeEditor(cx), { primary: true })))
        .child(div().flex_1().min_h(0).px(18).pb(6)
          .child(Textarea.new(this.editor).w_full().h(height - 6 - 46 - 34 - 8).text_size(15)
            .text_color(t.foreground).bg(t.background).border_0()))
        .child(h_flex().h(34).flex_none().px(18).gap(14).items_center().bg(t.chrome).border_t(1).border_color(t.border)
          .text_size(11).text_color(t.dim)
          .child(div().flex_1().child('关闭即自动保存 · Esc / ⌘W / ⌘Enter 完成 · ⌘N 再写一张'))
          .child(div().child(`${chars} 字`))));
  }

  render(cx) {
    const t = theme();
    const zoom = settings().zoom ?? 1;
    const gridWidth = Math.max(260, this.size.width - 48);
    const { columns, cardWidth } = gridColumns(gridWidth, 230, GAP);
    if (this.showOtherSpaces && !this.otherSpacesLoaded && !this.otherSpacesLoading && cx?.spawn) {
      this.loadOtherSpaceNotes(cx);
    }
    const shown = visibleNotes(this.notes, this.space?.id ?? null, this.showOtherSpaces);
    const now = Date.now();
    if (!this.spaceNames || (!this.editing && now - (this._spaceNamesAt ?? 0) >= 5000)) {
      this.spaceNames = new Map(spaces().map(s => [s.id, s.name]));
      this._spaceNamesAt = now;
    }
    const spaceNames = this.spaceNames;
    const totalCards = 1 + shown.length;
    if (this.selectedNoteId) {
      const foundIdx = shown.findIndex(n => n.id === this.selectedNoteId);
      if (foundIdx >= 0) this.selectedIndex = foundIdx + 1;
      else this.selectedNoteId = null;
    }
    if (this.selectedIndex === null) this.selectedIndex = shown.length > 0 ? 1 : 0;
    this.selectedIndex = Math.max(0, Math.min(totalCards - 1, this.selectedIndex));
    const selectedNote = this.selectedIndex > 0 ? shown[this.selectedIndex - 1] : null;
    this.selectedNoteId = selectedNote?.id ?? null;

    const totalRows = Math.ceil(totalCards / columns);
    const rowStride = CARD_HEIGHT + GAP;
    let visStartRow = 0;
    let visEndRow = totalRows - 1;
    if (this.editing && this.editor) {
      // Backdrop covers the grid and blocks scroll/clicks during modal editing:
      // only materialize visible rows while keeping exact scroll heights via lightweight placeholders.
      const scrollY = Math.max(0, this.scroll?.offset?.()?.y ?? 0);
      const viewportH = Math.max(CARD_HEIGHT, this.size.height - 52 - 48);
      visStartRow = Math.max(0, Math.floor(scrollY / rowStride));
      visEndRow = Math.min(totalRows - 1, Math.ceil((scrollY + viewportH) / rowStride));
    }
    const rows = [];
    for (let r = 0; r < totalRows; r++) {
      if (r < visStartRow || r > visEndRow) {
        rows.push(div().h(CARD_HEIGHT).flex_none());
        continue;
      }
      const rowCards = [];
      const start = r * columns;
      const end = Math.min(totalCards, start + columns);
      for (let idx = start; idx < end; idx++) {
        if (idx === 0) {
          rowCards.push(this.newCard(cardWidth, t, this.selectedIndex === 0));
        } else {
          const note = shown[idx - 1];
          rowCards.push(this.card(note, cardWidth, t, note === this.editing, this.selectedIndex === idx));
        }
      }
      rows.push(h_flex().gap(GAP).flex_none().children(rowCards));
    }
    const selectedRow = Math.floor(this.selectedIndex / columns);
    if (!this.editing && this.revealedRow !== selectedRow) {
      this.revealedRow = selectedRow;
      this.scroll.scroll_to_item(selectedRow);
    }

    return div().id('sticky-notes').relative().size_full().overflow_hidden().bg(t.canvas).text_color(t.foreground)
      .track_focus(this.handle)
      .key_context(this.confirmDeleteId ? 'StickyNoteDeleteConfirm' : 'StickyNotes')
      .on_action('sticky-notes.cancel-delete', (_e, cx) => { this.cancelDelete(cx); cx.stop_propagation(); })
      .on_size_change((size, cx) => {
        const next = { width: Math.round(size.width / zoom), height: Math.round(size.height / zoom) };
        if (next.width !== this.size.width || next.height !== this.size.height) {
          this.size = next;
          this.editor?.set_rows(this.editorRows());
          cx.notify();
        }
      })
      .on_key_down((event, cx) => {
        const key = event.keystroke;
        const rawKey = event.key;
        if (this.deletingId) { cx.stop_propagation(); return; }
        if (this.confirmDeleteId) {
          if (rawKey === 'escape' || key === 'cmd-w') this.cancelDelete(cx);
          else if (rawKey === 'enter' && !event.is_held) this.confirmDelete(cx);
          cx.stop_propagation(); return;
        }
        if (rawKey === 'escape' || key === 'escape') { this.handleEscape(cx); cx.stop_propagation(); return; }
        if (this.editing) {
          if (key === 'cmd-enter' || key === 'cmd-w') { this.closeEditor(cx); cx.stop_propagation(); }
          else if (key === 'cmd-n') { this.newNote(cx); cx.stop_propagation(); }
          return;
        }
        if (key === 'cmd-n') { this.newNote(cx); cx.stop_propagation(); return; }
        if (rawKey === 'left' || rawKey === 'right' || rawKey === 'up' || rawKey === 'down'
            || rawKey === 'home' || rawKey === 'end'
            || (!event.modifiers?.control && !event.modifiers?.platform && !event.modifiers?.alt
                && (rawKey === 'h' || rawKey === 'j' || rawKey === 'k' || rawKey === 'l'))) {
          this.confirmDeleteId = null;
          this.selectedIndex = moveGridSelection(this.selectedIndex, rawKey, totalCards, columns);
          this.selectedNoteId = this.selectedIndex > 0 ? shown[this.selectedIndex - 1]?.id ?? null : null;
          this.revealedRow = null;
          cx.stop_propagation();
          cx.notify();
          return;
        }
        if (rawKey === 'enter' || rawKey === 'space') {
          this.confirmDeleteId = null;
          if (this.selectedIndex === 0) this.newNote(cx);
          else if (selectedNote) this.openEditor(selectedNote, cx);
          cx.stop_propagation();
          return;
        }
        if ((rawKey === 'backspace' || rawKey === 'delete') && selectedNote) {
          this.deleteSelected(selectedNote, cx);
          cx.stop_propagation();
        }
      })
      .child(v_flex().size_full()
        .child(h_flex().h(52).flex_none().px(24).gap(12).items_center().bg(t.chrome).border_b(1).border_color(t.border)
          .child(div().w(14).h(16).rounded(3).bg(COLORS[0]).border_t(4).border_color('#d4a72c'))
          .child(div().max_w(240).truncate().text_size(15).font_semibold().child(`便签本 · ${spaceNames.get(this.space?.id) || this.space?.name || '未选择 Space'}`))
          .child(div().px(8).py(2).rounded(10).bg(t.selected).text_color(t.accent).text_size(11).child(`${shown.length} 张`))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(this.message.startsWith('保存失败') || this.message.startsWith('删除失败') ? t.blocked : t.dim)
            .child(this.message || '方向键选择 · Enter 打开 · Backspace 删除 · ⌘N 新建 · Esc 关闭'))
          .child(this.button(t, 'note-spaces', this.showOtherSpaces ? '☑ 显示其他 Space' : '☐ 显示其他 Space', cx => {
            this.showOtherSpaces = !this.showOtherSpaces;
            this.selectedIndex = null; this.selectedNoteId = null; this.revealedRow = null;
            if (this.showOtherSpaces) this.loadOtherSpaceNotes(cx);
            this.handle.focus(); cx.notify();
          }, { primary: this.showOtherSpaces, enabled: !this.editing && !this.loading }))
          .child(this.button(t, 'note-add', '＋ 新便签  ⌘N', cx => this.newNote(cx), { primary: true, enabled: !this.editing }))
          .when(Boolean(this.props.overlay), el => el.child(this.button(t, 'note-close', '关闭', () => closeOverlay(this.props.overlay), { enabled: !this.editing }))))
        .child(v_flex().id('note-grid').flex_1().min_h(0).p(24).gap(GAP).overflow_y_scrollbar().mode('always').track_scroll(this.scroll)
          .children(rows))
        .when(this.loading, el => el.child(div().absolute().inset_0().flex().items_center().justify_center().text_color(t.dim).child('正在读取便签…'))))
      .when(Boolean(this.editing && this.editor), el => el.child(this.editorLayer(t)))
      .when(Boolean(this.confirmDeleteId), el => el.child(this.deleteLayer(t)));
  }
}
