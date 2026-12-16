"""Patch our clone of Herdr 0.1.21+ sheet-side sidebar for machine aliases; fail on API drift."""


def _replace_once(source, before, after, label):
    if source.count(before) != 1:
        raise ValueError(f'Installed sheet-side version is incompatible ({label}): ' + before[:120])
    return source.replace(before, after, 1)


def patch_sheet_side_main(source):
    source = (
        'import { machineDisplayName, machineTooltipName } from "./machine-aliases.js";\n'
        'import { initMachineAliasDialog, readMachineAliases, renderMachineAliasDialog, releaseMachineAliasDialog } from "./machine-alias-dialog.js";\n'
        + source
    )
    source = _replace_once(
        source,
        '    if (options?.menu) { this.menu = new SidebarMenu(options, cx); return; }\n',
        '    if (options?.renameMachineDialog) { this.aliasDialog = initMachineAliasDialog(options, cx); return; }\n'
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
        '''      .child(v_flex().id("sheet-agents").flex_1().min_h(0).px(narrow ? 0 : 8)
        .overflow_y_scrollbar().mode("hover").children(this.agents.rows(t, narrow)))''',
        '''      .child(v_flex().id("sheet-agents").flex_1().min_h(0).px(narrow ? 0 : 8)
        .overflow_y_scrollbar().mode("hover")
        .on_window_mouse_move((e, cx) => {
          if (e.pressed_button !== "left" && this.agents.dragGroup !== null) {
            this.agents.dragGroup = null;
            this.agents.dragGroupOver = null;
            this.agents.dragGroupMoved = false;
            cx.notify();
          }
        })
        .on_mouse_up("left", (_e, cx) => {
          if (this.agents.dragGroup !== null) this.agents.finishGroupDrag?.(this.agents.dragGroupOver, cx);
        })
        .children(this.agents.rows(t, narrow)))''',
        'main agentList drag release',
    )
    source = _replace_once(
        source,
        '    if (this.menu) return this.menu.render(t);\n',
        '    if (this.aliasDialog) return renderMachineAliasDialog(this.aliasDialog, t);\n'
        '    if (this.menu) return this.menu.render(t);\n',
        'main render',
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
    if (this.aliasDialog) {
      releaseMachineAliasDialog(this.aliasDialog);
      this.aliasDialog = null;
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
        + source
    )
    source = source.replace('mod: "sheet-side"', 'mod: "sheet-side-aliases"')
    source = _replace_once(
        source,
        '    this.pressed = null;\n    this.over = null;\n',
        '    this.pressed = null;\n    this.over = null;\n    this.dragMachine = null;\n    this.dragMachineOver = null;\n    this.dragMachineMoved = false;\n    this.machineOrderKeys = [];\n',
        'spaces drag init',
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
    return machineNames.flatMap((m, machineIndex) => {
      const machineKey = machineOrderKey(m);''',
        'spaces machine order',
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
        '''      const aliases = readMachineAliases();
      const displayName = machineDisplayName(m, aliases);
      const tooltipName = machineTooltipName(m, aliases);
      const head = h_flex().relative().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${tooltipName} needs a login: run ${login}. Click for Copy.` : m ? `${tooltipName} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : tooltipName))
        .when(!collapsed, el => el.tooltip(`${tooltipName} · 拖动排序 · 右键设置别名`))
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
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "sheet-side-aliases", kind: "dialog", width: 400, height: 186, props: { renameMachineDialog: true, machine: m ?? null } }); })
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
        '              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })',
        '              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())\n              .on_mouse_up("left", (_e, cx) => cx.stop_propagation())\n              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })',
        'spaces machine connect button',
    )
    source = _replace_once(
        source,
        '            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))',
        '            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())\n            .on_mouse_up("left", (_e, cx) => cx.stop_propagation())\n            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))',
        'spaces machine add button',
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
        cx.notify();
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
        '        label: name ?? "This computer", icon: name ? "server" : "monitor", checked: name === active,\n',
        '        label: machineDisplayName(name, readMachineAliases()), icon: name ? "server" : "monitor", checked: name === active,\n',
        'menus machine label',
    )
    return source


def patch_sheet_side_agents(source):
    source = (
        'import { machineDisplayName } from "./machine-aliases.js";\n'
        'import { readMachineAliases } from "./machine-alias-dialog.js";\n'
        'import { AGENT_SPACE_ORDER_SHARED_KEY, AGENT_SPACE_ORDER_STORAGE_KEY, applyOrder, readSharedOrder, reorderKeys, saveSharedOrder } from "./group-order.js";\n'
        + source
    )
    source = _replace_once(
        source,
        'import { agents, terminals, panes, focused, spaces, hc, run, shared, setAgentOrder, window, layoutOptions } from "herdr";',
        'import { agents, terminals, panes, focused, spaces, hc, run, shared, setShared, setAgentOrder, window, layoutOptions } from "herdr";',
        'agents setShared import',
    )
    source = _replace_once(
        source,
        '    this.folded = new Set();\n',
        '    this.folded = new Set();\n    this.dragGroup = null;\n    this.dragGroupOver = null;\n    this.dragGroupMoved = false;\n',
        'agents drag init',
    )
    source = _replace_once(
        source,
        '  row(t, a, { label, detail }, members, now, byPriority, folded, forced) {',
        '  row(t, a, { label, detail }, members, now, byPriority, folded, forced, groupSpace = null) {',
        'agents row signature',
    )
    source = _replace_once(
        source,
        '      .tooltip([a.space_name, detail, machine].filter(Boolean).join(" · "))\n',
        '      .tooltip([a.space_name, detail, machine ? machineDisplayName(machine, readMachineAliases()) : null].filter(Boolean).join(" · "))\n',
        'agents machine tooltip',
    )
    source = _replace_once(
        source,
        '      .on_click(() => run("pane.focus", { pane: a.pane }))\n',
        '      .on_mouse_move((_e, cx) => { if (groupSpace && this.dragGroup !== null && this.dragGroupOver !== groupSpace) { this.dragGroupOver = groupSpace; this.dragGroupMoved = true; cx.notify(); } })\n'
        '      .on_mouse_up("left", (_e, cx) => { if (groupSpace && this.dragGroup !== null) { cx.stop_propagation(); this.finishGroupDrag?.(groupSpace, cx); } })\n'
        '      .on_click(() => run("pane.focus", { pane: a.pane }))\n',
        'agents row drag target',
    )
    source = _replace_once(
        source,
        '      .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))\n',
        '      .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machineDisplayName(machine, readMachineAliases()))))\n',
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
        '''    const savedSpaceOrder = !byPriority
      ? readSharedOrder(AGENT_SPACE_ORDER_SHARED_KEY, AGENT_SPACE_ORDER_STORAGE_KEY, shared, setShared)
      : [];
    const pinnedGroup = pinned.length ? [{ id: "pinned", label: "Pinned", members: pinned, state: null, space: null }] : [];
    let bodyGroups = [];
    if (byPriority) {
      for (const item of rest) {
        const { state } = item;
        const section = state ?? "idle";
        const id = `status-${section}`;
        if (bodyGroups.at(-1)?.id === id) bodyGroups.at(-1).members.push(item);
        else bodyGroups.push({ id, label: sections[section], members: [item], state: section, space: null });
      }
    } else {
      const bySpace = new Map();
      for (const item of rest) {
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
    const spaceGroupKeys = !byPriority ? bodyGroups.map(g => g.space) : [];
    const dragFromGroupIdx = !byPriority && this.dragGroup !== null ? spaceGroupKeys.indexOf(this.dragGroup) : -1;
    const finishGroupDrag = (targetSpace, cx) => {
      const from = this.dragGroup;
      const over = this.dragGroupOver;
      const moved = this.dragGroupMoved;
      this.dragGroup = null;
      this.dragGroupOver = null;
      this.dragGroupMoved = false;
      if (!byPriority && from !== null && targetSpace && over === targetSpace && from !== targetSpace) {
        const next = reorderKeys(spaceGroupKeys, savedSpaceOrder, from, targetSpace);
        if (next) saveSharedOrder(AGENT_SPACE_ORDER_SHARED_KEY, AGENT_SPACE_ORDER_STORAGE_KEY, next, setShared);
        cx.notify();
        return true;
      }
      if (from !== null) cx.notify();
      return moved;
    };
    this.finishGroupDrag = finishGroupDrag;
    if (!byPriority) {
      setAgentOrder(groups.flatMap(g => g.members).map(({ agent }) => agent.address));
    }
    return groups.flatMap(({ id, label, members, state, space }) => {
      const idle = state === "idle";
      const open = idle ? this.idleOpen : !this.folded.has(id);
      const top = members.reduce((top, { agent }) => urgency(agent.status) > urgency(top) ? agent.status : top, null);
      const draggable = !byPriority && Boolean(space);
      const groupIdx = draggable ? spaceGroupKeys.indexOf(space) : -1;
      const header = h_flex().relative().id(`agent-section-${id}`).mt(4).h(26).px(8).gap(7).flex_none().items_center().text_size(11.5)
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
          } else if (open) this.folded.add(id);
          else this.folded.delete(id);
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
              cx.notify();
            }
          }))
        .child(div().flex_1())
        .when(!open && !byPriority && top && top !== "idle", el => el.child(mark(t, top, true)))
        .when(!open || idle, el => el.child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(13).text_color(t.dim)));
      const choices = helperChoices();
      return [header, ...(open ? members.flatMap(({ agent: a }) => {
        const kids = helpers.get(a.address);
        const forced = kids.some(k => k.status === "blocked");
        // Until the person chooses, the layout's option decides; a helper that needs you always shows.
        const folded = (choices[a.address] ?? layoutOptions().helpers === "folded") && !forced;
        return [this.row(t, a, titles.get(a.address), kids, now, byPriority, folded, forced, draggable ? space : null),
          ...(folded ? [] : kids.map(k => this.subRow(t, a.address, k, shown, listed, byPriority, draggable ? space : null)))];
      }) : [])];
    });''',
        'agents space group order and drag',
    )
    return source
