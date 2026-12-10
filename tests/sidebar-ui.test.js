import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compactSpacesHeight,
  spaceDisplayName,
  spaceIconSpec,
  spaceLeadingEmoji,
  SPACES_DIVIDER_PX,
  SPACES_HEADER_PX,
  SPACES_MAX_PX,
  SPACES_MIN_PX,
  SPACES_PADDING_PX,
  SPACES_ROW_PX,
} from '../mods/compact-spaces/sizing.js';
import { buildShortcutGroups } from '../mods/remote-status/shortcuts-data.js';

test('compactSpacesHeight accounts for machine dividers while staying within bounds', () => {
  assert.equal(compactSpacesHeight(0, false, 0), SPACES_MIN_PX);
  assert.equal(
    compactSpacesHeight(5, false, 3),
    SPACES_HEADER_PX + 5 * SPACES_ROW_PX + 3 * SPACES_DIVIDER_PX + SPACES_PADDING_PX,
  );
  assert.equal(compactSpacesHeight(40, false, 10), SPACES_MAX_PX);
});

test('spaceIconSpec selects backgroundless outline SVGs and bare emojis without colored tiles', () => {
  assert.deepEqual(spaceIconSpec({ name: 'worktree' }, { branch: 'feat' }, '└─'), {
    kind: 'svg',
    path: 'mods/workspace-chrome/branch.svg',
    size: 13,
  });
  assert.deepEqual(spaceIconSpec({ name: '🚀 deploy' }, { branch: 'main' }, null), {
    kind: 'emoji',
    glyph: '🚀',
  });
  assert.deepEqual(spaceIconSpec({ name: '~' }, null, null), {
    kind: 'svg',
    path: 'mods/compact-spaces/space-home.svg',
    size: 14,
  });
  assert.deepEqual(spaceIconSpec({ name: 'herdr_mods' }, { name: 'herdr_mods', branch: 'main' }, null), {
    kind: 'svg',
    path: 'mods/compact-spaces/space-repo.svg',
    size: 14,
  });
  assert.deepEqual(spaceIconSpec({ name: 'dev space 上线', branch: 'feat' }, null, null), {
    kind: 'svg',
    path: 'mods/compact-spaces/space-repo.svg',
    size: 14,
  });
  assert.deepEqual(spaceIconSpec({ name: 'scratch' }, null, null), {
    kind: 'svg',
    path: 'mods/compact-spaces/space-folder.svg',
    size: 14,
  });
});

test('spaceDisplayName trims leading emoji when icon already renders it', () => {
  assert.equal(spaceLeadingEmoji('🚀 deploy'), '🚀');
  assert.equal(spaceDisplayName('🚀 deploy'), 'deploy');
  assert.equal(spaceDisplayName('🚀'), '🚀');
  assert.equal(spaceDisplayName('搜索样本合并'), '搜索样本合并');
  assert.equal(spaceDisplayName('herdr_mods'), 'herdr_mods');
});

test('buildShortcutGroups documents all key Herdr Mods shortcuts for macOS and non-macOS', () => {
  const macGroups = buildShortcutGroups(true);
  const macKeys = macGroups.flatMap(g => g.items.map(i => i.keys.join('')));
  for (const expected of ['⌘⇧F', '⌘P', '⌥⌘P', '⌘⇧E', '⌘⇧N', '⌘⇧G', '⌘⇧\\', '⌘F', '⌘S', '⌘L', 'hopen', 'hget']) {
    assert.ok(macKeys.includes(expected), `missing mac shortcut ${expected}`);
  }
  const linuxGroups = buildShortcutGroups(false);
  const linuxKeys = linuxGroups.flatMap(g => g.items.map(i => i.keys.join('+')));
  assert.ok(linuxKeys.includes('Ctrl+Shift+F'));
  assert.ok(linuxKeys.includes('Alt+Ctrl+P'));
});
