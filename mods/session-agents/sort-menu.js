// Shared Agents display & LFU Top-N settings popup menu for both
// `session-agents` and `sheet-side-aliases`.

import { div, svg } from 'gpui-kit';
import { h_flex, v_flex, Input, InputState } from 'gpui-base';
import { checking, closeOverlay, props, setShared, shared } from 'herdr';
import {
  DEFAULT_LFU_TOP_N,
  LFU_TOP_N_PRESETS,
  MAX_LFU_TOP_N,
  MIN_LFU_TOP_N,
  clampLfuTopN,
  clearStoredLfuStats,
  parseTopNInput,
  readLfuConfig,
  saveLfuConfig,
} from './lfu.js';

export const SORT_MENU_WIDTH = 256;
export const SORT_MENU_HEIGHT = 296;

const SORTS = [
  { id: 'priority', label: 'Priority', icon: 'clock' },
  { id: 'grouped', label: 'Grouped by space', icon: 'layers' },
];

export function initSortMenuState(options, cx) {
  const cfg = readLfuConfig(shared, setShared, globalThis.localStorage, !checking());
  const state = {
    overlayId: options?.overlay ?? props()?.overlay ?? null,
    handle: cx.focus_handle(),
    input: InputState.new({
      value: String(cfg.topN),
      placeholder: String(DEFAULT_LFU_TOP_N),
    }),
    lastSyncedTopN: cfg.topN,
    resetDone: false,
  };

  state.commitInput = (clickCx) => {
    const current = readLfuConfig(shared, setShared, globalThis.localStorage, !checking());
    const parsed = parseTopNInput(state.input?.value?.(), current.topN);
    if (parsed !== null) {
      const next = saveLfuConfig({ topN: parsed }, shared, setShared);
      state.lastSyncedTopN = next.topN;
      if (state.input && state.input.value() !== String(next.topN)) {
        state.input.set_value(String(next.topN));
      }
    } else if (state.input) {
      state.input.set_value(String(current.topN));
      state.lastSyncedTopN = current.topN;
    }
    clickCx?.notify?.();
  };

  state.setTopN = (value, clickCx) => {
    const next = saveLfuConfig({ topN: clampLfuTopN(value, DEFAULT_LFU_TOP_N) }, shared, setShared);
    state.lastSyncedTopN = next.topN;
    if (state.input) state.input.set_value(String(next.topN));
    clickCx?.notify?.();
  };

  state.toggleLfu = (clickCx) => {
    const current = readLfuConfig(shared, setShared, globalThis.localStorage, !checking());
    const parsed = parseTopNInput(state.input?.value?.(), current.topN);
    const next = saveLfuConfig(
      { enabled: !current.enabled, topN: parsed ?? current.topN },
      shared,
      setShared,
    );
    state.lastSyncedTopN = next.topN;
    if (state.input && state.input.value() !== String(next.topN)) {
      state.input.set_value(String(next.topN));
    }
    clickCx?.notify?.();
  };

  state.resetCounts = (clickCx) => {
    const current = readLfuConfig(shared, setShared, globalThis.localStorage, !checking());
    clearStoredLfuStats(globalThis.localStorage);
    saveLfuConfig({ resetSeq: (current.resetSeq ?? 0) + 1 }, shared, setShared);
    state.resetDone = true;
    clickCx?.notify?.();
  };

  state.input.on('submit', (_e, eventCx) => state.commitInput(eventCx));
  state.input.on('blur', (_e, eventCx) => state.commitInput(eventCx));
  state.input.on('change', (_e, eventCx) => {
    const parsed = parseTopNInput(state.input?.value?.(), state.lastSyncedTopN);
    if (parsed !== null && parsed !== state.lastSyncedTopN) {
      const next = saveLfuConfig({ topN: parsed }, shared, setShared);
      state.lastSyncedTopN = next.topN;
      eventCx?.notify?.();
    }
  });
  state.handle.focus();
  return state;
}

export function releaseSortMenuState(state) {
  if (!state) return;
  try { state.input?.release?.(); } catch {}
  state.input = null;
  try { state.handle?.release?.(); } catch {}
  state.handle = null;
}

export function renderSortMenu(state, t) {
  const sortId = shared('agents.sort') === 'grouped' ? 'grouped' : 'priority';
  const cfg = readLfuConfig(shared, setShared, globalThis.localStorage, !checking());
  const overlayId = state?.overlayId ?? props()?.overlay;
  const close = () => { if (overlayId) closeOverlay(overlayId); };

  if (state?.input && cfg.topN !== state.lastSyncedTopN) {
    state.lastSyncedTopN = cfg.topN;
    state.input.set_value(String(cfg.topN));
  }

  return v_flex()
    .id('agents-sort-menu')
    .when(Boolean(state?.handle), (el) => el.track_focus(state.handle))
    .w_full()
    .p(6)
    .bg(t.popover)
    .text_size(12.5)
    .on_key_down((e, cx) => {
      if (e.key === 'escape') {
        cx.stop_propagation();
        close();
      }
    })
    .child(div().px(8).pt(3).pb(5).text_size(11).font_medium().text_color(t.dim).child('Sort agents'))
    .children(SORTS.map((s) => h_flex()
      .id(`sort-${s.id}`)
      .h(30)
      .px(8)
      .gap(9)
      .rounded(7)
      .items_center()
      .cursor_pointer()
      .text_color(t.foreground)
      .hover((el) => el.bg(t.hover))
      .on_click(() => {
        setShared('agents.sort', s.id);
        if (cfg.enabled) saveLfuConfig({ enabled: false }, shared, setShared);
        close();
      })
      .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
      .child(div().flex_1().child(s.label))
      .when(s.id === sortId && !cfg.enabled, (el) => el.child(svg('mods/workspace-chrome/check.svg').size(14).flex_none().text_color(t.foreground)))
      .when(s.id === sortId && cfg.enabled, (el) => el.child(div().size(5).rounded_full().bg(t.dim)))))
    .child(div().mx(6).my(6).h(1).bg(t.border))
    .child(
      h_flex()
        .px(8)
        .pt(1)
        .pb(5)
        .items_center()
        .justify_between()
        .child(div().text_size(11).font_medium().text_color(t.dim).child('LFU Top-N'))
        .child(
          div()
            .id('ag-lfu-reset')
            .px(5)
            .py(1)
            .rounded(4)
            .text_size(10.5)
            .text_color(state?.resetDone ? t.ansi2 : t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip('清空所有 Agent 的历史使用频次')
            .on_click((_e, cx) => {
              cx.stop_propagation();
              if (state) state.resetCounts(cx);
              else {
                clearStoredLfuStats(globalThis.localStorage);
                saveLfuConfig({ resetSeq: (cfg.resetSeq ?? 0) + 1 }, shared, setShared);
              }
            })
            .child(state?.resetDone ? '已重置' : '重置计数'),
        ),
    )
    .child(
      h_flex()
        .id('ag-lfu-menu-toggle')
        .h(32)
        .px(8)
        .gap(8)
        .rounded(7)
        .items_center()
        .cursor_pointer()
        .hover((el) => el.bg(t.hover))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (state) state.toggleLfu(cx);
          else saveLfuConfig({ enabled: !cfg.enabled }, shared, setShared);
        })
        .child(svg('mods/workspace-chrome/clock.svg').size(14).flex_none().text_color(cfg.enabled ? t.accent : t.muted))
        .child(div().flex_1().text_color(t.foreground).child('仅展示最常使用'))
        .child(
          h_flex()
            .w(32)
            .h(18)
            .p(2)
            .flex_none()
            .rounded_full()
            .items_center()
            .when(cfg.enabled, (el) => el.bg(t.accent).justify_end())
            .when(!cfg.enabled, (el) => el.bg(t.border).justify_start())
            .child(div().size(14).rounded_full().bg('#ffffff')),
        ),
    )
    .child(
      h_flex()
        .px(8)
        .pt(6)
        .pb(4)
        .gap(8)
        .items_center()
        .justify_between()
        .child(div().text_size(12).text_color(cfg.enabled ? t.foreground : t.muted).child('Top N'))
        .child(
          h_flex()
            .gap(4)
            .items_center()
            .child(
              h_flex()
                .id('ag-lfu-dec')
                .size(24)
                .rounded(5)
                .items_center()
                .justify_center()
                .bg(t.raised)
                .border_1()
                .border_color(t.border)
                .text_size(13)
                .text_color(cfg.topN > MIN_LFU_TOP_N ? t.foreground : t.dim)
                .when(cfg.topN > MIN_LFU_TOP_N, (el) => el
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).border_color(t.accent))
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    const latest = readLfuConfig(shared, setShared, globalThis.localStorage, !checking());
                    const nextN = clampLfuTopN(latest.topN - 1, DEFAULT_LFU_TOP_N);
                    if (state) state.setTopN(nextN, cx);
                    else saveLfuConfig({ topN: nextN }, shared, setShared);
                  }))
                .child('−'),
            )
            .child(
              h_flex()
                .w(46)
                .h(24)
                .px(6)
                .items_center()
                .justify_center()
                .rounded(5)
                .border_1()
                .border_color(cfg.enabled ? t.accent : t.border)
                .bg(t.background)
                .when(Boolean(state?.input), (el) => el.child(
                  Input.new(state.input).flex_1().h_full().text_size(12).text_color(t.foreground),
                ))
                .when(!state?.input, (el) => el.child(
                  div().text_size(12).font_medium().text_color(t.foreground).child(String(cfg.topN)),
                )),
            )
            .child(
              h_flex()
                .id('ag-lfu-inc')
                .size(24)
                .rounded(5)
                .items_center()
                .justify_center()
                .bg(t.raised)
                .border_1()
                .border_color(t.border)
                .text_size(13)
                .text_color(cfg.topN < MAX_LFU_TOP_N ? t.foreground : t.dim)
                .when(cfg.topN < MAX_LFU_TOP_N, (el) => el
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).border_color(t.accent))
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    const latest = readLfuConfig(shared, setShared, globalThis.localStorage, !checking());
                    const nextN = clampLfuTopN(latest.topN + 1, DEFAULT_LFU_TOP_N);
                    if (state) state.setTopN(nextN, cx);
                    else saveLfuConfig({ topN: nextN }, shared, setShared);
                  }))
                .child('+'),
            ),
        ),
    )
    .child(
      h_flex()
        .px(8)
        .pt(4)
        .pb(4)
        .gap(4)
        .items_center()
        .children(LFU_TOP_N_PRESETS.map((n) => {
          const active = cfg.topN === n;
          return h_flex()
            .id(`ag-lfu-preset-${n}`)
            .flex_1()
            .h(24)
            .rounded(5)
            .items_center()
            .justify_center()
            .text_size(11.5)
            .cursor_pointer()
            .when(active, (el) => el.bg(t.accent).text_color('#ffffff').font_medium())
            .when(!active, (el) => el.bg(t.raised).border_1().border_color(t.border).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
            .on_click((_e, cx) => {
              cx.stop_propagation();
              if (state) state.setTopN(n, cx);
              else saveLfuConfig({ topN: n }, shared, setShared);
            })
            .child(String(n));
        })),
    )
    .child(
      div()
        .px(8)
        .pt(2)
        .pb(2)
        .text_size(10.5)
        .text_color(t.dim)
        .child(`按使用频次排序（同频按最近使用），前 N 个（1–${MAX_LFU_TOP_N}）`),
    );
}
