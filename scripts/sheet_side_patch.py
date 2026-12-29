"""Patch our clone of Herdr 0.1.21+ sheet-side sidebar for machine aliases; fail on API drift."""


def _replace_once(source, before, after, label):
    if source.count(before) != 1:
        raise ValueError(f'Installed sheet-side version is incompatible ({label}): ' + before[:120])
    return source.replace(before, after, 1)


def patch_sheet_side_main(source):
    source = (
        'import { machineDisplayName, machineTooltipName } from "./machine-aliases.js";\n'
        'import { initMachineAliasDialog, readMachineAliases, renderMachineAliasDialog, releaseMachineAliasDialog } from "./machine-alias-dialog.js";\n'
        'import { MACHINE_RECONNECT_SHARED_KEY, getMachineReconnectState, listReconnectableMachines } from "./machine-reconnect.js";\n'
        'import { readLfuConfig, saveLfuConfig } from "./lfu.js";\n'
        'import { SORT_MENU_HEIGHT, SORT_MENU_WIDTH, initSortMenuState, releaseSortMenuState, renderSortMenu } from "./sort-menu.js";\n'
        + source
    )
    source = _replace_once(
        source,
        'import { View, div, image } from "gpui-kit";\n',
        'import { View, div, image, svg } from "gpui-kit";\n',
        'main gpui-kit svg import',
    )
    source = _replace_once(
        source,
        'import { agents, checking, keys, layout, openOverlay, props, run, spaces, theme, updates, window } from "herdr";\n',
        'import { agents, checking, keys, layout, machines, openOverlay, props, run, setShared, shared, spaces, theme, updates, window } from "herdr";\n',
        'main herdr imports',
    )
    source = _replace_once(
        source,
        '    if (options?.menu) { this.menu = new SidebarMenu(options, cx); return; }\n',
        '    if (options?.renameMachineDialog) { this.aliasDialog = initMachineAliasDialog(options, cx); return; }\n'
        '    if (options?.sortMenu) { this.sortMenuState = initSortMenuState(options, cx); return; }\n'
        '    if (options?.menu) { this.menu = new SidebarMenu(options, cx); return; }\n'
        '    readMachineAliases();\n',
        'main init',
    )
    source = _replace_once(
        source,
        '    const label = machine ?? "This computer";\n',
        '    const aliases = readMachineAliases();\n'
        '    const label = machineDisplayName(machine, aliases);\n'
        '    const tooltipLabel = machineTooltipName(machine, aliases);\n',
        'main footer label',
    )
    source = source.replace('mod: "sheet-side"', 'mod: "sheet-side-aliases"')
    source = _replace_once(
        source,
        '      .child(this.button(t, "sheet-machines", machine ? "server" : "monitor", label, openMachines).w(22))\n',
        '      .child(this.button(t, "sheet-machines", machine ? "server" : "monitor", tooltipLabel, openMachines).w(22))\n',
        'main narrow footer button',
    )
    source = _replace_once(
        source,
        '        .text_size(12.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().on_click(openMachines)\n',
        '        .text_size(12.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip(tooltipLabel).on_click(openMachines)\n',
        'main footer machine button',
    )
    source = _replace_once(
        source,
        '''  cancelSpaceDrag(cx) {
    if (this.spaces.pressed === null) return;
    this.spaces.pressed = this.spaces.over = null;
    cx.notify();
  }''',
        '''  cancelSpaceDrag(cx) {
    let changed = false;
    if (this.spaces.pressed !== null) {
      this.spaces.pressed = this.spaces.over = null;
      changed = true;
    }
    if (this.spaces.dragMachine !== null) {
      this.spaces.dragMachine = null;
      this.spaces.dragMachineOver = null;
      this.spaces.dragMachineMoved = false;
      changed = true;
    }
    if (changed) cx.notify();
  }''',
        'main cancelSpaceDrag',
    )
    source = _replace_once(
        source,
        '        .on_mouse_up("left", (_e, cx) => this.cancelSpaceDrag(cx))\n',
        '        .on_mouse_up("left", (_e, cx) => { if (this.spaces.dragMachine !== null) { this.spaces.finishMachineDrag?.(this.spaces.dragMachineOver, cx); return; } this.cancelSpaceDrag(cx); })\n',
        'main spaceList mouse up',
    )
    source = _replace_once(
        source,
        '    const { app, mode } = updates();\n',
        '    const now = Date.now();\n'
        '    if (!this._updatesCache || now - (this._updatesCacheAt ?? 0) >= 30000) {\n'
        '      this._updatesCache = updates();\n'
        '      this._updatesCacheAt = now;\n'
        '    }\n'
        '    const { app, mode } = this._updatesCache;\n',
        'main footer updates cache',
    )
    source = _replace_once(
        source,
        '''      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button !== "left") this.cancelSpaceDrag(cx);
      })''',
        '''      .on_window_mouse_up("left", (_e, cx) => {
        if (this.spaces.pressed === null && this.spaces.dragMachine === null) return;
        cx.timer.after(0, (cx) => this.cancelSpaceDrag(cx));
      })''',
        'main spaceList window mouse up',
    )
    source = _replace_once(
        source,
        '''  agentsTitle(t) {
    const list = agents();
    const needs = groupedBySpace() ? list.filter(a => a.status === "blocked").length : 0;
    return h_flex().gap(6).items_center().child("Agents")
      .when(list.length > 0, el => el.child(div().text_color(t.dim).opacity(0.8).child(String(list.length))))
      .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`${needs} ${needs === 1 ? "needs" : "need"} you`)));
  }''',
        '''  agentsTitle(t) {
    const list = agents();
    const lfuSummary = this.agents?.lastLfuSummary;
    const lfuActive = Boolean(lfuSummary?.enabled);
    const needs = (!lfuActive && groupedBySpace()) ? list.filter(a => a.status === "blocked").length : 0;
    const countText = lfuActive && lfuSummary.hidden > 0
      ? `${lfuSummary.visible}/${lfuSummary.total}`
      : String(list.length);
    return h_flex().gap(6).items_center().child("Agents")
      .when(list.length > 0, el => el.child(div().text_color(t.dim).opacity(0.8).child(countText)))
      .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`${needs} ${needs === 1 ? "needs" : "need"} you`)));
  }''',
        'main agentsTitle lfu count',
    )
    source = _replace_once(
        source,
        '''  agentList(t, narrow) {
    const grouped = groupedBySpace();
    const sort = this.button(t, "sheet-agent-sort", grouped ? "layers" : "clock",
      `Sort agents: ${grouped ? "Grouped by space" : "Priority"}`,
      () => openOverlay({ mod: "agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }));
    return v_flex().size_full().min_h(0).text_size(13)
      .when(!narrow, el => el.child(this.heading(t, this.agentsTitle(t)).mx(8).mt(6).child(sort)))
      .when(!narrow && agents().length === 0, el => el.child(div().px(16).text_size(12).line_height("18px").text_color(t.dim)
        .tooltip("Older versions and agents inside tmux may not report it.")
        .child("Agents show up here once they report their status.")))
      .child(v_flex().id("sheet-agents").flex_1().min_h(0).px(narrow ? 0 : 8)
        .overflow_y_scrollbar().mode("hover").children(this.agents.rows(t, narrow)))''',
        '''  agentList(t, narrow, cx) {
    const agentRows = this.agents.rows(t, narrow, cx);
    const grouped = groupedBySpace();
    const lfuCfg = readLfuConfig(shared, setShared, localStorage, !checking());
    const lfuActive = lfuCfg.enabled;
    const openSortMenu = () => openOverlay({ mod: "sheet-side-aliases", kind: "popup", width: SORT_MENU_WIDTH, height: SORT_MENU_HEIGHT, props: { sortMenu: true } });
    const lfuToggle = h_flex().id("sheet-agent-lfu").h(20).px(6).rounded(5).flex_none().items_center().justify_center()
      .text_size(10.5).font_medium().cursor_pointer()
      .when(lfuActive, el => el.bg(t.accent + "22").border_1().border_color(t.accent + "66").text_color(t.accent).hover(s => s.bg(t.accent + "33")))
      .when(!lfuActive, el => el.text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)))
      .tooltip(lfuActive
        ? `LFU Top ${lfuCfg.topN} 已开启 · 左键关闭 · 右键调整数量`
        : `开启 LFU Top ${lfuCfg.topN} 展示 · 右键调整数量`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openSortMenu(); })
      .on_click((_e, cx) => {
        cx.stop_propagation();
        saveLfuConfig({ enabled: !lfuActive }, shared, setShared);
        cx.notify();
      })
      .child(lfuActive ? `LFU ${lfuCfg.topN}` : "LFU");
    const nextSort = grouped ? "priority" : "grouped";
    const nextSortLabel = grouped ? "Priority" : "Grouped by space";
    const currentSortLabel = grouped ? "Grouped by space" : "Priority";
    const sortTooltip = lfuActive
      ? `LFU Top ${lfuCfg.topN} 已开启 · 左键切换为 ${nextSortLabel} · 右键打开菜单`
      : `Sort agents: ${currentSortLabel} · 左键切换为 ${nextSortLabel} · 右键打开菜单`;
    const sort = this.button(t, "sheet-agent-sort", grouped ? "layers" : "clock",
      sortTooltip,
      (_e, cx) => {
        cx.stop_propagation();
        setShared("agents.sort", nextSort);
        if (lfuActive) saveLfuConfig({ enabled: false }, shared, setShared);
        cx.notify();
      })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openSortMenu(); });
    return v_flex().size_full().min_h(0).text_size(13)
      .when(!narrow, el => el.child(this.heading(t, this.agentsTitle(t)).mx(8).mt(6)
        .child(h_flex().gap(4).items_center().flex_none().child(lfuToggle).child(sort))))
      .when(!narrow && agents().length === 0, el => el.child(div().px(16).text_size(12).line_height("18px").text_color(t.dim)
        .tooltip("Older versions and agents inside tmux may not report it.")
        .child("Agents show up here once they report their status.")))
      .child(v_flex().id("sheet-agents").flex_1().min_h(0).px(narrow ? 0 : 8)
        .overflow_y_scrollbar().mode("hover")
        .on_window_mouse_up("left", (_e, cx) => {
          if (this.agents.dragGroup === null) return;
          cx.timer.after(0, (cx) => {
            if (this.agents.dragGroup === null) return;
            this.agents.dragGroup = null;
            this.agents.dragGroupOver = null;
            this.agents.dragGroupMoved = false;
            cx.notify();
          });
        })
        .on_mouse_up("left", (_e, cx) => {
          if (this.agents.dragGroup !== null) this.agents.finishGroupDrag?.(this.agents.dragGroupOver, cx);
        })
        .children(agentRows))''',
        'main agentList lfu and drag release',
    )
    source = _replace_once(
        source,
        '''      .child(this.heading(t, narrow ? "" : "Spaces").mt(1).mx(narrow ? 0 : 8)
        .when(narrow, el => el.justify_center().px(0))
        .child(this.button(t, "sheet-new-space", "plus", "New space", () => run("space.new"))))''',
        '''      .child((() => {
        const ms = machines();
        const offlineMachines = listReconnectableMachines(this.spaces.machines, ms, allSpaces.map(s => s.machine).filter(Boolean));
        const rStore = shared(MACHINE_RECONNECT_SHARED_KEY);
        const anyOfflineDialing = offlineMachines.some(name => this.spaces._dialingLocal?.has(name) || getMachineReconnectState(rStore, name)?.busy);
        const aliases = offlineMachines.length ? readMachineAliases() : null;
        return this.heading(t, narrow ? "" : "Spaces").mt(1).mx(narrow ? 0 : 8)
          .when(narrow, el => el.justify_center().px(0))
          .child(h_flex().gap(2).items_center().flex_none()
            .when(!narrow && offlineMachines.length > 0, el => el.child(
              h_flex().id("machines-reconnect-all").size(26).flex_none().items_center().justify_center().rounded(7)
                .text_color(anyOfflineDialing ? t.accent : t.blocked)
                .when(!anyOfflineDialing, b => b.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)))
                .tooltip(anyOfflineDialing
                  ? "正在重连离线远端机器…"
                  : `立即重连全部离线机器（${offlineMachines.length} 台：${offlineMachines.map(name => machineDisplayName(name, aliases)).join("、")}）`)
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .on_click((_e, cx) => { if (!anyOfflineDialing) this.spaces.dialAllOffline(offlineMachines, cx); })
                .child(anyOfflineDialing
                  ? svg("mods/workspace-chrome/spinner.svg").size(14).flex_none().spin(900)
                  : svg("mods/sheet-side-aliases/reconnect.svg").size(14).flex_none())))
            .child(this.button(t, "sheet-new-space", "plus", "New space", () => run("space.new"))));
      })())''',
        'main spaceList reconnect-all button',
    )
    source = _replace_once(
        source,
        '  render() {\n    const t = theme();\n    if (this.menu) return this.menu.render(t);\n',
        '  render(cx) {\n    const t = theme();\n    if (this.aliasDialog) return renderMachineAliasDialog(this.aliasDialog, t);\n'
        '    if (this.sortMenuState) return renderSortMenu(this.sortMenuState, t);\n'
        '    if (this.menu) return this.menu.render(t);\n'
        '    this.spaces?.syncSharedReconnect?.(cx);\n'
        '    this.spaces?.armTimers?.(cx);\n'
        '    this.agents?.armTimers?.(cx);\n',
        'main render',
    )
    source = _replace_once(
        source,
        '      case "agents": return this.agents ? this.agentList(t, narrow) : div().size_full();\n',
        '      case "agents": return this.agents ? this.agentList(t, narrow, cx) : div().size_full();\n',
        'main render pass cx to agentList',
    )
    source = _replace_once(
        source,
        '''      default: return this.spaces ? this.spaceList(t, narrow, window()?.platform === "macos", width) : div().size_full();
    }
  }
}''',
        '''      default: return this.spaces ? this.spaceList(t, narrow, window()?.platform === "macos", width) : div().size_full();
    }
  }

  close() {
    try { this.spaces?.close?.(); } catch {}
    try { this.agents?.close?.(); } catch {}
    if (this.aliasDialog) {
      releaseMachineAliasDialog(this.aliasDialog);
      this.aliasDialog = null;
    }
    if (this.sortMenuState) {
      releaseSortMenuState(this.sortMenuState);
      this.sortMenuState = null;
    }
    try { this.menu?.handle?.release?.(); } catch {}
    try { this.menu?.scroll?.release?.(); } catch {}
    try { this.scroll?.release?.(); } catch {}
    this.scroll = null;
  }
}''',
        'main close',
    )
    return source


def patch_sheet_side_spaces(source):
    source = (
        'import { machineDisplayName, machineTooltipName } from "./machine-aliases.js";\n'
        'import { readMachineAliases } from "./machine-alias-dialog.js";\n'
        'import { MACHINE_ORDER_SHARED_KEY, MACHINE_ORDER_STORAGE_KEY, applyOrder, machineOrderKey, readSharedOrder, reorderKeys, saveSharedOrder } from "./group-order.js";\n'
        'import { MACHINE_RECONNECT_SHARED_KEY, canQuickReconnect, getMachineReconnectState, mergeMachineUpdate, reconnectMachineNow, shortenReconnectReason } from "./machine-reconnect.js";\n'
        + source
    )
    source = _replace_once(
        source,
        'import { spaces, machines, panes, run, openOverlay, exec, hc, shared, setShared, watchFolder, window, checking, layoutOptions } from "herdr";',
        'import { spaces, machines, panes, run, openOverlay, exec, hc, shared, setShared, watchFolder, window, checking, layoutOptions, notify, settings } from "herdr";',
        'spaces herdr notify/settings import',
    )
    source = source.replace('mod: "sheet-side"', 'mod: "sheet-side-aliases"')
    source = _replace_once(
        source,
        '    this.pressed = null;\n    this.over = null;\n',
        '    this.pressed = null;\n    this.over = null;\n    this.dragMachine = null;\n    this.dragMachineOver = null;\n    this.dragMachineMoved = false;\n    this.machineOrderKeys = [];\n    this.machinesInFlight = false;\n    this._checkTimer = null;\n    this._machineTimer = null;\n    this._lastMachinesSig = null;\n    this._lastReconnectSeq = 0;\n    this._dialingLocal = new Set();\n    this.inFlightKeys = new Set();\n    this.inFlightByMachine = new Map();\n    this.machineBackoff = new Map();\n',
        'spaces drag init',
    )
    source = _replace_once(
        source,
        '''    this.refreshMachines(cx);
    cx.timer.every(15000, cx => { if (window()?.visible) this.refreshMachines(cx); });
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, cx => { if (window()?.visible) this.checkNew(cx); });
  }''',
        '''    this.refreshMachines(cx);
    this.armTimers(cx);
  }

  armTimers(cx) {
    if (checking() || window()?.visible === false) return;
    if (!this._machineTimer) {
      const nextMachineDelay = () => {
        const hasPendingReconnect = Object.keys(this.reconnecting ?? {}).length > 0;
        const ms = machines();
        const hasLoading = ms.some((m) => m.layout === "loading");
        const hasNeedsLogin = (this.machines ?? []).some((m) => m.state === "needs_login");
        const hasOffline = (this.machines ?? []).some((m) => m.state === "unreachable" || m.state === "connecting");
        return (hasPendingReconnect || hasLoading || hasNeedsLogin || hasOffline) ? 15000 : 45000;
      };
      const tickMachines = (cx) => {
        this._machineTimer = null;
        if (window()?.visible === false) return;
        this.refreshMachines(cx);
        this._machineTimer = cx.timer.after(nextMachineDelay(), tickMachines);
      };
      this._machineTimer = cx.timer.after(nextMachineDelay(), tickMachines);
    }
    if (!this._checkTimer) {
      const tickCheck = (cx) => {
        this._checkTimer = null;
        if (window()?.visible === false) return;
        this.checkNew(cx);
        const now = Date.now();
        const fast = Boolean(this.ordering) || now < (this._fastCheckUntil ?? 0);
        this._checkTimer = cx.timer.after(fast ? 250 : 1200, tickCheck);
      };
      this._checkTimer = cx.timer.after(250, tickCheck);
    }
  }

  close() {
    try { this._checkTimer?.cancel?.(); } catch {}
    try { this._machineTimer?.cancel?.(); } catch {}
    this._checkTimer = null;
    this._machineTimer = null;
    if (this.watching) {
      for (const pending of this.watching.values()) {
        try { pending?.cancel?.(); } catch {}
      }
      this.watching.clear();
    }
  }''',
        'spaces timers and close',
    )
    source = _replace_once(
        source,
        '''  checkNew(cx) {
    const now = Date.now();
    const sp = spaces(), ms = machines();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes(), ms);
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now, ms)) cx.notify();
  }''',
        '''  checkNew(cx) {
    if (window()?.visible === false) return;
    const now = Date.now();
    const sp = spaces(), ms = machines();
    let hasUnshown = false;
    for (const s of sp) {
      if (!this.shown.has(s.id)) {
        this.born[s.id] ??= now;
        hasUnshown = true;
      }
    }
    if (hasUnshown) this._fastCheckUntil = now + 2000;
    const mSig = ms.map((m) => `${m.name ?? ""}:${m.layout}`).join("|");
    if (this._lastMachinesSig !== null && mSig !== this._lastMachinesSig) {
      this.refreshMachines(cx);
    }
    this._lastMachinesSig = mSig;
    const due = this.due(now, sp, panes(), ms);
    if (due.size) this.refreshGit(due, cx);
    if (hasUnshown || this.orderingDue(now, ms)) cx.notify();
  }''',
        'spaces checkNew',
    )
    source = _replace_once(
        source,
        '''    const returned = new Set();
    for (const m of ms) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) returned.add(m.name);
      this.ready[m.name] = ready;
    }
    const active = window()?.active;
    for (const [key, machine] of placeByKey) {
      if (returned.has(machine)) due.add(key);
      if (active && (this.git[key] || this.unsure.has(key)) && !this.folded.has(machine)
        && now - (this.checked[key] ?? 0) > FALLBACK) due.add(key);
    }
    return due;''',
        '''    const activeKeys = new Set();
    for (let i = 0; i < sp.length; i++) if (sp[i].active) activeKeys.add(locations[i].key);
    const returned = new Set();
    const machineLayout = new Map();
    for (const m of ms) {
      machineLayout.set(m.name ?? null, m.layout);
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) {
        this.machineBackoff?.delete(m.name);
        returned.add(m.name);
      }
      this.ready[m.name] = ready;
    }
    const active = window()?.active;
    for (const [key, machine] of placeByKey) {
      if (returned.has(machine)) due.add(key);
      const interval = machine && !activeKeys.has(key) ? 150000 : FALLBACK;
      if (active && (this.git[key] || this.unsure.has(key)) && !this.folded.has(machine)
        && now - (this.checked[key] ?? 0) > interval) due.add(key);
    }
    for (const k of [...due]) {
      const on = placeByKey.get(k) ?? JSON.parse(k)[0];
      if (!on) continue;
      const layoutState = machineLayout.get(on);
      if (layoutState && layoutState !== "ready") {
        due.delete(k);
        this.unsure.add(k);
        continue;
      }
      const backoff = this.machineBackoff?.get(on);
      if (backoff && now < backoff.until) {
        due.delete(k);
      }
    }
    return due;''',
        'spaces due multi-ssh backoff',
    )
    source = _replace_once(
        source,
        '''  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\\n$/, ""), repo = common.stdout.replace(/\\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\\/heads\\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }''',
        '''  // Per-machine isolated git scheduler: prevents one stalled SSH machine from blocking healthy hosts.
  refreshGit(keys, cx) {
    this.inFlightKeys ??= new Set();
    this.inFlightByMachine ??= new Map();
    this.machineBackoff ??= new Map();
    for (const k of keys) {
      if (!this.inFlightKeys.has(k)) this.pending.add(k);
    }
    this.pumpGit(cx);
  }

  pumpGit(cx) {
    if (!this.pending.size) {
      this.refreshing = this.inFlightKeys.size > 0;
      return;
    }
    const now = Date.now();
    while (this.inFlightKeys.size < AT_ONCE && this.pending.size > 0) {
      let picked = null;
      let pickedOn = null;
      for (const k of [...this.pending]) {
        const on = JSON.parse(k)[0] ?? null;
        if (on) {
          const backoff = this.machineBackoff.get(on);
          if (backoff && now < backoff.until) {
            this.pending.delete(k);
            this.unsure.add(k);
            continue;
          }
        }
        const mKey = on ?? "";
        const activeCount = this.inFlightByMachine.get(mKey) ?? 0;
        const cap = !on ? 4 : ((this.machineBackoff.get(on)?.failures ?? 0) > 0 ? 1 : 2);
        if (activeCount < cap) {
          picked = k;
          pickedOn = on;
          break;
        }
      }
      if (!picked) break;
      this.pending.delete(picked);
      this.inFlightKeys.add(picked);
      const mKey = pickedOn ?? "";
      this.inFlightByMachine.set(mKey, (this.inFlightByMachine.get(mKey) ?? 0) + 1);
      this.refreshing = true;
      cx.spawn(async (cx) => {
        let changed = false;
        try {
          changed = await this.check(picked, cx);
        } finally {
          this.inFlightKeys.delete(picked);
          const left = (this.inFlightByMachine.get(mKey) ?? 1) - 1;
          if (left <= 0) this.inFlightByMachine.delete(mKey);
          else this.inFlightByMachine.set(mKey, left);
          this.pumpGit(cx);
          if (changed) cx.notify();
        }
      });
    }
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    const prev = this.git[key];
    const hadPrev = key in this.git;
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    const execOpts = on ? { cwd, on, timeout: 5000 } : { cwd, on };
    const sameGit = (a, b) => {
      if (a === b) return true;
      if (!a || !b) return false;
      return a.name === b.name && a.branch === b.branch && a.ahead === b.ahead && a.behind === b.behind && a.repo === b.repo && a.linked === b.linked;
    };
    const recordRemoteFailure = () => {
      if (!on) return;
      const cur = this.machineBackoff?.get(on);
      const failures = (cur?.failures ?? 0) + 1;
      const backoffMs = Math.min(300000, 60000 * (failures === 1 ? 1 : failures === 2 ? 3 : 5));
      this.machineBackoff?.set(on, { failures, until: Date.now() + backoffMs });
      for (const k of [...this.pending]) {
        if (JSON.parse(k)[0] === on) {
          this.pending.delete(k);
          this.unsure.add(k);
        }
      }
    };
    try {
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], execOpts),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], execOpts),
      );
      if (r.code !== 0 || common.code !== 0) {
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          recordRemoteFailure();
          this.unsure.add(key);
          this.git[key] ??= null;
          return !hadPrev;
        }
        if (on) this.machineBackoff?.delete(on);
        this.git[key] = null;
        return !hadPrev || prev !== null;
      }
      const top = r.stdout.replace(/\\n$/, ""), repo = common.stdout.replace(/\\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], execOpts),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], execOpts),
      );
      if (on) this.machineBackoff?.delete(on);
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\\/heads\\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
      return !hadPrev || !sameGit(prev, info);
    } catch {
      recordRemoteFailure();
      this.git[key] ??= null;
      this.unsure.add(key);
      return !hadPrev;
    }
  }''',
        'spaces refreshGit and check multi-ssh isolation',
    )
    source = _replace_once(
        source,
        '''  refreshMachines(cx) {
    cx.spawn(async cx => {
      try {
        const known = await coreMachines();
        if (known) {
          this.machines = known;
          this.machinesLoaded = true;
          // Another version may have re-paired the machine while this store was inactive.
          let repaired = false;
          for (const machine of known) {
            if (machine.state !== "connected" || !Object.hasOwn(this.reconnecting, machine.name)) continue;
            if (this.reconnecting[machine.name].busy) continue;
            delete this.reconnecting[machine.name];
            repaired = true;
          }
          if (repaired) this.save("machines.reconnecting", this.reconnecting);
        }
      } catch {}
      cx.notify();
    });
  }''',
        '''  refreshMachines(cx) {
    if (window()?.visible === false || this.machinesInFlight) return;
    this.machinesInFlight = true;
    cx.spawn(async cx => {
      let changed = false;
      try {
        const known = await coreMachines();
        if (known) {
          if (!this.machinesLoaded || JSON.stringify(known) !== JSON.stringify(this.machines)) {
            this.machines = known;
            changed = true;
          }
          this.machinesLoaded = true;
          // Another version may have re-paired the machine while this store was inactive.
          let repaired = false;
          for (const machine of known) {
            if (machine.state !== "connected" || !Object.hasOwn(this.reconnecting, machine.name)) continue;
            if (this.reconnecting[machine.name].busy) continue;
            delete this.reconnecting[machine.name];
            repaired = true;
          }
          if (repaired) {
            this.save("machines.reconnecting", this.reconnecting);
            changed = true;
          }
        }
      } catch {}
      this.machinesInFlight = false;
      if (changed) cx.notify();
    });
  }

  syncSharedReconnect(cx) {
    const rStore = shared(MACHINE_RECONNECT_SHARED_KEY);
    if (!rStore?.seq || rStore.seq === this._lastReconnectSeq) return;
    this._lastReconnectSeq = rStore.seq;
    const lastName = rStore.lastMachine;
    const lastEntry = lastName ? rStore.machines?.[lastName] : null;
    if (lastName && lastEntry && !lastEntry.busy) {
      if (lastEntry.state === "connected") this.machineBackoff?.delete(lastName);
      if (!checking()) this.refreshMachines(cx);
    }
  }

  dialMachine(name, cx, { silent = false } = {}) {
    if (!name || this._dialingLocal?.has(name)) return;
    const aliases = readMachineAliases();
    const displayName = machineDisplayName(name, aliases);
    this._dialingLocal ??= new Set();
    this._dialingLocal.add(name);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await reconnectMachineNow(name, {
          execFn: exec,
          coreBin: typeof settings()?.core === "string" ? settings().core : "",
          readShared: shared,
          writeShared: setShared,
          notifyFn: notify,
          displayName,
          silent,
        });
        if (res?.machine) {
          this.machines = mergeMachineUpdate(this.machines, res.machine);
          this.machinesLoaded = true;
        }
        if (res?.ok) {
          this.machineBackoff?.delete(name);
        }
      } finally {
        this._dialingLocal.delete(name);
        this.refreshMachines(cx);
        cx.notify();
      }
    });
  }

  dialAllOffline(names, cx) {
    this._dialingLocal ??= new Set();
    const targets = (names ?? []).filter((n) => n && !this._dialingLocal.has(n));
    if (!targets.length) return;
    const aliases = readMachineAliases();
    for (const name of targets) this._dialingLocal.add(name);
    cx.notify();
    cx.spawn(async (cx) => {
      let okCount = 0;
      let failCount = 0;
      try {
        await Promise.all(targets.map(async (name) => {
          try {
            const res = await reconnectMachineNow(name, {
              execFn: exec,
              coreBin: typeof settings()?.core === "string" ? settings().core : "",
              readShared: shared,
              writeShared: setShared,
              displayName: machineDisplayName(name, aliases),
              silent: true,
            });
            if (res?.machine) {
              this.machines = mergeMachineUpdate(this.machines, res.machine);
              this.machinesLoaded = true;
            }
            if (res?.ok) {
              okCount++;
              this.machineBackoff?.delete(name);
            } else if (!res?.deduplicated) {
              failCount++;
            }
          } finally {
            this._dialingLocal.delete(name);
          }
        }));
        if (okCount + failCount > 0) {
          try {
            notify({
              title: failCount === 0 ? `已重连全部 ${okCount} 台远端机器` : `重连完成：${okCount} 台成功，${failCount} 台仍不可达`,
              body: failCount === 0 ? "SSH 空间连接已恢复" : "可点击单台机器旁的「重试」再次发起重连",
              level: failCount === 0 ? "success" : "warning",
              timeout: failCount === 0 ? 2500 : 4500,
            });
          } catch {}
        }
      } finally {
        this.refreshMachines(cx);
        cx.notify();
      }
    });
  }''',
        'spaces refreshMachines diff',
    )
    source = _replace_once(
        source,
        '''    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {''',
        '''    const savedMachineOrder = readSharedOrder(MACHINE_ORDER_SHARED_KEY, MACHINE_ORDER_STORAGE_KEY, shared, setShared);
    const machineNames = applyOrder([null, ...remote], savedMachineOrder, machineOrderKey);
    this.machineOrderKeys = machineNames.map(machineOrderKey);
    const dragFromMachineIdx = this.dragMachine !== null ? this.machineOrderKeys.indexOf(this.dragMachine) : -1;
    const finishMachineDrag = (targetKey, cx) => {
      const from = this.dragMachine;
      const over = this.dragMachineOver;
      const moved = this.dragMachineMoved;
      this.dragMachine = null;
      this.dragMachineOver = null;
      this.dragMachineMoved = false;
      if (from !== null && targetKey && over === targetKey && from !== targetKey) {
        const next = reorderKeys(this.machineOrderKeys, savedMachineOrder, from, targetKey);
        if (next) saveSharedOrder(MACHINE_ORDER_SHARED_KEY, MACHINE_ORDER_STORAGE_KEY, next, setShared);
        cx.notify();
        return true;
      }
      if (from !== null) cx.notify();
      return moved;
    };
    this.finishMachineDrag = finishMachineDrag;
    const aliases = readMachineAliases();
    const reconnectStore = shared(MACHINE_RECONNECT_SHARED_KEY);
    const layoutByName = new Map(ms.map((k) => [k.name ?? null, k.layout]));
    return machineNames.flatMap((m, machineIndex) => {
      const machineKey = machineOrderKey(m);''',
        'spaces machine order',
    )
    source = _replace_once(
        source,
        'const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);',
        '''const layoutState = layoutByName.get(m) ?? null;
      const rState = m ? getMachineReconnectState(reconnectStore, m) : null;
      const dialing = Boolean(m && (this._dialingLocal?.has(m) || rState?.busy));
      const quickReconnect = Boolean(m && (dialing || canQuickReconnect(m, machine, layoutState)));
      const effectiveConnected = !m || (connected && layoutState !== "unavailable" && !dialing);
      const rawStateLabel = (machine?.state ?? (layoutState === "unavailable" ? "unreachable" : "asleep")).replace(/_/g, " ");
      const reconnectErr = !dialing && rState?.error ? shortenReconnectReason(rState.error, 120) : null;
      const reconnectWhy = machine?.why ? shortenReconnectReason(machine.why, 120) : null;
      const dotColor = effectiveConnected ? t.ansi2 : dialing ? t.accent : (rebuilt || login || quickReconnect) ? t.blocked : t.dim;
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(dotColor);''',
        'spaces machine reconnect state',
    )
    source = _replace_once(
        source,
        '''      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          this.save("machines.folded", [...this.folded]);
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))''',
        '''      const displayName = machineDisplayName(m, aliases);
      const tooltipName = machineTooltipName(m, aliases);
      const reconnectTooltip = dialing
        ? `正在立即重连 ${displayName}…`
        : reconnectErr
          ? `上次重连失败：${reconnectErr} · 点击重试`
          : machine?.state === "connecting"
            ? "正在连接（网络切换后可能阻塞）· 点击立即重新拨号"
            : reconnectWhy
              ? `当前状态：${rawStateLabel}（${reconnectWhy}）· 点击立即重连`
              : `当前状态：${rawStateLabel} · 点击立即重连`;
      const head = h_flex().relative().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${tooltipName} needs a login: run ${login}. Click for Copy.` : m ? `${tooltipName} · ${effectiveConnected ? "connected" : rawStateLabel} · 右键重连/设别名` : tooltipName))
        .when(!collapsed, el => el.tooltip(m ? `${tooltipName} · 拖动排序 · 右键重连/设别名` : `${tooltipName} · 拖动排序 · 右键设置别名`))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .when(!collapsed && this.dragMachine === machineKey && this.dragMachineOver !== machineKey, el => el.opacity(0.5))
        .when(!collapsed && this.dragMachine !== null && this.dragMachineOver === machineKey && this.dragMachine !== machineKey && dragFromMachineIdx >= 0, el => el.child(
          div().absolute().left(0).right(0).h(2).bg(t.accent)
            .when(dragFromMachineIdx < machineIndex, line => line.bottom(0))
            .when(dragFromMachineIdx > machineIndex, line => line.top(0)),
        ))
        .when(collapsed, el => el.on_click((_e, cx) => {
          if (login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          this.save("machines.folded", [...this.folded]);
          cx.notify();
        }))
        .when(!collapsed, el => el
          .on_mouse_down("left", () => {
            this.dragMachine = machineKey;
            this.dragMachineOver = machineKey;
            this.dragMachineMoved = false;
          })
          .on_mouse_move((_e, cx) => {
            if (this.dragMachine !== null && this.dragMachineOver !== machineKey) {
              this.dragMachineOver = machineKey;
              this.dragMachineMoved = true;
              cx.notify();
            }
          })
          .on_mouse_up("left", (_e, cx) => {
            cx.stop_propagation();
            const from = this.dragMachine;
            const moved = this.dragMachineMoved;
            if (finishMachineDrag(machineKey, cx)) return;
            if (from === machineKey && !moved) {
              folded ? this.folded.delete(m) : this.folded.add(m);
              this.save("machines.folded", [...this.folded]);
              cx.notify();
            }
          }))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "sheet-side-aliases", kind: "dialog", width: 400, height: 186, props: { renameMachineDialog: true, machine: m ?? null, iconMod: "sheet-side-aliases" } }); })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))''',
        'spaces machine head',
    )
    source = _replace_once(
        source,
        '.when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))',
        '.when(!collapsed, el => el.child(div().flex_1().truncate().child(displayName))',
        'spaces machine display name',
    )
    source = _replace_once(
        source,
        '          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))',
        '''          .when(quickReconnect, el => el.child(
            h_flex().id(`machine-reconnect-${m}`).h(18).px(6).gap(3.5).flex_none().items_center().rounded(5)
              .bg(t.raised).border_1().border_color(dialing ? t.accent : (reconnectErr ? t.blocked : t.border))
              .text_size(10.5).font_medium()
              .text_color(dialing ? t.accent : (reconnectErr ? t.blocked : t.foreground))
              .when(!dialing, b => b.cursor_pointer().hover(s => s.bg(t.hover).border_color(t.accent)))
              .tooltip(reconnectTooltip)
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { cx.stop_propagation(); if (!dialing) this.dialMachine(m, cx); })
              .child(dialing || machine?.state === "connecting"
                ? svg("mods/workspace-chrome/spinner.svg").size(10.5).flex_none().text_color(dialing ? t.accent : t.blocked).spin(900)
                : svg("mods/sheet-side-aliases/reconnect.svg").size(10.5).flex_none())
              .child(dialing ? "重连中" : (reconnectErr ? "重试" : "重连"))))''',
        'spaces machine quick reconnect button',
    )
    source = _replace_once(
        source,
        '              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })',
        '              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())\n              .on_mouse_up("left", (_e, cx) => cx.stop_propagation())\n              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })',
        'spaces machine connect button',
    )
    source = _replace_once(
        source,
        '''          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))''',
        '''          .when(effectiveConnected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(dotColor))''',
        'spaces machine add button and dot',
    )
    source = _replace_once(
        source,
        '''      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))''',
        '''      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_move((_e, cx) => {
          if (!collapsed && this.dragMachine !== null && this.dragMachineOver !== machineKey) {
            this.dragMachineOver = machineKey;
            this.dragMachineMoved = true;
            cx.notify();
          }
        })
        .on_mouse_up("left", (_e, cx) => {
          if (!collapsed && this.dragMachine !== null) {
            cx.stop_propagation();
            finishMachineDrag(machineKey, cx);
          }
        })''',
        'spaces empty machine drag target',
    )
    source = _replace_once(
        source,
        '.when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)',
        '.when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${machineDisplayName(m, aliases, "this computer")}`)',
        'spaces empty machine tooltip',
    )
    source = _replace_once(
        source,
        '''      .on_mouse_move((_e, cx) => {
        if (this.pressed === null) return;
        const source = sp.find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })''',
        '''      .on_mouse_move((_e, cx) => {
        if (this.dragMachine !== null) {
          const targetKey = machineOrderKey(w.machine);
          if (this.dragMachineOver !== targetKey) {
            this.dragMachineOver = targetKey;
            this.dragMachineMoved = true;
            cx.notify();
          }
          return;
        }
        if (this.pressed === null) return;
        const source = sp.find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.dragMachine !== null) {
          cx.stop_propagation();
          this.finishMachineDrag?.(machineOrderKey(w.machine), cx);
          return;
        }
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        if (from !== null) cx.notify();
      })''',
        'spaces row machine drag target',
    )
    return source


def patch_sheet_side_menus(source):
    source = (
        'import { machineDisplayName } from "./machine-aliases.js";\n'
        'import { readMachineAliases } from "./machine-alias-dialog.js";\n'
        + source
    )
    source = _replace_once(
        source,
        '    return [\n      ...[...next].map(([name, space]) => ({\n        label: name ?? "This computer", icon: name ? "server" : "monitor", checked: name === active,\n',
        '    const aliases = readMachineAliases();\n'
        '    return [\n      ...[...next].map(([name, space]) => ({\n        label: machineDisplayName(name, aliases), icon: name ? "server" : "monitor", checked: name === active,\n',
        'menus machine label',
    )
    return source


def patch_sheet_side_agents(source):
    source = (
        'import { machineDisplayName } from "./machine-aliases.js";\n'
        'import { readMachineAliases } from "./machine-alias-dialog.js";\n'
        'import { AGENT_SPACE_ORDER_SHARED_KEY, AGENT_SPACE_ORDER_STORAGE_KEY, applyOrder, readSharedOrder, reorderKeys, saveSharedOrder } from "./group-order.js";\n'
        'import { createLfuTracker, getAgentLfuEntry, readLfuConfig, saveLfuConfig, selectLfuTopN, touchLfuAgent, updateLfuTracker } from "./lfu.js";\n'
        'import { createCodexMainTitleResolver } from "./codex-main-title.js";\n'
        + source
    )
    source = _replace_once(
        source,
        'import { agents, terminals, panes, focused, spaces, hc, run, shared, setAgentOrder, window, layoutOptions } from "herdr";',
        'import { agents, terminals, panes, focused, spaces, hc, exec, run, shared, setShared, setAgentOrder, window, layoutOptions } from "herdr";',
        'agents setShared import',
    )
    source = _replace_once(
        source,
        '    this.folded = new Set();\n',
        '    try {\n'
        '      const savedFolded = persist ? JSON.parse(localStorage.getItem("agents.folded") ?? "[]") : [];\n'
        '      this.folded = new Set(Array.isArray(savedFolded) ? savedFolded.filter((x) => typeof x === "string").slice(0, 200) : []);\n'
        '    } catch { this.folded = new Set(); }\n'
        '    this.dragGroup = null;\n    this.dragGroupOver = null;\n    this.dragGroupMoved = false;\n    this._ageTimer = null;\n    this._lastAgentOrderKey = null;\n'
        '    this.lfu = createLfuTracker(localStorage, persist);\n    this.lastLfuSummary = null;\n    this.codexTitles = createCodexMainTitleResolver({ execFn: exec });\n',
        'agents drag init',
    )
    source = _replace_once(
        source,
        '    if (persist) cx.timer.every(30000, cx => { if (window()?.visible && agents().length) cx.notify(); });\n  }',
        '''    if (persist) this.armTimers(cx);
  }

  armTimers(cx) {
    if (!this.persist || this._ageTimer || window()?.visible === false) return;
    const tick = (cx) => {
      this._ageTimer = null;
      if (window()?.visible === false) return;
      if (agents().length) cx.notify();
      this._ageTimer = cx.timer.after(30000, tick);
    };
    this._ageTimer = cx.timer.after(30000, tick);
  }

  close() {
    try { this._ageTimer?.cancel?.(); } catch {}
    this._ageTimer = null;
    this.codexTitles?.dispose?.();
    this.codexTitles = null;
  }''',
        'agents timer and close',
    )
    source = _replace_once(
        source,
        '  row(t, a, { label, detail }, members, now, byPriority, folded, forced) {',
        '  row(t, a, { label, detail }, members, now, byPriority, folded, forced, groupSpace = null, aliases = null, lfuActive = false) {',
        'agents row signature',
    )
    source = _replace_once(
        source,
        '    const duration = age(now - this.changed[a.address].at);\n',
        '    const lfuEntry = lfuActive ? getAgentLfuEntry(this.lfu, a, this.changed) : null;\n'
        '    const duration = lfuActive ? `${lfuEntry.count}×` : age(now - this.changed[a.address].at);\n',
        'agents row duration lfu',
    )
    source = _replace_once(
        source,
        '    const full = byPriority || a.pinned;\n',
        '    const full = lfuActive || byPriority || a.pinned;\n',
        'agents row full title in lfu',
    )
    source = _replace_once(
        source,
        '''      .tooltip([a.space_name, detail, machine].filter(Boolean).join(" · "))
      .on_hover((over, cx) => {
        if (over) this.hovered = a.address;
        else if (this.hovered === a.address) this.hovered = null;
        cx.notify();
      })''',
        '''      .tooltip([a.space_name, detail, machine ? machineDisplayName(machine, aliases ?? readMachineAliases()) : null, lfuEntry && lfuEntry.count > 0 ? `使用 ${lfuEntry.count} 次` : null].filter(Boolean).join(" · "))
      .on_hover((over, cx) => {
        const next = over ? a.address : (this.hovered === a.address ? null : this.hovered);
        if (next === this.hovered) return;
        this.hovered = next;
        cx.notify();
      })''',
        'agents machine tooltip and hover',
    )
    source = _replace_once(
        source,
        '      .on_click(() => run("pane.focus", { pane: a.pane }))\n',
        '      .on_mouse_move((_e, cx) => { if (groupSpace && this.dragGroup !== null && this.dragGroupOver !== groupSpace) { this.dragGroupOver = groupSpace; this.dragGroupMoved = true; cx.notify(); } })\n'
        '      .on_mouse_up("left", (_e, cx) => { if (groupSpace && this.dragGroup !== null) { cx.stop_propagation(); this.finishGroupDrag?.(groupSpace, cx); } })\n'
        '      .on_click(() => { touchLfuAgent(this.lfu, a.address, Date.now()); run("pane.focus", { pane: a.pane }); })\n',
        'agents row drag target',
    )
    source = _replace_once(
        source,
        '      .child(mark(t, a.status, byPriority && !a.pinned));\n',
        '      .child(mark(t, a.status, !lfuActive && byPriority && !a.pinned));\n',
        'agents row status badge lfu',
    )
    source = _replace_once(
        source,
        '      .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))\n',
        '      .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machineDisplayName(machine, aliases ?? readMachineAliases()))))\n',
        'agents machine badge',
    )
    source = _replace_once(
        source,
        '  subRow(t, parent, { terminal: k, status, lines }, shown, listed, byPriority) {',
        '  subRow(t, parent, { terminal: k, status, lines }, shown, listed, byPriority, groupSpace = null) {',
        'agents subRow signature',
    )
    source = _replace_once(
        source,
        '      .on_click(() => run(listed.has(k.address) ? "pane.focus" : "terminal.peek", { terminal: k.address }))\n',
        '      .on_mouse_move((_e, cx) => { if (groupSpace && this.dragGroup !== null && this.dragGroupOver !== groupSpace) { this.dragGroupOver = groupSpace; this.dragGroupMoved = true; cx.notify(); } })\n'
        '      .on_mouse_up("left", (_e, cx) => { if (groupSpace && this.dragGroup !== null) { cx.stop_propagation(); this.finishGroupDrag?.(groupSpace, cx); } })\n'
        '      .on_click(() => run(listed.has(k.address) ? "pane.focus" : "terminal.peek", { terminal: k.address }))\n',
        'agents subRow drag target',
    )
    source = _replace_once(
        source,
        '''    const ordered = [...pinned, ...rest];
    setAgentOrder(ordered.map(({ agent }) => agent.address));
    // A fixed cell centered in the rail: the rail is wider where window buttons sit above it.
    if (rail) return ordered.map(''',
        '''    const focusedState = focused();
    const focusedAgentAddr = list.find(a => a.focused)?.address
      ?? (focusedState?.terminal && listed.has(focusedState.terminal) ? focusedState.terminal : null)
      ?? focusedState?.agent
      ?? null;
    this.lfu ??= createLfuTracker(localStorage, this.persist);
    const lfuCfg = readLfuConfig(shared, setShared, localStorage, this.persist);
    updateLfuTracker(this.lfu, list, {
      now,
      focusedAddr: focusedAgentAddr,
      changedMap: this.changed,
      helpersMap: helpers,
      config: lfuCfg,
    });
    const lfuActive = lfuCfg.enabled;
    const totalCount = pinned.length + rest.length;
    let lfuSelection = { visible: rest, hidden: [], hiddenBlocked: 0, hiddenWorking: 0 };
    if (lfuActive) {
      lfuSelection = selectLfuTopN([...pinned, ...rest], {
        topN: lfuCfg.topN,
        getAgent: item => item.agent,
        getCount: item => getAgentLfuEntry(this.lfu, item.agent, this.changed).count,
        getLastUsed: item => getAgentLfuEntry(this.lfu, item.agent, this.changed).lastUsed,
        getFallbackTime: item => this.changed[item.agent.address]?.at ?? 0,
        getSeq: item => item.agent.seq ?? 0,
        getState: item => item.state,
      });
    }
    const activePinned = lfuActive ? [] : pinned;
    const activeRest = lfuActive ? lfuSelection.visible : rest;
    const ordered = [...activePinned, ...activeRest];
    this.lastLfuSummary = {
      enabled: lfuActive,
      topN: lfuCfg.topN,
      visible: ordered.length,
      total: totalCount,
      hidden: lfuSelection.hidden.length,
    };
    const emitOrder = (addrs) => {
      const key = addrs.join("\\0");
      if (key !== this._lastAgentOrderKey) {
        this._lastAgentOrderKey = key;
        setAgentOrder(addrs);
      }
    };
    // A fixed cell centered in the rail: the rail is wider where window buttons sit above it.
    if (rail) {
      emitOrder(ordered.map(({ agent }) => agent.address));
      return ordered.map(''',
        'agents dedup order rail',
    )
    source = _replace_once(
        source,
        '      .child(mark(t, a.status, true))));\n',
        '      .child(mark(t, a.status, true))));\n    }\n',
        'agents dedup order rail close',
    )
    source = _replace_once(
        source,
        '  rows(t, rail) {\n',
        '  rows(t, rail, cx = null) {\n',
        'agents rows cx arg',
    )
    source = _replace_once(
        source,
        '    const titles = labelsFor(ordered.map(({ agent }) => agent));\n',
        '''    const rawByAddr = new Map(all.map(item => [item.address, item]));
    this.codexTitles ??= createCodexMainTitleResolver({ execFn: exec });
    const titles = labelsFor(ordered.map(({ agent }) => agent));
    for (const { agent } of ordered) {
      const entry = titles.get(agent.address);
      if (!entry?.label) continue;
      const resolvedLabel = this.codexTitles.resolveTitle(agent, rawByAddr.get(agent.address), entry.label);
      if (resolvedLabel && resolvedLabel !== entry.label) {
        entry.label = resolvedLabel;
        if (entry.detail !== null) entry.detail = resolvedLabel;
      }
    }
    this.codexTitles.flush(cx, { allowExec: this.persist && window()?.visible !== false, liveAddresses: new Set(rawByAddr.keys()) });
''',
        'agents codex main title resolve',
    )
    source = _replace_once(
        source,
        '''    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", members: pinned }] : [];
    for (const item of rest) {
      const { agent, state } = item;
      const section = state ?? "idle";
      const id = byPriority ? `status-${section}` : `space-${agent.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(item);
      else groups.push({ id, label: byPriority ? sections[section] : agent.space_name, members: [item], state: byPriority ? section : null });
    }
    return groups.flatMap(({ id, label, members, state }) => {
      const idle = state === "idle";
      const open = idle ? this.idleOpen : !this.folded.has(id);
      const top = members.reduce((top, { agent }) => urgency(agent.status) > urgency(top) ? agent.status : top, null);
      const header = h_flex().id(`agent-section-${id}`).mt(4).h(26).px(8).gap(7).flex_none().items_center().text_size(11.5)
        .text_color(idle ? t.muted : t[state] ?? t.dim).child(div().font_medium().truncate().child(label))
        .when(byPriority || !open, el => el.child(div().text_color(t.dim).child(String(members.length))))
        .rounded(7).hover(s => s.bg(t.hover)).cursor_pointer()
        .on_click((_e, cx) => {
          if (idle) {
            this.idleOpen = !open;
            if (this.persist) localStorage.setItem("idle.open", String(this.idleOpen));
          } else if (open) this.folded.add(id);
          else this.folded.delete(id);
          cx.notify();
        })
        .child(div().flex_1())
        .when(!open && !byPriority && top && top !== "idle", el => el.child(mark(t, top, true)))
        .when(!open || idle, el => el.child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(13).text_color(t.dim)));
      const choices = helperChoices();
      return [header, ...(open ? members.flatMap(({ agent: a }) => {
        const kids = helpers.get(a.address);
        const forced = kids.some(k => k.status === "blocked");
        // Until the person chooses, the layout's option decides; a helper that needs you always shows.
        const folded = (choices[a.address] ?? layoutOptions().helpers === "folded") && !forced;
        return [this.row(t, a, titles.get(a.address), kids, now, byPriority, folded, forced),
          ...(folded ? [] : kids.map(k => this.subRow(t, a.address, k, shown, listed, byPriority)))];
      }) : [])];
    });''',
        '''    const savedSpaceOrder = !lfuActive && !byPriority
      ? readSharedOrder(AGENT_SPACE_ORDER_SHARED_KEY, AGENT_SPACE_ORDER_STORAGE_KEY, shared, setShared)
      : [];
    const pinnedGroup = activePinned.length ? [{ id: "pinned", label: "Pinned", members: activePinned, state: null, space: null }] : [];
    let bodyGroups = [];
    if (lfuActive) {
      if (activeRest.length) {
        bodyGroups = [{ id: "lfu-top", label: `Frequent · Top ${lfuCfg.topN}`, members: activeRest, state: null, space: null, hideHeader: true }];
      }
    } else if (byPriority) {
      for (const item of activeRest) {
        const { state } = item;
        const section = state ?? "idle";
        const id = `status-${section}`;
        if (bodyGroups.at(-1)?.id === id) bodyGroups.at(-1).members.push(item);
        else bodyGroups.push({ id, label: sections[section], members: [item], state: section, space: null });
      }
    } else {
      const bySpace = new Map();
      for (const item of activeRest) {
        const key = item.agent.space ?? "";
        let group = bySpace.get(key);
        if (!group) {
          group = { id: `space-${key}`, label: item.agent.space_name, members: [], state: null, space: key };
          bySpace.set(key, group);
          bodyGroups.push(group);
        }
        group.members.push(item);
      }
      bodyGroups = applyOrder(bodyGroups, savedSpaceOrder, g => g.space);
    }
    const groups = [...pinnedGroup, ...bodyGroups];
    const spaceGroupKeys = !lfuActive && !byPriority ? bodyGroups.map(g => g.space) : [];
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
    emitOrder(groups.flatMap(g => g.members).map(({ agent }) => agent.address));
    const aliases = readMachineAliases();
    const choices = helperChoices();
    const defaultFolded = layoutOptions().helpers === "folded";
    const groupRows = groups.flatMap(({ id, label, members, state, space, hideHeader }) => {
      const idle = state === "idle";
      const open = hideHeader ? true : (idle ? this.idleOpen : !this.folded.has(id));
      const top = members.reduce((top, { agent }) => urgency(agent.status) > urgency(top) ? agent.status : top, null);
      const draggable = !lfuActive && !byPriority && Boolean(space);
      const groupIdx = draggable ? spaceGroupKeys.indexOf(space) : -1;
      const header = hideHeader ? null : h_flex().relative().id(`agent-section-${id}`).mt(4).h(26).px(8).gap(7).flex_none().items_center().text_size(11.5)
        .text_color(idle ? t.muted : t[state] ?? t.dim).child(div().font_medium().truncate().child(label))
        .when(byPriority || !open, el => el.child(div().text_color(t.dim).child(String(members.length))))
        .rounded(7).hover(s => s.bg(t.hover)).cursor_pointer()
        .when(draggable, el => el.tooltip(`${label || space} · 拖动排序`))
        .when(draggable && this.dragGroup === space && this.dragGroupOver !== space, el => el.opacity(0.5))
        .when(draggable && this.dragGroup !== null && this.dragGroupOver === space && this.dragGroup !== space && dragFromGroupIdx >= 0 && groupIdx >= 0, el => el.child(
          div().absolute().left(0).right(0).h(2).bg(t.accent)
            .when(dragFromGroupIdx < groupIdx, line => line.bottom(0))
            .when(dragFromGroupIdx > groupIdx, line => line.top(0)),
        ))
        .when(!draggable, el => el.on_click((_e, cx) => {
          if (idle) {
            this.idleOpen = !open;
            if (this.persist) localStorage.setItem("idle.open", String(this.idleOpen));
          } else {
            if (open) this.folded.add(id);
            else this.folded.delete(id);
            if (this.persist) try { localStorage.setItem("agents.folded", JSON.stringify([...this.folded].slice(-200))); } catch {}
          }
          cx.notify();
        }))
        .when(draggable, el => el
          .on_mouse_down("left", () => {
            this.dragGroup = space;
            this.dragGroupOver = space;
            this.dragGroupMoved = false;
          })
          .on_mouse_move((_e, cx) => {
            if (this.dragGroup !== null && this.dragGroupOver !== space) {
              this.dragGroupOver = space;
              this.dragGroupMoved = true;
              cx.notify();
            }
          })
          .on_mouse_up("left", (_e, cx) => {
            cx.stop_propagation();
            const from = this.dragGroup;
            const moved = this.dragGroupMoved;
            if (finishGroupDrag(space, cx)) return;
            if (from === space && !moved) {
              open ? this.folded.add(id) : this.folded.delete(id);
              if (this.persist) try { localStorage.setItem("agents.folded", JSON.stringify([...this.folded].slice(-200))); } catch {}
              cx.notify();
            }
          }))
        .child(div().flex_1())
        .when(!open && !byPriority && top && top !== "idle", el => el.child(mark(t, top, true)))
        .when(!open || idle, el => el.child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(13).text_color(t.dim)));
      const itemRows = open ? members.flatMap(({ agent: a }) => {
        const kids = helpers.get(a.address);
        const forced = kids.some(k => k.status === "blocked");
        // Until the person chooses, the layout's option decides; a helper that needs you always shows.
        const folded = (choices[a.address] ?? defaultFolded) && !forced;
        return [this.row(t, a, titles.get(a.address), kids, now, byPriority, folded, forced, draggable ? space : null, aliases, lfuActive),
          ...(folded ? [] : kids.map(k => this.subRow(t, a.address, k, shown, listed, !lfuActive && byPriority, draggable ? space : null)))];
      }) : [];
      return header ? [header, ...itemRows] : itemRows;
    });
    if (lfuActive && lfuSelection.hidden.length > 0) {
      groupRows.push(
        h_flex().id("sheet-lfu-more").mt(4).px(8).h(26).flex_none().rounded(7).items_center().justify_between().gap(6)
          .text_size(11).text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip("关闭 LFU 限制并展示全部 Agent")
          .on_click((_e, cx) => {
            saveLfuConfig({ enabled: false }, shared, setShared);
            cx.notify();
          })
          .child(h_flex().min_w(0).gap(5).items_center()
            .child(div().truncate().child(`还有 ${lfuSelection.hidden.length} 个低频 Agent`))
            .when(lfuSelection.hiddenBlocked > 0, el => el.child(div().flex_none().text_color(t.blocked).child(`· ${lfuSelection.hiddenBlocked} 待处理`)))
            .when(lfuSelection.hiddenBlocked === 0 && lfuSelection.hiddenWorking > 0, el => el.child(div().flex_none().text_color(t.working).child(`· ${lfuSelection.hiddenWorking} 运行中`))))
          .child(div().flex_none().text_color(t.accent).child("展开全部")),
      );
    }
    return groupRows;''',
        'agents space group order and drag',
    )
    return source
