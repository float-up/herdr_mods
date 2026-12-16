// Routes Herdr notifications to macOS system notifications when Herdr is
// unfocused or on another Space, persists completed-agent alerts in the
// bottom-right done-inbox deck, and stacks transient toasts ABOVE the deck
// whenever the deck is visible so notifications never overlap.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  agents,
  checking,
  closeOverlay,
  exec,
  home,
  layout,
  panes,
  props,
  run,
  setShared,
  shared,
  spaces,
  terminals,
  theme,
  window,
} from "herdr";
import {
  dispatchSystemNotification,
  enrichNotificationProps,
  parseLoginToast,
  shouldUseSystemNotification,
} from "./model.js";
import {
  DONE_INBOX_ITEMS_KEY,
  DONE_INBOX_SEEN_KEY,
  DONE_INBOX_TRANSIENT_KEY,
  buildInboxItemFromNotification,
  buildTransientToast,
  hasFloatingMod,
  isAgentFinishedNotification,
  normalizeStoredItems,
  pushTransientToast,
  upsertInboxItem,
} from "./done-inbox-model.js";
import { sessionLabel } from "./names.js";
import { folderDisplayName } from "./tab-label.js";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };
const TRANSIENT_BUS_KEY = Symbol.for("herdr.doneInbox.transientBus.v1");

function pushTransientInMemory(toast, now) {
  let bus = globalThis[TRANSIENT_BUS_KEY];
  if (!bus) {
    bus = { items: [], waiters: new Set() };
    globalThis[TRANSIENT_BUS_KEY] = bus;
  }
  bus.items = pushTransientToast(bus.items, toast, now);
  for (const resolve of bus.waiters) resolve();
  bus.waiters.clear();
}

export default class SystemToast extends View {
  init(_props, cx) {
    this.copied = false;
    this.forwarding = false;
    this.dispatched = false;
    this.routedToInbox = false;
    this.routingChecked = false;
    this.suppressedByInbox = false;
    this._cachedResolved = null;
    this._cachedContext = null;
    this.maybeRouteToInbox(cx);
    this.maybeForwardToSystem(cx);
  }

  resolveOnce() {
    if (this._cachedResolved) return this._cachedResolved;
    const raw = props() ?? {};
    if (checking()) {
      this._cachedResolved = raw;
      return raw;
    }
    // Fast-exit BEFORE crossing FFI for agents/terminals/panes/spaces on copy or login toasts.
    if (parseLoginToast(raw.body) || (typeof raw.title === "string" && raw.title.startsWith("已复制"))) {
      this._cachedResolved = raw;
      return raw;
    }
    try {
      const ctx = {
        agents: agents(),
        terminals: terminals(),
        panes: panes(),
        spaces: spaces(),
        sessionLabel,
        folderDisplayName,
      };
      this._cachedContext = ctx;
      this._cachedResolved = enrichNotificationProps(raw, ctx);
    } catch {
      this._cachedResolved = raw;
    }
    return this._cachedResolved;
  }

  dismissSelf(raw, cx) {
    this.suppressedByInbox = true;
    if (raw?.overlay && cx?.spawn) {
      cx.spawn(async () => {
        closeOverlay(raw.overlay);
      });
    }
  }

  maybeRouteToInbox(cx) {
    if (this.routingChecked || this.routedToInbox || checking()) return false;
    this.routingChecked = true;
    const raw = props() ?? {};
    const resolved = this.resolveOnce();
    const win = window();
    const inboxMounted = hasFloatingMod(layout(), "done-inbox");
    const finished = isAgentFinishedNotification(raw, resolved);

    if (finished) {
      this.routedToInbox = true;
      try {
        const ctx = this._cachedContext ?? {
          agents: agents(),
          terminals: terminals(),
          panes: panes(),
          spaces: spaces(),
          sessionLabel,
        };
        const item = buildInboxItemFromNotification(raw, resolved, ctx, Date.now());
        const res = upsertInboxItem(
          shared(DONE_INBOX_ITEMS_KEY),
          shared(DONE_INBOX_SEEN_KEY),
          item,
        );
        if (res.changed) {
          setShared(DONE_INBOX_SEEN_KEY, res.seen);
          setShared(DONE_INBOX_ITEMS_KEY, res.items);
        }
        if (!shouldUseSystemNotification(win) && inboxMounted) {
          this.dismissSelf(raw, cx);
        }
      } catch {
        return false;
      }
      return true;
    }

    // Non-completion transient toast while the bottom-right done-inbox deck is visible:
    // dock it cleanly ABOVE the deck via in-VM transient bus (zero shared.json writes).
    if (!shouldUseSystemNotification(win) && inboxMounted) {
      const deckItems = normalizeStoredItems(shared(DONE_INBOX_ITEMS_KEY));
      if (deckItems.length > 0) {
        this.routedToInbox = true;
        try {
          const now = Date.now();
          const toast = buildTransientToast(raw, resolved, now);
          pushTransientInMemory(toast, now);
          this.dismissSelf(raw, cx);
          return true;
        } catch {
          return false;
        }
      }
    }

    return false;
  }

  maybeForwardToSystem(cx) {
    if (this.dispatched || checking() || !cx?.spawn) return false;
    const win = window();
    if (!shouldUseSystemNotification(win)) return false;

    const p = this.resolveOnce();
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
    if (this.suppressedByInbox || this.forwarding) {
      return div();
    }
    if (!this.routingChecked) this.maybeRouteToInbox(cx);
    if (this.suppressedByInbox || this.forwarding || this.maybeForwardToSystem(cx)) {
      return div();
    }

    const t = theme();
    const p = this.resolveOnce();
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
