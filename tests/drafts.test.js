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
  const { persistDraftChanges, draftKey } = await import('../mods/code-search-files/drafts.js');
  let disk = null;
  let first = true;
  const keyA = draftKey(null, '/a'), keyB = draftKey(null, '/b');
  const value = path => upsertDraft({}, null, path, 'saved', 'edited')[draftKey(null, path)];
  const changesA = new Map([[keyA, value('/a')]]), changesB = new Map([[keyB, value('/b')]]);
  const io = { read: async () => disk, conflict: e => e.message === 'stale', write: async (text, expected) => {
    if (first) { first = false; await persistDraftChanges(changesB, io); }
    if (disk !== expected) throw new Error('stale');
    disk = text;
  } };
  await persistDraftChanges(changesA, io);
  assert.deepEqual(Object.keys(JSON.parse(disk)).sort(), [keyA, keyB]);
  changesA.set(keyA, null);
  await persistDraftChanges(changesA, io);
  changesB.set(keyB, value('/b'));
  await persistDraftChanges(changesB, io);
  assert.deepEqual(Object.keys(JSON.parse(disk)), [keyB]);
  assert.equal(changesA.size + changesB.size, 0);
});
