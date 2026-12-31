"""Patch only our clone of the installed Workspace Status bar; fail on API drift."""


def patch_status(source):
    source = (
        'import { RemoteMetricsMonitor, renderRemoteMetrics } from "./monitor.js";\n'
        'import { renderShortcutsDialog } from "./shortcuts.js";\n'
        'import { machineDisplayName, machineTooltipName } from "./machine-aliases.js";\n'
        'import { MACHINE_RECONNECT_SHARED_KEY, getMachineReconnectState, reconnectMachineNow, shortenReconnectReason } from "./machine-reconnect.js";\n'
        + source
    )

    import_anchor = 'import { spaces, agents, theme, run, window, keys } from "herdr";\n'
    if source.count(import_anchor) != 1:
        raise ValueError('Installed workspace-status version is incompatible (herdr import missing)')
    source = source.replace(
        import_anchor,
        'import { spaces, agents, machines, theme, run, window, keys, openOverlay, props, shared, setShared, exec, notify, settings } from "herdr";\n',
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
        + '    this._dialingMachine = null;\n'
        + '    this.metrics = new RemoteMetricsMonitor(cx);\n'
        + '  }\n\n'
        + '  dialActiveMachine(machineName, cx) {\n'
        + '    if (!machineName || this._dialingMachine === machineName) return;\n'
        + '    this._dialingMachine = machineName;\n'
        + '    const displayName = machineDisplayName(machineName, shared("machine.aliases"));\n'
        + '    cx.notify();\n'
        + '    cx.spawn(async (cx) => {\n'
        + '      try {\n'
        + '        const res = await reconnectMachineNow(machineName, {\n'
        + '          execFn: exec,\n'
        + '          coreBin: typeof settings()?.core === "string" ? settings().core : "",\n'
        + '          readShared: shared,\n'
        + '          writeShared: setShared,\n'
        + '          notifyFn: notify,\n'
        + '          displayName,\n'
        + '        });\n'
        + '        if (res?.ok) this.metrics?.refreshNow(cx);\n'
        + '      } finally {\n'
        + '        if (this._dialingMachine === machineName) this._dialingMachine = null;\n'
        + '        cx.notify();\n'
        + '      }\n'
        + '    });\n'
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
        + '    const machineAliases = shared("machine.aliases");\n'
        + '    const activeMachineLayout = space?.machine ? (machines().find(m => m.name === space.machine)?.layout ?? null) : null;\n'
        + '    const activeReconnect = space?.machine ? getMachineReconnectState(shared(MACHINE_RECONNECT_SHARED_KEY), space.machine) : null;\n'
        + '    const activeDialing = Boolean(space?.machine && (this._dialingMachine === space.machine || activeReconnect?.busy));\n'
        + '    const showStatusReconnect = Boolean(space?.machine && (activeMachineLayout === "unavailable" || activeDialing));\n',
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
      .when(showStatusReconnect, el => el.child(
        h_flex()
          .id("status-machine-reconnect")
          .h(20)
          .px(7)
          .gap(4)
          .items_center()
          .rounded(5)
          .bg(t.raised)
          .border_1()
          .border_color(activeDialing ? t.accent : t.blocked)
          .text_size(11)
          .font_medium()
          .text_color(activeDialing ? t.accent : t.blocked)
          .when(!activeDialing, b => b.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground).border_color(t.accent)))
          .tooltip(activeDialing
            ? `正在向 ${machineDisplayName(space.machine, machineAliases)} 发起重连…`
            : (activeReconnect?.error
              ? `上次重连失败：${shortenReconnectReason(activeReconnect.error, 120)} · 点击重试`
              : "当前 SSH 空间离线，点击立即发起重连"))
          .on_click((_e, cx) => { if (!activeDialing) this.dialActiveMachine(space.machine, cx); })
          .child(activeDialing
            ? svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().spin(900)
            : svg("mods/remote-status/reconnect.svg").size(11).flex_none())
          .child(activeDialing ? "重连中…" : "离线 · 重连"),
      ))
      .when(Boolean(space?.machine), el => el.child(renderRemoteMetrics(this.metrics, space, t, cx)))
      .child(div().flex_1())
      .child(
        h_flex()
          .gap(4)
          .items_center()
          .child(
            h_flex()
              .id("cloud-sync-open")
              .h(22)
              .px(7)
              .gap(5)
              .items_center()
              .rounded(5)
              .cursor_pointer()
              .text_size(11.5)
              .text_color(t.dim)
              .hover(s => s.bg(t.hover).text_color(t.foreground))
              .tooltip("云端同步 / 上传更新（机器列表、偏好与跨设备接力）")
              .on_click(() => openOverlay({ mod: "cloud-sync", kind: "dialog", modal: true, width: 520, height: 460 }))
              .child(svg("mods/remote-status/cloud-sync.svg").size(13).flex_none())
              .child("Cloud Sync"),
          )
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
