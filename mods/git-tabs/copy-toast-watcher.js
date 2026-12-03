// Passive mouse-selection observer mounted on git-tabs. Shows a brief in-app
// "已复制" toast when a terminal/agent selection updates the clipboard (local
// or remote SSH via OSC 52). Zero background polling; never steals focus.
import { checking, closeOverlay, focused, notify, window } from 'herdr';
import {
  CLIPBOARD_CHECK_DELAYS_MS,
  DOUBLE_CLICK_BASELINE_WINDOW_MS,
  canShowCopyToast,
  detectCopiedText,
  formatCopyToast,
  isPointInsideBounds,
  isSelectionReleaseGesture,
  movedEnough,
  selectionKey,
} from './copy-toast-model.js';

function safeReadClipboard(cx) {
  try {
    const value = cx?.read_from_clipboard?.();
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

export function createCopyToastWatcher() {
  let press = {
    active: false,
    startX: 0,
    startY: 0,
    moved: false,
    clickCount: 1,
    shift: false,
    baseline: '',
    startSelection: '',
  };
  let lastSingleBaseline = '';
  let lastSingleAt = 0;
  let checkSeq = 0;
  let lastToastId = null;

  function resetPress() {
    press = {
      active: false,
      startX: 0,
      startY: 0,
      moved: false,
      clickCount: 1,
      shift: false,
      baseline: '',
      startSelection: '',
    };
  }

  function showToast(text) {
    if (lastToastId) {
      try { closeOverlay(lastToastId); } catch {}
      lastToastId = null;
    }
    try {
      lastToastId = notify(formatCopyToast(text));
    } catch {
      lastToastId = null;
    }
  }

  return {
    onMouseDownOut(event, cx) {
      if (checking() || event?.button !== 'left') return;
      const now = Date.now();
      const clickCount = Number(event?.click_count ?? 1);
      const currentClipboard = safeReadClipboard(cx);
      let baseline = currentClipboard;
      if (clickCount >= 2 && now - lastSingleAt <= DOUBLE_CLICK_BASELINE_WINDOW_MS) {
        baseline = lastSingleBaseline;
      } else {
        lastSingleBaseline = currentClipboard;
        lastSingleAt = now;
      }
      press = {
        active: true,
        startX: event?.position?.x ?? 0,
        startY: event?.position?.y ?? 0,
        moved: false,
        clickCount,
        shift: Boolean(event?.modifiers?.shift),
        baseline,
        startSelection: selectionKey(focused()?.selection),
      };
    },

    onWindowMouseMove(event, cx) {
      if (checking()) return;
      if (event?.pressed_button !== 'left') {
        if (press.active) resetPress();
        return;
      }
      const x = event?.position?.x ?? 0;
      const y = event?.position?.y ?? 0;
      if (!press.active) {
        if (isPointInsideBounds(event?.local_position, event?.bounds)) return;
        press = {
          active: true,
          startX: x,
          startY: y,
          moved: false,
          clickCount: 1,
          shift: Boolean(event?.modifiers?.shift),
          baseline: safeReadClipboard(cx),
          startSelection: selectionKey(focused()?.selection),
        };
        return;
      }
      if (!press.moved && movedEnough(press.startX, press.startY, x, y)) {
        press.moved = true;
      }
    },

    onWindowMouseUp(event, cx) {
      if (checking()) return;
      const snapshot = press;
      resetPress();
      if (!snapshot.active) return;

      const win = window();
      const focus = focused();
      if (!canShowCopyToast(win, focus)) return;

      if (!isSelectionReleaseGesture(snapshot, event)) {
        lastSingleBaseline = safeReadClipboard(cx);
        lastSingleAt = Date.now();
        return;
      }

      const seq = ++checkSeq;
      const baseline = snapshot.baseline;
      const startSelection = snapshot.startSelection;

      // Check once immediately (covers synchronous local copy), then briefly
      // wait for remote SSH OSC 52 round-trips before stopping.
      const immediate = detectCopiedText({
        currentClipboard: safeReadClipboard(cx),
        baselineClipboard: baseline,
        currentSelection: focus?.selection,
        startSelection,
      });
      if (immediate !== null) {
        lastSingleBaseline = immediate;
        lastSingleAt = Date.now();
        showToast(immediate);
        return;
      }

      cx.spawn(async (asyncCx) => {
        for (const delayMs of CLIPBOARD_CHECK_DELAYS_MS) {
          await asyncCx.sleep(delayMs);
          if (seq !== checkSeq) return;
          const liveWin = window();
          const liveFocus = focused();
          if (!canShowCopyToast(liveWin, liveFocus)) return;
          const copied = detectCopiedText({
            currentClipboard: safeReadClipboard(asyncCx),
            baselineClipboard: baseline,
            currentSelection: liveFocus?.selection,
            startSelection,
          });
          if (copied !== null) {
            lastSingleBaseline = copied;
            lastSingleAt = Date.now();
            showToast(copied);
            return;
          }
        }
      });
    },
  };
}
