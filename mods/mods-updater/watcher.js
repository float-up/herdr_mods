// Daily background update checker for Herdr Mods (bundled into git-tabs).
import { appHome, checking, exec, notify, readTextFile, setShared, shared, window } from 'herdr';
import {
  UPDATER_STATE_KEY,
  buildUpdateToast,
  checkForUpdates,
  isDailyCheckDue,
  markAttempted,
  markCheckSucceeded,
  markNotified,
  normalizeState,
  readInstallMeta,
  shouldNotifyUpdate,
} from './mods-updater-model.js';

const STARTUP_DELAY_MS = 6000;
const TICK_INTERVAL_MS = 30 * 60 * 1000;

const WATCHER_GUARD = globalThis[Symbol.for('herdr.modsUpdater.watcher.v1')] ??= {
  inFlight: false,
};

function isWindowFocused() {
  const win = window();
  if (!win) return true;
  if (win.visible === false) return false;
  if (win.focused === false) return false;
  return true;
}

function maybeEmitBottomRightToast(now = Date.now()) {
  if (!isWindowFocused()) return false;
  const state = normalizeState(shared(UPDATER_STATE_KEY));
  if (!shouldNotifyUpdate(state, state.latest, now)) return false;
  notify(buildUpdateToast(state.latest));
  setShared(UPDATER_STATE_KEY, markNotified(state, state.latest, now));
  return true;
}

async function runDailyCheckCycle() {
  if (checking() || WATCHER_GUARD.inFlight) return;
  const now = Date.now();
  const state = normalizeState(shared(UPDATER_STATE_KEY));

  // If an update was already discovered while unfocused, show today's toast once focused.
  if (!isDailyCheckDue(state, now)) {
    maybeEmitBottomRightToast(now);
    return;
  }

  WATCHER_GUARD.inFlight = true;
  try {
    setShared(UPDATER_STATE_KEY, markAttempted(state, now));
    const meta = await readInstallMeta(readTextFile, appHome());
    if (!meta) return;

    const result = await checkForUpdates(meta, exec, Date.now());
    if (!result.ok) return;

    const latestState = markCheckSucceeded(shared(UPDATER_STATE_KEY), result.info, Date.now());
    setShared(UPDATER_STATE_KEY, latestState);
    maybeEmitBottomRightToast(Date.now());
  } catch {
    // Silent failure: never disrupt the user when offline or repo moved.
  } finally {
    WATCHER_GUARD.inFlight = false;
  }
}

export function startModsUpdateWatcher(cx) {
  if (checking() || !cx?.timer || !cx?.spawn) return;
  cx.timer.after(STARTUP_DELAY_MS, (tickCx) => {
    tickCx.spawn(async () => runDailyCheckCycle());
  });
  cx.timer.every(TICK_INTERVAL_MS, (tickCx) => {
    tickCx.spawn(async () => runDailyCheckCycle());
  });
}
