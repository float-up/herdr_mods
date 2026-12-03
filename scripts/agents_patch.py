"""Patch only our clone of the installed Agents renderer; fail on API drift."""


def patch_agents(source):
    source = 'import { sessionLabel, agentIconPath } from "./names.js";\n' + source
    edits = [
        ('''function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}''',
         '''function icon(p, size, color) {
  const src = agentIconPath(p);
  if (!src) return null;
  return p.tint ? svg(src).size(size).flex_none().text_color(color) : image(src).w(size).h(size).flex_none();
}'''),
        ('.text_size(13)\n      .when(!collapsed', '.text_size(11)\n      .when(!collapsed'),
        ('.text_size(12.5)', '.text_size(11)'),
        ('.rounded(8)\n      .h(26)', '.rounded(7)\n      .h(22)'),
        ('.px(8)\n        .h(30)\n        .flex_none()', '.px(8)\n        .h(26)\n        .flex_none()'),
        ('.px(8)\n        .pt(8)\n        .h(30)', '.px(8)\n        .pt(2)\n        .h(22)'),
        ('.px(16)\n            .h(41)\n            .pt(14)\n            .pb(5)',
         '.px(14)\n            .h(26)\n            .pt(2)\n            .pb(2)'),
        ('    const label = (a) => labels.get(a.address);',
         '''    const raw = new Map(all.map(item => [item.address, item]));
    this.sessionTitles ??= new Map();
    for (const addr of this.sessionTitles.keys()) if (!raw.has(addr)) this.sessionTitles.delete(addr);
    const label = (a) => sessionLabel(a, raw.get(a.address), labels.get(a.address), this.sessionTitles);'''),
        ('const name = full ? a.space_name || label(a) : more ?? (/^\\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));',
         'const name = label(a);'),
        ('.min_w(0).max_w(full && more ? 120 : 200).truncate()', '.min_w(0).flex_1().truncate()'),
        ('.when(full && Boolean(more), el =>', '.when(false, el =>'),
        ('.when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))',
         '.tooltip([name, a.space_name, machine].filter(Boolean).join(" · "))'),
        ('.child(k.name || k.template || k.program?.name || k.address)',
         '.child(sessionLabel(k, k, k.template || k.program?.name || k.address, this.sessionTitles))'),
    ]
    for before, after in edits:
        if source.count(before) != 1:
            raise ValueError('Installed Agents version is incompatible with session title integration: ' + before)
        source = source.replace(before, after, 1)
    return source
