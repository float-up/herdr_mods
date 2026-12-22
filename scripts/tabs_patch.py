"""Patch only our clone of the installed Tabs bar; fail on API drift."""


def patch_tabs(source):
    source = (
        'import { openChangesTab, isChangesTabActive } from "./changes-tab.js";\n'
        'import { toggleFilesPane, isFilesPaneActive } from "./files-tab.js";\n'
        'import { activeTabAccentStyle, resolveAgentColor, resolveSpaceColor } from "./theme-palette.js";\n'
        'import { consumeTerminalOpenRequests, startTerminalOpenWatcher } from "./open-file-listener.js";\n'
        'import { createCopyToastWatcher } from "./copy-toast-watcher.js";\n'
        'import { startModsUpdateWatcher } from "./mods-updater-watcher.js";\n'
        + source
    )
    init_before = '  init() {\n'
    init_after = (
        '  init(_props, cx) {\n'
        '    this._openWatcher = startTerminalOpenWatcher(cx);\n'
        '    this._updateWatcher = startModsUpdateWatcher(cx);\n'
        '    this.copyToast = createCopyToastWatcher();\n'
        '    this._wasHidden = false;\n'
    )
    if source.count(init_before) != 1:
        raise ValueError('Installed Tabs version is incompatible with terminal open-file watcher: ' + init_before.strip())
    source = source.replace(init_before, init_after, 1)

    # Neutralize upstream syncPanel() so switching spaces never auto-shows the hidden
    # official `files`/`changes` panel (which would keep 500ms/10s polling zombies alive).
    sync_before = '  syncPanel(space, panel, body, enabled) {\n'
    if source.count(sync_before) == 1:
        source = source.replace(sync_before, '  syncPanel() {\n    return;\n  }\n  _legacySyncPanel(space, panel, body, enabled) {\n', 1)

    render_before = '  render() {\n'
    render_after = (
        '  close() {\n'
        '    this._openWatcher?.cancel();\n'
        '    this._openWatcher = null;\n'
        '    this._updateWatcher?.cancel();\n'
        '    this._updateWatcher = null;\n'
        '    try { this.scroll?.release?.(); } catch {}\n'
        '    this.scroll = null;\n'
        '  }\n\n'
        '  render(cx) {\n'
        '    const _vis = window()?.visible !== false;\n'
        '    if (_vis && this._wasHidden) { this._wasHidden = false; consumeTerminalOpenRequests(cx, { force: true }); }\n'
        '    else if (!_vis) { this._wasHidden = true; }\n'
    )
    if source.count(render_before) != 1:
        raise ValueError('Installed Tabs version is incompatible with terminal open-file listener: ' + render_before.strip())
    source = source.replace(render_before, render_after, 1)

    # Snapshot panes() once per render instead of calling panes() 2x per tab
    # and 4x for the Files/Changes toolbar buttons (huge win with many SSH tabs).
    lead_before = (
        '    const item = (c, i) => {\n'
        '      const lead = panes().find(p => p.tab === c.id && p.program?.agent) ?? panes().find(p => p.tab === c.id);\n'
    )
    lead_after = (
        '    const allPanes = panes();\n'
        '    const leadByTab = new Map();\n'
        '    for (const p of allPanes) {\n'
        '      const cur = leadByTab.get(p.tab);\n'
        '      if (!cur || (!cur.program?.agent && p.program?.agent)) leadByTab.set(p.tab, p);\n'
        '    }\n'
        '    const spaceColor = space ? resolveSpaceColor(space, shared("space.colors") ?? {}, t) : t.accent;\n'
        '    const tabAccent = activeTabAccentStyle(spaceColor, t);\n'
        '    const filesActive = isFilesPaneActive(selected, allPanes);\n'
        '    const changesActive = isChangesTabActive(selected, allPanes);\n'
        '    const item = (c, i) => {\n'
        '      const lead = leadByTab.get(c.id);\n'
    )
    has_cached_panes = source.count(lead_before) == 1
    if has_cached_panes:
        source = source.replace(lead_before, lead_after, 1)

    files_active_expr = 'filesActive' if has_cached_panes else 'isFilesPaneActive()'
    changes_active_expr = 'changesActive' if has_cached_panes else 'isChangesTabActive()'

    files_before = '.when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))'
    files_after = (
        '.when(enabled.includes("files"), el => el.child('
        'h_flex().id("panel-files").h(28).px(8).gap(5).flex_none().items_center().rounded(6)'
        f'.text_size(12).bg({files_active_expr} ? t.selected : t.chrome)'
        f'.text_color({files_active_expr} ? t.foreground : t.muted)'
        '.hover(s => s.bg(t.hover)).on_mouse_down("left", stop)'
        '.on_click(() => toggleFilesPane())'
        '.child(svg("mods/files/file.svg").size(14)).child("Files")))'
    )
    if source.count(files_before) != 1:
        raise ValueError('Installed Tabs version is incompatible with Files panel button: ' + files_before)
    source = source.replace(files_before, files_after, 1)

    before = '.when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))'
    after = (
        '.when(enabled.includes("changes"), el => el.child('
        'h_flex().id("panel-changes").h(28).px(8).gap(5).flex_none().items_center().rounded(6)'
        f'.text_size(12).bg({changes_active_expr} ? t.selected : t.chrome)'
        f'.text_color({changes_active_expr} ? t.foreground : t.muted)'
        '.hover(s => s.bg(t.hover)).on_mouse_down("left", stop)'
        '.on_click(() => openChangesTab())'
        '.child(svg("mods/changes/changes.svg").size(14)).child("Changes")))'
    )
    if source.count(before) != 1:
        raise ValueError('Installed Tabs version is incompatible with Git Changes tab button: ' + before)
    source = source.replace(before, after, 1)

    # Remove redundant bottom hairline and align toolbar control height to 28px when matching shipped Tabs chrome.
    bar_before = '.items_center().bg(t.chrome).border_b(1).border_color(t.border)'
    if source.count(bar_before) == 1:
        source = source.replace(bar_before, '.items_center().bg(t.chrome)', 1)
    panel_btn_before = 'h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)'
    if source.count(panel_btn_before) == 1:
        source = source.replace(panel_btn_before, 'h_flex().id(`panel-${id}`).h(28).px(8).gap(5).flex_none().items_center().rounded(6)', 1)
    add_btn_before = 'const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)'
    if source.count(add_btn_before) == 1:
        source = source.replace(add_btn_before, 'const button = (id, label, action) => div().id(id).size(28).flex_none().flex().items_center().justify_center().rounded(6)', 1)

    root_mouse_before = '      .on_mouse_up("left", () => { this.pressed = null; })\n'
    root_mouse_after = (
        '      .on_mouse_up("left", () => { this.pressed = null; })\n'
        '      .on_mouse_down_out((e, cx) => this.copyToast?.onMouseDownOut(e, cx))\n'
        '      .on_window_mouse_move((e, cx) => this.copyToast?.onWindowMouseMove(e, cx))\n'
        '      .on_window_mouse_up("left", (e, cx) => this.copyToast?.onWindowMouseUp(e, cx))\n'
    )
    if source.count(root_mouse_before) != 1:
        raise ValueError('Installed Tabs version is incompatible with copy toast watcher: ' + root_mouse_before.strip())
    source = source.replace(root_mouse_before, root_mouse_after, 1)

    tab_border_before = 'return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)'
    tab_border_after = 'return h_flex().relative().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)'
    if source.count(tab_border_before) == 1:
        source = source.replace(tab_border_before, tab_border_after, 1)

    active_border_before = '.border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)'
    active_border_after = '.border(1).border_color(c.active ? tabAccent.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted).when(c.active, el => el.child(div().absolute().left(10).right(10).bottom(0).h(2).rounded(1).bg(tabAccent.indicator)))'
    if source.count(active_border_before) == 1:
        source = source.replace(active_border_before, active_border_after, 1)

    icon_before = '.when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))'
    icon_after = '.when(Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.82).child(program.tint ? svg(program.icon).size(14).text_color(program.agent ? resolveAgentColor(program, t, spaceColor) : (c.active ? t.foreground : t.muted)) : image(program.icon === "icons/codex.svg" ? "mods/session-agents/codex.svg" : program.icon).size(14))))'
    if source.count(icon_before) != 1:
        raise ValueError('Installed Tabs version is incompatible with Codex icon patch: ' + icon_before)
    return source.replace(icon_before, icon_after, 1)
