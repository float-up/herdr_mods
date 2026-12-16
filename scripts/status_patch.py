"""Patch only our clone of the installed Workspace Status bar; fail on API drift."""


def patch_status(source):
    source = (
        'import { RemoteMetricsMonitor, renderRemoteMetrics } from "./monitor.js";\n'
        'import { renderShortcutsDialog } from "./shortcuts.js";\n'
        'import { machineDisplayName, machineTooltipName } from "./machine-aliases.js";\n'
        + source
    )

    import_anchor = 'import { spaces, agents, theme, run, window, keys } from "herdr";\n'
    if source.count(import_anchor) != 1:
        raise ValueError('Installed workspace-status version is incompatible (herdr import missing)')
    source = source.replace(
        import_anchor,
        'import { spaces, agents, theme, run, window, keys, openOverlay, props, shared } from "herdr";\n',
        1,
    )

    class_anchor = 'export default class WorkspaceStatus extends View {\n'
    if source.count(class_anchor) != 1:
        raise ValueError('Installed workspace-status version is incompatible (class anchor missing)')
    source = source.replace(
        class_anchor,
        class_anchor
        + '  init(_props, cx) {\n'
        + '    if (props()?.shortcutsHelp) return;\n'
        + '    this.metrics = new RemoteMetricsMonitor(cx);\n'
        + '  }\n\n'
        + '  close() {\n'
        + '    this.metrics?.stopPolling();\n'
        + '  }\n\n',
        1,
    )

    render_anchor = '  render() {\n    const t = theme();\n'
    if source.count(render_anchor) != 1:
        raise ValueError('Installed workspace-status version is incompatible (render anchor missing)')
    source = source.replace(
        render_anchor,
        '  render(cx) {\n    const t = theme();\n    const p = props();\n    if (p?.shortcutsHelp) return renderShortcutsDialog(t, p?.overlay);\n',
        1,
    )

    space_anchor = '    const space = spaces().find(s => s.active);\n'
    if source.count(space_anchor) != 1:
        raise ValueError('Installed workspace-status version is incompatible (space anchor missing)')
    source = source.replace(
        space_anchor,
        space_anchor
        + '    this.metrics?.sync(space, cx);\n'
        + '    const machineAliases = shared("machine.aliases");\n',
        1,
    )

    unused_agents_anchor = (
        '    const list = agents();\n'
        '    const needs = list.filter(a => a.status === "blocked").length;\n'
    )
    if source.count(unused_agents_anchor) == 1:
        source = source.replace(unused_agents_anchor, '', 1)

    bar_anchor = 'return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)'
    if source.count(bar_anchor) != 1:
        raise ValueError('Installed workspace-status version is incompatible (status bar container missing)')
    source = source.replace(
        bar_anchor,
        'return h_flex().size_full().px(10).gap(14).items_center().bg(t.chrome).text_size(11.5).text_color(t.muted)',
        1,
    )

    body_anchor = '''      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), el => el.child(label("branch", space.branch)))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`))))
      .child(div().flex_1())
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));'''
    if source.count(body_anchor) != 1:
        raise ValueError('Installed workspace-status version is incompatible (status bar body missing)')
    source = source.replace(
        body_anchor,
        '''      .child(label(space?.machine ? "server" : "monitor", machineDisplayName(space?.machine, machineAliases)).tooltip(machineTooltipName(space?.machine, machineAliases)))
      .when(Boolean(space?.machine), el => el.child(renderRemoteMetrics(this.metrics, space, t, cx)))
      .child(div().flex_1())
      .child(
        h_flex()
          .gap(4)
          .items_center()
          .child(
            (() => {
              const up = shared("herdr.modsUpdater.state.v1");
              const hasUpdate = Boolean(up?.latest?.hasUpdate && up.latest.latestCommit && up.latest.latestCommit !== up.skippedCommit);
              return h_flex()
                .id("mods-update-check")
                .h(22)
                .px(7)
                .gap(5)
                .items_center()
                .rounded(5)
                .cursor_pointer()
                .text_size(11.5)
                .text_color(t.dim)
                .hover(s => s.bg(t.hover).text_color(t.foreground))
                .tooltip("检查 Herdr Mods 更新")
                .on_click(() => openOverlay({ mod: "mods-updater", kind: "dialog", modal: true, width: 520, height: 340, props: { forceRefresh: true } }))
                .child(svg("mods/remote-status/update.svg").size(13).flex_none())
                .child("Mods Updates")
                .when(hasUpdate, el => el.child(div().size(5).rounded_full().bg(t.accent)));
            })(),
          )
          .child(
            h_flex()
              .id("shortcuts-help")
              .h(22)
              .px(7)
              .gap(5)
              .items_center()
              .rounded(5)
              .cursor_pointer()
              .text_size(11.5)
              .text_color(t.dim)
              .hover(s => s.bg(t.hover).text_color(t.foreground))
              .tooltip("Herdr Mods shortcuts")
              .on_click(() => openOverlay({ mod: "remote-status", kind: "dialog", width: 540, height: 520, props: { shortcutsHelp: true } }))
              .child(svg("mods/remote-status/keyboard.svg").size(13).flex_none())
              .child("Shortcuts"),
          ),
      );''',
        1,
    )
    return source
