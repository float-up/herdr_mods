import test from 'node:test';
import assert from 'node:assert/strict';

import {
  canShowCopyToast,
  detectCopiedText,
  formatCopyToast,
  isPointInsideBounds,
  isSelectionReleaseGesture,
  movedEnough,
  selectionKey,
} from '../mods/git-tabs/copy-toast-model.js';
import { enrichNotificationProps } from '../mods/system-toast/model.js';

test('movedEnough checks euclidean drag threshold', () => {
  assert.equal(movedEnough(10, 10, 12, 12), false);
  assert.equal(movedEnough(10, 10, 14, 10), true);
  assert.equal(movedEnough(10, 10, 10, 14), true);
});

test('isPointInsideBounds guards tab-bar self drags', () => {
  assert.equal(isPointInsideBounds({ x: 20, y: 15 }, { width: 800, height: 42 }), true);
  assert.equal(isPointInsideBounds({ x: 20, y: 80 }, { width: 800, height: 42 }), false);
  assert.equal(isPointInsideBounds(null, { width: 800, height: 42 }), false);
});

test('isSelectionReleaseGesture requires drag, multi-click, or shift', () => {
  assert.equal(isSelectionReleaseGesture({ active: false, moved: true }, {}), false);
  assert.equal(isSelectionReleaseGesture({ active: true, moved: false, clickCount: 1, shift: false }, { click_count: 1 }), false);
  assert.equal(isSelectionReleaseGesture({ active: true, moved: true, clickCount: 1, shift: false }, { click_count: 1 }), true);
  assert.equal(isSelectionReleaseGesture({ active: true, moved: false, clickCount: 2, shift: false }, { click_count: 2 }), true);
  assert.equal(isSelectionReleaseGesture({ active: true, moved: false, clickCount: 1, shift: true }, { click_count: 1 }), true);
  assert.equal(isSelectionReleaseGesture({ active: true, moved: false, clickCount: 1, shift: false }, { click_count: 1, modifiers: { shift: true } }), true);
});

test('canShowCopyToast requires active visible window and focused terminal', () => {
  assert.equal(canShowCopyToast({ active: true, visible: true }, { terminal: 't1' }), true);
  assert.equal(canShowCopyToast({ active: false, visible: true }, { terminal: 't1' }), false);
  assert.equal(canShowCopyToast({ active: true, visible: false }, { terminal: 't1' }), false);
  assert.equal(canShowCopyToast({ active: true, visible: true }, { terminal: null }), false);
  assert.equal(canShowCopyToast(null, { terminal: 't1' }), false);
});

test('detectCopiedText detects changed clipboard or changed native terminal selection', () => {
  assert.equal(detectCopiedText({
    currentClipboard: 'hello',
    baselineClipboard: 'old',
    currentSelection: null,
    startSelection: '',
  }), 'hello');

  assert.equal(detectCopiedText({
    currentClipboard: 'same',
    baselineClipboard: 'same',
    currentSelection: null,
    startSelection: '',
  }), null);

  assert.equal(detectCopiedText({
    currentClipboard: 'same',
    baselineClipboard: 'same',
    currentSelection: { start: { row: 1, col: 0 }, end: { row: 1, col: 4 } },
    startSelection: '',
  }), 'same');

  assert.equal(detectCopiedText({
    currentClipboard: '',
    baselineClipboard: 'old',
    currentSelection: null,
    startSelection: '',
  }), null);
});

test('selectionKey serializes endpoints safely', () => {
  assert.equal(selectionKey(null), '');
  assert.equal(selectionKey({ start: { row: 2, col: 5 }, end: { row: 3, col: 10 } }), '2:5-3:10');
});

test('formatCopyToast formats single-line and multi-line previews concisely', () => {
  const single = formatCopyToast('hello world');
  assert.equal(single.title, '已复制 · 11 字');
  assert.equal(single.body, 'hello world');
  assert.equal(single.level, 'success');
  assert.equal(single.timeout, 1600);

  const multi = formatCopyToast('  first   line\nsecond line\nthird line\n');
  assert.equal(multi.title, '已复制 · 3 行 (38 字)');
  assert.equal(multi.body, 'first line');

  const long = formatCopyToast('a'.repeat(80), 20);
  assert.equal(Array.from(long.body).length, 20);
  assert.ok(long.body.endsWith('…'));
});

test('system-toast enrichNotificationProps leaves copy toasts untouched', () => {
  const raw = { title: '已复制 · 12 字', body: 'Fountain / 2', level: 'success', timeout: 1600 };
  const result = enrichNotificationProps(raw, {
    terminals: [{ address: 'cloud/t5', labels: { where: 'Fountain / 2' } }],
    agents: [{ address: 'cloud/t5', space_name: 'Fountain', tab_name: '2', program: { name: 'Codex' } }],
  });
  assert.deepEqual(result, raw);
});
