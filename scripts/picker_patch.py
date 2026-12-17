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
            '''function spaceColor(t, p) {
  if (p.name === "~") return t.dim;
  const c = spaceColors()[p.id] ?? PROJECT_COLORS[0];
  return c.startsWith("#") ? c : (MARK[c] ?? t[c]);
}''',
            '''function spaceColorFromMap(t, p, colorMap) {
  if (p.name === "~") return t.dim;
  const c = colorMap[p.id] ?? PROJECT_COLORS[0];
  return c.startsWith("#") ? c : (MARK[c] ?? t[c]);
}''',
        ),
        (
            '''    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      this.at = this.filter ? Math.max(0, this.rows().filter(r => r.kind !== "head").findIndex(r => r.kind === "ctx")) : 0;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.go(this.rows().filter(r => r.kind !== "head")[this.at], cx));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    this.at = null;
    this.scroll = 0;
    this.showEarlier = false;
    this.machines = [];
    this.handle = cx.focus_handle();
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => m.state === "connected" && !m.temporary).map((m) => m.name);
      } catch {}
      cx.notify();
    });''',
            '''    this._rowsCache = null;
    this._resetAt = false;
    this._closed = false;
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      this._resetAt = true;
      this._rowsCache = null;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => {
      const { pickable } = this.cachedRows();
      this.go(pickable[this.at], cx);
    });
    this.input.focus();
    this.focusTimer = cx.timer.after(600, () => {
      this.focusTimer = null;
      this.input?.focus();
    });
    this.at = null;
    this.scroll = 0;
    this.showEarlier = false;
    this.machines = [];
    this.handle = cx.focus_handle();
    cx.spawn(async (cx) => {
      let changed = false;
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) {
          const next = (JSON.parse(r.stdout).machines ?? []).filter((m) => m.state === "connected" && !m.temporary).map((m) => m.name);
          if (JSON.stringify(next) !== JSON.stringify(this.machines)) {
            this.machines = next;
            this._rowsCache = null;
            changed = true;
          }
        }
      } catch {}
      if (!this._closed && changed) cx.notify();
    });''',
        ),
        (
            '''  close() {
    closeOverlay(props().overlay);
  }''',
            '''  dismiss() {
    closeOverlay(props().overlay);
  }

  close() {
    this._closed = true;
    this._rowsCache = null;
    this.focusTimer?.cancel?.();
    this.focusTimer = null;
    try { this.input?.release?.(); } catch {}
    this.input = null;
    try { this.handle?.release?.(); } catch {}
    this.handle = null;
    this.sessionTitles?.clear?.();
  }

  cachedRows() {
    const now = Date.now();
    const machinesKey = this.machines.join("\\0");
    const c = this._rowsCache;
    if (c && c.filter === this.filter && c.showEarlier === this.showEarlier && c.machinesKey === machinesKey && now - c.at < 250) {
      return c;
    }
    const rows = this.rows();
    const pickable = rows.filter((r) => r.kind !== "head");
    const rowIndexByObj = new Map(rows.map((r, i) => [r, i]));
    this._rowsCache = { filter: this.filter, showEarlier: this.showEarlier, machinesKey, at: now, rows, pickable, rowIndexByObj };
    return this._rowsCache;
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
    });
    const busy = groups.filter((p) => p.w.status && p.ctxs.length);
    const quiet = groups.filter((p) => !p.w.status && p.ctxs.length);
    busy.sort((a, b) => (b.w.status === "blocked") - (a.w.status === "blocked"));
    const out = [];
    const add = (p) => {
      out.push({ kind: "head", w: p.w });
      for (const c of p.ctxs) out.push({ kind: "ctx", ...c });
    };
    busy.forEach(add);
    if (quiet.length) {
      out.push({ kind: "earlier", count: quiet.length });
      if (this.showEarlier || f) quiet.forEach(add);
    }''',
            '''    const all = agents();
    const agentsByTab = new Map();
    for (const a of all) {
      let bucket = agentsByTab.get(a.tab);
      if (!bucket) { bucket = []; agentsByTab.set(a.tab, bucket); }
      bucket.push(a);
    }
    const rawByAddr = new Map();
    const kidsByParent = new Map();
    for (const x of terminals()) {
      if (x.state !== "live") continue;
      rawByAddr.set(x.address, x);
      if (x.parent) {
        let bucket = kidsByParent.get(x.parent);
        if (!bucket) { bucket = []; kidsByParent.set(x.parent, bucket); }
        bucket.push(x.address);
      }
    }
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
    const teamOf = (mine) => {
      if (!mine.length || !kidsByParent.size) return 0;
      let n = 0;
      const stack = mine.map((a) => a.address);
      while (stack.length) {
        const kids = kidsByParent.get(stack.pop());
        if (!kids) continue;
        n += kids.length;
        for (const k of kids) stack.push(k);
      }
      return n;
    };
    const expandQuiet = this.showEarlier || Boolean(f);
    const busy = [];
    const quiet = [];
    let quietCount = 0;
    for (const w of spaces()) {
      if (!w.tabs?.length) continue;
      if (!w.status && !expandQuiet) {
        quietCount++;
        continue;
      }
      const ctxs = [];
      for (const ctx of w.tabs) {
        const mine = agentsByTab.get(ctx.id) ?? [];
        const team = teamOf(mine);
        const meta = describeTab(w, ctx, mine, panesByTab.get(ctx.id) ?? [], rawByAddr, team, this.sessionTitles, sessionLabel);
        if (!f || meta.searchText.includes(f)) {
          ctxs.push({ w, ctx, mine, team, meta });
        }
      }
      if (!ctxs.length) continue;
      if (w.status) busy.push({ w, ctxs });
      else {
        quiet.push({ w, ctxs });
        quietCount++;
      }
    }
    busy.sort((a, b) => (b.w.status === "blocked") - (a.w.status === "blocked"));
    const out = [];
    const add = (p) => {
      out.push({ kind: "head", w: p.w });
      for (const c of p.ctxs) out.push({ kind: "ctx", ...c });
    };
    busy.forEach(add);
    if (quietCount) {
      out.push({ kind: "earlier", count: quietCount });
      if (expandQuiet) quiet.forEach(add);
    }''',
        ),
        (
            '''    if (r.kind === "earlier") {
      this.at = this.rows().filter(r => r.kind !== "head").findIndex(r => r.kind === "earlier");
      this.showEarlier = !this.showEarlier;
      this.input.focus();
      cx.notify();
      return;
    }''',
            '''    if (r.kind === "earlier") {
      this.at = this.cachedRows().pickable.findIndex(r => r.kind === "earlier");
      this.showEarlier = !this.showEarlier;
      this._rowsCache = null;
      this.input.focus();
      cx.notify();
      return;
    }''',
        ),
        (
            '''  render() {
    const t = theme();
    const rows = this.rows();
    const pickable = rows.filter((r) => r.kind !== "head");
    // Opens on where you are.
    if (this.at === null) this.at = Math.max(0, pickable.findIndex((r) => r.kind === "ctx" && r.w.active && r.ctx.active));''',
            '''  render() {
    const t = theme();
    const spaceColorMap = shared("space.colors") ?? {};
    const machineAliases = shared("machine.aliases");
    const { rows, pickable, rowIndexByObj } = this.cachedRows();
    if (this._resetAt) {
      this._resetAt = false;
      this.at = this.filter ? Math.max(0, pickable.findIndex((r) => r.kind === "ctx")) : 0;
    }
    // Opens on where you are.
    if (this.at === null) this.at = Math.max(0, pickable.findIndex((r) => r.kind === "ctx" && r.w.active && r.ctx.active));''',
        ),
        (
            'const si = rows.indexOf(sel);',
            'const si = sel ? (rowIndexByObj.get(sel) ?? -1) : -1;',
        ),
        (
            '.bg(spaceColor(t, r.w))',
            '.bg(spaceColorFromMap(t, r.w, spaceColorMap))',
        ),
        (
            'const label = r.kind === "new" ? "new tab" : r.machine ? `new space on ${r.machine}` : "new space";',
            'const label = r.kind === "new" ? "new tab" : r.machine ? `new space on ${machineDisplayName(r.machine, machineAliases)}` : "new space";',
        ),
        (
            '''          .on_size_change((size, cx) => {
            this.listHeight = size.height / settings().zoom;
            cx.notify();
          })''',
            '''          .on_size_change((size, cx) => {
            const nextH = size.height / (settings().zoom ?? 1);
            if (nextH !== this.listHeight) {
              this.listHeight = nextH;
              cx.notify();
            }
          })''',
        ),
        (
            '''              while (this.at < pickable.length - 1 && tops[rows.indexOf(pickable[this.at])] < this.scroll) this.at++;
              while (this.at > 0 && tops[rows.indexOf(pickable[this.at])] + (H[pickable[this.at].kind] ?? 32) > this.scroll + height) this.at--;''',
            '''              while (this.at < pickable.length - 1 && tops[rowIndexByObj.get(pickable[this.at])] < this.scroll) this.at++;
              while (this.at > 0 && tops[rowIndexByObj.get(pickable[this.at])] + (H[pickable[this.at].kind] ?? 32) > this.scroll + height) this.at--;''',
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
