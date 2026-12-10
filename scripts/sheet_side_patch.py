"""Patch our clone of Herdr 0.1.21+ sheet-side sidebar for machine aliases; fail on API drift."""


def _replace_once(source, before, after, label):
    if source.count(before) != 1:
        raise ValueError(f'Installed sheet-side version is incompatible ({label}): ' + before[:120])
    return source.replace(before, after, 1)


def patch_sheet_side_main(source):
    source = (
        'import { machineDisplayName, machineTooltipName } from "./machine-aliases.js";\n'
        'import { initMachineAliasDialog, readMachineAliases, renderMachineAliasDialog } from "./machine-alias-dialog.js";\n'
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
        '    if (this.menu) return this.menu.render(t);\n',
        '    if (this.aliasDialog) return renderMachineAliasDialog(this.aliasDialog, t);\n'
        '    if (this.menu) return this.menu.render(t);\n',
        'main render',
    )
    return source


def patch_sheet_side_spaces(source):
    source = (
        'import { machineDisplayName, machineTooltipName } from "./machine-aliases.js";\n'
        'import { readMachineAliases } from "./machine-alias-dialog.js";\n'
        + source
    )
    source = source.replace('mod: "sheet-side"', 'mod: "sheet-side-aliases"')
    source = _replace_once(
        source,
        '''      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))''',
        '''      const aliases = readMachineAliases();
      const displayName = machineDisplayName(m, aliases);
      const tooltipName = machineTooltipName(m, aliases);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${tooltipName} needs a login: run ${login}. Click for Copy.` : m ? `${tooltipName} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : tooltipName))
        .when(!collapsed, el => el.tooltip(`${tooltipName} · 右键设置别名`))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "sheet-side-aliases", kind: "dialog", width: 400, height: 186, props: { renameMachineDialog: true, machine: m ?? null } }); })''',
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
        '.when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)',
        '.when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${machineDisplayName(m, aliases, "this computer")}`)',
        'spaces empty machine tooltip',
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
        + source
    )
    source = _replace_once(
        source,
        '      .tooltip([a.space_name, detail, machine].filter(Boolean).join(" · "))\n',
        '      .tooltip([a.space_name, detail, machine ? machineDisplayName(machine, readMachineAliases()) : null].filter(Boolean).join(" · "))\n',
        'agents machine tooltip',
    )
    source = _replace_once(
        source,
        '      .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))\n',
        '      .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machineDisplayName(machine, readMachineAliases()))))\n',
        'agents machine badge',
    )
    return source
