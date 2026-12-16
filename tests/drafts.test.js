import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_DRAFTS,
  upsertDraft,
  removeDraft,
  lookupRecoverableDraft,
} from '../mods/code-search-files/drafts.js';

test('draft store saves, recovers, detects external changes, removes, and bounds count', () => {
  let store = {};
  store = upsertDraft(store, 'dev', '/repo/a.js', 'old', 'edited', 100);
  const hit = lookupRecoverableDraft(store, 'dev', '/repo/a.js', 'old');
  assert.equal(hit.draftText, 'edited');
  assert.equal(hit.matchesDiskBase, true);

  const diverged = lookupRecoverableDraft(store, 'dev', '/repo/a.js', 'changed externally');
  assert.equal(diverged.matchesDiskBase, false);

  // Matching disk content yields no redundant recovery prompt
  assert.equal(lookupRecoverableDraft(store, 'dev', '/repo/a.js', 'edited'), null);

  // Removing or saving identical text clears entry
  store = removeDraft(store, 'dev', '/repo/a.js');
  assert.equal(lookupRecoverableDraft(store, 'dev', '/repo/a.js', 'old'), null);

  // Bounded LRU by updatedAt
  for (let i = 0; i < MAX_DRAFTS + 5; i++) {
    store = upsertDraft(store, null, `/f${i}.txt`, 's', `d${i}`, i + 1);
  }
  assert.equal(Object.keys(store).length, MAX_DRAFTS);
  assert.equal(lookupRecoverableDraft(store, null, '/f0.txt', 's'), null);
  assert.equal(lookupRecoverableDraft(store, null, `/f${MAX_DRAFTS + 4}.txt`, 's')?.draftText, `d${MAX_DRAFTS + 4}`);
});

test('independent draft writers merge and retry CAS without resurrecting deleted drafts', async () => {
  const { persistDraftFiles, draftKey } = await import('../mods/code-search-files/drafts.js');
  let disk = null;
  let first = true, serial = 0;
  const files = new Map();
  const keyA = draftKey(null, '/a'), keyB = draftKey(null, '/b');
  const value = path => upsertDraft({}, null, path, 'saved', 'edited')[draftKey(null, path)];
  const changesA = new Map([[keyA, value('/a')]]), changesB = new Map([[keyB, value('/b')]]);
  const io = { token: () => String(++serial), writeEntry: async (file, text) => files.set(file, text), removeEntry: async file => files.delete(file), read: async () => disk, conflict: e => e.message === 'stale', write: async (text, expected) => {
    if (first) { first = false; await persistDraftFiles(changesB, io); }
    if (disk !== expected) throw new Error('stale');
    disk = text;
  } };
  await persistDraftFiles(changesA, io);
  assert.deepEqual(Object.keys(JSON.parse(disk).entries).sort(), [keyA, keyB]);
  changesA.set(keyA, null);
  await persistDraftFiles(changesA, io);
  changesB.set(keyB, value('/b'));
  await persistDraftFiles(changesB, io);
  assert.deepEqual(Object.keys(JSON.parse(disk).entries), [keyB]);
  assert.equal(changesA.size + changesB.size, 0);
});

test('payload storage migrates legacy entries and writes only the changed large draft', async () => {
  const { persistDraftFiles, readDraftFiles, draftKey } = await import('../mods/code-search-files/drafts.js');
  const large = 'x'.repeat(1024 * 1024);
  let store = {};
  for (let i = 0; i < 16; i++) store = upsertDraft(store, null, `/f${i}`, large, 'y' + large.slice(1), i);
  let disk = JSON.stringify(store), seq = 0;
  const files = new Map(), writes = [];
  const io = { token: () => String(++seq), read: async () => disk, write: async text => { disk = text; },
    writeEntry: async (name, text) => { files.set(name, text); writes.push(name); },
    removeEntry: async name => files.delete(name), conflict: () => false };
  // All legacy entries remain readable even while only one has migrated.
  const changed = draftKey(null, '/f0');
  await persistDraftFiles(new Map([[changed, { ...store[changed], draftText: 'new', updatedAt: 100 }]]), io);
  assert.equal(Object.keys(await readDraftFiles(JSON.parse(disk), async file => files.get(file))).length, 16);
  // Once migrated, normal edits write one payload plus a small manifest.
  await persistDraftFiles(new Map(Object.entries(store)), io);
  writes.length = 0;
  await persistDraftFiles(new Map([[changed, { ...store[changed], draftText: 'latest', updatedAt: 101 }]]), io);
  assert.equal(writes.length, 1);
  assert.ok(disk.length < 4096);
  assert.equal(files.size, 16);
  const restored = await readDraftFiles(JSON.parse(disk), async file => files.get(file));
  assert.equal(restored[changed].draftText, 'latest');
});

test('native migration turns a large legacy store into a bounded manifest without losing payloads', async () => {
  const { MIGRATE_DRAFTS_PY, readDraftFiles } = await import('../mods/code-search-files/drafts.js');
  const fs = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { execFileSync } = await import('node:child_process');
  const dir = await fs.mkdtemp(tmpdir() + '/herdr-draft-migrate-');
  try {
    const legacy = upsertDraft({}, null, '/large', 'a'.repeat(1024 * 1024), 'b'.repeat(1024 * 1024));
    await fs.writeFile(dir + '/drafts.json', JSON.stringify(legacy));
    execFileSync('python3', ['-c', MIGRATE_DRAFTS_PY, dir]);
    const manifest = await fs.readFile(dir + '/drafts.json', 'utf8');
    assert.ok(manifest.length < 1024);
    const restored = await readDraftFiles(JSON.parse(manifest), file => fs.readFile(dir + '/entries/' + file, 'utf8'));
    assert.deepEqual(restored, legacy);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('readDraftIndex and readSingleDraftEntry support lazy single-entry draft loading', async () => {
  const { readDraftIndex, readSingleDraftEntry, draftKey } = await import('../mods/code-search-files/drafts.js');
  const k1 = draftKey(null, '/a.js');
  const k2 = draftKey(null, '/b.js');
  const raw = {
    version: 2,
    entries: {
      [k1]: { file: 'a1.json', updatedAt: 10 },
      [k2]: { file: 'b2.json', updatedAt: 20 },
    },
  };
  const reads = [];
  const index = readDraftIndex(raw);
  assert.deepEqual(Object.keys(index), [k2, k1]);
  const loaded = await readSingleDraftEntry(index[k1], async file => {
    reads.push(file);
    return JSON.stringify({ draftText: 'edited', savedText: 'orig', updatedAt: 10 });
  });
  assert.deepEqual(reads, ['a1.json']);
  assert.equal(loaded.draftText, 'edited');
  assert.equal(loaded.savedText, 'orig');
});
