import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as model from '../mods/sticky-notes/model.js';
import { saveNote } from '../mods/sticky-notes/persistence.js';

const source = readFileSync(new URL('../mods/sticky-notes/main.js', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?from ["'][^"']+["'];\n/gm, '')
  .replace('export default class StickyNotes', 'class StickyNotes');

function fixture(overrides = {}) {
  const handlers = new Map(), tasks = [], deleted = [], writes = [];
  function element() {
    let id;
    const proxy = new Proxy({}, { get: (_, key) => (...args) => {
      if (key === 'id') id = args[0];
      else if (key === 'when') { if (args[0]) args[1](proxy); }
      else if (key.startsWith('on_')) handlers.set(`${id}:${key}:${key === 'on_action' ? args[0] : ''}`, args.at(-1));
      return proxy;
    }});
    return proxy;
  }
  const Notes = vm.runInNewContext(source + '\nStickyNotes;', {
    View: class {}, ...model, saveNote, div: element, v_flex: element, h_flex: element,
    theme: () => ({}), settings: () => ({}), spaces: () => [{ id: 'a', name: 'Project A' }],
    closeOverlay: () => assert.fail('Cancel must not close the notepad'), ...overrides,
  });
  const view = new Notes();
  Object.assign(view, {
    notes: [{ id: 'a', space: 'a', path: '/a.txt', text: 'Title\nBody', updated: 1, color: 0 },
      { id: 'b', space: 'b', path: '/b.txt', text: 'Other project', updated: 2, color: 0 }],
    message: '', space: { id: 'a', name: 'Project A' }, props: { overlay: 'notes' }, size: { width: 1000, height: 700 },
    selectedIndex: 1, selectedNoteId: 'a', confirmDeleteId: null, deletingId: null,
    scroll: { scroll_to_item() {} }, handle: { focus() {} }, pendingSaves: new Set(), chain: Promise.resolve(),
    saveNow: async note => deleted.push(note.id), writeIndex: async () => writes.push(model.serializeIndex(view.notes)),
    clearDraft: async () => {},
  });
  const cx = { notify() {}, stop_propagation() {}, spawn(fn) { tasks.push(fn(cx)); } };
  const key = (name, extra = {}) => {
    view.render(cx);
    handlers.get('sticky-notes:on_key_down:')({ key: name, keystroke: name, ...extra }, cx);
  };
  return { view, cx, handlers, tasks, deleted, writes, key };
}

test('Delete requests confirmation, repeat Delete cannot delete, Esc cancels without changing data', () => {
  const f = fixture();
  f.key('backspace');
  assert.equal(f.view.confirmDeleteId, 'a');
  f.key('delete');
  assert.deepEqual(f.deleted, []);
  f.key('escape');
  assert.equal(f.view.confirmDeleteId, null);
  assert.equal(f.view.notes[0].text, 'Title\nBody');
  assert.deepEqual(f.writes, []);
});

test('Enter deletes captured note once after pending saves, preserving another space', async () => {
  const f = fixture();
  let resolve;
  f.view.chain = new Promise(r => { resolve = r; });
  f.key('delete');
  f.view.selectedNoteId = 'b';
  f.key('enter');
  f.key('enter');
  assert.deepEqual(f.deleted, []);
  resolve();
  await Promise.all(f.tasks);
  assert.deepEqual(f.deleted, ['a']);
  assert.equal(f.view.notes[0].id, 'b');
  assert.equal(JSON.parse(f.writes[0])[0].space, 'b');
});

test('outside click and Cancel button cancel; held Enter does not confirm', () => {
  for (const id of ['note-delete-backdrop', 'note-delete-cancel']) {
    const f = fixture();
    f.key('delete'); f.key('enter', { is_held: true });
    assert.equal(f.view.confirmDeleteId, 'a');
    f.handlers.get(`${id}:on_click:`)({}, f.cx);
    assert.equal(f.view.confirmDeleteId, null);
    assert.deepEqual(f.deleted, []);
  }
});

test('confirm button deletes and native Escape action only dismisses the confirmation', async () => {
  const f = fixture();
  f.key('delete'); f.view.render(f.cx);
  f.handlers.get('sticky-notes:on_action:sticky-notes.cancel-delete')({}, f.cx);
  assert.equal(f.view.confirmDeleteId, null);
  f.key('delete'); f.view.render(f.cx);
  f.handlers.get('note-delete-confirm:on_click:')({}, f.cx);
  await Promise.all(f.tasks);
  assert.deepEqual(f.deleted, ['a']);
});

test('failed local save retains text and index; editor cancellation restores editor focus', async () => {
  const f = fixture();
  let focused = false;
  f.view.editor = { blur() {}, focus() { focused = true; } };
  f.view.deleteSelected(f.view.notes[0], f.cx);
  f.view.cancelDelete(f.cx);
  assert.equal(focused, true);
  f.view.editor = null;
  f.view.saveNow = async () => { throw new Error('permission denied'); };
  f.key('delete'); f.key('enter'); await Promise.all(f.tasks);
  assert.equal(f.view.notes[0].text, 'Title\nBody');
  assert.deepEqual(f.writes, []);
  assert.match(f.view.message, /删除失败/);
});

test('confirmation saves the latest editor text before removing the card', async () => {
  const f = fixture();
  const note = f.view.notes[0];
  f.view.editing = note;
  f.view.editor = { value: () => 'Edited title\nLatest body', blur() {}, release() {} };
  let saved;
  f.view.saveNow = async n => { saved = n.text; assert.ok(f.view.notes.includes(n)); };
  f.view.deleteSelected(note, f.cx);
  f.view.confirmDelete(f.cx);
  await Promise.all(f.tasks);
  assert.equal(saved, 'Edited title\nLatest body');
  assert.ok(!f.view.notes.includes(note));
});

test('index write failure keeps the card after saving the local file', async () => {
  const f = fixture();
  f.view.writeIndex = async () => { throw new Error('index write failed'); };
  f.key('delete'); f.key('enter'); await Promise.all(f.tasks);
  assert.equal(f.view.notes.length, 2);
  assert.deepEqual(f.deleted, ['a']);
});

test('blank card removal preserves the prior file and never invokes a file delete', async () => {
  const f = fixture();
  const note = f.view.notes[0];
  note.text = '';
  await Object.getPrototypeOf(f.view).saveNow.call(f.view, note);
  assert.ok(!f.view.notes.includes(note));
  assert.equal(note.path, '/a.txt');
  assert.deepEqual(f.deleted, []);
});

test('save creates the dedicated directory and migrates unchanged legacy files safely', async () => {
  const calls = [], files = new Map([['/a.txt', 'Title\nBody']]);
  const f = fixture({
    exec: async (cmd, args) => { calls.push([cmd, ...args]); return { code: 0 }; },
    readTextFile: async path => files.get(path) ?? null,
    writeTextFile: async (path, text) => { files.set(path, text); },
  });
  f.view.folder = '/Documents/herdr_sticky_notes';
  const note = f.view.notes[0];
  note.created = Date.now(); note.saved = note.text;
  await Object.getPrototypeOf(f.view).saveNow.call(f.view, note);
  assert.deepEqual(calls[0], ['mkdir', '-p', '/Documents/herdr_sticky_notes']);
  assert.ok(note.path.startsWith('/Documents/herdr_sticky_notes/'));
  assert.equal(files.get(note.path), 'Title\nBody');
  assert.equal(JSON.parse(f.writes[0])[0].path, note.path);
});

test('native persistence: unchanged, CAS conflict, safe rename and edited-old-file retention', async () => {
  for (const scenario of ['unchanged', 'conflict', 'rename', 'external-rename', 'index-failure']) {
    const created = new Date(2026, 11, 2).getTime(), folder = '/Documents/herdr_sticky_notes';
    const oldPath = `${folder}/${model.noteFileName('Title\nold', created)}`;
    const old = 'Title\nold';
    const files = new Map([[oldPath, scenario === 'conflict' || scenario === 'external-rename' ? 'external' : old]]);
    const events = [];
    const f = fixture({
      exec: async (cmd, args) => { events.push([cmd, ...args]); if (cmd === 'rm') files.delete(args.at(-1)); return { code: 0 }; },
      readTextFile: async path => files.get(path) ?? null,
      writeTextFile: async (path, text, expected) => {
        events.push(['write', path, expected]);
        if ((files.get(path) ?? null) !== expected) throw new Error('CAS conflict');
        files.set(path, text);
      },
    });
    const note = f.view.notes[0]; Object.assign(note, { created, path: oldPath, saved: old,
      text: ['rename', 'external-rename', 'index-failure'].includes(scenario) ? 'Renamed\nnew' : scenario === 'unchanged' ? old : 'Title\nnew' });
    f.view.folder = folder;
    f.view.writeIndex = async () => { events.push(['index', note.path]); if (scenario === 'index-failure') throw new Error('Index unavailable'); };
    const saving = Object.getPrototypeOf(f.view).saveNow.call(f.view, note);
    if (scenario === 'index-failure') await assert.rejects(saving, /Index unavailable/); else await saving;
    if (scenario === 'unchanged') { assert.deepEqual(events, []); continue; }
    assert.equal(files.get(note.path), note.text);
    assert.ok(events.some(e => e[0] === 'index'));
    if (scenario === 'rename') {
      assert.equal(files.has(oldPath), false);
      assert.ok(events.findIndex(e => e[0] === 'rm') > events.findIndex(e => e[0] === 'index'));
    } else {
      assert.equal(files.get(oldPath), scenario === 'index-failure' ? old : 'external');
      assert.ok(!events.some(e => e[0] === 'rm'));
    }
    if (scenario === 'conflict') assert.match(note.path, / \(2\)\.txt$/);
  }
});

test('native bounded name collisions leave the old file and never publish an unwritten path', async () => {
  const f = fixture({ exec: async () => ({ code: 0 }), readTextFile: async () => 'occupied', writeTextFile: () => assert.fail('must not overwrite existing files') });
  f.view.folder = '/Documents/herdr_sticky_notes';
  const note = f.view.notes[0]; note.created = Date.now(); note.saved = note.text;
  await assert.rejects(Object.getPrototypeOf(f.view).saveNow.call(f.view, note), /创建便签文件/);
  assert.equal(note.path, '/a.txt'); assert.deepEqual(f.writes, []);
});

test('temporary note read failures retain index and draft; retry restores content', async () => {
  const entry = { id: 'a', path: '/a.txt', space: 'a', created: 1, updated: 1, color: 0 };
  let readable = false, cleared = false;
  const f = fixture({
    exec: async () => ({ code: 0 }),
    readTextFile: async path => {
      if (path.endsWith('index.json')) return model.serializeIndex([entry]);
      if (path.endsWith('draft.json')) return JSON.stringify({ id: 'a', text: 'recovered draft' });
      if (!readable) throw new Error('permission denied');
      return 'disk text';
    },
  });
  f.view.stateDir = '/state';
  f.view.clearDraft = async () => { cleared = true; };
  await f.view.load();
  assert.equal(f.view.notes.length, 1);
  assert.match(f.view.notes[0].unavailable, /permission denied/);
  assert.deepEqual(f.writes, []);
  assert.equal(cleared, false);
  const retry = f.view.openEditor.bind(f.view);
  let opened;
  f.view.openEditor = note => { opened = note; };
  readable = true;
  retry(f.view.notes[0], f.cx);
  await Promise.all(f.tasks);
  assert.equal(opened.text, 'recovered draft');
  assert.equal(opened.saved, 'disk text');
  assert.equal(opened.unavailable, null);
});
