"""Patch only our clone of the installed Agents renderer; fail on API drift."""


def patch_agents(source):
    source = (
        'import { sessionLabel, agentIconPath } from "./names.js";\n'
        'import { createCodexMainTitleResolver } from "./codex-main-title.js";\n'
        'import { agentBadgeStyle, resolveAgentColor, resolveSpaceColor, spaceRowStyle, withAlpha } from "./theme-palette.js";\n'
        'import { machineDisplayName } from "./machine-aliases.js";\n'
        'import { AGENT_SPACE_ORDER_SHARED_KEY, AGENT_SPACE_ORDER_STORAGE_KEY, applyOrder, readSharedOrder, reorderKeys, saveSharedOrder } from "./group-order.js";\n'
        'import { createLfuTracker, getAgentLfuEntry, readLfuConfig, saveLfuConfig, selectLfuTopN, touchLfuAgent, updateLfuTracker } from "./lfu.js";\n'
        'import { SORT_MENU_HEIGHT, SORT_MENU_WIDTH, initSortMenuState, releaseSortMenuState, renderSortMenu } from "./sort-menu.js";\n'
        + source
    )
    edits = [
        (
            'import { agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout } from "herdr";',
            'import { agents, terminals, panes, focused, spaces, run, exec, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, checking, window, layout } from "herdr";',
        ),
        (
            '    if (props()?.sortMenu) return;\n',
            '    if (props()?.sortMenu) {\n      this.sortMenuState = initSortMenuState(props(), cx);\n      return;\n    }\n',
        ),
        (
            '    this.folded = new Set();\n',
            '''    try {
      const savedFolded = JSON.parse(localStorage.getItem("agents.folded") ?? "[]");
      this.folded = new Set(Array.isArray(savedFolded) ? savedFolded.filter((x) => typeof x === "string").slice(0, 200) : []);
    } catch { this.folded = new Set(); }
    this.dragGroup = null;
    this.dragGroupOver = null;
    this.dragGroupMoved = false;
    this._ageTimer = null;
    this._lastAgentOrderKey = null;
    this.lfu = createLfuTracker(localStorage, !checking());
    this.codexTitles = createCodexMainTitleResolver({ execFn: exec });
''',
        ),
        (
            '''    cx.timer.every(30000, (cx) => cx.notify());
  }''',
            '''    if (!checking()) this.armAgeTimer(cx);
  }

  armAgeTimer(cx) {
    if (this._ageTimer || checking() || window()?.visible === false) return;
    const tick = (cx) => {
      this._ageTimer = null;
      if (window()?.visible === false) return;
      if (agents().length) cx.notify();
      this._ageTimer = cx.timer.after(30000, tick);
    };
    this._ageTimer = cx.timer.after(30000, tick);
  }''',
        ),
        (
            '  migratePins(all) {\n',
            '  migratePins(all) {\n    if (!this.pendingPins.length) return;\n',
        ),
        (
            '''  render(cx) {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);''',
            '''  render(cx) {
    const t = theme();
    if (props()?.sortMenu) return renderSortMenu(this.sortMenuState, t);
    this.armAgeTimer(cx);''',
        ),
        (
            '''function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}''',
            '''function icon(p, size, color) {
  const src = agentIconPath(p);
  if (!src) return null;
  return p.tint ? svg(src).size(size).flex_none().text_color(color) : image(src).w(size).h(size).flex_none();
}''',
        ),
        (
            '''    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)''',
            '''    const subSpaceColor = groupSpace ? resolveSpaceColor(groupSpace, spaceColors ?? (shared("space.colors") ?? {}), t) : null;
    const subAgentColor = resolveAgentColor(k.program, t, subSpaceColor);
    const subBadge = agentBadgeStyle(subAgentColor, t, { focused: k.address === shown, activeStatus: st === "working" || st === "blocked" || st === "done" });
    const pic = icon(k.program, 11.5, subAgentColor);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(36)
      .pr(7)
      .rounded(6)
      .h(24)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12)''',
        ),
        (
            '''  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }''',
            '''  tree(all, addr, lead = []) {
    const kids = all instanceof Map
      ? (all.get(addr) ?? [])
      : all.filter((k) => k.parent === addr && k.state === "live");
    if (!kids.length) return [];
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }''',
        ),
        (
            '''    const all = terminals();
    this.migratePins(all);''',
            '''    const all = terminals();
    const liveKidsByParent = new Map();
    for (const k of all) {
      if (k.parent && k.state === "live") {
        let bucket = liveKidsByParent.get(k.parent);
        if (!bucket) { bucket = []; liveKidsByParent.set(k.parent, bucket); }
        bucket.push(k);
      }
    }
    const treeByAddr = new Map();
    const getTree = (addr) => {
      let subs = treeByAddr.get(addr);
      if (!subs) {
        subs = this.tree(liveKidsByParent, addr);
        treeByAddr.set(addr, subs);
      }
      return subs;
    };
    this.migratePins(all);''',
        ),
        (
            'const nested = new Set(collapsed ? [] : list.flatMap((a) => this.tree(all, a.address).map((s) => s.t.address)));',
            'const nested = new Set(collapsed ? [] : list.flatMap((a) => getTree(a.address).map((s) => s.t.address)));',
        ),
        (
            'const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...this.tree(all, a.address).map((s) => kidRank(s.t)))]));',
            '''const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...getTree(a.address).map((s) => kidRank(s.t)))]));
    const focusedState = focused();
    const focusedAgentAddr = list.find((a) => a.focused)?.address
      ?? (focusedState?.terminal && this.listed.has(focusedState.terminal) ? focusedState.terminal : null)
      ?? focusedState?.agent
      ?? null;
    this.lfu ??= createLfuTracker(localStorage, !checking());
    const lfuCfg = readLfuConfig(shared, setShared, localStorage, !checking());
    const helperStatusMap = new Map();
    for (const a of list) {
      const subs = getTree(a.address);
      if (subs.length) {
        helperStatusMap.set(a.address, subs.map((s) => ({ address: s.t.address, status: kidStatus(s.t, this.listed) })));
      }
    }
    updateLfuTracker(this.lfu, list, {
      now,
      focusedAddr: focusedAgentAddr,
      changedMap: this.changed,
      helpersMap: helperStatusMap,
      config: lfuCfg,
    });
    const lfuActive = lfuCfg.enabled;
    const lfuOf = (a) => getAgentLfuEntry(this.lfu, a, this.changed);''',
        ),
        (
            '''    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    setAgentOrder(list.map((a) => a.address));\n''',
            '''    const totalAgentCount = list.length;
    let pinned = [];
    let rest = [];
    let lfuSelection = { visible: list, hidden: [], hiddenBlocked: 0, hiddenWorking: 0 };
    if (lfuActive) {
      lfuSelection = selectLfuTopN(list, {
        topN: lfuCfg.topN,
        getCount: (a) => lfuOf(a).count,
        getLastUsed: (a) => lfuOf(a).lastUsed,
        getFallbackTime: (a) => this.since(a),
        getSeq: (a) => a.seq ?? 0,
      });
      rest = lfuSelection.visible;
    } else {
      pinned = list.filter((a) => a.pinned);
      rest = list.filter((a) => !a.pinned);
    }
    list = [...pinned, ...rest];\n''',
        ),
        (
            '  subRow(t, s, shown, compact) {',
            '  subRow(t, s, shown, compact, groupSpace = null, spaceColors = null) {',
        ),
        (
            '.when(Boolean(pic), el => el.child(div().mr(8).child(pic)))',
            '.when(Boolean(pic), el => el.child(h_flex().size(18).rounded(4.5).mr(7).flex_none().items_center().justify_center().bg(subBadge.bg).border_1().border_color(subBadge.border).child(pic)))',
        ),
        (
            '''      .on_click(() => (this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : this.peek(k.address)))''',
            '''      .on_mouse_move((_e, cx) => {
        if (groupSpace && this.dragGroup !== null && this.dragGroupOver !== groupSpace) {
          this.dragGroupOver = groupSpace;
          this.dragGroupMoved = true;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (groupSpace && this.dragGroup !== null) {
          cx.stop_propagation();
          this.finishGroupDrag?.(groupSpace, cx);
        }
      })
      .on_click(() => (this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : this.peek(k.address)))''',
        ),
        (
            '''    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");''',
            '''    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(5).h(18).rounded(4).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // Idle: a ring; done: a dot with a soft halo.
    if (a.status === "idle") return div().size(6.5).mx(3).flex_none().rounded(3.5).border(1.3).border_color(t.idle ?? t.dim);
    if (a.status === "done") return h_flex().size(13).flex_none().rounded_full().items_center().justify_center().bg(withAlpha(color, "2a")).child(div().size(6.5).rounded_full().bg(color));
    return div().size(6.5).mx(3).flex_none().rounded(3.5).bg(t.dim + "00");''',
        ),
        (
            'const pic = icon(a.program, 16, t.foreground);',
            '''const spaceColor = resolveSpaceColor({ id: a.space, name: a.space_name }, spaceColors, t);
      const agentColor = resolveAgentColor(a.program, t, spaceColor);
      const rowStyle = spaceRowStyle(spaceColor, t, a.focused);
      const badgeStyle = agentBadgeStyle(agentColor, t, { focused: a.focused, activeStatus: a.status === "working" || a.status === "blocked" || a.status === "done" });
      const pic = icon(a.program, 13.5, agentColor);''',
        ),
        (
            '''      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .mx(6)
          .px(2)
          .rounded(6)
          .flex_none()
          .items_center()
          .gap(4)
          .when(a.focused, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true)));
      }''',
            '''      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .mx(6)
          .px(2)
          .rounded(6)
          .flex_none()
          .items_center()
          .gap(4)
          .when(a.focused, (el) => el.bg(rowStyle.rowBg))
          .hover((s) => s.bg(t.hover))
          .tooltip([a.space_name, label(a)].filter(Boolean).join(" · "))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .child(h_flex().flex_1().min_w(0).justify_end().child(pic
            ? h_flex().size(18).rounded(4.5).items_center().justify_center().bg(badgeStyle.bg).border_1().border_color(badgeStyle.border).child(pic)
            : div().whitespace_nowrap().text_right().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1))))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true)));
      }''',
        ),
        (
            '''      return h_flex()
        .id(`ag-${a.address}`)
        .px(8)
        .h(30)
        .flex_none()
        .rounded(8)
        .items_center()
        .gap(9)
        .when(a.focused, (el) => el.bg(t.selected))''',
            '''      const lfuMeta = lfuActive
        ? [a.space_name, machine ? machineDisplayName(machine, machineAliases) : null].filter(Boolean).join(" · ")
        : "";
      return h_flex()
        .relative()
        .id(`ag-${a.address}`)
        .px(7)
        .h(lfuActive && lfuMeta ? 38 : 28)
        .flex_none()
        .rounded(6)
        .items_center()
        .gap(7)
        .when(a.focused, (el) => el.bg(rowStyle.rowBg).child(div().absolute().left(0).top(5).bottom(5).w(2.5).rounded(1.5).bg(rowStyle.barColor)))''',
        ),
        (
            '''    const withKids = (a, i) => {
      const subs = collapsed ? [] : this.tree(all, a.address);
      const r = row(a, i, subs);
      if (this.folded.has(a.address)) return [r];
      return [r, ...subs.map((s) => this.subRow(t, s, shown, byPriority))];
    };''',
            '''    const withKids = (a, i, groupSpace = null) => {
      const subs = collapsed ? [] : getTree(a.address);
      const r = row(a, i, subs, groupSpace);
      if (this.folded.has(a.address)) return [r];
      return [r, ...subs.map((s) => this.subRow(t, s, shown, byPriority, groupSpace ?? a.space, spaceColors))];
    };''',
        ),
        (
            '    const row = (a, i, subs = []) => {',
            '    const row = (a, i, subs = [], groupSpace = null) => {',
        ),
        (
            '      const when = this.since(a);',
            '      const lfuEntry = lfuActive ? lfuOf(a) : null;\n      const when = lfuActive ? lfuEntry.lastUsed : this.since(a);',
        ),
        (
            '''        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .when(Boolean(pic), el => el.child(div().id(`agent-fold-${a.address}`)''',
            '''        .on_hover((on, cx) => {
          const next = on ? a.address : (this.hovered === a.address ? null : this.hovered);
          if (next === this.hovered) return;
          this.hovered = next;
          cx.notify();
        })
        .on_mouse_move((_e, cx) => {
          if (groupSpace && this.dragGroup !== null && this.dragGroupOver !== groupSpace) {
            this.dragGroupOver = groupSpace;
            this.dragGroupMoved = true;
            cx.notify();
          }
        })
        .on_mouse_up("left", (_e, cx) => {
          if (groupSpace && this.dragGroup !== null) {
            cx.stop_propagation();
            this.finishGroupDrag?.(groupSpace, cx);
          }
        })
        .on_click(() => {
          touchLfuAgent(this.lfu, a.address, Date.now());
          run("pane.focus", { pane: a.pane });
        })
        .when(Boolean(pic), el => el.child(h_flex().id(`agent-fold-${a.address}`)
          .size(20).rounded(5).flex_none().items_center().justify_center()
          .bg(badgeStyle.bg).border_1().border_color(badgeStyle.border)''',
        ),
        (
            '''    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\\u0000`] > 1) detail.set(a.address, label(a));
    }''',
            '''    const raw = new Map(all.map(item => [item.address, item]));
    this.sessionTitles ??= new Map();
    for (const addr of this.sessionTitles.keys()) if (!raw.has(addr)) this.sessionTitles.delete(addr);
    this.codexTitles ??= createCodexMainTitleResolver({ execFn: exec });
    const resolvedLabels = new Map(list.map(a => [a.address, sessionLabel(a, raw.get(a.address), labels.get(a.address), this.sessionTitles, this.codexTitles)]));
    this.codexTitles.flush(cx, { allowExec: !checking() && window()?.visible !== false, liveAddresses: new Set(raw.keys()) });
    const label = (a) => resolvedLabels.get(a.address) ?? sessionLabel(a, raw.get(a.address), labels.get(a.address), this.sessionTitles, this.codexTitles);
    const machineAliases = shared("machine.aliases");
    const spaceColors = shared("space.colors") ?? {};''',
        ),
        (
            '      const more = detail.get(a.address);',
            '      const more = null;',
        ),
        (
            'const name = full ? a.space_name || label(a) : more ?? (/^\\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));',
            'const name = label(a);',
        ),
        (
            '''        .child(h_flex().flex_1().min_w(0).gap(5).items_center()
          .child(div().min_w(0).max_w(full && more ? 120 : 200).truncate().text_color(idle ? t.muted : t.foreground).child(name))
          .when(full && Boolean(more), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`\\u00b7 ${more}`))))''',
            '''        .child(lfuActive && lfuMeta
          ? v_flex().flex_1().min_w(0).gap(1).justify_center()
              .child(div().min_w(0).truncate().when(a.focused, el => el.font_medium()).text_color(idle ? t.muted : t.foreground).child(name))
              .child(h_flex().min_w(0).gap(4).items_center()
                .child(div().size(6).rounded(2).flex_none().bg(spaceColor))
                .child(div().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(lfuMeta)))
          : h_flex().flex_1().min_w(0).gap(5).items_center()
              .when(full && Boolean(a.space), el => el.child(div().size(6).rounded(2).flex_none().bg(spaceColor)))
              .child(div().min_w(0).flex_1().truncate().when(a.focused, el => el.font_medium()).text_color(idle ? t.muted : t.foreground).child(name)))''',
        ),
        (
            '.when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))',
            '.tooltip([name, a.space_name, machine ? machineDisplayName(machine, machineAliases) : null, lfuEntry && lfuEntry.count > 0 ? `使用 ${lfuEntry.count} 次` : null].filter(Boolean).join(" · "))',
        ),
        (
            '.child(this.status(t, a, byPriority && !isPinned));',
            '.child(this.status(t, a, !lfuActive && byPriority && !isPinned));',
        ),
        (
            '.when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))',
            '.when(this.hovered !== a.address && (lfuActive || Boolean(when)), el => el.child(div().flex_none().text_size(11).text_color(a.status === "working" ? t.working : (lfuActive && lfuEntry.count > 0 ? t.muted : t.dim)).child(lfuActive ? `${lfuEntry.count}×` : duration(now - when))))',
        ),
        (
            '.child(k.name || k.template || k.program?.name || k.address)',
            '.child(sessionLabel(k, k, k.template || k.program?.name || k.address, this.sessionTitles))',
        ),
        (
            '''    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? SECTION[r] : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }''',
            '''    const savedSpaceOrder = !lfuActive && !byPriority
      ? readSharedOrder(AGENT_SPACE_ORDER_SHARED_KEY, AGENT_SPACE_ORDER_STORAGE_KEY, shared, setShared)
      : [];
    const pinnedGroup = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, space: null, members: pinned }] : [];
    let bodyGroups = [];
    if (lfuActive) {
      if (rest.length) {
        bodyGroups = [{ id: "lfu-top", label: `Frequent · Top ${lfuCfg.topN}`, status: null, space: null, members: rest, hideHeader: pinned.length === 0 }];
      }
    } else if (byPriority) {
      for (const a of rest) {
        const r = rankOf(a) || RANK.idle;
        const id = `sec-${r}`;
        if (bodyGroups.at(-1)?.id === id) bodyGroups.at(-1).members.push(a);
        else bodyGroups.push({ id, label: SECTION[r], status: SECTION_STATUS[r], space: null, members: [a] });
      }
    } else {
      const bySpace = new Map();
      for (const a of rest) {
        const key = a.space ?? "";
        let group = bySpace.get(key);
        if (!group) {
          group = { id: `sp-${key}`, label: a.space_name || "", status: null, space: key, members: [] };
          bySpace.set(key, group);
          bodyGroups.push(group);
        }
        group.members.push(a);
      }
      bodyGroups = applyOrder(bodyGroups, savedSpaceOrder, (g) => g.space);
    }
    const groups = [...pinnedGroup, ...bodyGroups];
    const spaceGroupKeys = !lfuActive && !byPriority ? bodyGroups.map((g) => g.space) : [];
    const dragFromGroupIdx = !lfuActive && !byPriority && this.dragGroup !== null ? spaceGroupKeys.indexOf(this.dragGroup) : -1;
    const finishGroupDrag = (targetSpace, cx) => {
      const from = this.dragGroup;
      const over = this.dragGroupOver;
      const moved = this.dragGroupMoved;
      this.dragGroup = null;
      this.dragGroupOver = null;
      this.dragGroupMoved = false;
      if (!lfuActive && !byPriority && from !== null && targetSpace && over === targetSpace && from !== targetSpace) {
        const next = reorderKeys(spaceGroupKeys, savedSpaceOrder, from, targetSpace);
        if (next) saveSharedOrder(AGENT_SPACE_ORDER_SHARED_KEY, AGENT_SPACE_ORDER_STORAGE_KEY, next, setShared);
        cx.notify();
        return true;
      }
      if (from !== null) cx.notify();
      return moved;
    };
    this.finishGroupDrag = finishGroupDrag;
    if (!lfuActive && !byPriority) {
      list = groups.flatMap((g) => g.members);
    }
    const nextOrder = list.map((a) => a.address);
    const nextOrderKey = nextOrder.join("\\0");
    if (nextOrderKey !== this._lastAgentOrderKey) {
      this._lastAgentOrderKey = nextOrderKey;
      setAgentOrder(nextOrder);
    }''',
        ),
        (
            '''    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .child(div().truncate().text_color(t[g.status] ?? t.dim).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g) => [header(g), ...(this.folded.has(g.id) ? [] : g.members.flatMap(withKids))]);''',
            '''    const header = (g, gi = 0) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      const draggable = !byPriority && Boolean(g.space);
      const groupColor = g.space ? resolveSpaceColor({ id: g.space, name: g.label }, spaceColors, t) : null;
      const groupIdx = draggable ? spaceGroupKeys.indexOf(g.space) : -1;
      const headRow = h_flex()
        .relative()
        .id(g.id)
        .px(6)
        .h(22)
        .flex_none()
        .gap(5)
        .rounded(5)
        .items_center()
        .text_size(11.5)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .when(draggable, (el) => el.tooltip(`${g.label || g.space} · 拖动排序`))
        .when(draggable && this.dragGroup === g.space && this.dragGroupOver !== g.space, (el) => el.opacity(0.5))
        .when(draggable && this.dragGroup !== null && this.dragGroupOver === g.space && this.dragGroup !== g.space && dragFromGroupIdx >= 0 && groupIdx >= 0, (el) => el.child(
          div().absolute().left(0).right(0).h(2).bg(t.accent)
            .when(dragFromGroupIdx < groupIdx, (line) => line.bottom(0))
            .when(dragFromGroupIdx > groupIdx, (line) => line.top(0)),
        ))
        .when(!draggable, (el) => el.on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          try { localStorage.setItem("agents.folded", JSON.stringify([...this.folded].slice(-200))); } catch {}
          cx.notify();
        }))
        .when(draggable, (el) => el
          .on_mouse_down("left", () => {
            this.dragGroup = g.space;
            this.dragGroupOver = g.space;
            this.dragGroupMoved = false;
          })
          .on_mouse_move((_e, cx) => {
            if (this.dragGroup !== null && this.dragGroupOver !== g.space) {
              this.dragGroupOver = g.space;
              this.dragGroupMoved = true;
              cx.notify();
            }
          })
          .on_mouse_up("left", (_e, cx) => {
            cx.stop_propagation();
            const from = this.dragGroup;
            const moved = this.dragGroupMoved;
            if (finishGroupDrag(g.space, cx)) return;
            if (from === g.space && !moved) {
              open ? this.folded.add(g.id) : this.folded.delete(g.id);
              try { localStorage.setItem("agents.folded", JSON.stringify([...this.folded].slice(-200))); } catch {}
              cx.notify();
            }
          }))
        .when(Boolean(groupColor), (el) => el.child(div().size(7).rounded(2.5).flex_none().bg(groupColor)))
        .child(div().truncate().text_color(g.status ? (t[g.status] ?? t.dim) : (groupColor ? t.muted : t.dim)).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_size(11).text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
      return gi > 0
        ? v_flex().flex_none().child(div().h(1).w_full().px(8).mt(6).mb(4).child(div().size_full().bg(t.border + "66"))).child(headRow)
        : headRow;
    };
    const lfuFooter = (!collapsed && lfuActive && lfuSelection.hidden.length > 0)
      ? [
          h_flex()
            .id("ag-lfu-more")
            .mt(4)
            .px(8)
            .h(26)
            .flex_none()
            .rounded(6)
            .items_center()
            .justify_between()
            .gap(6)
            .text_size(11)
            .text_color(t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip("关闭 LFU 限制并展示全部 Agent")
            .on_click((_e, cx) => {
              saveLfuConfig({ enabled: false }, shared, setShared);
              cx.notify();
            })
            .child(
              h_flex()
                .min_w(0)
                .gap(5)
                .items_center()
                .child(div().truncate().child(`还有 ${lfuSelection.hidden.length} 个低频 Agent`))
                .when(lfuSelection.hiddenBlocked > 0, (el) => el.child(div().flex_none().text_color(t.blocked).child(`· ${lfuSelection.hiddenBlocked} 待处理`)))
                .when(lfuSelection.hiddenBlocked === 0 && lfuSelection.hiddenWorking > 0, (el) => el.child(div().flex_none().text_color(t.working).child(`· ${lfuSelection.hiddenWorking} 运行中`))),
            )
            .child(div().flex_none().text_color(t.accent).child("展开全部")),
        ]
      : [];
    const rows = collapsed
      ? list.flatMap((a, i) => withKids(a, i, null))
      : [
          ...groups.flatMap((g, gi) => (g.hideHeader
            ? g.members.flatMap((a, i) => withKids(a, i, null))
            : [header(g, gi), ...(this.folded.has(g.id) ? [] : g.members.flatMap((a, i) => withKids(a, i, !lfuActive && !byPriority ? g.space : null)))])),
          ...lfuFooter,
        ];''',
        ),
        (
            '''      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(16)
            .h(41)
            .pt(14)
            .pb(5)
            .flex_none()
            .items_center()
            .justify_between()
            .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Agents"))
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "session-agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
                .tooltip(`Sort agents: ${sort.label}`)
                .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
            ),
        ),
      )''',
            '''      .bg(t.chrome)
      .text_size(12.5)
      .when(!collapsed, (el) =>
        el
          .child(
            h_flex()
              .h(9)
              .flex_none()
              .items_center()
              .justify_center()
              .child(div().w(28).h(2.5).rounded_full().bg(t.dim + "48")),
          )
          .child(
            h_flex()
              .pl(12)
              .pr(8)
              .h(26)
              .flex_none()
              .items_center()
              .justify_between()
              .gap(6)
              .child(
                h_flex()
                  .gap(5)
                  .items_center()
                  .min_w(0)
                  .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("AGENTS"))
                  .when(lfuActive && totalAgentCount > 0, (el) => el.child(
                    div()
                      .text_size(10.5)
                      .text_color(t.dim)
                      .child(lfuSelection.hidden.length > 0 ? `${list.length}/${totalAgentCount}` : String(totalAgentCount)),
                  )),
              )
              .child(
                h_flex()
                  .gap(4)
                  .items_center()
                  .flex_none()
                  .child(
                    h_flex()
                      .id("ag-lfu-toggle")
                      .h(20)
                      .px(6)
                      .rounded(5)
                      .items_center()
                      .justify_center()
                      .text_size(10.5)
                      .font_medium()
                      .cursor_pointer()
                      .when(lfuActive, (el) => el.bg(t.accent + "22").border_1().border_color(t.accent + "66").text_color(t.accent).hover((s) => s.bg(t.accent + "33")))
                      .when(!lfuActive, (el) => el.text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)))
                      .tooltip(lfuActive
                        ? `LFU Top ${lfuCfg.topN} 已开启 · 左键关闭 · 右键调整数量`
                        : `开启 LFU Top ${lfuCfg.topN} 展示 · 右键调整数量`)
                      .on_mouse_down("right", (_e, cx) => {
                        cx.stop_propagation();
                        openOverlay({ mod: "session-agents", kind: "popup", width: SORT_MENU_WIDTH, height: SORT_MENU_HEIGHT, props: { sortMenu: true } });
                      })
                      .on_click((_e, cx) => {
                        cx.stop_propagation();
                        saveLfuConfig({ enabled: !lfuActive }, shared, setShared);
                        cx.notify();
                      })
                      .child(lfuActive ? `LFU ${lfuCfg.topN}` : "LFU"),
                  )
                  .child(
                    div()
                      .id("ag-sort")
                      .size(22)
                      .flex_none()
                      .flex()
                      .items_center()
                      .justify_center()
                      .rounded(5)
                      .cursor_pointer()
                      .text_color(t.dim)
                      .hover((s) => s.bg(t.hover).text_color(t.foreground))
                      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                      .on_mouse_down("right", (_e, cx) => {
                        cx.stop_propagation();
                        openOverlay({ mod: "session-agents", kind: "popup", width: SORT_MENU_WIDTH, height: SORT_MENU_HEIGHT, props: { sortMenu: true } });
                      })
                      .on_click((_e, cx) => {
                        cx.stop_propagation();
                        const nextSort = sort.id === "grouped" ? "priority" : "grouped";
                        setShared("agents.sort", nextSort);
                        if (lfuActive) saveLfuConfig({ enabled: false }, shared, setShared);
                        cx.notify();
                      })
                      .tooltip(lfuActive
                        ? `LFU Top ${lfuCfg.topN} 已开启 · 左键切换为 ${sort.id === "grouped" ? "Priority" : "Grouped by space"} · 右键打开菜单`
                        : `Sort agents: ${sort.label} · 左键切换为 ${sort.id === "grouped" ? "Priority" : "Grouped by space"} · 右键打开菜单`)
                      .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(13)),
                  ),
              ),
          ),
      )''',
        ),
        (
            '.child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows))',
            '.child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).pb(8).overflow_y_scrollbar().mode("always").on_mouse_up("left", (_e, cx) => { if (this.dragGroup !== null) this.finishGroupDrag?.(this.dragGroupOver, cx); }).on_window_mouse_up("left", (_e, cx) => { if (this.dragGroup === null) return; cx.timer.after(0, (cx) => { if (this.dragGroup === null) return; this.dragGroup = null; this.dragGroupOver = null; this.dragGroupMoved = false; cx.notify(); }); }).children(rows))',
        ),
        (
            '''                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}''',
            '''                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }

  close() {
    try { this._ageTimer?.cancel?.(); } catch {}
    this._ageTimer = null;
    this.codexTitles?.dispose?.();
    this.codexTitles = null;
    if (this.sortMenuState) {
      releaseSortMenuState(this.sortMenuState);
      this.sortMenuState = null;
    }
  }
}''',
        ),
    ]
    for before, after in edits:
        if source.count(before) != 1:
            raise ValueError('Installed Agents version is incompatible with session title integration: ' + before)
        source = source.replace(before, after, 1)
    return source
