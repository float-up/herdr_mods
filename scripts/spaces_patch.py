"""Patch only our clone of the installed Spaces renderer for minimalist dark sidebar layout; fail on API drift."""


def patch_spaces(source):
    source = (
        'import { compactSpacesHeight, spaceIconSpec, spaceDisplayName } from "./sizing.js";\n'
        'import { resolveSpaceColor, spaceRowStyle } from "./theme-palette.js";\n'
        'import { machineDisplayName, machineTooltipName } from "./machine-aliases.js";\n'
        'import { initMachineAliasDialog, readMachineAliases, renderMachineAliasDialog, releaseMachineAliasDialog } from "./machine-alias-dialog.js";\n'
        'import { MACHINE_ORDER_SHARED_KEY, MACHINE_ORDER_STORAGE_KEY, applyOrder, machineOrderKey, readSharedOrder, reorderKeys, saveSharedOrder } from "./group-order.js";\n'
        'import { MACHINE_RECONNECT_SHARED_KEY, canQuickReconnect, getMachineReconnectState, listReconnectableMachines, mergeMachineUpdate, reconnectMachineNow, shortenReconnectReason } from "./machine-reconnect.js";\n'
        + source
    )
    edits = [
        (
            'import { spaces, machines, panes, run, openOverlay, exec, hc, theme, shared, setShared, watchFolder, window, layout } from "herdr";',
            'import { spaces, machines, panes, run, openOverlay, props, checking, exec, hc, theme, shared, setShared, watchFolder, window, layout, notify, settings } from "herdr";',
        ),
        (
            '  init(_props, cx) {\n',
            '''  init(_props, cx) {
    if (props()?.renameMachineDialog) {
      this.aliasDialog = initMachineAliasDialog(props(), cx);
      return;
    }
    this.dragMachine = null;
    this.dragMachineOver = null;
    this.dragMachineMoved = false;
    this.machineOrderKeys = [];
    this.machinesLoaded = false;
    this.machinesInFlight = false;
    this._checkTimer = null;
    this._machineTimer = null;
    this._lastMachinesSig = null;
    this._lastReconnectSeq = 0;
    this._dialingLocal = new Set();
    this.inFlightKeys = new Set();
    this.inFlightByMachine = new Map();
    this.machineBackoff = new Map();
    readMachineAliases();
''',
        ),
        (
            '''    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }''',
            '''    if (!checking()) {
      this.refreshMachines(cx);
      this.armTimers(cx);
    }
  }

  armTimers(cx) {
    if (checking() || window()?.visible === false) return;
    if (!this._machineTimer) {
      const nextMachineDelay = () => {
        const hasPendingReconnect = Object.keys(this.reconnecting ?? {}).length > 0;
        const ms = machines();
        const hasLoading = ms.some((m) => m.layout === "loading");
        const hasNeedsLogin = (this.machines ?? []).some((m) => m.state === "needs_login");
        const hasOffline = (this.machines ?? []).some((m) => m.state === "unreachable" || m.state === "connecting");
        return (hasPendingReconnect || hasLoading || hasNeedsLogin || hasOffline) ? 15000 : 45000;
      };
      const tickMachines = (cx) => {
        this._machineTimer = null;
        if (window()?.visible === false) return;
        this.refreshMachines(cx);
        this._machineTimer = cx.timer.after(nextMachineDelay(), tickMachines);
      };
      this._machineTimer = cx.timer.after(nextMachineDelay(), tickMachines);
    }
    if (!this._checkTimer) {
      const tickCheck = (cx) => {
        this._checkTimer = null;
        if (window()?.visible === false) return;
        this.checkNew(cx);
        const now = Date.now();
        const fast = Boolean(this.ordering) || now < (this._fastCheckUntil ?? 0);
        this._checkTimer = cx.timer.after(fast ? 250 : 1200, tickCheck);
      };
      this._checkTimer = cx.timer.after(250, tickCheck);
    }
  }''',
        ),
        (
            '''function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}''',
            '''function buildTabCwds(ps) {
  const map = new Map();
  for (const p of ps) if (p.cwd && !map.has(p.tab)) map.set(p.tab, p.cwd);
  return map;
}
function place(s, ps) {
  if (ps instanceof Map) {
    for (const c of s.tabs ?? []) {
      const cwd = ps.get(c.id);
      if (cwd) return cwd;
    }
    return s.folder;
  }
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}''',
        ),
        (
            '''  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }''',
            '''  checkNew(cx) {
    const win = window();
    if (win?.visible === false) return;
    const now = Date.now();
    const sp = spaces();
    let hasUnshown = false;
    for (const s of sp) {
      if (!this.shown.has(s.id)) {
        this.born[s.id] ??= now;
        hasUnshown = true;
      }
    }
    if (hasUnshown) this._fastCheckUntil = now + 2000;
    const ms = machines();
    const mSig = ms.map((m) => `${m.name ?? ""}:${m.layout}`).join("|");
    if (this._lastMachinesSig !== null && mSig !== this._lastMachinesSig) {
      this.refreshMachines(cx);
    }
    this._lastMachinesSig = mSig;
    const due = this.due(now, sp, panes(), win, ms);
    if (due.size) this.refreshGit(due, cx);
    if (hasUnshown || this.orderingDue(now)) cx.notify();
  }''',
        ),
        (
            '  due(now, sp, ps) {',
            '  due(now, sp, ps, win = window(), ms = machines()) {',
        ),
        (
            '''    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);''',
            '''    const tabCwds = buildTabCwds(ps);
    const at = {};
    const activeKeys = new Set();
    for (const s of sp) {
      const k = where(s, tabCwds);
      at[s.id] = k;
      if (s.active) activeKeys.add(k);
    }''',
        ),
        (
            '''    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;''',
            '''    const machineLayout = new Map();
    for (const m of ms) {
      machineLayout.set(m.name ?? null, m.layout);
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) {
        this.machineBackoff?.delete(m.name);
        for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      }
      this.ready[m.name] = ready;
    }
    if (win?.active) {
      for (const k of keys) {
        const on = JSON.parse(k)[0];
        const asks = this.git[k] || this.unsure.has(k);
        const interval = on && !activeKeys.has(k) ? 150000 : FALLBACK;
        if (asks && !this.folded.has(on) && now - (this.checked[k] ?? 0) > interval) due.add(k);
      }
    }
    for (const k of [...due]) {
      const on = JSON.parse(k)[0];
      if (!on) continue;
      const layoutState = machineLayout.get(on);
      if (layoutState && layoutState !== "ready") {
        due.delete(k);
        this.unsure.add(k);
        continue;
      }
      const backoff = this.machineBackoff?.get(on);
      if (backoff && now < backoff.until) {
        due.delete(k);
      }
    }
    return due;''',
        ),
        (
            '''  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }''',
            '''  refreshMachines(cx) {
    if (window()?.visible === false) return;
    if (this.machinesInFlight) return;
    this.machinesInFlight = true;
    cx.spawn(async cx => {
      let changed = false;
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) {
          const next = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary);
          this.machinesLoaded = true;
          if (JSON.stringify(next) !== JSON.stringify(this.machines)) {
            this.machines = next;
            changed = true;
          }
        }
      } catch {}
      this.machinesInFlight = false;
      if (changed) cx.notify();
    });
  }

  dialMachine(name, cx, { silent = false } = {}) {
    if (!name || this._dialingLocal?.has(name)) return;
    const aliases = readMachineAliases();
    const displayName = machineDisplayName(name, aliases);
    this._dialingLocal ??= new Set();
    this._dialingLocal.add(name);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await reconnectMachineNow(name, {
          execFn: exec,
          coreBin: typeof settings()?.core === "string" ? settings().core : "",
          readShared: shared,
          writeShared: setShared,
          notifyFn: notify,
          displayName,
          silent,
        });
        if (res?.machine) {
          this.machines = mergeMachineUpdate(this.machines, res.machine);
          this.machinesLoaded = true;
        }
        if (res?.ok) {
          this.machineBackoff?.delete(name);
        }
      } finally {
        this._dialingLocal.delete(name);
        this.refreshMachines(cx);
        cx.notify();
      }
    });
  }

  dialAllOffline(names, cx) {
    this._dialingLocal ??= new Set();
    const targets = (names ?? []).filter((n) => n && !this._dialingLocal.has(n));
    if (!targets.length) return;
    const aliases = readMachineAliases();
    for (const name of targets) this._dialingLocal.add(name);
    cx.notify();
    cx.spawn(async (cx) => {
      let okCount = 0;
      let failCount = 0;
      try {
        await Promise.all(targets.map(async (name) => {
          try {
            const res = await reconnectMachineNow(name, {
              execFn: exec,
              coreBin: typeof settings()?.core === "string" ? settings().core : "",
              readShared: shared,
              writeShared: setShared,
              displayName: machineDisplayName(name, aliases),
              silent: true,
            });
            if (res?.machine) {
              this.machines = mergeMachineUpdate(this.machines, res.machine);
              this.machinesLoaded = true;
            }
            if (res?.ok) {
              okCount++;
              this.machineBackoff?.delete(name);
            } else if (!res?.deduplicated) {
              failCount++;
            }
          } finally {
            this._dialingLocal.delete(name);
          }
        }));
        if (okCount + failCount > 0) {
          try {
            notify({
              title: failCount === 0 ? `已重连全部 ${okCount} 台远端机器` : `重连完成：${okCount} 台成功，${failCount} 台仍不可达`,
              body: failCount === 0 ? "SSH 空间连接已恢复" : "可点击单台机器旁的「重试」再次发起重连",
              level: failCount === 0 ? "success" : "warning",
              timeout: failCount === 0 ? 2500 : 4500,
            });
          } catch {}
        }
      } finally {
        this.refreshMachines(cx);
        cx.notify();
      }
    });
  }''',
        ),
        (
            '''  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\\n$/, ""), repo = common.stdout.replace(/\\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\\/heads\\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }''',
            '''  // Per-machine isolated git scheduler: caps each remote machine to 2 slots (1 after failure)
  // with 5s remote timeout + exponential backoff so one stalled SSH host cannot HoL-block others.
  refreshGit(keys, cx) {
    this.inFlightKeys ??= new Set();
    this.inFlightByMachine ??= new Map();
    this.machineBackoff ??= new Map();
    for (const k of keys) {
      if (!this.inFlightKeys.has(k)) this.pending.add(k);
    }
    this.pumpGit(cx);
  }

  pumpGit(cx) {
    if (!this.pending.size) {
      this.refreshing = this.inFlightKeys.size > 0;
      return;
    }
    const now = Date.now();
    while (this.inFlightKeys.size < AT_ONCE && this.pending.size > 0) {
      let picked = null;
      let pickedOn = null;
      for (const k of [...this.pending]) {
        const on = JSON.parse(k)[0] ?? null;
        if (on) {
          const backoff = this.machineBackoff.get(on);
          if (backoff && now < backoff.until) {
            this.pending.delete(k);
            this.unsure.add(k);
            continue;
          }
        }
        const mKey = on ?? "";
        const activeCount = this.inFlightByMachine.get(mKey) ?? 0;
        const cap = !on ? 4 : ((this.machineBackoff.get(on)?.failures ?? 0) > 0 ? 1 : 2);
        if (activeCount < cap) {
          picked = k;
          pickedOn = on;
          break;
        }
      }
      if (!picked) break;
      this.pending.delete(picked);
      this.inFlightKeys.add(picked);
      const mKey = pickedOn ?? "";
      this.inFlightByMachine.set(mKey, (this.inFlightByMachine.get(mKey) ?? 0) + 1);
      this.refreshing = true;
      cx.spawn(async (cx) => {
        let changed = false;
        try {
          changed = await this.check(picked, cx);
        } finally {
          this.inFlightKeys.delete(picked);
          const left = (this.inFlightByMachine.get(mKey) ?? 1) - 1;
          if (left <= 0) this.inFlightByMachine.delete(mKey);
          else this.inFlightByMachine.set(mKey, left);
          this.pumpGit(cx);
          if (changed) cx.notify();
        }
      });
    }
  }

  // One place's git: branch and repo (ahead/behind arrows are unused in compact-spaces).
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    const prev = this.git[key];
    const hadPrev = key in this.git;
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    const execOpts = on ? { cwd, on, timeout: 5000 } : { cwd, on };
    const sameGit = (a, b) => {
      if (a === b) return true;
      if (!a || !b) return false;
      return a.name === b.name && a.branch === b.branch && a.repo === b.repo && a.linked === b.linked;
    };
    const recordRemoteFailure = () => {
      if (!on) return;
      const cur = this.machineBackoff?.get(on);
      const failures = (cur?.failures ?? 0) + 1;
      const backoffMs = Math.min(300000, 60000 * (failures === 1 ? 1 : failures === 2 ? 3 : 5));
      this.machineBackoff?.set(on, { failures, until: Date.now() + backoffMs });
      // Drop remaining queued checks for the stalled machine so it isn't hammered during backoff.
      for (const k of [...this.pending]) {
        if (JSON.parse(k)[0] === on) {
          this.pending.delete(k);
          this.unsure.add(k);
        }
      }
    };
    try {
      let top = null;
      let repo = null;
      let branchName = null;
      if (typeof cwd === "string" && !cwd.includes("\\n")) {
        const combined = await exec(
          "git",
          ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--symbolic-full-name", "HEAD"],
          execOpts,
        );
        if (combined.code === 0) {
          const lines = combined.stdout.replace(/\\n$/, "").split("\\n");
          if (lines.length === 3 && lines[0] && lines[1]) {
            top = lines[0];
            repo = lines[1];
            const ref = lines[2].trim();
            branchName = ref.startsWith("refs/heads/") ? ref.slice(11) : "(detached)";
          }
        } else if (/not a git repository/i.test(combined.stderr ?? "")) {
          if (on) this.machineBackoff?.delete(on);
          this.git[key] = null;
          return !hadPrev || prev !== null;
        } else if (/ambiguous argument 'HEAD'|unknown revision/i.test(combined.stderr ?? "")) {
          const lines = (combined.stdout ?? "").replace(/\\n$/, "").split("\\n");
          if (lines.length >= 2 && lines[0] && lines[1]) {
            top = lines[0];
            repo = lines[1];
            const branch = await exec("git", ["symbolic-ref", "-q", "HEAD"], execOpts);
            branchName = branch.code === 0 ? branch.stdout.trim().replace(/^refs\\/heads\\//, "") : "(detached)";
          }
        }
      }
      if (top === null || repo === null) {
        // Fallback for paths with newlines or older git without --path-format=absolute.
        const [r, common] = await both(
          exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], execOpts),
          exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], execOpts),
        );
        if (r.code !== 0 || common.code !== 0) {
          if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
            recordRemoteFailure();
            this.unsure.add(key);
            this.git[key] ??= null;
            return !hadPrev;
          }
          if (on) this.machineBackoff?.delete(on);
          this.git[key] = null;
          return !hadPrev || prev !== null;
        }
        top = r.stdout.replace(/\\n$/, "");
        repo = common.stdout.replace(/\\n$/, "");
      }
      if (branchName === null) {
        const branch = await exec("git", ["symbolic-ref", "-q", "HEAD"], execOpts);
        branchName = branch.code === 0 ? branch.stdout.trim().replace(/^refs\\/heads\\//, "") : "(detached)";
      }
      if (on) this.machineBackoff?.delete(on);
      const name = repoName(repo);
      const info = { name, branch: branchName, ahead: 0, behind: 0, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
      return !hadPrev || !sameGit(prev, info);
    } catch {
      // Couldn't ask (the machine is away or timed out): keep what it showed and back off.
      recordRemoteFailure();
      this.git[key] ??= null;
      this.unsure.add(key);
      return !hadPrev;
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          const events = await current;
          if (this.watching.get(repo) !== current) return;
          if (Array.isArray(events) && events.length > 0 && events.every((p) => typeof p === "string" && (p.includes("/objects/") || p.startsWith("objects/")))) {
            current = watchFolder(repo);
            this.watching.set(repo, current);
            continue;
          }
          await cx.sleep(300);
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }''',
        ),
        (
            '''  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));''',
            '''  ordered(sp = spaces(), ms = machines()) {
    const tabCwds = buildTabCwds(panes());
    const now = Date.now();
    const ready = (w) => this.shown.has(w.id) || where(w, tabCwds) in this.git || now - (this.born[w.id] ??= now) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, tabCwds)] ?? null }));''',
        ),
        (
            '''    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {''',
            '''    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else {
      const key = JSON.stringify([order, target, ms]);
      if (this.ordering?.key !== key || this.orderingDue(Date.now())) {''',
        ),
        (
            '''      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));''',
            '''      this.ordering.machines = [...moved];
      }
    }
    return out.filter(r => this.shown.has(r.w.id));''',
        ),
        (
            '''  grouped(t, collapsed) {
    const rows = this.ordered();
    const draw = (r) => (collapsed ? this.compact(r, t) : this.row(r, t));
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };''',
            '''  grouped(t, collapsed, sp = spaces(), ms = machines(), spaceColors = null) {
    const rows = this.ordered(sp, ms);
    const colors = spaceColors ?? (shared("space.colors") ?? {});
    const fromIndex = this.pressed === null ? -1 : sp.findIndex(s => s.id === this.pressed);
    const draw = (r) => (collapsed ? this.compact(r, t, colors) : this.row(r, t, fromIndex, sp, colors));
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layoutState = ms.find(k => k.name === m)?.layout;
      return layoutState === "loading" || (!layoutState && this.machines.some(k => k.name === m && k.state === "connected"))
        || sp.some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };''',
        ),
        (
            'const rowHeight = ({ tree }) => (tree ? 28 : 30);',
            'const rowHeight = ({ tree }) => (tree ? 26 : 28);',
        ),
        (
            'const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");',
            'const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 7).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");',
        ),
        (
            '''    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = rows.findIndex(r => r.w.active);
      return rows.map(draw);
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {''',
            '''    if (!remote.length) {
      this.machineDividers = 0;
      this.machineOrderKeys = [];
      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = rows.findIndex(r => r.w.active);
      return rows.map(draw);
    }
    const savedMachineOrder = readSharedOrder(MACHINE_ORDER_SHARED_KEY, MACHINE_ORDER_STORAGE_KEY, shared, setShared);
    const machineNames = applyOrder([null, ...remote], savedMachineOrder, machineOrderKey);
    this.machineOrderKeys = machineNames.map(machineOrderKey);
    const dragFromMachineIdx = this.dragMachine !== null ? this.machineOrderKeys.indexOf(this.dragMachine) : -1;
    const finishMachineDrag = (targetKey, cx) => {
      const from = this.dragMachine;
      const over = this.dragMachineOver;
      const moved = this.dragMachineMoved;
      this.dragMachine = null;
      this.dragMachineOver = null;
      this.dragMachineMoved = false;
      if (from !== null && targetKey && over === targetKey && from !== targetKey) {
        const next = reorderKeys(this.machineOrderKeys, savedMachineOrder, from, targetKey);
        if (next) saveSharedOrder(MACHINE_ORDER_SHARED_KEY, MACHINE_ORDER_STORAGE_KEY, next, setShared);
        cx.notify();
        return true;
      }
      if (from !== null) cx.notify();
      return moved;
    };
    this.finishMachineDrag = finishMachineDrag;
    this.machineDividers = Math.max(0, machineNames.length - 1);
    const aliases = readMachineAliases();
    const reconnectStore = shared(MACHINE_RECONNECT_SHARED_KEY);
    const layoutByName = new Map(ms.map((k) => [k.name ?? null, k.layout]));
    return machineNames.flatMap((m, machineIndex) => {
      const machineKey = machineOrderKey(m);''',
        ),
        (
            'const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();',
            'const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(12.5).flex_none();',
        ),
        (
            'const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);',
            '''const layoutState = layoutByName.get(m) ?? null;
      const rState = m ? getMachineReconnectState(reconnectStore, m) : null;
      const dialing = Boolean(m && (this._dialingLocal?.has(m) || rState?.busy));
      const quickReconnect = Boolean(m && (dialing || canQuickReconnect(m, machine, layoutState)));
      const effectiveConnected = !m || (connected && layoutState !== "unavailable" && !dialing);
      const rawStateLabel = (machine?.state ?? (layoutState === "unavailable" ? "unreachable" : "asleep")).replace(/_/g, " ");
      const reconnectErr = !dialing && rState?.error ? shortenReconnectReason(rState.error, 120) : null;
      const reconnectWhy = machine?.why ? shortenReconnectReason(machine.why, 120) : null;
      const dotColor = effectiveConnected ? t.ansi2 : dialing ? t.accent : (rebuilt || login || quickReconnect) ? t.blocked : t.dim;
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(dotColor);''',
        ),
        (
            '''      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))''',
            '''      const displayName = machineDisplayName(m, aliases);
      const tooltipName = machineTooltipName(m, aliases);
      const reconnectTooltip = dialing
        ? `正在立即重连 ${displayName}…`
        : reconnectErr
          ? `上次重连失败：${reconnectErr} · 点击重试`
          : machine?.state === "connecting"
            ? "正在连接（网络切换后可能阻塞）· 点击立即重新拨号"
            : reconnectWhy
              ? `当前状态：${rawStateLabel}（${reconnectWhy}）· 点击立即重连`
              : `当前状态：${rawStateLabel} · 点击立即重连`;
      const head = h_flex().relative().id(`machine-${m ?? "local"}`).h(24).flex_none().px(collapsed ? 0 : 6).gap(6).items_center().rounded(6).text_size(11.5).text_color(t.dim)
        .when(collapsed, el => el.w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${tooltipName} needs a login: run ${login}. Click for Copy.` : m ? `${tooltipName} · ${effectiveConnected ? "connected" : rawStateLabel} · 右键重连/设别名` : tooltipName))
        .when(!collapsed, el => el.tooltip(m ? `${tooltipName} · 拖动排序 · 右键重连/设别名` : `${tooltipName} · 拖动排序 · 右键设置别名`))
        .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.muted))
        .when(!collapsed && this.dragMachine === machineKey && this.dragMachineOver !== machineKey, el => el.opacity(0.5))
        .when(!collapsed && this.dragMachine !== null && this.dragMachineOver === machineKey && this.dragMachine !== machineKey && dragFromMachineIdx >= 0, el => el.child(
          div().absolute().left(0).right(0).h(2).bg(t.accent)
            .when(dragFromMachineIdx < machineIndex, line => line.bottom(0))
            .when(dragFromMachineIdx > machineIndex, line => line.top(0)),
        ))
        .when(collapsed, el => el.on_click((_e, cx) => {
          if (login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        }))
        .when(!collapsed, el => el
          .on_mouse_down("left", () => {
            this.dragMachine = machineKey;
            this.dragMachineOver = machineKey;
            this.dragMachineMoved = false;
          })
          .on_mouse_move((_e, cx) => {
            if (this.dragMachine !== null && this.dragMachineOver !== machineKey) {
              this.dragMachineOver = machineKey;
              this.dragMachineMoved = true;
              cx.notify();
            }
          })
          .on_mouse_up("left", (_e, cx) => {
            cx.stop_propagation();
            const from = this.dragMachine;
            const moved = this.dragMachineMoved;
            if (finishMachineDrag(machineKey, cx)) return;
            if (from === machineKey && !moved) {
              folded ? this.folded.delete(m) : this.folded.add(m);
              localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
              cx.notify();
            }
          }))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "compact-spaces", kind: "dialog", width: 400, height: 186, props: { renameMachineDialog: true, machine: m ?? null, iconMod: "compact-spaces" } }); })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))''',
        ),
        (
            '.when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))',
            '.when(!collapsed, el => el.child(div().flex_1().truncate().child(displayName))',
        ),
        (
            '          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))',
            '''          .when(quickReconnect, el => el.child(
            h_flex().id(`machine-reconnect-${m}`).h(18).px(6).gap(3.5).flex_none().items_center().rounded(5)
              .bg(t.raised).border_1().border_color(dialing ? t.accent : (reconnectErr ? t.blocked : t.border))
              .text_size(10.5).font_medium()
              .text_color(dialing ? t.accent : (reconnectErr ? t.blocked : t.foreground))
              .when(!dialing, b => b.cursor_pointer().hover(s => s.bg(t.hover).border_color(t.accent)))
              .tooltip(reconnectTooltip)
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { cx.stop_propagation(); if (!dialing) this.dialMachine(m, cx); })
              .child(dialing || machine?.state === "connecting"
                ? svg("mods/workspace-chrome/spinner.svg").size(10.5).flex_none().text_color(dialing ? t.accent : t.blocked).spin(900)
                : svg("mods/compact-spaces/reconnect.svg").size(10.5).flex_none())
              .child(dialing ? "重连中" : (reconnectErr ? "重试" : "重连"))))''',
        ),
        (
            '''          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));''',
            '''          .when(effectiveConnected, el => el.child(div().id(`machine-add-${m ?? "local"}`).size(20).flex_none().flex().items_center().justify_center().rounded(4).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child(svg("mods/workspace-chrome/plus.svg").size(11))))
          .child(div().size(5.5).rounded_full().flex_none().opacity(effectiveConnected || dialing ? 0.9 : 0.8).bg(dotColor))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));''',
        ),
        (
            '''              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })''',
            '''              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })''',
        ),
        (
            '''      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))''',
            '''      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 7).gap(7).items_center().rounded(6)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_move((_e, cx) => {
          if (!collapsed && this.dragMachine !== null && this.dragMachineOver !== machineKey) {
            this.dragMachineOver = machineKey;
            this.dragMachineMoved = true;
            cx.notify();
          }
        })
        .on_mouse_up("left", (_e, cx) => {
          if (!collapsed && this.dragMachine !== null) {
            cx.stop_propagation();
            finishMachineDrag(machineKey, cx);
          }
        })''',
        ),
        (
            '.when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)',
            '.when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${machineDisplayName(m, aliases, "this computer")}`)',
        ),
        (
            'const items = [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];',
            '''const headed = machineIndex > 0
        ? v_flex().flex_none().when(collapsed, el => el.items_center()).child(div().h(1).w_full().px(collapsed ? 6 : 8).mt(collapsed ? 5 : 6).mb(collapsed ? 4 : 5).child(div().size_full().bg(t.border + "66"))).child(cell(head))
        : cell(head);
      const items = [headed, ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];''',
        ),
        (
            '''      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\\u2193${g.behind}`)));''',
            '''      .gap(4)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)));''',
        ),
        (
            '''  row({ w, i, g, tree }, t) {
    const on = w.active;
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(8)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))''',
            '''  row({ w, i, g, tree }, t, fromIndex = -1, sp = null, spaceColors = null) {
    const on = w.active;
    const iconSpec = spaceIconSpec(w, g, tree);
    const color = resolveSpaceColor(w, spaceColors ?? (shared("space.colors") ?? {}), t);
    const style = spaceRowStyle(color, t, on);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(7)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(6)
      .when(on, (el) => el.bg(style.rowBg).child(div().absolute().left(0).top(5).bottom(5).w(2.5).rounded(1.5).bg(style.barColor)))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))''',
        ),
        (
            '''        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), el => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree, el => el.child(h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child(spaceAvatar(w.name))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(t.foreground).child(w.name))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1()),''',
            '''        h_flex()
          .gap(7)
          .items_center()
          .when(Boolean(tree), el => el.pl(18).child(svg(iconSpec.path).size(iconSpec.size).flex_none().text_color(style.treeIconColor)))
          .when(!tree && iconSpec.kind === "emoji", el => el.child(h_flex().size(18).flex_none().items_center().justify_center().text_size(12.5).child(iconSpec.glyph)))
          .when(!tree && iconSpec.kind === "svg", el => el.child(h_flex().size(18).rounded(5).flex_none().items_center().justify_center().bg(style.badgeBg).border_1().border_color(style.badgeBorder).child(svg(iconSpec.path).size(12).flex_none().text_color(style.iconColor))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_size(12.5).when(on, el => el.font_medium().text_color(t.foreground)).when(!on, el => el.text_color(t.muted)).child(spaceDisplayName(w.name)))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1()),''',
        ),
        (
            '''  compact({ w, i }, t) {
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .child(div().text_color(w.active ? t.foreground : t.muted).child(String(i + 1)))
      .child(div().absolute().right(5).text_color(tone(t, w.status)).child(glyph(w.status))));
  }''',
            '''  compact({ w, i }, t, spaceColors = null) {
    const color = resolveSpaceColor(w, spaceColors ?? (shared("space.colors") ?? {}), t);
    const style = spaceRowStyle(color, t, w.active);
    const iconSpec = spaceIconSpec(w, null, null);
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(style.rowBg))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .tooltip(w.name)
      .on_click(() => run("space.select", { id: w.id }))
      .on_mouse_down("right", () => this.menu(w))
      .when(iconSpec.kind === "emoji", (el) => el.child(div().text_size(13).child(iconSpec.glyph)))
      .when(iconSpec.kind !== "emoji", (el) => el.child(h_flex().size(18).rounded(5).items_center().justify_center().bg(style.badgeBg).border_1().border_color(style.badgeBorder).text_size(10.5).font_semibold().text_color(style.iconColor).child(String(i + 1))))
      .child(div().absolute().right(2).text_size(10).text_color(tone(t, w.status)).child(glyph(w.status))));
  }''',
        ),
        (
            '''      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })''',
            '''      .on_mouse_move((_e, cx) => {
        if (this.dragMachine !== null) {
          const targetKey = machineOrderKey(w.machine);
          if (this.dragMachineOver !== targetKey) {
            this.dragMachineOver = targetKey;
            this.dragMachineMoved = true;
            cx.notify();
          }
          return;
        }
        if (this.pressed === null) return;
        const source = (sp ?? spaces()).find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.dragMachine !== null) {
          cx.stop_propagation();
          this.finishMachineDrag?.(machineOrderKey(w.machine), cx);
          return;
        }
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        if (from !== null) cx.notify();
      })''',
        ),
        (
            '''  render() {
    const t = theme();
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    const list = this.grouped(t, collapsed);''',
            '''  render(cx) {
    const t = theme();
    if (props()?.renameMachineDialog) return renderMachineAliasDialog(this.aliasDialog, t);
    this.armTimers(cx);
    const root = layout();
    const collapsed = (find(root, "sidebar")?.size?.px ?? Infinity) < 160;
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ms = machines();
    const rStore = shared(MACHINE_RECONNECT_SHARED_KEY);
    if (rStore?.seq && rStore.seq !== this._lastReconnectSeq) {
      this._lastReconnectSeq = rStore.seq;
      const lastName = rStore.lastMachine;
      const lastEntry = lastName ? rStore.machines?.[lastName] : null;
      if (lastName && lastEntry && !lastEntry.busy) {
        if (lastEntry.state === "connected") this.machineBackoff?.delete(lastName);
        if (!checking()) this.refreshMachines(cx);
      }
    }
    const existingColors = shared("space.colors") ?? {};
    const ids = new Set(sp.map(p => p.id));
    const canPrune = sp.length > 0 && this.machinesLoaded && ms.length > 0 && ms.every(m => m.layout === "ready");
    let colorChanged = false;
    if (canPrune) {
      for (const id of Object.keys(existingColors)) {
        if (!ids.has(id)) { colorChanged = true; break; }
      }
    }
    if (!colorChanged) {
      for (const p of sp) {
        if (!existingColors[p.id] && p.name !== "~") { colorChanged = true; break; }
      }
    }
    let activeColors = existingColors;
    if (colorChanged) {
      const kept = canPrune
        ? Object.fromEntries(Object.entries(existingColors).filter(([id]) => ids.has(id)))
        : { ...existingColors };
      const counts = new Map(palette.map(c => [c, 0]));
      for (const v of Object.values(kept)) if (counts.has(v)) counts.set(v, counts.get(v) + 1);
      for (const p of sp) {
        if (kept[p.id] || p.name === "~") continue;
        let best = palette[0];
        for (const c of palette) if (counts.get(c) < counts.get(best)) best = c;
        kept[p.id] = best;
        counts.set(best, counts.get(best) + 1);
      }
      setShared("space.colors", kept);
      activeColors = kept;
    }
    const list = this.grouped(t, collapsed, sp, ms, activeColors);
    const offlineMachines = listReconnectableMachines(this.machines, ms, sp.map((s) => s.machine).filter(Boolean));
    const headerAliases = offlineMachines.length ? readMachineAliases() : null;
    const anyOfflineDialing = offlineMachines.some((name) => this._dialingLocal?.has(name) || getMachineReconnectState(rStore, name)?.busy);
    const targetPx = compactSpacesHeight(list.length, collapsed, this.machineDividers ?? 0);
    const currentSpacesPx = find(root, "spaces")?.size?.px;
    if (this.lastAutoPx !== targetPx || typeof currentSpacesPx !== "number") {
      this.lastAutoPx = targetPx;
      run("layout.resize", { id: "spaces", px: targetPx });
    }''',
        ),
        (
            '''    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(h_flex().h(31).pl(16).pr(10).items_center().justify_between().text_size(11.5).text_color(t.dim)
        .when(collapsed, el => el.pl(0).pr(0).justify_center())
        .when(!collapsed, el => el.child("Spaces"))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(14))))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar()''',
            '''    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(12.5)
      .child(h_flex().h(28).pl(12).pr(8).items_center().justify_between().text_size(11.5).font_semibold().text_color(t.muted)
        .when(collapsed, el => el.pl(0).pr(0).justify_center())
        .when(!collapsed, el => el.child("SPACES"))
        .child(h_flex().gap(2).items_center().flex_none()
          .when(!collapsed && offlineMachines.length > 0, el => el.child(
            div().id("machines-reconnect-all").size(22).flex_none().flex().items_center().justify_center().rounded(5)
              .text_color(anyOfflineDialing ? t.accent : t.blocked)
              .when(!anyOfflineDialing, b => b.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)))
              .tooltip(anyOfflineDialing
                ? "正在重连离线远端机器…"
                : `立即重连全部离线机器（${offlineMachines.length} 台：${offlineMachines.map((name) => machineDisplayName(name, headerAliases)).join("、")}）`)
              .on_click((_e, cx) => { if (!anyOfflineDialing) this.dialAllOffline(offlineMachines, cx); })
              .child(anyOfflineDialing
                ? svg("mods/workspace-chrome/spinner.svg").size(12.5).spin(900)
                : svg("mods/compact-spaces/reconnect.svg").size(12.5))))
          .child(div().id("space-new").size(22).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(13)))))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(8).overflow_y_scrollbar()''',
        ),
        (
            '''        .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
        .children(list));
  }
}''',
            '''        .on_mouse_up("left", (_e, cx) => {
          const hadDrag = this.pressed !== null || this.over !== null;
          this.pressed = null;
          this.over = null;
          if (this.dragMachine !== null) {
            this.finishMachineDrag?.(this.dragMachineOver, cx);
            return;
          }
          if (hadDrag) cx.notify();
        })
        .on_window_mouse_up("left", (_e, cx) => {
          if (this.dragMachine === null && this.pressed === null) return;
          cx.timer.after(0, (cx) => {
            if (this.dragMachine === null && this.pressed === null) return;
            this.pressed = null;
            this.over = null;
            this.dragMachine = null;
            this.dragMachineOver = null;
            this.dragMachineMoved = false;
            cx.notify();
          });
        })
        .children(list));
  }

  close() {
    try { this._checkTimer?.cancel?.(); } catch {}
    try { this._machineTimer?.cancel?.(); } catch {}
    this._checkTimer = null;
    this._machineTimer = null;
    if (this.watching) {
      for (const pending of this.watching.values()) {
        try { pending?.cancel?.(); } catch {}
      }
      this.watching.clear();
    }
    if (this.aliasDialog) {
      releaseMachineAliasDialog(this.aliasDialog);
      this.aliasDialog = null;
    }
    try { this.scroll?.release?.(); } catch {}
    this.scroll = null;
  }
}''',
        ),
    ]
    for before, after in edits:
        if source.count(before) != 1:
            raise ValueError('Installed Spaces version is incompatible with compact spaces patch: ' + before)
        source = source.replace(before, after, 1)
    return source
