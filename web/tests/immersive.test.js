import test from 'node:test';
import assert from 'node:assert/strict';
import { Immersive, unsupportedReason } from '../client/immersive.js';

function browser() {
  const listeners = new Map();
  const win = { isSecureContext: true, navigator: { userAgent: 'Chrome/145.0', keyboard: { async lock() {}, unlock() {} } },
    document: { fullscreenEnabled: true, fullscreenElement: null, documentElement: {},
      addEventListener: (name, fn) => listeners.set(name, fn), async exitFullscreen() { this.fullscreenElement = null; listeners.get('fullscreenchange')(); } },
    addEventListener: (name, fn) => listeners.set(name, fn) };
  win.document.documentElement.requestFullscreen = async () => { win.document.fullscreenElement = win.document.documentElement; listeners.get('fullscreenchange')(); };
  return win;
}
test('no workspace before both full screen and keyboard lock, exit blocks immediately', async () => {
  const win = browser(); let active = 0, blocked = 0;
  const gate = new Immersive({ win, active: () => active++, blocked: () => blocked++ });
  assert.equal(gate.ready, false); await gate.enter(); assert.equal(active, 1); assert.equal(gate.ready, true);
  await win.document.exitFullscreen(); assert.equal(gate.ready, false); assert.equal(blocked, 1);
});
test('lock failure and pending lock followed by exit never allow the workspace', async () => {
  const win = browser(); let active = 0;
  const gate = new Immersive({ win, active: () => active++, blocked() {} });
  win.navigator.keyboard.lock = async () => { throw new Error('Denied'); };
  await gate.enter(); assert.equal(active, 0); assert.equal(gate.ready, false);
  let resolve;
  win.navigator.keyboard.lock = () => new Promise(r => { resolve = r; });
  const entry = gate.enter(); await Promise.resolve(); await win.document.exitFullscreen(); resolve(); await entry;
  assert.equal(active, 0); assert.equal(gate.ready, false);
  win.isSecureContext = false; assert.match(unsupportedReason(win), /HTTPS/);
});

test('limited mode needs no fullscreen or keyboard lock, works on a mobile secure browser', () => {
  const win = browser(); let active = 0;
  win.navigator.userAgent = 'Mobile Safari'; win.navigator.keyboard = undefined; win.document.fullscreenEnabled = false;
  const gate = new Immersive({ win, active: () => active++, blocked() {} });
  gate.enterLimited(); assert.equal(gate.ready, true); assert.equal(gate.mode, 'limited'); assert.equal(active, 1);
  gate.block('logout'); assert.equal(gate.ready, false);
  win.isSecureContext = false; gate.enterLimited(); assert.equal(gate.ready, false);
});
