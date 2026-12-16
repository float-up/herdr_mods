"""Patch only our clone of the installed Picker for friendly folder/agent tab titles; fail on API drift."""


def patch_picker(source):
    source = (
        'import { sessionLabel } from "./names.js";\n'
        'import { describeTab } from "./tab-label.js";\n'
        'import { machineDisplayName } from "./machine-aliases.js";\n'
        + source
    )
    edits = [
        (
            'import { agents, spaces, terminals, run, hc, theme, settings, props, closeOverlay, openOverlay, shared, setShared } from "herdr";',
            'import { agents, spaces, terminals, panes, run, hc, theme, settings, props, closeOverlay, openOverlay, shared, setShared } from "herdr";',
        ),
        (
            '''    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    this.at = null;''',
            '''    this.input.focus();
    this.focusTimer = cx.timer.after(600, () => {
      this.focusTimer = null;
      this.input?.focus();
    });
    this.at = null;''',
        ),
        (
            '''  close() {
    closeOverlay(props().overlay);
  }''',
            '''  dismiss() {
    closeOverlay(props().overlay);
  }

  close() {
    this.focusTimer?.cancel?.();
    this.focusTimer = null;
    try { this.input?.release?.(); } catch {}
    this.input = null;
    try { this.handle?.release?.(); } catch {}
    this.handle = null;
    this.sessionTitles?.clear?.();
  }''',
        ),
        (
            '    this.close();\n    if (r.kind === "ctx")',
            '    this.dismiss();\n    if (r.kind === "ctx")',
        ),
        (
            '        if (k === "escape") return this.close();',
            '        if (k === "escape") return this.dismiss();',
        ),
        (
            '            this.close();\n            run("tab.close", { id: sel.ctx.id });',
            '            this.dismiss();\n            run("tab.close", { id: sel.ctx.id });',
        ),
        (
            '.on_click(() => this.close()).child("Esc")',
            '.on_click(() => this.dismiss()).child("Esc")',
        ),
        (
            '''    const all = agents();
    const live = terminals().filter((x) => x.state === "live");
    const teamOf = (addrs) => {
      let n = 0;
      const walk = (a) => live.filter((x) => x.parent === a).forEach((k) => (n++, walk(k.address)));
      addrs.forEach(walk);
      return n;
    };
    const groups = spaces().map((w) => {
      const ctxs = w.tabs
        .map((ctx) => {
          const mine = all.filter((a) => a.tab === ctx.id);
          return { w, ctx, mine, team: teamOf(mine.map((a) => a.address)) };
        })
        .filter((c) => !f || [w.name, c.ctx.name, ...c.mine.map((a) => a.program?.name ?? "")].join(" ").toLowerCase().includes(f));
      return { w, ctxs };
    });''',
            '''    const all = agents();
    const live = terminals().filter((x) => x.state === "live");
    const rawByAddr = new Map(live.map((x) => [x.address, x]));
    this.sessionTitles ??= new Map();
    for (const addr of this.sessionTitles.keys()) if (!rawByAddr.has(addr)) this.sessionTitles.delete(addr);
    const panesByTab = new Map();
    for (const p of panes()) {
      let list = panesByTab.get(p.tab);
      if (!list) {
        list = [];
        panesByTab.set(p.tab, list);
      }
      list.push(p);
    }
    const teamOf = (addrs) => {
      let n = 0;
      const walk = (a) => live.filter((x) => x.parent === a).forEach((k) => (n++, walk(k.address)));
      addrs.forEach(walk);
      return n;
    };
    const groups = spaces().map((w) => {
      const ctxs = w.tabs
        .map((ctx) => {
          const mine = all.filter((a) => a.tab === ctx.id);
          const team = teamOf(mine.map((a) => a.address));
          const meta = describeTab(w, ctx, mine, panesByTab.get(ctx.id) ?? [], rawByAddr, team, this.sessionTitles, sessionLabel);
          return { w, ctx, mine, team, meta };
        })
        .filter((c) => !f || c.meta.searchText.includes(f));
      return { w, ctxs };
    });''',
        ),
        (
            'const label = r.kind === "new" ? "new tab" : r.machine ? `new space on ${r.machine}` : "new space";',
            'const label = r.kind === "new" ? "new tab" : r.machine ? `new space on ${machineDisplayName(r.machine, shared("machine.aliases"))}` : "new space";',
        ),
        (
            '''      const who = r.mine.map((a) => a.program?.name ?? "agent").join(" · ");
      const here = r.w.active && r.ctx.active;
      return h_flex()
        .id(`pk-${r.ctx.id}`)
        .mx(4)
        .px(10)
.h(32)
        .rounded(7)
        .gap(10)
        .items_center()
        .cursor_pointer()
        .when(on, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.go(r))
        .child(this.glyph(t, r.ctx.status))
        .child(div().flex_1().truncate().text_color(t.foreground).when(here, (d) => d.font_semibold()).child(r.ctx.name))
        .when(r.ctx.status === "blocked", (el) => el.child(div().text_size(11).text_color(t.blocked).child("needs you")))
        .when(r.ctx.status === "done", (el) => el.child(div().text_size(11).text_color(t.done).child("finished")))
        .child(div().text_size(11).text_color(t.dim).child(who + (r.team ? `  +${r.team}` : "")));''',
            '''      const here = r.w.active && r.ctx.active;
      return h_flex()
        .id(`pk-${r.ctx.id}`)
        .mx(4)
        .px(10)
        .h(32)
        .rounded(7)
        .gap(10)
        .items_center()
        .cursor_pointer()
        .tooltip([r.meta.displayName, r.meta.cwd].filter(Boolean).join(" · "))
        .when(on, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.go(r))
        .child(this.glyph(t, r.ctx.status))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).when(here, (d) => d.font_semibold()).child(r.meta.displayName))
        .when(r.ctx.status === "blocked", (el) => el.child(div().flex_none().text_size(11).text_color(t.blocked).child("needs you")))
        .when(r.ctx.status === "done", (el) => el.child(div().flex_none().text_size(11).text_color(t.done).child("finished")))
        .when(Boolean(r.meta.detail), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(r.meta.detail)));''',
        ),
    ]
    for before, after in edits:
        if source.count(before) != 1:
            raise ValueError('Installed Picker version is incompatible with smart picker patch: ' + before[:80])
        source = source.replace(before, after, 1)
    return source
