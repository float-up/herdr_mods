"""Patch only our clone of the installed Spaces renderer for compact sidebar layout; fail on API drift."""


def patch_spaces(source):
    source = 'import { compactSpacesHeight } from "./sizing.js";\n' + source
    edits = [
        ('const rowHeight = ({ tree }) => (tree ? 28 : 30);',
         'const rowHeight = ({ tree }) => (tree ? 24 : 26);'),
        ('const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28)',
         'const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(24)'),
        ('const head = h_flex().id(`machine-${m ?? "local"}`).h(26)',
         'const head = h_flex().id(`machine-${m ?? "local"}`).h(22)'),
        ('const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28)',
         'const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(24)'),
        ('const list = this.grouped(t, collapsed);',
         '''const list = this.grouped(t, collapsed);
    const targetPx = compactSpacesHeight(list.length, collapsed);
    if (this.lastAutoPx !== targetPx) {
      this.lastAutoPx = targetPx;
      run("layout.resize", { id: "spaces", px: targetPx });
    }'''),
        ('.child(h_flex().h(31).pl(16).pr(10).items_center().justify_between().text_size(11.5).text_color(t.dim)',
         '.child(h_flex().h(26).pl(14).pr(8).items_center().justify_between().text_size(11.5).text_color(t.dim)'),
        ('.child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar()',
         '.child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(4).overflow_y_scrollbar()'),
    ]
    for before, after in edits:
        if source.count(before) != 1:
            raise ValueError('Installed Spaces version is incompatible with compact spaces patch: ' + before)
        source = source.replace(before, after, 1)
    return source
