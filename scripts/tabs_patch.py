"""Patch only our clone of the installed Tabs bar; fail on API drift."""


def patch_tabs(source):
    source = 'import { openChangesTab, isChangesTabActive } from "./changes-tab.js";\n' + source
    before = '.when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))'
    after = (
        '.when(enabled.includes("changes"), el => el.child('
        'h_flex().id("panel-changes").h(26).px(8).gap(5).flex_none().items_center().rounded(6)'
        '.text_size(12).bg(isChangesTabActive() ? t.selected : t.chrome)'
        '.text_color(isChangesTabActive() ? t.foreground : t.muted)'
        '.hover(s => s.bg(t.hover)).on_mouse_down("left", stop)'
        '.on_click(() => openChangesTab())'
        '.child(svg("mods/changes/changes.svg").size(14)).child("Changes")))'
    )
    if source.count(before) != 1:
        raise ValueError('Installed Tabs version is incompatible with Git Changes tab button: ' + before)
    return source.replace(before, after, 1)
