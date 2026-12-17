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
  if (win.active === false) return false;
  return true;
}

function maybeEmitBottomRightToast(now = Date.now(), stateOverride = null) {
  if (!isWindowFocused()) return false;
  const state = stateOverride ? normalizeState(stateOverride) : normalizeState(shared(UPDATER_STATE_KEY));
  if (!shouldNotifyUpdate(state, state.latest, now)) return false;
  notify(buildUpdateToast(state.latest));
  setShared(UPDATER_STATE_KEY, markNotified(state, state.latest, now));
  return true;
}

async function runDailyCheckCycle() {
  if (checking() || WATCHER_GUARD.inFlight) return;
  if (window()?.visible === false) return;
  const now = Date.now();
  const state = normalizeState(shared(UPDATER_STATE_KEY));

  // If an update was already discovered while unfocused, show today's toast once focused.
  if (!isDailyCheckDue(state, now)) {
    maybeEmitBottomRightToast(now, state);
    return;
  }

  WATCHER_GUARD.inFlight = true;
  try {
    const meta = await readInstallMeta(readTextFile, appHome());
    if (!meta) return;

    const attempted = markAttempted(state, now);
    const result = await checkForUpdates(meta, exec, Date.now());
    if (!result.ok) {
      setShared(UPDATER_STATE_KEY, attempted);
      return;
    }

    const doneAt = Date.now();
    let nextState = markCheckSucceeded(attempted, result.info, doneAt);
    if (isWindowFocused() && shouldNotifyUpdate(nextState, nextState.latest, doneAt)) {
      notify(buildUpdateToast(nextState.latest));
      nextState = markNotified(nextState, nextState.latest, doneAt);
    }
    setShared(UPDATER_STATE_KEY, nextState);
  } catch {
    // Silent failure: never disrupt the user when offline or repo moved.
  } finally {
    WATCHER_GUARD.inFlight = false;
  }
}

export function startModsUpdateWatcher(cx) {
  if (checking() || !cx?.timer || !cx?.spawn) return null;
  const t1 = cx.timer.after(STARTUP_DELAY_MS, (tickCx) => {
    if (window()?.visible === false) return;
    tickCx.spawn(async () => runDailyCheckCycle());
  });
  const t2 = cx.timer.every(TICK_INTERVAL_MS, (tickCx) => {
    if (window()?.visible === false) return;
    tickCx.spawn(async () => runDailyCheckCycle());
  });
  return {
    cancel() {
      t1?.cancel();
      t2?.cancel();
    },
  };
}
