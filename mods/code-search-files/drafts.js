// Bounded local draft store for dirty editor buffers. Protects unsaved edits
// if a Mod Pane is closed via the native pane header × button (which bypasses
// JS confirmation and gives close() a 250ms cleanup window).

export const MAX_DRAFTS = 16;
export const MAX_DRAFT_CHARS = 1024 * 1024;

export function draftKey(on, absolutePath) {
  return `${on ?? ''}\0${absolutePath ?? ''}`;
}

export function normalizeDraftStore(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries = [];
  for (const [key, value] of Object.entries(raw)) {
    if (!key || !value || typeof value !== 'object') continue;
    if (typeof value.draftText !== 'string' || typeof value.savedText !== 'string') continue;
    if (value.draftText === value.savedText) continue;
    if (value.draftText.length > MAX_DRAFT_CHARS || value.savedText.length > MAX_DRAFT_CHARS) continue;
    entries.push([key, {
      draftText: value.draftText,
      savedText: value.savedText,
      updatedAt: Number(value.updatedAt) || 0,
    }]);
  }
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  return Object.fromEntries(entries.slice(0, MAX_DRAFTS));
}

export function upsertDraft(store, on, absolutePath, savedText, draftText, now = Date.now()) {
  const next = { ...normalizeDraftStore(store) };
  const key = draftKey(on, absolutePath);
  if (!absolutePath || typeof draftText !== 'string' || typeof savedText !== 'string'
    || draftText === savedText || draftText.length > MAX_DRAFT_CHARS) {
    delete next[key];
    return next;
  }
  next[key] = { draftText, savedText, updatedAt: now };
  return normalizeDraftStore(next);
}

export function removeDraft(store, on, absolutePath) {
  const next = { ...normalizeDraftStore(store) };
  delete next[draftKey(on, absolutePath)];
  return next;
}

export function lookupRecoverableDraft(store, on, absolutePath, diskText) {
  const entry = normalizeDraftStore(store)[draftKey(on, absolutePath)];
  if (!entry) return null;
  if (entry.draftText === diskText) return null;
  return {
    draftText: entry.draftText,
    savedText: entry.savedText,
    matchesDiskBase: entry.savedText === diskText,
    updatedAt: entry.updatedAt,
  };
}

function draftIndex(raw) {
  if (raw?.version === 2 && raw.entries && typeof raw.entries === 'object') {
    return Object.fromEntries(Object.entries(raw.entries).filter(([, v]) =>
      v && ((typeof v.file === 'string' && /^[a-zA-Z0-9-]+\.json$/.test(v.file))
        || (typeof v.draftText === 'string' && typeof v.savedText === 'string'))));
  }
  return normalizeDraftStore(raw);
}

export async function readDraftFiles(raw, readEntry) {
  const entries = Object.entries(draftIndex(raw)).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, MAX_DRAFTS);
  const loaded = await Promise.all(entries.map(async ([key, value]) => {
    try { return [key, value.file ? JSON.parse(await readEntry(value.file)) : value]; }
    catch { return [key, null]; }
  }));
  return normalizeDraftStore(Object.fromEntries(loaded));
}

const pendingPayloads = new WeakMap();

// Immutable payloads keep ordinary edits proportional to the changed file.
// Only the small manifest participates in cross-pane CAS. Legacy inline entries
// remain readable and migrate as their files are edited.
export async function persistDraftFiles(changes, { read, write, writeEntry, removeEntry, token, conflict }) {
  const edits = new Map(changes), payloads = new Map();
  for (const [key, value] of edits) if (value !== null) {
    let file = pendingPayloads.get(value);
    if (!file) {
      file = `${token()}.json`;
      await writeEntry(file, JSON.stringify(value));
      pendingPayloads.set(value, file);
    }
    payloads.set(key, { file, updatedAt: value.updatedAt });
  }
  for (let attempt = 0; ; attempt++) {
    const expected = await read();
    const previous = draftIndex(expected === null ? {} : JSON.parse(expected));
    const entries = { ...previous };
    for (const [key, value] of edits) {
      if (changes.get(key) !== value) continue;
      if (value === null) delete entries[key]; else entries[key] = payloads.get(key);
    }
    const bounded = Object.fromEntries(Object.entries(entries).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, MAX_DRAFTS));
    try { await write(JSON.stringify({ version: 2, entries: bounded }), expected); }
    catch (error) { if (attempt >= 3 || !conflict(error)) throw error; else continue; }
    for (const [key, value] of edits) if (changes.get(key) === value) changes.delete(key);
    for (const value of edits.values()) if (value) pendingPayloads.delete(value);
    const kept = new Set(Object.values(bounded).map(v => v.file).filter(Boolean));
    const stale = new Set([...Object.values(previous), ...payloads.values()].map(v => v.file).filter(file => file && !kept.has(file)));
    await Promise.all([...stale].map(file => removeEntry(file).catch(() => {})));
    return;
  }
}
