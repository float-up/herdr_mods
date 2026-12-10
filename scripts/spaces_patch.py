"""Patch only our clone of the installed Spaces renderer for minimalist dark sidebar layout; fail on API drift."""


def patch_spaces(source):
    source = (
        'import { compactSpacesHeight, spaceIconSpec, spaceDisplayName } from "./sizing.js";\n'
        'import { machineDisplayName, machineTooltipName } from "./machine-aliases.js";\n'
        'import { initMachineAliasDialog, readMachineAliases, renderMachineAliasDialog } from "./machine-alias-dialog.js";\n'
        + source
    )
    edits = [
        (
            'import { spaces, machines, panes, run, openOverlay, exec, hc, theme, shared, setShared, watchFolder, window, layout } from "herdr";',
            'import { spaces, machines, panes, run, openOverlay, props, exec, hc, theme, shared, setShared, watchFolder, window, layout } from "herdr";',
        ),
        (
            '  init(_props, cx) {\n',
            '''  init(_props, cx) {
    if (props()?.renameMachineDialog) {
      this.aliasDialog = initMachineAliasDialog(props(), cx);
      return;
    }
    readMachineAliases();
''',
        ),
        (
            'const rowHeight = ({ tree }) => (tree ? 28 : 30);',
            'const rowHeight = ({ tree }) => (tree ? 26 : 28);',
        ),
        (
            'const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");',
            'const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 7).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");',
        ),
        (
            '''    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = rows.findIndex(r => r.w.active);
      return rows.map(draw);
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {''',
            '''    if (!remote.length) {
      this.machineDividers = 0;
      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = rows.findIndex(r => r.w.active);
      return rows.map(draw);
    }
    const machineNames = [null, ...remote];
    this.machineDividers = Math.max(0, machineNames.length - 1);
    return machineNames.flatMap((m, machineIndex) => {''',
        ),
        (
            'const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();',
            'const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(12.5).flex_none();',
        ),
        (
            '''      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))''',
            '''      const aliases = readMachineAliases();
      const displayName = machineDisplayName(m, aliases);
      const tooltipName = machineTooltipName(m, aliases);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(24).flex_none().px(collapsed ? 0 : 6).gap(6).items_center().rounded(6).text_size(11.5).text_color(t.dim)
        .when(collapsed, el => el.w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${tooltipName} needs a login: run ${login}. Click for Copy.` : m ? `${tooltipName} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : tooltipName))
        .when(!collapsed, el => el.tooltip(`${tooltipName} · 右键设置别名`))
        .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.muted))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "compact-spaces", kind: "dialog", width: 400, height: 186, props: { renameMachineDialog: true, machine: m ?? null } }); })''',
        ),
        (
            '.when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))',
            '.when(!collapsed, el => el.child(div().flex_1().truncate().child(displayName))',
        ),
        (
            '''          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));''',
            '''          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).size(20).flex_none().flex().items_center().justify_center().rounded(4).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child(svg("mods/workspace-chrome/plus.svg").size(11))))
          .child(div().size(5.5).rounded_full().flex_none().opacity(connected ? 0.85 : 0.5).bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));''',
        ),
        (
            '''      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))''',
            '''      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 7).gap(7).items_center().rounded(6)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))''',
        ),
        (
            '.when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)',
            '.when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${machineDisplayName(m, aliases, "this computer")}`)',
        ),
        (
            'const items = [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];',
            '''const headed = machineIndex > 0
        ? v_flex().flex_none().when(collapsed, el => el.items_center()).child(div().h(1).w_full().px(collapsed ? 6 : 8).mt(collapsed ? 5 : 6).mb(collapsed ? 4 : 5).child(div().size_full().bg(t.border + "66"))).child(cell(head))
        : cell(head);
      const items = [headed, ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];''',
        ),
        (
            '''      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\\u2193${g.behind}`)));''',
            '''      .gap(4)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)));''',
        ),
        (
            '''    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(8)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))''',
            '''    const iconSpec = spaceIconSpec(w, g, tree);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(7)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(6)
      .when(on, (el) => el.bg(t.selected).child(div().absolute().left(0).top(5).bottom(5).w(2).rounded(1).bg(t.accent)))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))''',
        ),
        (
            '''        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), el => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree, el => el.child(h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child(spaceAvatar(w.name))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(t.foreground).child(w.name))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1()),''',
            '''        h_flex()
          .gap(7)
          .items_center()
          .when(Boolean(tree), el => el.pl(18).child(svg(iconSpec.path).size(iconSpec.size).flex_none().text_color(on ? t.accent : t.dim)))
          .when(!tree && iconSpec.kind === "emoji", el => el.child(h_flex().w(16).flex_none().items_center().justify_center().text_size(12.5).child(iconSpec.glyph)))
          .when(!tree && iconSpec.kind === "svg", el => el.child(h_flex().w(16).flex_none().items_center().justify_center().child(svg(iconSpec.path).size(iconSpec.size).flex_none().text_color(on ? t.accent : t.dim))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_size(12.5).when(on, el => el.font_medium().text_color(t.foreground)).when(!on, el => el.text_color(t.muted)).child(spaceDisplayName(w.name)))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1()),''',
        ),
        (
            '  render() {\n    const t = theme();\n',
            '  render() {\n    const t = theme();\n    if (props()?.renameMachineDialog) return renderMachineAliasDialog(this.aliasDialog, t);\n',
        ),
        (
            'const list = this.grouped(t, collapsed);',
            '''const list = this.grouped(t, collapsed);
    const targetPx = compactSpacesHeight(list.length, collapsed, this.machineDividers ?? 0);
    const currentSpacesPx = find(layout(), "spaces")?.size?.px;
    if (this.lastAutoPx !== targetPx || typeof currentSpacesPx !== "number") {
      this.lastAutoPx = targetPx;
      run("layout.resize", { id: "spaces", px: targetPx });
    }''',
        ),
        (
            '''    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(h_flex().h(31).pl(16).pr(10).items_center().justify_between().text_size(11.5).text_color(t.dim)
        .when(collapsed, el => el.pl(0).pr(0).justify_center())
        .when(!collapsed, el => el.child("Spaces"))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(14))))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar()''',
            '''    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(12.5)
      .child(h_flex().h(28).pl(12).pr(8).items_center().justify_between().text_size(11.5).font_semibold().text_color(t.muted)
        .when(collapsed, el => el.pl(0).pr(0).justify_center())
        .when(!collapsed, el => el.child("SPACES"))
        .child(div().id("space-new").size(22).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(13))))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(8).overflow_y_scrollbar()''',
        ),
    ]
    for before, after in edits:
        if source.count(before) != 1:
            raise ValueError('Installed Spaces version is incompatible with compact spaces patch: ' + before)
        source = source.replace(before, after, 1)
    return source
