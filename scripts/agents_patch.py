"""Patch only our clone of the installed Agents renderer; fail on API drift."""


def patch_agents(source):
    source = (
        'import { sessionLabel, agentIconPath } from "./names.js";\n'
        'import { machineDisplayName } from "./machine-aliases.js";\n'
        + source
    )
    edits = [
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
            '''    const pic = icon(k.program, 13, t.foreground);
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
            '''    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");''',
            '''    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(5).h(18).rounded(4).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(6.5).mx(3).flex_none().rounded(3.5).border(1.3).border_color(t.idle ?? t.dim);
    return div().size(6.5).mx(3).flex_none().rounded(3.5).bg(a.status === "done" ? color : t.dim + "00");''',
        ),
        (
            'const pic = icon(a.program, 16, t.foreground);',
            'const pic = icon(a.program, 15, t.foreground);',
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
            '''      return h_flex()
        .relative()
        .id(`ag-${a.address}`)
        .px(7)
        .h(28)
        .flex_none()
        .rounded(6)
        .items_center()
        .gap(8)
        .when(a.focused, (el) => el.bg(t.selected).child(div().absolute().left(0).top(5).bottom(5).w(2).rounded(1).bg(t.accent)))''',
        ),
        (
            '    const label = (a) => labels.get(a.address);',
            '''    const raw = new Map(all.map(item => [item.address, item]));
    this.sessionTitles ??= new Map();
    for (const addr of this.sessionTitles.keys()) if (!raw.has(addr)) this.sessionTitles.delete(addr);
    const label = (a) => sessionLabel(a, raw.get(a.address), labels.get(a.address), this.sessionTitles);''',
        ),
        (
            'const name = full ? a.space_name || label(a) : more ?? (/^\\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));',
            'const name = label(a);',
        ),
        (
            '.child(div().min_w(0).max_w(full && more ? 120 : 200).truncate().text_color(idle ? t.muted : t.foreground).child(name))',
            '.child(div().min_w(0).flex_1().truncate().when(a.focused, el => el.font_medium()).text_color(idle ? t.muted : t.foreground).child(name))',
        ),
        (
            '.when(full && Boolean(more), el =>',
            '.when(false, el =>',
        ),
        (
            '.when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))',
            '.tooltip([name, a.space_name, machine ? machineDisplayName(machine, shared("machine.aliases")) : null].filter(Boolean).join(" · "))',
        ),
        (
            '.when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))',
            '.when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))',
        ),
        (
            '.child(k.name || k.template || k.program?.name || k.address)',
            '.child(sessionLabel(k, k, k.template || k.program?.name || k.address, this.sessionTitles))',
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
      const headRow = h_flex()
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
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .child(div().truncate().text_color(t[g.status] ?? t.dim).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_size(11).text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
      return gi > 0
        ? v_flex().flex_none().child(div().h(1).w_full().px(8).mt(6).mb(4).child(div().size_full().bg(t.border + "66"))).child(headRow)
        : headRow;
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g, gi) => [header(g, gi), ...(this.folded.has(g.id) ? [] : g.members.flatMap(withKids))]);''',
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
              .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("AGENTS"))
              .child(
                div()
                  .id("ag-sort")
                  .size(22)
                  .flex_none()
                  .flex()
                  .items_center()
                  .justify_center()
                  .rounded(5)
                  .text_color(t.dim)
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click(() => openOverlay({ mod: "session-agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
                  .tooltip(`Sort agents: ${sort.label}`)
                  .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(13)),
              ),
          ),
      )''',
        ),
        (
            '.child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows))',
            '.child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).pb(8).overflow_y_scrollbar().mode("always").children(rows))',
        ),
    ]
    for before, after in edits:
        if source.count(before) != 1:
            raise ValueError('Installed Agents version is incompatible with session title integration: ' + before)
        source = source.replace(before, after, 1)
    return source
