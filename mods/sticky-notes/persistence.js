import { dirName, nameMatches, noteFileName } from './model.js';

/** Shared persistence workflow; no GPUI, Node, timers or global filesystem access.
 * The caller serializes saves and supplies storage/index operations. `saved` is
 * the adapter's expected-version token (native text, web SHA-256 before saving).
 * removePrevious is optional: the web keeps old named files; native cleans up
 * unchanged renamed files only AFTER the new index is durable.
 */
export async function saveNote(note, {
  folder, removeBlank, ensureFolder, read, write, persist,
  removePrevious, now = Date.now, attempts = 50,
  unchanged = (text, saved) => text === saved,
  retryUpdate = () => true, retryCreate = () => true,
  createError = '无法在 ~/Documents/herdr_sticky_notes 中创建便签文件',
}) {
  const text = note.text ?? '';
  if (!text.trim()) { await removeBlank(note); return; }
  const inFolder = note.path && dirName(note.path) === folder;
  if (inFolder && unchanged(text, note.saved) && nameMatches(note.path, text, note.created)) return;
  await ensureFolder();
  note.updated = now();
  if (inFolder && nameMatches(note.path, text, note.created)) {
    try {
      await write(note.path, text, note.saved);
      note.saved = text;
      await persist();
      return;
    } catch (error) {
      if (!retryUpdate(error)) throw error;
      // Preserve the original native fallback semantics, including index errors.
      note.path = null; note.saved = null;
    }
  }
  const previous = note.path ? { path: note.path, saved: note.saved } : null;
  let written = null;
  for (let attempt = 1; attempt <= attempts && !written; attempt++) {
    const path = `${folder}/${noteFileName(text, note.created, attempt)}`;
    if (previous && path === previous.path) continue;
    if (await read(path).catch(() => null) != null) continue;
    try { await write(path, text, null); written = path; }
    catch (error) { if (!retryCreate(error)) throw error; }
  }
  if (!written) throw new Error(createError);
  note.path = written; note.saved = text;
  await persist();
  if (previous && removePrevious) {
    const current = await read(previous.path).catch(() => null);
    if (current === previous.saved) await removePrevious(previous.path).catch(() => null);
  }
}
