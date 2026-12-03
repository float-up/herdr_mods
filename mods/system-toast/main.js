// Routes Herdr notifications to macOS system notifications when Herdr is
// unfocused or on another Space, and keeps native in-app toasts when focused.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, checking, closeOverlay, exec, home, panes, props, run, spaces, terminals, theme, window } from "herdr";
import {
  dispatchSystemNotification,
  enrichNotificationProps,
  parseLoginToast,
  shouldUseSystemNotification,
} from "./model.js";
import { sessionLabel } from "./names.js";
import { folderDisplayName } from "./tab-label.js";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };

export default class SystemToast extends View {
  init(_props, cx) {
    this.copied = false;
    this.forwarding = false;
    this.dispatched = false;
    this.maybeForwardToSystem(cx);
  }

  resolvedProps() {
    const raw = props() ?? {};
    if (checking()) return raw;
    try {
      return enrichNotificationProps(raw, {
        agents: agents(),
        terminals: terminals(),
        panes: panes(),
        spaces: spaces(),
        sessionLabel,
        folderDisplayName,
      });
    } catch {
      return raw;
    }
  }

  maybeForwardToSystem(cx) {
    if (this.dispatched || checking() || !cx?.spawn) return false;
    const win = window();
    if (!shouldUseSystemNotification(win)) return false;

    const p = this.resolvedProps();
    this.dispatched = true;
    this.forwarding = true;
    const homeDir = home();
    cx.spawn(async () => {
      try {
        await dispatchSystemNotification(p, win, exec, { homeDir });
      } finally {
        if (p.overlay) closeOverlay(p.overlay);
      }
    });
    return true;
  }

  render(cx) {
    if (this.forwarding || this.maybeForwardToSystem(cx)) {
      return div();
    }

    const t = theme();
    const p = this.resolvedProps();
    const login = parseLoginToast(p.body);
    const command = login ? login.command : null;
    const text = (value) => p.fitHeight
      ? div().child(value)
      : div().truncate().child(typeof value === "string" ? value.split("\n", 1)[0] : value);

    return h_flex()
      .id("toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(70).flex_none().py(12))
      .when(!p.fitHeight, (el) => el.size_full())
      .px(18)
      .gap(12)
      .items_center()
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        if (p.overlay) closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon === "icons/codex.svg" ? "mods/session-agents/codex.svg" : p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .child(text(login ? login.title : p.title ?? "").font_semibold().text_size(13).text_color(t.foreground))
          .when(!login && Boolean(p.body), (el) => el.child(text(p.body).text_size(12).text_color(t.muted)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => {
                cx.stop_propagation();
                cx.write_to_clipboard(command);
                this.copied = true;
                cx.notify();
              })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}
