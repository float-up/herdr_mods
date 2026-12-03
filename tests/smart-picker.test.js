import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionLabel } from '../mods/session-agents/names.js';
import { describeTab, folderDisplayName } from '../mods/smart-picker/tab-label.js';
import {
  compactSpacesHeight,
  SPACES_HEADER_PX,
  SPACES_MAX_PX,
  SPACES_MIN_PX,
  SPACES_PADDING_PX,
  SPACES_ROW_PX,
} from '../mods/compact-spaces/sizing.js';

test('folderDisplayName extracts basename and collapses home directory', () => {
  assert.equal(folderDisplayName('/Users/bytedance/workspace/herdr_mods'), 'herdr_mods');
  assert.equal(folderDisplayName('/cloudide/workspace/aweme_rank/'), 'aweme_rank');
  assert.equal(folderDisplayName('/Users/bytedance'), '~');
  assert.equal(folderDisplayName('/home/byteide'), '~');
  assert.equal(folderDisplayName('/'), '/');
  assert.equal(folderDisplayName(''), '');
});

test('describeTab shows folder name for auto-numbered shell tabs and preserves manual names', () => {
  const space = { id: 'sp1', name: 'herdr_mods', folder: '/Users/bytedance/workspace/herdr_mods' };
  const raw = new Map([['t2v', { address: 't2v', cwd: '/Users/bytedance/workspace/herdr_mods/scripts', foreground: { name: 'zsh' } }]]);
  const autoTab = describeTab(
    space,
    { id: 'tb1', name: '2', named: false },
    [],
    [{ tab: 'tb1', terminal: 't2v', focused: true, cwd: '/Users/bytedance/workspace/herdr_mods/scripts', program: { name: 'zsh' } }],
    raw,
    0,
    null,
    sessionLabel,
  );
  assert.equal(autoTab.displayName, 'scripts');
  assert.equal(autoTab.detail, 'zsh');
  assert.ok(autoTab.searchText.includes('scripts'));

  const namedTab = describeTab(
    space,
    { id: 'tb2', name: 'Build Logs', named: true },
    [],
    [{ tab: 'tb2', terminal: 't2v', focused: true, cwd: '/Users/bytedance/workspace/herdr_mods/scripts', program: { name: 'zsh' } }],
    raw,
    0,
    null,
    sessionLabel,
  );
  assert.equal(namedTab.displayName, 'Build Logs');
  assert.equal(namedTab.detail, 'scripts · zsh');
});

test('describeTab shows live session titles for agy and codex agent tabs', () => {
  const space = { id: 'sp1', name: 'EB 入图', folder: '/cloudide/workspace/recomate_operators' };
  const raw = new Map([
    ['t2m', { address: 't2m', created_ms: 1, title: '', labels: { 'herdr.session-title': 'UI Adjustments And Tab Naming', 'herdr.session-id': 'session-a', 'herdr.session-owner': '1:' }, report: { app: 'antigravity', state: 'working', msg: '1. 调整下 UI' } }],
    ['box/t5', { address: 'box/t5', created_ms: 2, title: '[ . ] 1202user_sharek | recomate_operators' }],
  ]);

  const agyMeta = describeTab(
    space,
    { id: 'tb-agy', name: '1', named: false },
    [{ address: 't2m', app: 'antigravity', title: '', program: { key: 'antigravity', name: 'Antigravity' } }],
    [{ tab: 'tb-agy', terminal: 't2m', focused: true, cwd: '/Users/bytedance/workspace/herdr_mods' }],
    raw,
    1,
    new Map(),
    sessionLabel,
  );
  assert.equal(agyMeta.displayName, 'UI Adjustments And Tab Naming');
  assert.equal(agyMeta.detail, 'Antigravity  +1');
  assert.ok(agyMeta.searchText.includes('ui adjustments and tab naming'));

  const codexMeta = describeTab(
    space,
    { id: 'tb-codex', name: '2', named: false },
    [{ address: 'box/t5', app: 'codex', title: '', program: { key: 'codex', name: 'Codex' } }],
    [{ tab: 'tb-codex', terminal: 'box/t5', focused: true, cwd: '/cloudide/workspace/recomate_operators' }],
    raw,
    0,
    new Map(),
    sessionLabel,
  );
  assert.equal(codexMeta.displayName, '1202user_sharek | recomate_operators');
  assert.equal(codexMeta.detail, 'Codex');
});

test('compactSpacesHeight tightly fits item count within bounds', () => {
  assert.equal(compactSpacesHeight(0, false), SPACES_MIN_PX);
  assert.equal(compactSpacesHeight(5, false), SPACES_HEADER_PX + 5 * SPACES_ROW_PX + SPACES_PADDING_PX);
  assert.equal(compactSpacesHeight(50, false), SPACES_MAX_PX);
});
