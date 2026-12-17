import { div, svg } from 'gpui-kit';
import { h_flex, v_flex, Input, InputState } from 'gpui-base';
import { closeOverlay, exec, notify, setShared, settings, shared } from 'herdr';
import {
  MACHINE_ALIASES_SHARED_KEY,
  loadStoredMachineAliases,
  machineAliasOf,
  machineCopyValue,
  normalizeMachineAliases,
  persistMachineAliases,
  setMachineAlias,
} from './machine-aliases.js';
import {
  MACHINE_RECONNECT_SHARED_KEY,
  getMachineReconnectState,
  reconnectMachineNow,
  shortenReconnectReason,
} from './machine-reconnect.js';

let aliasesHydrated = false;

export function readMachineAliases() {
  const current = shared(MACHINE_ALIASES_SHARED_KEY);
  if (current && typeof current === 'object' && !Array.isArray(current)) {
    aliasesHydrated = true;
    return current;
  }
  if (aliasesHydrated) return {};
  aliasesHydrated = true;
  const stored = loadStoredMachineAliases();
  if (Object.keys(stored).length) {
    setShared(MACHINE_ALIASES_SHARED_KEY, stored);
  }
  return stored;
}

export function saveMachineAlias(machine, value) {
  const current = readMachineAliases();
  const next = persistMachineAliases(setMachineAlias(current, machine, value));
  setShared(MACHINE_ALIASES_SHARED_KEY, next);
  return next;
}

export function initMachineAliasDialog(dialogProps, cx) {
  const machine = dialogProps?.machine || null;
  const rawName = machine || 'This computer';
  const currentAlias = machineAliasOf(machine, readMachineAliases());
  const overlayId = dialogProps?.overlay;

  const state = {
    machine,
    rawName,
    iconMod: dialogProps?.iconMod || 'compact-spaces',
    copyValue: machineCopyValue(machine),
    copied: false,
    reconnecting: false,
    reconnectNotice: null,
    currentAlias,
    overlayId,
    handle: cx.focus_handle(),
    input: InputState.new({
      value: currentAlias,
      placeholder: `输入别名（留空恢复 ${rawName}）`,
    }),
  };

  state.submit = () => {
    saveMachineAlias(state.machine, state.input.value());
    closeOverlay(state.overlayId);
  };
  state.reset = () => {
    saveMachineAlias(state.machine, '');
    closeOverlay(state.overlayId);
  };
  state.cancel = () => {
    closeOverlay(state.overlayId);
  };
  state.reconnect = (clickCx) => {
    if (!state.machine || state.reconnecting) return;
    state.reconnecting = true;
    state.reconnectNotice = null;
    clickCx.notify();
    clickCx.spawn(async (spawnCx) => {
      try {
        const res = await reconnectMachineNow(state.machine, {
          execFn: exec,
          coreBin: typeof settings()?.core === 'string' ? settings().core : '',
          readShared: shared,
          writeShared: setShared,
          notifyFn: notify,
          displayName: state.currentAlias || state.rawName,
        });
        if (res?.ok) {
          state.reconnectNotice = { ok: true, text: '已连接' };
        } else if (res?.deduplicated) {
          state.reconnectNotice = { ok: true, text: '重连中' };
        } else {
          state.reconnectNotice = { ok: false, text: shortenReconnectReason(res?.why || res?.error || '重连失败', 60) };
        }
      } finally {
        state.reconnecting = false;
        spawnCx.notify();
      }
    });
  };

  state.input.on('submit', () => state.submit());
  state.input.focus();
  state.focusTimer = cx.timer.after(80, () => {
    state.focusTimer = null;
    state.input?.focus();
  });
  return state;
}

export function releaseMachineAliasDialog(state) {
  if (!state) return;
  state.focusTimer?.cancel?.();
  state.focusTimer = null;
  try { state.input?.release?.(); } catch { /* ignore */ }
  state.input = null;
  try { state.handle?.release?.(); } catch { /* ignore */ }
  state.handle = null;
}

export function renderMachineAliasDialog(state, t) {
  const hasAlias = Boolean(state.currentAlias);
  const rState = state.machine ? getMachineReconnectState(shared(MACHINE_RECONNECT_SHARED_KEY), state.machine) : null;
  const dialing = Boolean(state.machine && (state.reconnecting || rState?.busy));
  return v_flex()
    .id('machine-alias-dialog')
    .track_focus(state.handle)
    .size_full()
    .bg(t.popover)
    .text_color(t.foreground)
    .on_key_down((e, cx) => {
      if (e.key === 'escape') {
        cx.stop_propagation();
        state.cancel();
      }
    })
    .child(
      h_flex()
        .h(42)
        .px(16)
        .flex_none()
        .items_center()
        .justify_between()
        .border_b(1)
        .border_color(t.border)
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .child(svg(`mods/workspace-chrome/${state.machine ? 'server' : 'monitor'}.svg`).size(14).flex_none().text_color(t.accent))
            .child(div().text_size(13).font_semibold().text_color(t.foreground).child('设置机器别名')),
        )
        .child(
          div()
            .id('machine-alias-close')
            .size(24)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .rounded(6)
            .text_color(t.dim)
            .cursor_pointer()
            .hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click(() => state.cancel())
            .child(svg('mods/workspace-chrome/x.svg').size(13)),
        ),
    )
    .child(
      v_flex()
        .flex_1()
        .px(16)
        .py(12)
        .gap(8)
        .child(
          h_flex()
            .id('machine-alias-raw-copy')
            .px(6)
            .py(3)
            .mx(-6)
            .gap(8)
            .items_center()
            .justify_between()
            .rounded(5)
            .cursor_pointer()
            .hover(s => s.bg(t.hover))
            .tooltip(`点击复制：${state.copyValue}`)
            .on_click((_e, cx) => {
              cx.stop_propagation();
              cx.write_to_clipboard(state.copyValue);
              state.copied = true;
              cx.notify();
            })
            .child(
              div()
                .flex_1()
                .min_w(0)
                .text_size(11.5)
                .text_color(t.dim)
                .truncate()
                .child(`原名：${state.rawName}`),
            )
            .child(
              div()
                .flex_none()
                .text_size(11)
                .text_color(state.copied ? t.ansi2 : t.muted)
                .child(state.copied ? '已复制' : '复制'),
            ),
        )
        .child(
          h_flex()
            .h(34)
            .px(10)
            .items_center()
            .rounded(7)
            .border_1()
            .border_color(t.accent)
            .bg(t.background)
            .child(Input.new(state.input).flex_1().h_full().text_size(12.5).text_color(t.foreground)),
        ),
    )
    .child(
      h_flex()
        .h(44)
        .px(16)
        .flex_none()
        .items_center()
        .justify_between()
        .border_t(1)
        .border_color(t.border)
        .child(
          h_flex()
            .gap(6)
            .items_center()
            .when(Boolean(state.machine), el => el.child(
              h_flex()
                .id('machine-alias-reconnect')
                .px(8)
                .py(4)
                .gap(5)
                .items_center()
                .rounded(5)
                .border_1()
                .border_color(dialing ? t.accent : (state.reconnectNotice?.ok === false ? t.blocked : t.border))
                .bg(t.raised)
                .text_size(12)
                .text_color(dialing ? t.accent : (state.reconnectNotice?.ok === true ? t.ansi2 : (state.reconnectNotice?.ok === false ? t.blocked : t.foreground)))
                .when(!dialing, b => b.cursor_pointer().hover(s => s.bg(t.hover).border_color(t.accent)))
                .tooltip(dialing
                  ? '正在向该远端机器发起重连…'
                  : (state.reconnectNotice?.ok === false
                    ? `上次重连失败：${state.reconnectNotice.text} · 点击重试`
                    : '立即向该远端机器发起 SSH 重连'))
                .on_click((_e, cx) => { cx.stop_propagation(); state.reconnect(cx); })
                .child(dialing
                  ? svg('mods/workspace-chrome/spinner.svg').size(12).flex_none().spin(900)
                  : svg(`mods/${state.iconMod}/reconnect.svg`).size(12).flex_none())
                .child(dialing
                  ? '重连中…'
                  : (state.reconnectNotice?.ok === true
                    ? '已连接'
                    : (state.reconnectNotice?.ok === false ? '重试重连' : '立即重连'))),
            ))
            .child(
              div()
                .id('machine-alias-reset')
                .px(8)
                .py(4)
                .rounded(5)
                .text_size(12)
                .text_color(hasAlias ? t.muted : t.dim)
                .when(hasAlias, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(() => state.reset()))
                .child('恢复默认'),
            ),
        )
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .child(
              div()
                .id('machine-alias-cancel')
                .px(10)
                .py(4)
                .rounded(5)
                .text_size(12)
                .text_color(t.muted)
                .cursor_pointer()
                .hover(s => s.bg(t.hover).text_color(t.foreground))
                .on_click(() => state.cancel())
                .child('取消'),
            )
            .child(
              div()
                .id('machine-alias-save')
                .px(12)
                .py(4)
                .rounded(5)
                .bg(t.accent)
                .text_size(12)
                .font_medium()
                .text_color('#ffffff')
                .cursor_pointer()
                .hover(s => s.opacity(0.9))
                .on_click(() => state.submit())
                .child('保存'),
            ),
        ),
    );
}
