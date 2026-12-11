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

// Apply only this copy's edits to the latest disk snapshot. Native CAS makes
// overlapping copies retry instead of replacing one another's recovery data.
export async function persistDraftChanges(changes, { read, write, conflict }) {
  const edits = new Map(changes);
  for (let attempt = 0; ; attempt++) {
    const expected = await read();
    const store = normalizeDraftStore(expected === null ? {} : JSON.parse(expected));
    for (const [key, value] of edits) {
      if (changes.get(key) !== value) continue;
      if (value === null) delete store[key];
      else store[key] = value;
    }
    const next = normalizeDraftStore(store);
    try {
      await write(JSON.stringify(next), expected);
      for (const [key, value] of edits) if (changes.get(key) === value) changes.delete(key);
      return next;
    } catch (error) {
      if (attempt >= 3 || !conflict(error)) throw error;
    }
  }
}
