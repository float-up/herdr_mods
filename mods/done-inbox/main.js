// Persistent bottom-right multi-layer card deck for completed agent notifications,
// with native GPU tear-off page animation and a non-overlapping top slot for
// transient toasts whenever the deck is visible.

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, checking, run, setShared, shared, spaces, terminals, theme, window } from "herdr";
import {
  DONE_INBOX_COLLAPSED_KEY,
  DONE_INBOX_ITEMS_KEY,
  DONE_INBOX_SEEN_KEY,
  DONE_INBOX_TRANSIENT_KEY,
  clearInboxItems,
  deckVisibleSlice,
  dismissInboxItem,
  formatCompletedAge,
  nextTransientExpiryMs,
  normalizeAgentIcon,
  normalizeStoredItems,
  pruneTransientToasts,
  syncDoneAgentsIntoInbox,
} from "./model.js";
import { sessionLabel } from "./names.js";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };
const TEAR_DURATION_MS = 270;
const DECK_WIDTH = 320;
const CARD_HEIGHT = 84;
const TRANSIENT_BUS_KEY = Symbol.for("herdr.doneInbox.transientBus.v1");

function getTransientBus() {
  let bus = globalThis[TRANSIENT_BUS_KEY];
  if (!bus) {
    bus = { items: [], waiters: new Set() };
    globalThis[TRANSIENT_BUS_KEY] = bus;
  }
  return bus;
}

function readTransientStore(now) {
  const bus = getTransientBus();
  const pruned = pruneTransientToasts(bus.items, now);
  if (pruned.length !== bus.items.length) bus.items = pruned;
  return bus.items;
}

function writeTransientStore(next) {
  const bus = getTransientBus();
  bus.items = Array.isArray(next) ? next : [];
  for (const resolve of bus.waiters) resolve();
  bus.waiters.clear();
}

function waitForTransientUpdate() {
  const bus = getTransientBus();
  return new Promise((resolve) => {
    bus.waiters.add(resolve);
  });
}

function alpha(hex, aa) {
  return typeof hex === "string" && hex.length === 7 ? hex + aa : hex;
}

function renderItemIcon(item, t, size = 16) {
  const src = normalizeAgentIcon(item.icon);
  if (src) {
    return item.iconTint
      ? svg(src).size(size).flex_none().text_color(t.foreground)
      : image(src).w(size).h(size).flex_none();
  }
  return div().size(8).rounded_full().flex_none().bg(t.done);
}

export default class DoneInbox extends View {
  init(_props, cx) {
    this.ageTimer = null;
    this.transientTimer = null;
    this.transientTimerDeadline = null;
    this.tearTimer = null;
    this.tearTimerDeadline = null;
    this.pageIndex = 0;
    this.lastTopId = null;
    this.tearing = [];
    this.copiedToastId = null;
    this._closed = false;
    if (!checking() && cx) {
      const legacy = shared(DONE_INBOX_TRANSIENT_KEY);
      if (Array.isArray(legacy) && legacy.length > 0) {
        const active = pruneTransientToasts(legacy, Date.now());
        if (active.length > 0) writeTransientStore(active);
        setShared(DONE_INBOX_TRANSIENT_KEY, null);
      }
      if (cx.spawn) {
        cx.spawn(async (loopCx) => {
          while (!this._closed) {
            await waitForTransientUpdate();
            if (this._closed) break;
            loopCx.notify();
          }
        });
      }
    }
  }

  close() {
    this._closed = true;
    this.ageTimer?.cancel();
    this.ageTimer = null;
    this.tearTimer?.cancel();
    this.tearTimer = null;
    this.tearTimerDeadline = null;
    this.transientTimer?.cancel();
    this.transientTimer = null;
    this.transientTimerDeadline = null;
  }

  pruneTearing(now = Date.now()) {
    if (this.tearing.length === 0) return;
    this.tearing = this.tearing.filter((entry) => entry && (entry.endsAt ?? 0) > now);
  }

  syncTimers(cx, items, activeTransient, collapsed, now = Date.now()) {
    if (checking() || !cx?.timer) return;
    this.pruneTearing(now);

    const visible = window()?.visible !== false;
    const needAgeTimer = visible && !collapsed && items.length > 0;
    if (needAgeTimer && !this.ageTimer) {
      this.ageTimer = cx.timer.every(30000, (tickCx) => {
        if (window()?.visible === false || Boolean(shared(DONE_INBOX_COLLAPSED_KEY))) {
          this.ageTimer?.cancel();
          this.ageTimer = null;
          return;
        }
        tickCx.notify();
      });
    } else if (!needAgeTimer && this.ageTimer) {
      this.ageTimer.cancel();
      this.ageTimer = null;
    }

    if (this.tearing.length > 0) {
      const earliestEnd = this.tearing.reduce((min, e) => Math.min(min, e.endsAt), Infinity);
      if (!this.tearTimer || this.tearTimerDeadline !== earliestEnd) {
        const tearWaitMs = Math.max(30, earliestEnd - now + 15);
        this.tearTimer?.cancel();
        this.tearTimerDeadline = earliestEnd;
        this.tearTimer = cx.timer.after(tearWaitMs, (doneCx) => {
          this.tearTimer = null;
          this.tearTimerDeadline = null;
          this.pruneTearing(Date.now());
          doneCx.notify();
        });
      }
    } else if (this.tearTimer) {
      this.tearTimer.cancel();
      this.tearTimer = null;
      this.tearTimerDeadline = null;
    }

    const waitMs = nextTransientExpiryMs(activeTransient, now);
    if (waitMs !== null) {
      const earliestExpiry = activeTransient.reduce((min, item) => Math.min(min, item.expiresAt ?? Infinity), Infinity);
      if (!this.transientTimer || this.transientTimerDeadline !== earliestExpiry) {
        this.transientTimer?.cancel();
        this.transientTimerDeadline = earliestExpiry;
        this.transientTimer = cx.timer.after(waitMs, (tickCx) => {
          this.transientTimer = null;
          this.transientTimerDeadline = null;
          const bus = getTransientBus();
          const latest = pruneTransientToasts(bus.items, Date.now());
          if (latest.length !== bus.items.length) {
            bus.items = latest;
            tickCx.notify();
          }
        });
      }
    } else if (this.transientTimer) {
      this.transientTimer.cancel();
      this.transientTimer = null;
      this.transientTimerDeadline = null;
    }
  }

  syncFromAgents() {
    if (checking()) return;
    const allAgents = agents();
    if (!Array.isArray(allAgents) || allAgents.length === 0) return;
    const doneAgents = allAgents.filter((a) => a?.status === "done" && a.address);
    if (doneAgents.length === 0) return;
    const currentSeen = shared(DONE_INBOX_SEEN_KEY);
    const seenMap = currentSeen && typeof currentSeen === "object" ? currentSeen : {};
    const hasUnseenDone = doneAgents.some((a) => {
      const seq = typeof a.seq === "number" && Number.isFinite(a.seq) ? a.seq : 0;
      return seenMap[a.address] !== seq;
    });
    if (!hasUnseenDone) return;

    const currentItems = shared(DONE_INBOX_ITEMS_KEY);
    const synced = syncDoneAgentsIntoInbox(
      currentItems,
      currentSeen,
      {
        agents: allAgents,
        terminals: terminals(),
        spaces: spaces(),
        sessionLabel,
      },
      Date.now(),
    );
    if (synced.changed) {
      setShared(DONE_INBOX_SEEN_KEY, synced.seen);
      setShared(DONE_INBOX_ITEMS_KEY, synced.items);
    }
  }

  tearOut(item, cx) {
    if (!item) return;
    const res = dismissInboxItem(shared(DONE_INBOX_ITEMS_KEY), item.id);
    if (!res.changed) return;
    if (res.items.length === 0) {
      this.tearing = [];
      this.tearTimer?.cancel();
      this.tearTimer = null;
      this.tearTimerDeadline = null;
      setShared(DONE_INBOX_ITEMS_KEY, res.items);
      return;
    }
    const endsAt = Date.now() + TEAR_DURATION_MS;
    if (!this.tearing.some((x) => x.item?.id === item.id)) {
      this.tearing = [...this.tearing, { item, endsAt }];
    }
    setShared(DONE_INBOX_ITEMS_KEY, res.items);
  }

  openAndTear(item, cx) {
    if (item?.action?.name) {
      run(item.action.name, item.action.args ?? {});
    } else if (item?.pane) {
      run("pane.focus", { pane: item.pane });
    } else if (item?.address) {
      run("agent.focus", { terminal: item.address });
    }
    this.tearOut(item, cx);
  }

  flipPage(delta, total, cx) {
    if (total <= 1) return;
    this.pageIndex = ((this.pageIndex + delta) % total + total) % total;
    cx?.notify?.();
  }

  clearAll() {
    this.tearing = [];
    this.pageIndex = 0;
    setShared(DONE_INBOX_ITEMS_KEY, clearInboxItems());
  }

  dismissTransient(toastId) {
    const next = readTransientStore(Date.now()).filter((t) => t.id !== toastId);
    writeTransientStore(next);
  }

  toggleCollapsed() {
    setShared(DONE_INBOX_COLLAPSED_KEY, !Boolean(shared(DONE_INBOX_COLLAPSED_KEY)));
  }

  renderTransientSlot(toasts, hasDeckBelow, t, stop) {
    if (toasts.length === 0) return null;
    return v_flex()
      .id("done-inbox-transient-slot")
      .w_full()
      .px(6)
      .pt(6)
      .pb(hasDeckBelow ? 8 : 6)
      .gap(6)
      .when(hasDeckBelow, (el) => el.border_b(1).border_color(t.border))
      .children(
        toasts.map((toast) => {
          const isLogin = Boolean(toast.loginCommand);
          return h_flex()
            .id(`transient-${toast.id}`)
            .w_full()
            .px(10)
            .py(8)
            .gap(9)
            .rounded(7)
            .bg(t.raised)
            .border(1)
            .border_color(t.border)
            .items_center()
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_mouse_down("left", stop)
            .on_click(() => {
              if (toast.action?.name) run(toast.action.name, toast.action.args ?? {});
              this.dismissTransient(toast.id);
            })
            .child(
              toast.icon
                ? image(toast.icon).w(16).h(16).flex_none()
                : div().size(7).rounded_full().flex_none().bg(t[DOT[toast.level] ?? "accent"]),
            )
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .gap(2)
                .child(div().truncate().text_size(12).font_semibold().text_color(t.foreground).child(toast.title || "Herdr"))
                .when(!isLogin && Boolean(toast.body), (el) =>
                  el.child(div().truncate().text_size(11).text_color(t.muted).child(toast.body.split("\n", 1)[0])),
                )
                .when(isLogin, (el) =>
                  el.child(
                    h_flex()
                      .gap(6)
                      .items_center()
                      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(toast.loginCommand))
                      .child(
                        div()
                          .id(`transient-copy-${toast.id}`)
                          .flex_none()
                          .px(6)
                          .py(2)
                          .rounded(4)
                          .bg(t.surface)
                          .text_size(11)
                          .text_color(t.foreground)
                          .cursor_pointer()
                          .hover((s) => s.bg(t.hover))
                          .on_mouse_down("left", stop)
                          .on_click((_e, evCx) => {
                            evCx.stop_propagation();
                            evCx.write_to_clipboard(toast.loginCommand);
                            this.copiedToastId = toast.id;
                            evCx.notify();
                          })
                          .child(this.copiedToastId === toast.id ? "Copied" : "Copy"),
                      ),
                  ),
                ),
            )
            .child(
              div()
                .id(`transient-close-${toast.id}`)
                .size(20)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(4)
                .cursor_pointer()
                .text_color(t.dim)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_mouse_down("left", stop)
                .on_click((_e, evCx) => {
                  evCx.stop_propagation();
                  this.dismissTransient(toast.id);
                })
                .child(svg("mods/workspace-chrome/x.svg").size(11)),
            );
        }),
      );
  }

  renderDeckCard(item, depth, isTearing, now, t, stop) {
    const meta = [item.spaceName, item.programName].filter(Boolean).join(" · ");
    const subline = item.summary ? (meta ? `${meta} · ${item.summary}` : item.summary) : meta;
    const age = formatCompletedAge(item.completedAt, now);

    // Physical multi-layer card geometry (front page = depth 0, stacked sheets peek below).
    let topPx = 8;
    let leftPx = 0;
    let widthPx = DECK_WIDTH;
    let heightPx = CARD_HEIGHT;
    let opacityVal = 1;
    let cardBg = t.surface;

    if (isTearing) {
      topPx = -16;
      leftPx = DECK_WIDTH - 40;
      widthPx = DECK_WIDTH;
      heightPx = 44;
      opacityVal = 0;
      cardBg = t.surface;
    } else if (depth === 1) {
      topPx = 16;
      leftPx = 7;
      widthPx = DECK_WIDTH - 14;
      heightPx = CARD_HEIGHT - 2;
      opacityVal = 0.78;
      cardBg = t.raised;
    } else if (depth >= 2) {
      topPx = 23;
      leftPx = 14;
      widthPx = DECK_WIDTH - 28;
      heightPx = CARD_HEIGHT - 4;
      opacityVal = 0.44;
      cardBg = t.chrome;
    }

    const easing = isTearing ? "ease-in" : "ease-out";
    const duration = isTearing ? 250 : 230;
    const isFront = !isTearing && depth === 0;

    let card = v_flex()
      .id(`done-page-${item.id}`)
      .absolute()
      .top(topPx)
      .left(leftPx)
      .w(widthPx)
      .h(heightPx)
      .opacity(opacityVal)
      .rounded(8)
      .bg(cardBg)
      .border(1)
      .border_color(t.border)
      .overflow_hidden()
      .transition("top", { duration, easing })
      .transition("left", { duration, easing })
      .transition("width", { duration, easing })
      .transition("height", { duration, easing })
      .transition("opacity", { duration: isTearing ? 220 : 210, easing });

    if (!isFront && !isTearing) {
      // Peeking stacked page edge: clean sheet depth with subtle left spine tint.
      return card.child(
        div().absolute().left(0).top(6).bottom(6).w(2).rounded(1).bg(alpha(t.done, depth === 1 ? "88" : "44")),
      );
    }

    card = card
      .when(isFront, (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .tooltip("点击跳转并撕去当前完成页")
          .on_mouse_down("left", stop)
          .on_click((_e, evCx) => this.openAndTear(item, evCx)),
      )
      // Subtle top perforation line + left green page spine
      .child(div().w_full().h(3).border_b(1).border_dashed().border_color(alpha(t.dim, "40")))
      .child(div().absolute().left(0).top(8).bottom(8).w(2).rounded(1).bg(t.done))
      .child(
        v_flex()
          .flex_1()
          .px(11)
          .py(7)
          .justify_between()
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(renderItemIcon(item, t, 16))
              .child(
                v_flex()
                  .flex_1()
                  .min_w(0)
                  .gap(2)
                  .child(
                    h_flex()
                      .gap(6)
                      .items_center()
                      .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(item.title))
                      .when((item.count ?? 1) > 1, (el) =>
                        el.child(
                          div()
                            .px(4)
                            .h(15)
                            .flex()
                            .items_center()
                            .rounded(3)
                            .bg(t.raised)
                            .text_size(10)
                            .text_color(t.muted)
                            .child(`×${item.count}`),
                        ),
                      )
                      .when(Boolean(age), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(age))),
                  )
                  .when(Boolean(subline), (el) =>
                    el.child(div().truncate().text_size(11).text_color(t.muted).child(subline)),
                  ),
              ),
          )
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .child(div().text_size(10.5).text_color(t.dim).child("点击卡片跳转"))
              .child(
                h_flex()
                  .id(`done-tear-${item.id}`)
                  .h(20)
                  .px(7)
                  .gap(4)
                  .rounded(5)
                  .items_center()
                  .bg(alpha(t.done, "1f"))
                  .text_size(11)
                  .font_medium()
                  .text_color(t.done)
                  .cursor_pointer()
                  .hover((s) => s.bg(alpha(t.done, "36")))
                  .tooltip("确认完成并撕去这一页（不切换当前终端）")
                  .on_mouse_down("left", stop)
                  .on_click((_e, evCx) => {
                    evCx.stop_propagation();
                    this.tearOut(item, evCx);
                  })
                  .child(svg("mods/workspace-chrome/check.svg").size(11).flex_none())
                  .child("Done"),
              ),
          ),
      );

    return card;
  }

  render(cx) {
    if (checking()) return div();
    this.syncFromAgents();

    const now = Date.now();
    const items = normalizeStoredItems(shared(DONE_INBOX_ITEMS_KEY));
    if (items.length === 0 && this.tearing.length > 0) {
      this.tearing = [];
    }
    const transient = readTransientStore(now);
    const hasDeck = items.length > 0;
    const collapsed = hasDeck && Boolean(shared(DONE_INBOX_COLLAPSED_KEY)) && this.tearing.length === 0;
    this.syncTimers(cx, items, transient, collapsed, now);
    if (!hasDeck && transient.length === 0) return div();

    // When a brand new completion arrives at index 0, surface it to the front page.
    const topId = items[0]?.id ?? null;
    if (topId && topId !== this.lastTopId) {
      this.pageIndex = 0;
      this.lastTopId = topId;
    } else if (!topId) {
      this.lastTopId = null;
      this.pageIndex = 0;
    }

    const t = theme();
    const stop = (_e, evCx) => evCx.stop_propagation();
    const transientSlot = this.renderTransientSlot(transient, hasDeck, t, stop);

    if (!hasDeck) {
      return v_flex().id("done-inbox-shell").w(332).text_color(t.foreground).child(transientSlot);
    }

    if (collapsed && items.length > 0) {
      return v_flex()
        .id("done-inbox-shell")
        .w(transient.length > 0 ? 332 : 164)
        .text_color(t.foreground)
        .when(Boolean(transientSlot), (el) => el.child(transientSlot))
        .child(
          h_flex()
            .id("done-inbox-pill")
            .h(30)
            .px(10)
            .gap(7)
            .items_center()
            .justify_between()
            .cursor_pointer()
            .rounded(6)
            .hover((s) => s.bg(t.hover))
            .on_mouse_down("left", stop)
            .on_click(() => this.toggleCollapsed())
            .tooltip("展开已完成任务堆叠信箱")
            .child(
              h_flex().gap(7).items_center()
                .child(div().size(7).rounded_full().flex_none().bg(t.done))
                .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Completed"))
                .child(
                  div()
                    .px(5)
                    .h(17)
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(4)
                    .bg(alpha(t.done, "24"))
                    .text_size(11)
                    .font_semibold()
                    .text_color(t.done)
                    .child(String(items.length)),
                ),
            )
            .child(svg("mods/workspace-chrome/chevron-down.svg").size(12).flex_none().text_color(t.dim)),
        );
    }

    const { activeIndex, layers } = deckVisibleSlice(items, this.pageIndex, 3);
    this.pageIndex = activeIndex;
    const visualDepthCount = Math.max(layers.length, this.tearing.length > 0 ? 1 : 0);
    const stageHeight = visualDepthCount >= 3 ? 112 : visualDepthCount === 2 ? 104 : 96;

    // Paint back-to-front (deepest peeking sheet first, active front sheet next,
    // and any currently tearing sheet LAST on top so it peels cleanly off!).
    const paintedPages = [
      ...[...layers].reverse().map(({ item, depth }) =>
        this.renderDeckCard(item, depth, false, now, t, stop),
      ),
      ...this.tearing.map((entry) =>
        this.renderDeckCard(entry.item, 0, true, now, t, stop),
      ),
    ];

    const counterLabel = items.length > 1 ? `${activeIndex + 1} / ${items.length}` : String(items.length);

    return v_flex()
      .id("done-inbox-shell")
      .w(332)
      .text_color(t.foreground)
      .when(Boolean(transientSlot), (el) => el.child(transientSlot))
      .child(
        v_flex()
          .id("done-inbox")
          .w_full()
          .child(
            h_flex()
              .h(30)
              .px(10)
              .gap(6)
              .flex_none()
              .items_center()
              .child(div().size(7).rounded_full().flex_none().bg(t.done))
              .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Completed"))
              .when(items.length > 0, (el) =>
                el.child(
                  div()
                    .px(5)
                    .h(17)
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(4)
                    .bg(alpha(t.done, "24"))
                    .text_size(10.5)
                    .font_semibold()
                    .text_color(t.done)
                    .child(counterLabel),
                ),
              )
              .child(div().flex_1())
              .when(items.length > 1, (el) =>
                el
                  .child(
                    div()
                      .id("done-page-prev")
                      .size(20)
                      .flex_none()
                      .flex()
                      .items_center()
                      .justify_center()
                      .rounded(4)
                      .cursor_pointer()
                      .text_color(t.dim)
                      .hover((s) => s.bg(t.hover).text_color(t.foreground))
                      .tooltip("上一页")
                      .on_mouse_down("left", stop)
                      .on_click((_e, evCx) => this.flipPage(-1, items.length, evCx))
                      .child(svg("mods/workspace-chrome/chevron-left.svg").size(12)),
                  )
                  .child(
                    div()
                      .id("done-page-next")
                      .size(20)
                      .flex_none()
                      .flex()
                      .items_center()
                      .justify_center()
                      .rounded(4)
                      .cursor_pointer()
                      .text_color(t.dim)
                      .hover((s) => s.bg(t.hover).text_color(t.foreground))
                      .tooltip("下一页")
                      .on_mouse_down("left", stop)
                      .on_click((_e, evCx) => this.flipPage(1, items.length, evCx))
                      .child(svg("mods/workspace-chrome/chevron-right.svg").size(12)),
                  )
                  .child(
                    div()
                      .id("done-inbox-clear")
                      .px(5)
                      .h(20)
                      .flex()
                      .items_center()
                      .rounded(4)
                      .cursor_pointer()
                      .text_size(10.5)
                      .text_color(t.dim)
                      .hover((s) => s.bg(t.hover).text_color(t.foreground))
                      .on_mouse_down("left", stop)
                      .on_click(() => this.clearAll())
                      .tooltip("全部标记为已确认")
                      .child("Clear"),
                  ),
              )
              .when(items.length > 0, (el) =>
                el.child(
                  div()
                    .id("done-inbox-collapse")
                    .size(20)
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(4)
                    .cursor_pointer()
                    .text_color(t.dim)
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .on_mouse_down("left", stop)
                    .on_click(() => this.toggleCollapsed())
                    .tooltip("收起为角标（不清空消息）")
                    .child(svg("mods/workspace-chrome/minus.svg").size(12)),
                ),
              ),
          )
          .child(
            div()
              .id("done-deck-stage")
              .relative()
              .w(DECK_WIDTH)
              .mx(6)
              .mb(6)
              .h(stageHeight)
              .overflow_hidden()
              .transition("height", { duration: 220, easing: "ease-out" })
              .children(paintedPages),
          ),
      );
  }
}
