// Bounded local draft store for dirty editor buffers. Protects unsaved edits
// if a Mod Pane is closed via the native pane header × button (which bypasses
// JS confirmation and gives close() a 250ms cleanup window).

export const MAX_DRAFTS = 16;
export const MAX_DRAFT_CHARS = 1024 * 1024;

// Native read/writeTextFile caps both old and new text at 1 MiB. Migrate the
// former inline store off the UI thread before using native CAS on its manifest.
export const MIGRATE_DRAFTS_PY = `import fcntl, json, os, sys, tempfile, uuid
directory = sys.argv[1]
os.makedirs(directory, exist_ok=True)
lock = os.open(directory, os.O_RDONLY)
def atomic(path, text):
    fd, tmp = tempfile.mkstemp(prefix='.draft-', dir=directory)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp): os.unlink(tmp)
try:
    fcntl.flock(lock, fcntl.LOCK_EX)
    index = os.path.join(directory, 'drafts.json')
    try:
        with open(index, encoding='utf-8') as f: raw = json.load(f)
    except FileNotFoundError:
        raw = {}
    if raw.get('version') == 2:
        raw = raw.get('entries', {})
    entries = {}
    payload_dir = os.path.join(directory, 'entries')
    os.makedirs(payload_dir, exist_ok=True)
    for key, value in raw.items():
        if not isinstance(value, dict): continue
        if isinstance(value.get('file'), str):
            entries[key] = value
        elif isinstance(value.get('draftText'), str) and isinstance(value.get('savedText'), str):
            if max(len(value['draftText']), len(value['savedText'])) > 1024 * 1024: continue
            name = uuid.uuid4().hex + '.json'
            atomic(os.path.join(payload_dir, name), json.dumps(value, ensure_ascii=True))
            entries[key] = {'file': name, 'updatedAt': value.get('updatedAt', 0)}
    entries = dict(sorted(entries.items(), key=lambda p: p[1].get('updatedAt', 0), reverse=True)[:16])
    atomic(index, json.dumps({'version': 2, 'entries': entries}, ensure_ascii=True))
finally:
    os.close(lock)
`;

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
  if (Object.keys(next).length <= MAX_DRAFTS) return next;
  return normalizeDraftStore(next);
}

export function removeDraft(store, on, absolutePath) {
  const key = draftKey(on, absolutePath);
  if (!store || typeof store !== 'object' || !Object.prototype.hasOwnProperty.call(store, key)) {
    return store && typeof store === 'object' && !Array.isArray(store) ? store : {};
  }
  const next = { ...normalizeDraftStore(store) };
  delete next[key];
  return next;
}

export function lookupRecoverableDraft(store, on, absolutePath, diskText) {
  if (!store || typeof store !== 'object' || Array.isArray(store)) return null;
  const entry = store[draftKey(on, absolutePath)];
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.draftText !== 'string' || typeof entry.savedText !== 'string') return null;
  if (entry.draftText === entry.savedText) return null;
  if (entry.draftText.length > MAX_DRAFT_CHARS || entry.savedText.length > MAX_DRAFT_CHARS) return null;
  if (entry.draftText === diskText) return null;
  return {
    draftText: entry.draftText,
    savedText: entry.savedText,
    matchesDiskBase: entry.savedText === diskText,
    updatedAt: Number(entry.updatedAt) || 0,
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

export function readDraftIndex(raw) {
  const entries = Object.entries(draftIndex(raw))
    .sort((a, b) => (Number(b[1]?.updatedAt) || 0) - (Number(a[1]?.updatedAt) || 0))
    .slice(0, MAX_DRAFTS);
  return Object.fromEntries(entries);
}

export async function readSingleDraftEntry(entry, readEntry) {
  if (!entry || typeof entry !== 'object') return null;
  let value = entry;
  if (typeof entry.file === 'string') {
    try {
      value = JSON.parse(await readEntry(entry.file));
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object') return null;
  if (typeof value.draftText !== 'string' || typeof value.savedText !== 'string') return null;
  if (value.draftText === value.savedText) return null;
  if (value.draftText.length > MAX_DRAFT_CHARS || value.savedText.length > MAX_DRAFT_CHARS) return null;
  return {
    draftText: value.draftText,
    savedText: value.savedText,
    updatedAt: Number(value.updatedAt ?? entry.updatedAt) || 0,
  };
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
