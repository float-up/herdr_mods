import { writeFile, mkdir, rename, open } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { noteFileName } from '../../mods/sticky-notes/model.js';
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
    await mkdir(this.folder, { recursive: true });
    let canUpdate = false;
    if (note.name && note.name === noteFileName(params.text, note.created)) {
      try { canUpdate = sha(await bounded(join(this.folder, note.name))) === params.expected; } catch { /* Save separately. */ }
    }
    if (canUpdate) {
      const path = join(this.folder, note.name), tmp = join(this.folder, `.herdr-note-${randomUUID()}`);
      await writeFile(tmp, params.text, { mode: 0o600, flag: 'wx' });
      // Retain the original if another editor saved during the write.
      if (sha(await bounded(path)) !== params.expected) {
        const conflictName = noteFileName(params.text, note.created, Date.now());
        await rename(tmp, join(this.folder, conflictName)); note.name = conflictName;
      } else await rename(tmp, path);
    } else {
      let written = false;
      for (let attempt = 1; attempt < 10000; attempt++) {
        const name = noteFileName(params.text, note.created, attempt);
        try { await writeFile(join(this.folder, name), params.text, { flag: 'wx', mode: 0o600 }); note.name = name; written = true; break; }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
      }
      if (!written) throw new Error('无法生成便签文件名');
    }
    note.updated = Date.now();
    if (isNew) index.push(note);
    await this.persist(op === 'notes.remove' ? index.filter(n => n.id !== note.id) : index);
    return { ...note, text: params.text, sha: sha(params.text), path: join(this.folder, basename(note.name)) };
  }
}
