import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HERDR_BUNDLE_ID,
  buildActionShellCommand,
  buildNotifySendArgs,
  buildOsaScriptArgs,
  buildTerminalNotifierArgs,
  dispatchSystemNotification,
  formatNotification,
  parseLoginToast,
  shellQuote,
  shouldUseSystemNotification,
} from '../mods/system-toast/model.js';

test('shouldUseSystemNotification routes unfocused or hidden windows to OS', () => {
  assert.equal(shouldUseSystemNotification(null), false);
  assert.equal(shouldUseSystemNotification({ active: true, visible: true }), false);
  assert.equal(shouldUseSystemNotification({ active: false, visible: true }), true);
  assert.equal(shouldUseSystemNotification({ active: true, visible: false }), true);
  assert.equal(shouldUseSystemNotification({ active: false, visible: false }), true);
});

test('formatNotification normalizes title, body, login prompts and fallbacks', () => {
  assert.deepEqual(
    formatNotification({ title: 'Agent done', body: 'Build succeeded', level: 'success' }),
    { title: 'Agent done', message: 'Build succeeded', level: 'success', action: null },
  );
  assert.deepEqual(
    formatNotification({ title: 'Only title' }),
    { title: 'Herdr', message: 'Only title', level: 'info', action: null },
  );
  assert.deepEqual(
    formatNotification({}),
    { title: 'Herdr', message: 'Herdr notification', level: 'info', action: null },
  );
  assert.deepEqual(
    parseLoginToast('devbox needs login; run hc machine login devbox'),
    { machine: 'devbox', title: 'devbox needs a login: run', command: 'hc machine login devbox' },
  );
  const loginNotif = formatNotification({
    title: 'Ignored',
    body: 'devbox needs login; run hc machine login devbox',
    level: 'warning',
  });
  assert.equal(loginNotif.title, 'devbox needs a login: run');
  assert.equal(loginNotif.message, 'hc machine login devbox');
});

test('buildActionShellCommand safely quotes action name and JSON args', () => {
  const plainCmd = buildActionShellCommand(null, { homeDir: '/Users/alice' });
  assert.ok(plainCmd.includes(`tell application id "${HERDR_BUNDLE_ID}" to activate`));
  assert.ok(plainCmd.includes(`'/Users/alice/.local/bin/herdr-app'`));
  assert.equal(plainCmd.includes(`'do'`), false);

  const cmd = buildActionShellCommand(
    { name: 'agent.focus', args: { terminal: "box/t'1" } },
    { homeDir: '/Users/alice' },
  );
  assert.ok(cmd.includes(`tell application id "${HERDR_BUNDLE_ID}" to activate`));
  assert.ok(cmd.includes(`'/Users/alice/.local/bin/herdr-app'`));
  assert.ok(cmd.includes(`'do' 'agent.focus'`));
  assert.ok(cmd.includes(shellQuote(JSON.stringify({ terminal: "box/t'1" }))));
});

test('buildTerminalNotifierArgs escapes leading dashes and wires execute for actions', () => {
  const args = buildTerminalNotifierArgs(
    {
      title: '-blocked',
      message: '-needs input',
      action: { name: 'agent.focus', args: { terminal: 't1' } },
    },
    { homeDir: '/Users/alice' },
  );
  assert.equal(args[args.indexOf('-title') + 1], '\\-blocked');
  assert.equal(args[args.indexOf('-message') + 1], '\\-needs input');
  assert.equal(args.includes('-activate'), false);
  assert.ok(args.includes('-execute'));

  const noActionArgs = buildTerminalNotifierArgs({
    title: 'Info',
    message: 'Done',
    action: null,
  }, { homeDir: '/Users/alice' });
  assert.equal(noActionArgs.includes('-activate'), false);
  assert.ok(noActionArgs[noActionArgs.indexOf('-execute') + 1].includes(`tell application id "${HERDR_BUNDLE_ID}" to activate`));
});

test('buildOsaScriptArgs passes message and title via argv without script injection', () => {
  const args = buildOsaScriptArgs({
    title: 'Title "with" quotes',
    message: 'Line 1\nLine 2 \\ "ok"',
  });
  assert.equal(args[args.indexOf('--') + 1], 'Line 1\nLine 2 \\ "ok"');
  assert.equal(args[args.indexOf('--') + 2], 'Title "with" quotes');
});

test('dispatchSystemNotification prefers terminal-notifier and falls back to osascript on macOS', async () => {
  const calls = [];
  const res1 = await dispatchSystemNotification(
    { title: 'Agent done', body: 'Tests green', action: { name: 'agent.focus', args: { terminal: 't1' } } },
    { platform: 'macos', active: false, visible: false },
    async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'terminal-notifier') return { code: 0, stdout: '', stderr: '' };
      throw new Error('unexpected');
    },
    { homeDir: '/Users/alice' },
  );
  assert.deepEqual(res1, { backend: 'terminal-notifier', command: 'terminal-notifier' });
  assert.equal(calls.length, 1);

  const fallbackCalls = [];
  const res2 = await dispatchSystemNotification(
    { title: 'Needs input', body: 'Approve tool call' },
    { platform: 'macos', active: false, visible: true },
    async (cmd) => {
      fallbackCalls.push(cmd);
      if (cmd === 'osascript') return { code: 0, stdout: '', stderr: '' };
      throw new Error('ENOENT');
    },
  );
  assert.deepEqual(res2, { backend: 'osascript', command: 'osascript' });
  assert.deepEqual(fallbackCalls, [
    'terminal-notifier',
    '/opt/homebrew/bin/terminal-notifier',
    '/usr/local/bin/terminal-notifier',
    'osascript',
  ]);

  const deniedCalls = [];
  const res3 = await dispatchSystemNotification(
    { title: 'Permission denied', body: 'Fallback immediately' },
    { platform: 'macos', active: false, visible: false },
    async (cmd) => {
      deniedCalls.push(cmd);
      if (cmd === 'terminal-notifier') return { code: 3, stdout: '', stderr: 'Notifications are not allowed' };
      if (cmd === 'osascript') return { code: 0, stdout: '', stderr: '' };
      throw new Error('unexpected');
    },
  );
  assert.deepEqual(res3, { backend: 'osascript', command: 'osascript' });
  assert.deepEqual(deniedCalls, ['terminal-notifier', 'osascript']);
});

test('dispatchSystemNotification uses notify-send on Linux', async () => {
  const args = buildNotifySendArgs({ title: 'Error', message: 'Failed', level: 'error' });
  assert.deepEqual(args, ['-u', 'critical', '--', 'Error', 'Failed']);

  let seen = null;
  const res = await dispatchSystemNotification(
    { title: 'Done', body: 'All good', level: 'success' },
    { platform: 'linux', active: false, visible: false },
    async (cmd, argv) => {
      seen = { cmd, argv };
      return { code: 0, stdout: '', stderr: '' };
    },
  );
  assert.deepEqual(res, { backend: 'notify-send', command: 'notify-send' });
  assert.deepEqual(seen, { cmd: 'notify-send', argv: ['--', 'Done', 'All good'] });
});
