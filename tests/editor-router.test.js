import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EDITOR_MOD,
  OPEN_REQUEST_KEY,
  openInEditor,
  closeEditorInTab,
  isEditorOpenInTab,
  toggleFilesPanelInTab,
  toggleExplorerInTab,
} from '../mods/code-search-files/editor-router.js';

function makeApi({ spaces, panes, focused, layout }) {
  const calls = [];
  const sharedWrites = [];
  return {
    calls,
    sharedWrites,
    spaces: () => spaces,
    panes: () => panes,
    focused: () => focused,
    layout: () => layout ?? null,
    run: (name, args) => calls.push({ name, args }),
    setShared: (key, value) => sharedWrites.push({ key, value }),
  };
}

test('openInEditor splits right beside source terminal when no editor pane exists in target tab', () => {
  const api = makeApi({
    spaces: [{ id: 'box/sp1', machine: 'box', folder: '/repo', active: true, tabs: [{ id: 'box/t1', active: true }] }],
    panes: [{ pane: 'box/p1', tab: 'box/t1', terminal: 'box/term1', cwd: '/repo/src', focused: true }],
    focused: { space: 'box/sp1', tab: 'box/t1', pane: 'box/p1', cwd: '/repo/src' },
  });

  const res = openInEditor({
    id: 'req-1',
    space: 'box/sp1',
    tab: 'box/t1',
    pane: 'box/p1',
    on: 'box',
    cwd: '/repo',
    path: '/repo/src/app.cc',
    line: 42,
    column: 7,
  }, api);

  assert.equal(res.ok, true);
  assert.equal(res.mode, 'split-pane');
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].name, 'pane.split');
  assert.equal(api.calls[0].args.direction, 'right');
  assert.equal(api.calls[0].args.pane, 'box/p1');
  assert.equal(api.calls[0].args.mod, EDITOR_MOD);
  assert.equal(api.calls[0].args.props.initialRequest.path, '/repo/src/app.cc');
  assert.equal(api.calls[0].args.props.initialRequest.line, 42);
  assert.equal(api.calls[0].args.props.initialRequest.column, 7);
});

test('openInEditor reuses existing editor pane in target tab and honors focus:false (hopen -k)', () => {
  const api = makeApi({
    spaces: [{ id: 'sp1', machine: null, folder: '/repo', active: true, tabs: [{ id: 't1', active: true }] }],
    panes: [
      { pane: 'p-term', tab: 't1', terminal: 'term1', cwd: '/repo', focused: true },
      { pane: 'p-ed', tab: 't1', mod: EDITOR_MOD, focused: false },
    ],
    focused: { space: 'sp1', tab: 't1', pane: 'p-term', cwd: '/repo' },
  });

  const resKeep = openInEditor({
    id: 'req-keep',
    space: 'sp1',
    tab: 't1',
    path: '/repo/a.js',
    line: 10,
    focus: false,
  }, api);

  assert.equal(resKeep.mode, 'reuse-pane');
  assert.equal(api.sharedWrites.length, 1);
  assert.equal(api.sharedWrites[0].key, OPEN_REQUEST_KEY);
  assert.equal(api.sharedWrites[0].value.targetPane, 'p-ed');
  assert.equal(api.sharedWrites[0].value.focus, false);
  // Must not steal focus from terminal on hopen -k
  assert.equal(api.calls.filter(c => c.name === 'pane.focus').length, 0);

  // On initial split with focus:false, returns focus to source pane
  const api2 = makeApi({
    spaces: [{ id: 'sp1', machine: null, folder: '/repo', active: true, tabs: [{ id: 't1', active: true }] }],
    panes: [{ pane: 'p-term', tab: 't1', terminal: 'term1', cwd: '/repo', focused: true }],
    focused: { space: 'sp1', tab: 't1', pane: 'p-term', cwd: '/repo' },
  });
  openInEditor({ id: 'req-k2', space: 'sp1', tab: 't1', pane: 'p-term', path: '/repo/b.js', focus: false }, api2);
  assert.deepEqual(api2.calls.map(c => c.name), ['pane.split', 'pane.focus']);
  assert.equal(api2.calls[1].args.pane, 'p-term');
});

test('openInEditor switches inactive space/tab and supports standalone tab mode without layout coupling', () => {
  const api = makeApi({
    spaces: [
      { id: 'sp-other', machine: null, active: true, tabs: [{ id: 't-other', active: true }] },
      { id: 'sp-target', machine: 'dev', active: false, tabs: [{ id: 't-a', active: true }, { id: 't-b', active: false }] },
    ],
    panes: [{ pane: 'p-b', tab: 't-b', terminal: 'dev/t9', cwd: '/work' }],
    focused: { space: 'sp-other', tab: 't-other', pane: null },
  });

  const res = openInEditor({
    id: 'req-tab',
    space: 'sp-target',
    tab: 't-b',
    path: '/work/main.py',
    openAsTab: true,
  }, api);

  assert.equal(res.mode, 'tab');
  assert.deepEqual(api.calls.map(c => c.name), ['space.select', 'tab.select', 'tab.new']);
  assert.equal(api.calls[2].args.mod, EDITOR_MOD);
  assert.equal(api.calls[2].args.name, 'main.py');
});

test('closeEditorInTab routes close to existing editor pane and falls back to legacy panel if absent', () => {
  const api = makeApi({
    spaces: [{ id: 'sp1', active: true, tabs: [{ id: 't1', active: true }] }],
    panes: [
      { pane: 'p1', tab: 't1', terminal: 't1' },
      { pane: 'p-ed', tab: 't1', mod: EDITOR_MOD },
    ],
    focused: { space: 'sp1', tab: 't1', pane: 'p1' },
  });
  const r1 = closeEditorInTab({ id: 'c1', space: 'sp1', tab: 't1' }, api);
  assert.equal(r1.mode, 'close-pane');
  assert.equal(api.sharedWrites[0].value.action, 'close');
  assert.equal(api.sharedWrites[0].value.targetPane, 'p-ed');

  const apiLegacy = makeApi({
    spaces: [{ id: 'sp1', active: true, tabs: [{ id: 't1', active: true }] }],
    panes: [{ pane: 'p1', tab: 't1', terminal: 't1' }],
    focused: { space: 'sp1', tab: 't1', pane: 'p1' },
    layout: { id: 'root', children: [{ id: 'panel', hidden: false }] },
  });
  const r2 = closeEditorInTab({ id: 'c2' }, apiLegacy);
  assert.equal(r2.mode, 'hide-legacy-panel');
  assert.deepEqual(apiLegacy.calls, [{ name: 'layout.hide', args: { id: 'panel' } }]);
});

test('toggleFilesPanelInTab opens split explorer when absent, closes pane when present, and hides legacy drawer', () => {
  const api = makeApi({
    spaces: [{ id: 'sp1', machine: null, folder: '/proj', active: true, tabs: [{ id: 't1', active: true }] }],
    panes: [{ pane: 'p1', tab: 't1', terminal: 'term1', cwd: '/proj', focused: true }],
    focused: { space: 'sp1', tab: 't1', pane: 'p1', cwd: '/proj' },
    layout: {
      id: 'root',
      children: [{ id: 'panel', hidden: false, children: [{ id: 'panel-body', active: 'files' }] }],
    },
  });
  assert.equal(isEditorOpenInTab(api), false);
  const openRes = toggleFilesPanelInTab(api);
  assert.equal(openRes.mode, 'split-pane');
  assert.deepEqual(api.calls[0], { name: 'layout.hide', args: { id: 'panel' } });
  assert.equal(api.calls[1].name, 'pane.split');
  assert.equal(api.calls[1].args.props.initialRequest.kind, 'dir');
  assert.equal(api.calls[1].args.props.initialRequest.restoreSession, true);
  assert.equal(api.calls[1].args.props.showTree, true);

  const api2 = makeApi({
    spaces: [{ id: 'sp1', machine: null, folder: '/proj', active: true, tabs: [{ id: 't1', active: true }] }],
    panes: [
      { pane: 'p1', tab: 't1', terminal: 'term1', cwd: '/proj' },
      { pane: 'p-ed', tab: 't1', mod: EDITOR_MOD },
    ],
    focused: { space: 'sp1', tab: 't1', pane: 'p1', cwd: '/proj' },
  });
  assert.equal(isEditorOpenInTab(api2), true);
  assert.equal(toggleExplorerInTab, toggleFilesPanelInTab);
  const closeRes = toggleFilesPanelInTab(api2);
  assert.equal(closeRes.mode, 'close-pane');
  assert.equal(closeRes.pane, 'p-ed');
  assert.equal(api2.sharedWrites[0].key, OPEN_REQUEST_KEY);
  assert.equal(api2.sharedWrites[0].value.action, 'close');
  assert.equal(api2.sharedWrites[0].value.targetPane, 'p-ed');
  assert.equal(api2.calls.length, 0);
});
