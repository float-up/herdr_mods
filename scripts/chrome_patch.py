"""Patch only our clone of workspace-chrome for minimalist dark sidebar proportions; fail on API drift."""


def patch_chrome(source):
    edits = [
        [
            (
                '''  button(id, label, action) {
    const t = theme();
    return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))''',
                '''  hasUpdateDot() {
    const now = Date.now();
    if (this._updateDotAt && now - this._updateDotAt < 30000) return this._updateDot;
    const { app, mode } = updates();
    this._updateDot = Boolean(app.ready || (app.available && !(mode === "auto" && app.downloading)));
    this._updateDotAt = now;
    return this._updateDot;
  }
  button(id, label, action, t = theme()) {
    return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))''',
            ),
            (
                'return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))',
                'return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))',
            ),
        ],
        [
            (
                '''      const row = (id, icon, label, dim, action) => h_flex().id(id).h(28).px(8).gap(9).items_center().rounded(8)
        .when(collapsed, el => el.relative().w(32).px(0).justify_center().tooltip(label))
        .text_color(dim ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(action).child(svg(`mods/sidebar-chrome/${icon}.svg`).size(14))
        .when(!collapsed, el => el.child(label));
      const { app, mode } = updates();
      const dot = div().size(6).rounded_full().bg(t.accent);
      return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).pt(4).pb(8).text_size(13)
        .when(collapsed, el => el.px(0).items_center())
        .child(row("settings", "settings", "Settings", false, () => run("app.settings"))
          .when(Boolean(app.ready || (app.available && !(mode === "auto" && app.downloading))), el => el.child(collapsed ? dot.absolute().top(5).right(6) : dot)))''',
                '''      const row = (id, icon, label, dim, action) => h_flex().id(id).h(26).px(7).gap(8).items_center().rounded(6)
        .when(collapsed, el => el.relative().w(32).px(0).justify_center().tooltip(label))
        .text_color(dim ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(action).child(svg(`mods/sidebar-chrome/${icon}.svg`).size(14))
        .when(!collapsed, el => el.child(label));
      const dot = div().size(5.5).rounded_full().bg(t.accent);
      return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).py(5).gap(2).text_size(12.5)
        .when(collapsed, el => el.px(0).items_center())
        .child(row("settings", "settings", "Settings", false, () => run("app.settings"))
          .when(this.hasUpdateDot(), el => el.child(collapsed ? dot.absolute().top(5).right(6) : dot)))''',
            ),
            (
                '''      const row = (id, icon, label, dim, action) => h_flex().id(id).h(28).px(8).gap(9).items_center().rounded(8)
        .when(collapsed, el => el.relative().w(32).px(0).justify_center().tooltip(label))
        .text_color(dim ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(action).child(svg(`mods/sidebar-chrome/${icon}.svg`).size(14))
        .when(!collapsed, el => el.child(label));
      const { app, mode } = updates();
      const dot = div().size(6).rounded_full().bg(t.accent);
      return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).pt(4).pb(8).text_size(13)''',
                '''      const row = (id, icon, label, dim, action) => h_flex().id(id).h(26).px(7).gap(8).items_center().rounded(6)
        .when(collapsed, el => el.relative().w(32).px(0).justify_center().tooltip(label))
        .text_color(dim ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(action).child(svg(`mods/sidebar-chrome/${icon}.svg`).size(14))
        .when(!collapsed, el => el.child(label));
      const { app, mode } = updates();
      const dot = div().size(5.5).rounded_full().bg(t.accent);
      return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).py(5).gap(2).text_size(12.5)''',
            ),
            (
                '''      const row = (id, icon, label, dim, action) => h_flex().id(id).h(28).px(8).gap(9).items_center().rounded(8)
        .when(collapsed, el => el.relative().w(32).px(0).justify_center().tooltip(label))
        .text_color(dim ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(action).child(svg(`mods/sidebar-chrome/${icon}.svg`).size(14))
        .when(!collapsed, el => el.child(label));
      const ready = div().size(6).rounded_full().bg(t.accent);
      return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).pt(4).pb(8).text_size(13)''',
                '''      const row = (id, icon, label, dim, action) => h_flex().id(id).h(26).px(7).gap(8).items_center().rounded(6)
        .when(collapsed, el => el.relative().w(32).px(0).justify_center().tooltip(label))
        .text_color(dim ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(action).child(svg(`mods/sidebar-chrome/${icon}.svg`).size(14))
        .when(!collapsed, el => el.child(label));
      const ready = div().size(5.5).rounded_full().bg(t.accent);
      return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).py(5).gap(2).text_size(12.5)''',
            ),
        ],
        [
            (
                '''    return h_flex().size_full().bg(t.chrome).pl(collapsed ? 6 : 14).pr(10).gap(4).items_center().text_size(13.5)
      .when(window()?.platform === "macos" && !window()?.fullscreen && !collapsed, el => el.pl(76))
      .when(!collapsed, el => el.child(h_flex().flex_1().gap(8).items_center().child(image("frame/welcome/herdr.png").size(20).rounded(5)).child(div().font_semibold().text_color(t.foreground).child("Herdr"))))
      .when(!collapsed, el => el.child(this.button("search", svg("mods/sidebar-chrome/search.svg").size(15), () => run("mod.open", { name: "picker" }))))
      // On the macOS rail the traffic lights fill the row; the agents list's » unfolds it.
      .when(!(collapsed && window()?.platform === "macos"), el => el.child(this.button("sidebar-toggle", svg("mods/sidebar-chrome/sidebar.svg").size(15), toggleSidebar)));''',
                '''    const w = window();
    const isMac = w?.platform === "macos";
    return h_flex().size_full().bg(t.chrome).pl(collapsed ? 6 : 14).pr(8).gap(2).items_center().text_size(13)
      .when(isMac && !w?.fullscreen && !collapsed, el => el.pl(76))
      .when(!collapsed, el => el.child(h_flex().flex_1().gap(8).items_center().child(image("frame/welcome/herdr.png").size(19).rounded(5)).child(div().font_semibold().text_color(t.foreground).child("Herdr"))))
      .when(!collapsed, el => el.child(this.button("search", svg("mods/sidebar-chrome/search.svg").size(14.5), () => run("mod.open", { name: "picker" }), t)))
      // On the macOS rail the traffic lights fill the row; the agents list's » unfolds it.
      .when(!(collapsed && isMac), el => el.child(this.button("sidebar-toggle", svg("mods/sidebar-chrome/sidebar.svg").size(14.5), toggleSidebar, t)));''',
            ),
        ],
    ]
    for variants in edits:
        matched = [(before, after) for before, after in variants if source.count(before) == 1]
        if not matched:
            raise ValueError('Installed workspace-chrome version is incompatible with sidebar chrome patch: ' + variants[0][0])
        before, after = matched[0]
        source = source.replace(before, after, 1)
    return source
