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
import {
  LOCAL_MACHINE_KEY,
  MACHINE_ALIASES_STORAGE_KEY,
  loadStoredMachineAliases,
  machineAliasOf,
  machineCopyValue,
  machineDisplayName,
  machineTooltipName,
  persistMachineAliases,
  setMachineAlias,
} from '../mods/compact-spaces/machine-aliases.js';
import {
  activeTabAccentStyle,
  agentBadgeStyle,
  isDarkTheme,
  resolveAgentColor,
  resolveSpaceColor,
  spaceRowStyle,
  withAlpha,
} from '../mods/compact-spaces/theme-palette.js';
import {
  AGENT_SPACE_ORDER_SHARED_KEY,
  AGENT_SPACE_ORDER_STORAGE_KEY,
  LOCAL_MACHINE_ORDER_KEY,
  MACHINE_ORDER_SHARED_KEY,
  MACHINE_ORDER_STORAGE_KEY,
  applyOrder,
  loadStoredOrder,
  machineOrderKey,
  normalizeOrderList,
  persistStoredOrder,
  readSharedOrder,
  reorderKeys,
  saveSharedOrder,
} from '../mods/compact-spaces/group-order.js';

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
  for (const expected of ['⌘⇧F', '⌘P', '⌥⌘P', '⌘⇧E', '⌘⇧N', '⌘⇧G', '⌘⇧\\', '⌘F', '⌘S', '⌘L', '⌘E', 'hopen', 'hget']) {
    assert.ok(macKeys.includes(expected), `missing mac shortcut ${expected}`);
  }
  const linuxGroups = buildShortcutGroups(false);
  const linuxKeys = linuxGroups.flatMap(g => g.items.map(i => i.keys.join('+')));
  assert.ok(linuxKeys.includes('Ctrl+Shift+F'));
  assert.ok(linuxKeys.includes('Alt+Ctrl+P'));
});

test('machine alias helpers resolve remote and local aliases with fallback and persistence', () => {
  let aliases = {};
  aliases = setMachineAlias(aliases, 'cloudide-ws17c5b57903324621', '  研发机 A  ');
  aliases = setMachineAlias(aliases, null, 'MacBook Pro');
  assert.deepEqual(aliases, {
    'cloudide-ws17c5b57903324621': '研发机 A',
    [LOCAL_MACHINE_KEY]: 'MacBook Pro',
  });
  assert.equal(machineAliasOf('cloudide-ws17c5b57903324621', aliases), '研发机 A');
  assert.equal(machineDisplayName('cloudide-ws17c5b57903324621', aliases), '研发机 A');
  assert.equal(machineTooltipName('cloudide-ws17c5b57903324621', aliases), '研发机 A (cloudide-ws17c5b57903324621)');
  assert.equal(machineDisplayName(null, aliases), 'MacBook Pro');
  assert.equal(machineTooltipName(null, aliases), 'MacBook Pro (This computer)');
  assert.equal(machineDisplayName('cloudide-other', aliases), 'cloudide-other');
  assert.equal(machineTooltipName('cloudide-other', aliases), 'cloudide-other');

  aliases = setMachineAlias(aliases, 'cloudide-ws17c5b57903324621', '   ');
  assert.equal(machineDisplayName('cloudide-ws17c5b57903324621', aliases), 'cloudide-ws17c5b57903324621');

  const bag = new Map();
  const storage = {
    getItem: key => bag.get(key) ?? null,
    setItem: (key, val) => bag.set(key, val),
  };
  persistMachineAliases(aliases, storage);
  assert.ok(bag.has(MACHINE_ALIASES_STORAGE_KEY));
  assert.deepEqual(loadStoredMachineAliases(storage), { [LOCAL_MACHINE_KEY]: 'MacBook Pro' });

  assert.equal(machineCopyValue('cloudide-ws17c5b57903324621'), 'ws17c5b57903324621');
  assert.equal(machineCopyValue('CloudIDE-ws12345'), 'ws12345');
  assert.equal(machineCopyValue('dev-box-01'), 'dev-box-01');
  assert.equal(machineCopyValue(null), 'This computer');
});

test('group-order applies saved order, appends unseen items, and reorders both directions while keeping offline entries', () => {
  assert.equal(machineOrderKey(null), LOCAL_MACHINE_ORDER_KEY);
  assert.equal(machineOrderKey('dev-box'), 'dev-box');

  const machines = [null, 'alpha', 'beta', 'gamma'];
  assert.deepEqual(
    applyOrder(machines, ['beta', LOCAL_MACHINE_ORDER_KEY, 'offline-box'], machineOrderKey),
    ['beta', null, 'alpha', 'gamma'],
  );

  // Drag downwards: __local__ (0) onto beta (2) -> lands after beta.
  const visible = [LOCAL_MACHINE_ORDER_KEY, 'alpha', 'beta', 'gamma'];
  const afterDown = reorderKeys(visible, ['offline-box'], LOCAL_MACHINE_ORDER_KEY, 'beta');
  assert.deepEqual(afterDown, ['alpha', 'beta', LOCAL_MACHINE_ORDER_KEY, 'gamma', 'offline-box']);

  // Drag upwards: gamma (3) onto alpha (0) -> lands before alpha.
  const afterUp = reorderKeys(afterDown.slice(0, 4), afterDown, 'gamma', 'alpha');
  assert.deepEqual(afterUp, ['gamma', 'alpha', 'beta', LOCAL_MACHINE_ORDER_KEY, 'offline-box']);

  // Same target or missing key -> null (no-op).
  assert.equal(reorderKeys(visible, [], 'alpha', 'alpha'), null);
  assert.equal(reorderKeys(visible, [], 'missing', 'alpha'), null);

  // Normalization deduplicates and filters invalid values.
  assert.deepEqual(normalizeOrderList(['a', '', 123, 'b', 'a', null]), ['a', 'b']);

  // Persistence + shared state round-trip.
  const bag = new Map();
  const storage = {
    getItem: key => bag.get(key) ?? null,
    setItem: (key, val) => bag.set(key, val),
  };
  const sharedState = new Map();
  const readShared = key => sharedState.get(key);
  const writeShared = (key, val) => sharedState.set(key, val);

  assert.deepEqual(
    saveSharedOrder(MACHINE_ORDER_SHARED_KEY, MACHINE_ORDER_STORAGE_KEY, ['beta', LOCAL_MACHINE_ORDER_KEY], writeShared, storage),
    ['beta', LOCAL_MACHINE_ORDER_KEY],
  );
  assert.deepEqual(loadStoredOrder(MACHINE_ORDER_STORAGE_KEY, storage), ['beta', LOCAL_MACHINE_ORDER_KEY]);
  assert.deepEqual(
    readSharedOrder(MACHINE_ORDER_SHARED_KEY, MACHINE_ORDER_STORAGE_KEY, readShared, writeShared, storage),
    ['beta', LOCAL_MACHINE_ORDER_KEY],
  );

  // Hydrate shared state from storage when shared state is empty (e.g. after restart).
  persistStoredOrder(AGENT_SPACE_ORDER_STORAGE_KEY, ['sp-2', 'sp-1'], storage);
  assert.deepEqual(
    readSharedOrder(AGENT_SPACE_ORDER_SHARED_KEY, AGENT_SPACE_ORDER_STORAGE_KEY, readShared, writeShared, storage),
    ['sp-2', 'sp-1'],
  );
  assert.deepEqual(sharedState.get(AGENT_SPACE_ORDER_SHARED_KEY), ['sp-2', 'sp-1']);
});

test('theme-palette resolves distinct theme-aware space and agent brand colors in dark and light modes', () => {
  const darkTheme = {
    chrome: '#141518',
    background: '#1b1c20',
    accent: '#58a6ff',
    ansi1: '#f46d86',
    ansi2: '#45cc84',
    ansi3: '#f0a356',
    ansi4: '#5b9dff',
    ansi5: '#a58bff',
    ansi6: '#3ec9be',
  };
  const lightTheme = {
    chrome: '#eceef1',
    background: '#ffffff',
    accent: '#155ec9',
    ansi1: '#be1f46',
    ansi2: '#11703f',
    ansi3: '#9c4a04',
    ansi4: '#185cc7',
    ansi5: '#663ede',
    ansi6: '#0b6b70',
  };
  assert.equal(isDarkTheme(darkTheme), true);
  assert.equal(isDarkTheme(lightTheme), false);
  assert.equal(withAlpha('#45cc84ff', '20'), '#45cc8420');

  const colorMap = { sp1: 'ansi6', sp2: 'ansi3', sp3: '#d9649a' };
  assert.equal(resolveSpaceColor({ id: 'sp1', name: 'herdr_mods' }, colorMap, darkTheme), '#3ec9be');
  assert.equal(resolveSpaceColor({ id: 'sp1', name: 'herdr_mods' }, colorMap, lightTheme), '#0b6b70');
  assert.equal(resolveSpaceColor({ id: 'sp2', name: 'search' }, colorMap, darkTheme), '#f0a356');
  assert.equal(resolveSpaceColor({ id: 'sp3', name: 'custom' }, colorMap, darkTheme), '#d9649a');
  assert.equal(resolveSpaceColor({ id: 'home', name: '~' }, {}, darkTheme), '#58a6ff');
  assert.equal(resolveSpaceColor('sp-unseen', {}, darkTheme), resolveSpaceColor('sp-unseen', {}, darkTheme));

  const codexDark = resolveAgentColor({ key: 'codex', name: 'Codex' }, darkTheme);
  const claudeDark = resolveAgentColor({ key: 'claude', name: 'Claude Code' }, darkTheme);
  const cursorDark = resolveAgentColor({ key: 'cursor', name: 'Cursor' }, darkTheme);
  const copilotDark = resolveAgentColor({ key: 'copilot', name: 'Copilot' }, darkTheme);
  assert.equal(new Set([codexDark, claudeDark, cursorDark, copilotDark]).size, 4);
  assert.notEqual(codexDark, resolveAgentColor({ key: 'codex', name: 'Codex' }, lightTheme));
  assert.equal(resolveAgentColor({ key: 'zsh', name: 'zsh', shell: true }, { ...darkTheme, muted: '#b8bfcc' }), '#b8bfcc');

  const rowStyle = spaceRowStyle('#45cc84', darkTheme, true);
  assert.equal(rowStyle.rowBg, '#45cc8420');
  assert.equal(rowStyle.barColor, '#45cc84');
  assert.equal(rowStyle.badgeBg, '#45cc8438');

  const idleBadge = agentBadgeStyle('#8da4ff', darkTheme, { focused: false, activeStatus: false });
  const activeBadge = agentBadgeStyle('#8da4ff', darkTheme, { focused: true, activeStatus: false });
  assert.notEqual(idleBadge.bg, activeBadge.bg);
  assert.notEqual(idleBadge.border, activeBadge.border);

  const tabAccent = activeTabAccentStyle('#45cc84', darkTheme);
  assert.equal(tabAccent.indicator, '#45cc84');
  assert.equal(tabAccent.border, '#45cc8458');
});
