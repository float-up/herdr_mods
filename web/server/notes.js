import { writeFile, mkdir, rename, open, unlink } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { saveNote } from '../../mods/sticky-notes/persistence.js';
const sha = text => createHash('sha256').update(text).digest('hex');
const MAX_TEXT = 128 * 1024;
async function bounded(path, limit = MAX_TEXT) {
  const file = await open(path, 'r');
  try {
    const info = await file.stat(); if (!info.isFile() || info.size > limit) throw new Error('便签文件过大或不是普通文件');
    const data = Buffer.alloc(limit + 1); const { bytesRead } = await file.read(data, 0, data.length, 0);
    if (bytesRead > limit) throw new Error('便签文件过大'); return data.subarray(0, bytesRead).toString('utf8');
  } finally { await file.close(); }
}
export class Notes {
  constructor({ stateDir = join(process.env.HERDR_APP_HOME || join(homedir(), '.config/herdr-app'), 'data/sticky-notes-web'), folder = join(homedir(), 'Documents/herdr_sticky_notes') } = {}) {
    this.stateDir = stateDir; this.folder = folder; this.chain = Promise.resolve();
  }
  call(op, params) {
    const job = this.chain.catch(() => {}).then(() => this.operation(op, params)); this.chain = job; return job;
  }
  async index() {
    try { return JSON.parse(await bounded(join(this.stateDir, 'index.json'), 2 * 1024 * 1024)); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  async persist(index) {
    await mkdir(this.stateDir, { recursive: true, mode: 0o700 });
    const tmp = join(this.stateDir, `index-${randomUUID()}.tmp`);
    await writeFile(tmp, JSON.stringify(index), { mode: 0o600, flag: 'wx' }); await rename(tmp, join(this.stateDir, 'index.json'));
  }
  async writeNote(path, text, expected) {
    if (expected === null) {
      await writeFile(path, text, { flag: 'wx', mode: 0o600 });
      return;
    }
    const check = async () => {
      let current;
      try { current = await bounded(path); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (current === undefined || sha(current) !== expected) throw Object.assign(new Error('便签已被外部修改'), { code: 'CONFLICT' });
    };
    await check();
    const tmp = join(this.folder, `.herdr-note-${randomUUID()}`);
    try {
      await writeFile(tmp, text, { mode: 0o600, flag: 'wx' });
      await check();
      await rename(tmp, path);
    } finally { await unlink(tmp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  }
  async operation(op, params) {
    const index = await this.index();
    if (op === 'notes.list') {
      const result = [];
      let bytes = 0;
      for (const note of index.filter(n => n.space === params.space)) {
        try { const text = await bounded(join(this.folder, note.name)); result.push({ ...note, text, sha: sha(text) }); }
        catch { result.push({ ...note, text: '', unavailable: true }); }
        bytes += Buffer.byteLength(JSON.stringify(result.at(-1)));
        if (bytes > 1024 * 1024) { result.pop(); return { notes: result, folder: this.folder, limited: true }; }
      }
      return { notes: result, folder: this.folder };
    }
    if (typeof params.text !== 'string' || Buffer.byteLength(params.text) > MAX_TEXT) throw new Error('便签最多 128 KiB');
    if (typeof params.space !== 'string' || !params.space || params.space.length > 256) throw new Error('便签需要所属 Space');
    let note = index.find(n => n.id === params.id);
    if (params.id && !note) throw new Error('便签已被移除，请重新打开便签本');
    if (!note && index.length >= 300) throw new Error('最多 300 张便签');
    const isNew = !note;
    if (isNew) note = { id: randomUUID(), created: Date.now(), space: params.space, name: null };
    if (!params.text.trim()) {
      // Empty cards do not erase previous files. Removing a card only removes the index.
      if (op === 'notes.remove' && !isNew) await this.persist(index.filter(n => n.id !== note.id));
      return { ...note, text: '', sha: params.expected };
    }
    const draft = { ...note, path: note.name ? join(this.folder, note.name) : null,
      text: params.text, saved: params.expected };
    await saveNote(draft, {
      folder: this.folder,
      ensureFolder: () => mkdir(this.folder, { recursive: true }),
      read: bounded,
      write: (path, text, expected) => this.writeNote(path, text, expected),
      removeBlank: async () => {}, // Empty-card index policy remains in operation().
      unchanged: () => false, // A SHA token is not native saved text; always persist index operations.
      retryUpdate: error => error.code === 'CONFLICT',
      retryCreate: error => error.code === 'EEXIST',
      attempts: 9999,
      createError: '无法生成便签文件名',
      persist: async () => {
        note.name = basename(draft.path); note.updated = draft.updated;
        if (isNew && !index.includes(note)) index.push(note);
        await this.persist(op === 'notes.remove' ? index.filter(n => n.id !== note.id) : index);
      },
      // Web retains old files on rename; never inject native removePrevious here.
    });
    return { ...note, text: params.text, sha: sha(params.text), path: join(this.folder, basename(note.name)) };
  }
}
