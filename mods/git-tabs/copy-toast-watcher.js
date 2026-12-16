// Passive mouse-selection observer mounted on git-tabs. Shows a brief in-app
// "已复制" toast when a terminal/agent selection updates the clipboard (local
// or remote SSH via OSC 52). Zero background polling; never steals focus.
import { checking, closeOverlay, focused, notify, window } from 'herdr';
import {
  CLIPBOARD_CHECK_DELAYS_MS,
  DOUBLE_CLICK_BASELINE_WINDOW_MS,
  canShowCopyToast,
  clipboardFingerprint,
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
  const isChecking = checking();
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
      if (isChecking || event?.button !== 'left') return;
      const focus = focused();
      if (!focus?.terminal) return;
      const now = Date.now();
      const clickCount = Number(event?.click_count ?? 1);
      const currentFp = clipboardFingerprint(safeReadClipboard(cx));
      let baseline = currentFp;
      if (clickCount >= 2 && now - lastSingleAt <= DOUBLE_CLICK_BASELINE_WINDOW_MS) {
        baseline = lastSingleBaseline;
      } else {
        lastSingleBaseline = currentFp;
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
        startSelection: selectionKey(focus?.selection),
      };
    },

    onWindowMouseMove(event, cx) {
      // Zero FFI fast-exit during normal pointer movement (60-120Hz).
      if (isChecking) return;
      if (event?.pressed_button !== 'left') {
        if (press.active) resetPress();
        return;
      }
      const x = event?.position?.x ?? 0;
      const y = event?.position?.y ?? 0;
      if (!press.active) {
        if (isPointInsideBounds(event?.local_position, event?.bounds)) return;
        const focus = focused();
        if (!focus?.terminal) return;
        press = {
          active: true,
          startX: x,
          startY: y,
          moved: false,
          clickCount: 1,
          shift: Boolean(event?.modifiers?.shift),
          baseline: clipboardFingerprint(safeReadClipboard(cx)),
          startSelection: selectionKey(focus?.selection),
        };
        return;
      }
      if (!press.moved && movedEnough(press.startX, press.startY, x, y)) {
        press.moved = true;
      }
    },

    onWindowMouseUp(event, cx) {
      if (isChecking) return;
      const snapshot = press;
      resetPress();
      if (!snapshot.active) return;

      const win = window();
      const focus = focused();
      if (!canShowCopyToast(win, focus)) return;

      if (!isSelectionReleaseGesture(snapshot, event)) {
        // Baseline was already captured on mouse-down; avoid redundant NSPasteboard IPC on plain clicks.
        lastSingleBaseline = snapshot.baseline;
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
        lastSingleBaseline = clipboardFingerprint(immediate);
        lastSingleAt = Date.now();
        showToast(immediate);
        return;
      }

      // Only remote SSH terminals (machine/tN) or tmux/TUI apps need delayed OSC 52 checks.
      const delays = String(focus?.terminal ?? '').includes('/')
        ? CLIPBOARD_CHECK_DELAYS_MS
        : CLIPBOARD_CHECK_DELAYS_MS.slice(0, 2);

      cx.spawn(async (asyncCx) => {
        for (const delayMs of delays) {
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
            lastSingleBaseline = clipboardFingerprint(copied);
            lastSingleAt = Date.now();
            showToast(copied);
            return;
          }
        }
      });
    },
  };
}
