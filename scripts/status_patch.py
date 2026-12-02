"""Patch only our clone of the installed Workspace Status bar; fail on API drift."""


def patch_status(source):
    source = 'import { RemoteMetricsMonitor, renderRemoteMetrics } from "./monitor.js";\n' + source

    class_anchor = 'export default class WorkspaceStatus extends View {\n'
    if source.count(class_anchor) != 1:
        raise ValueError('Installed workspace-status version is incompatible (class anchor missing)')
    source = source.replace(
        class_anchor,
        class_anchor + '  init(_props, cx) {\n    this.metrics = new RemoteMetricsMonitor(cx);\n  }\n\n',
        1,
    )

    render_anchor = '  render() {\n'
    if source.count(render_anchor) != 1:
        raise ValueError('Installed workspace-status version is incompatible (render anchor missing)')
    source = source.replace(render_anchor, '  render(cx) {\n', 1)

    space_anchor = '    const space = spaces().find(s => s.active);\n'
    if source.count(space_anchor) != 1:
        raise ValueError('Installed workspace-status version is incompatible (space anchor missing)')
    source = source.replace(
        space_anchor,
        space_anchor + '    this.metrics?.sync(space, cx);\n',
        1,
    )

    server_anchor = '      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))\n'
    if source.count(server_anchor) != 1:
        raise ValueError('Installed workspace-status version is incompatible (server label anchor missing)')
    source = source.replace(
        server_anchor,
        server_anchor
        + '      .when(Boolean(space?.machine), el => el.child(renderRemoteMetrics(this.metrics, space, t, cx)))\n',
        1,
    )
    return source
