// Cloud sync dialog for Herdr Mods.
import { View, div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import {
  checking,
  closeOverlay,
  exec,
  focused,
  home,
  notify,
  props,
  run,
  setShared,
  shared,
  spaces,
  theme,
} from 'herdr';
import {
  applySyncedUiPrefs,
  buildLocalHandoff,
  buildSyncCandidates,
  extractSyncedUiPrefs,
  formatHandoffs,
  formatRelativeTime,
  parseStatusOutput,
  parseSyncOutput,
} from './model.js';

const LAST_APPLIED_HASH_SYM = Symbol.for('herdr.cloudSync.lastAppliedHash.v1');

function alpha(hex, aa) {
  return typeof hex === 'string' && hex.length === 7 ? hex + aa : hex;
}

function isDark(hex) {
  if (typeof hex !== 'string' || hex.length < 7) return true;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 < 140;
}

function palette(t) {
  const dark = isDark(t.background);
  return {
    dark,
    accent: t.accent ?? (dark ? t.ansi12 : t.ansi4),
    green: (dark ? t.ansi10 : null) ?? t.ansi2 ?? t.done,
    amber: (dark ? t.ansi11 : null) ?? t.ansi3 ?? t.working,
    red: (dark ? t.ansi9 : null) ?? t.ansi1 ?? t.blocked,
  };
}

async function execSyncCli(args, timeoutMs) {
  const candidates = buildSyncCandidates(home());
  let lastErr = null;
  for (const bin of candidates) {
    try {
      return await exec(bin, args, { timeout: timeoutMs });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('未找到 herdr-sync 命令');
}

export default class CloudSyncDialog extends View {
  init(initialProps, cx) {
    const p = props() ?? initialProps ?? {};
    this.overlayId = p.overlay ?? null;
    this.requestGen = 0;
    this.focusTimer = null;
    this.handle = cx.focus_handle();

    this.phase = 'idle'; // 'loading' | 'idle' | 'syncing' | 'error'
    this.configured = false;
    this.url = '';
    this.deviceId = '';
    this.deviceName = '';
    this.revision = 0;
    this.lastSyncedAtMs = 0;
    this.error = '';
    this.summaryText = '';
    this.machineAdded = [];
    this.machineRemoved = [];
    this.syncErrors = [];
    this.syncWarnings = [];
    this.handoffs = [];

    if (!checking()) {
      this.focusTimer = cx.timer.after(15, () => {
        this.focusTimer = null;
        this.handle?.focus();
      });
      this.loadStatus(cx);
    }
  }

  dismiss() {
    const id = props()?.overlay ?? this.overlayId;
    if (id) closeOverlay(id);
  }

  close() {
    this.requestGen += 1;
    this.focusTimer?.cancel();
    this.focusTimer = null;
    try { this.handle?.release?.(); } catch { /* ignore */ }
    this.handle = null;
  }

  loadStatus(cx) {
    const gen = ++this.requestGen;
    this.phase = 'loading';
    this.error = '';
    cx.notify();

    cx.spawn(async (taskCx) => {
      try {
        const res = await execSyncCli(['status', '--json'], 5000);
        if (gen !== this.requestGen) return;
        const parsed = parseStatusOutput(res?.stdout);
        if (!parsed.configured) {
          this.phase = 'error';
          this.configured = false;
          this.error = parsed.error || '尚未登录，请先执行 herdr-sync login --url ... --token ...';
          taskCx.notify();
          return;
        }
        this.configured = true;
        this.url = String(parsed.url || '');
        this.deviceId = String(parsed.deviceId || '');
        this.deviceName = String(parsed.deviceName || '');
        this.revision = Number(parsed.lastRevision || 0);
        this.lastSyncedAtMs = Number(parsed.lastSyncedAtMs || 0);
        this.phase = 'idle';
        taskCx.notify();
      } catch (err) {
        if (gen !== this.requestGen) return;
        this.phase = 'error';
        this.error = `无法执行 herdr-sync: ${err?.message || err}`;
        taskCx.notify();
      }
    });
  }

  runSync(cx, mode = 'sync') {
    if (this.phase === 'syncing') return;
    const normalizedMode = mode === 'pull' || mode === 'push' ? mode : 'sync';
    const pullOnly = normalizedMode === 'pull';
    const pushOnly = normalizedMode === 'push';
    const gen = ++this.requestGen;
    this.phase = 'syncing';
    this.error = '';
    this.summaryText = pullOnly
      ? '正在拉取云端配置…'
      : (pushOnly ? '正在上传本机更新…' : '正在执行一键同步…');
    this.machineAdded = [];
    this.machineRemoved = [];
    this.syncErrors = [];
    this.syncWarnings = [];
    cx.notify();

    const liveShared = extractSyncedUiPrefs(shared);
    const cliArgs = [
      'sync',
      ...(pullOnly ? ['--pull-only'] : []),
      ...(pushOnly ? ['--push-only'] : []),
      '--shared-in',
      JSON.stringify(liveShared),
      '--json',
    ];
    if (!pullOnly) {
      const localHandoff = buildLocalHandoff(
        focused(),
        spaces(),
        { deviceId: this.deviceId, deviceName: this.deviceName },
        Date.now(),
      );
      if (localHandoff) {
        cliArgs.push('--handoff-json', JSON.stringify(localHandoff));
      }
    }

    cx.spawn(async (taskCx) => {
      try {
        const res = await execSyncCli(cliArgs, 30000);
        if (gen !== this.requestGen) return;
        const parsed = parseSyncOutput(res?.stdout);
        if (!parsed.ok) {
          this.phase = 'error';
          this.error = parsed.error || (res?.stderr || '').trim() || '同步失败';
          this.summaryText = '';
          taskCx.notify();
          return;
        }

        this.configured = true;
        this.url = parsed.url || this.url;
        this.deviceId = parsed.deviceId || this.deviceId;
        this.deviceName = parsed.deviceName || this.deviceName;
        this.revision = parsed.revision;
        this.lastSyncedAtMs = parsed.syncedAtMs || Date.now();
        this.machineAdded = parsed.added;
        this.machineRemoved = parsed.removed;
        this.syncErrors = parsed.errors;
        this.syncWarnings = parsed.warnings;
        this.handoffs = formatHandoffs(parsed.handoffs, this.deviceId, Date.now());

        let prefPart = '';
        if (!pushOnly) {
          const lastHash = typeof globalThis[LAST_APPLIED_HASH_SYM] === 'string'
            ? globalThis[LAST_APPLIED_HASH_SYM]
            : '';
          const appliedPrefs = applySyncedUiPrefs(parsed.uiPrefs, shared, setShared, lastHash);
          if (appliedPrefs.hash) {
            globalThis[LAST_APPLIED_HASH_SYM] = appliedPrefs.hash;
          }
          prefPart = appliedPrefs.applied ? ` · 偏好 ${appliedPrefs.changedKeys.length} 项` : '';
        }

        const actionLabel = pullOnly ? '拉取完成' : (pushOnly ? '上传完成' : '同步完成');
        this.summaryText = `${actionLabel} · rev ${this.revision} · 新增 ${parsed.added.length} · 移除 ${parsed.removed.length}${prefPart}`;
        this.phase = 'idle';
        taskCx.notify();
      } catch (err) {
        if (gen !== this.requestGen) return;
        this.phase = 'error';
        this.error = `同步失败: ${err?.message || err}`;
        this.summaryText = '';
        taskCx.notify();
      }
    });
  }

  openHandoff(h) {
    if (!h) return;
    if (h.spaceId) {
      run('space.select', { id: h.spaceId });
    }
    if (h.tabId) {
      run('tab.select', { id: h.tabId });
    }
    notify({
      title: '已切换接力位置',
      body: `${h.displayDevice} · ${h.locationLabel}`,
      level: 'info',
      timeout: 3000,
    });
    this.dismiss();
  }

  renderHeader(t, p) {
    const badgeText = this.phase === 'syncing'
      ? '同步中'
      : this.revision > 0
        ? `rev ${this.revision}`
        : '未同步';
    const badgeColor = this.phase === 'syncing' ? p.accent : (this.revision > 0 ? p.green : t.muted);

    return h_flex()
      .w_full()
      .px(18)
      .py(13)
      .items_center()
      .justify_between()
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .items_center()
          .gap(8)
          .child(div().text_size(14).font_semibold().text_color(t.foreground).child('云端同步'))
          .child(
            div()
              .px(7)
              .py(2)
              .rounded(5)
              .bg(alpha(badgeColor, '22'))
              .text_size(11)
              .font_medium()
              .text_color(badgeColor)
              .child(badgeText),
          ),
      )
      .child(
        div()
          .id('cloud-sync-close')
          .px(6)
          .py(2)
          .rounded(5)
          .text_size(13)
          .text_color(t.muted)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => this.dismiss())
          .child('✕'),
      );
  }

  renderStatusCard(t, p) {
    const busy = this.phase === 'syncing';
    const btn = (id, label, primary, disabled, onClick) =>
      div()
        .id(id)
        .px(12)
        .py(5)
        .rounded(6)
        .text_size(12)
        .font_medium()
        .bg(primary ? p.accent : t.raised)
        .text_color(primary ? '#ffffff' : (disabled ? t.dim : t.foreground))
        .when(!primary, (el) => el.border(1).border_color(t.border))
        .when(!disabled, (el) =>
          el.cursor_pointer()
            .hover((s) => s.bg(primary ? alpha(p.accent, 'dd') : t.hover))
            .on_click(onClick),
        )
        .child(label);

    return v_flex()
      .w_full()
      .p(12)
      .rounded(8)
      .bg(t.raised)
      .border(1)
      .border_color(t.border)
      .gap(8)
      .child(
        h_flex()
          .w_full()
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(2)
              .child(
                div()
                  .truncate()
                  .text_size(12)
                  .font_medium()
                  .text_color(t.foreground)
                  .child(this.url || '未配置服务端'),
              )
              .child(
                div()
                  .truncate()
                  .text_size(11)
                  .text_color(t.muted)
                  .child(
                    `设备: ${this.deviceName || '-'}`
                    + ` · 上次同步: ${formatRelativeTime(this.lastSyncedAtMs)}`,
                  ),
              ),
          )
          .child(
            h_flex()
              .flex_none()
              .gap(6)
              .child(btn('cloud-sync-pull', '拉取', false, busy, (_e, cx) => this.runSync(cx, 'pull')))
              .child(btn('cloud-sync-push', '上传更新', false, busy, (_e, cx) => this.runSync(cx, 'push')))
              .child(btn('cloud-sync-now', '一键同步', true, busy, (_e, cx) => this.runSync(cx, 'sync'))),
          ),
      )
      .when(Boolean(this.summaryText), (el) =>
        el.child(div().text_size(11).text_color(t.muted).child(this.summaryText)),
      )
      .when(Boolean(this.error), (el) =>
        el.child(
          v_flex()
            .w_full()
            .p(8)
            .rounded(6)
            .bg(alpha(p.red, '18'))
            .border(1)
            .border_color(alpha(p.red, '55'))
            .child(div().text_size(11.5).text_color(p.red).child(this.error)),
        ),
      );
  }

  renderResults(t, p) {
    const hasMachines = this.machineAdded.length > 0 || this.machineRemoved.length > 0;
    const hasMessages = hasMachines || this.syncErrors.length > 0 || this.syncWarnings.length > 0;
    if (!hasMessages) return null;

    return v_flex()
      .w_full()
      .gap(6)
      .when(hasMachines, (el) =>
        el.child(
          div()
            .px(10)
            .py(6)
            .rounded(6)
            .bg(alpha(p.green, '16'))
            .border(1)
            .border_color(alpha(p.green, '44'))
            .text_size(11.5)
            .text_color(t.foreground)
            .child(
              [
                this.machineAdded.length ? `已添加: ${this.machineAdded.join(', ')}` : '',
                this.machineRemoved.length ? `已移除: ${this.machineRemoved.join(', ')}` : '',
              ]
                .filter(Boolean)
                .join(' · '),
            ),
        ),
      )
      .children(
        this.syncWarnings.map((warn, idx) =>
          div()
            .id(`cloud-sync-warn-${idx}`)
            .px(10)
            .py(6)
            .rounded(6)
            .bg(alpha(p.amber, '18'))
            .border(1)
            .border_color(alpha(p.amber, '44'))
            .text_size(11)
            .text_color(p.amber)
            .child(warn),
        ),
      )
      .children(
        this.syncErrors.map((err, idx) =>
          v_flex()
            .id(`cloud-sync-err-${idx}`)
            .px(10)
            .py(6)
            .rounded(6)
            .bg(alpha(p.red, '18'))
            .border(1)
            .border_color(alpha(p.red, '44'))
            .gap(2)
            .child(
              div()
                .text_size(11.5)
                .font_medium()
                .text_color(p.red)
                .child(`${err.action === 'rm' ? '移除' : '添加'} ${err.name} 失败: ${err.error || ''}`),
            )
            .when(Boolean(err.hint), (card) =>
              card.child(div().text_size(11).text_color(t.muted).child(err.hint)),
            ),
        ),
      );
  }

  renderHandoffs(t, p) {
    return v_flex()
      .flex_1()
      .min_h(0)
      .w_full()
      .gap(6)
      .child(
        h_flex()
          .w_full()
          .items_center()
          .justify_between()
          .child(div().text_size(12).font_semibold().text_color(t.foreground).child('跨设备接力'))
          .child(div().text_size(11).text_color(t.muted).child('点击切换到对应 Space / Tab')),
      )
      .child(
        v_flex()
          .id('cloud-sync-handoff-list')
          .flex_1()
          .min_h(0)
          .w_full()
          .gap(6)
          .overflow_y_scroll()
          .when(this.handoffs.length === 0, (el) =>
            el.child(
              div()
                .w_full()
                .p(14)
                .rounded(7)
                .bg(t.raised)
                .border(1)
                .border_color(t.border)
                .text_size(11.5)
                .text_color(t.muted)
                .child('暂无接力记录，点击「一键同步」拉取并上传当前工作位置'),
            ),
          )
          .children(
            this.handoffs.map((h, idx) =>
              h_flex()
                .id(`cloud-sync-handoff-${idx}`)
                .w_full()
                .px(12)
                .py(9)
                .rounded(7)
                .bg(t.raised)
                .border(1)
                .border_color(h.isCurrentDevice ? t.border : alpha(p.accent, '55'))
                .items_center()
                .justify_between()
                .gap(8)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click(() => this.openHandoff(h))
                .child(
                  v_flex()
                    .flex_1()
                    .min_w(0)
                    .gap(2)
                    .child(
                      div()
                        .truncate()
                        .text_size(12)
                        .font_medium()
                        .text_color(t.foreground)
                        .child(h.displayDevice),
                    )
                    .child(
                      div()
                        .truncate()
                        .text_size(11)
                        .text_color(t.muted)
                        .child(`${h.locationLabel} · space ${h.spaceId || '-'} · tab ${h.tabId || '-'}`),
                    ),
                )
                .child(
                  div()
                    .flex_none()
                    .text_size(11)
                    .text_color(h.isCurrentDevice ? t.dim : p.accent)
                    .child(h.relativeTime),
                ),
            ),
          ),
      );
  }

  render() {
    const t = theme();
    const p = palette(t);
    const resultsNode = this.renderResults(t, p);

    return v_flex()
      .id('cloud-sync-dialog')
      .size_full()
      .bg(t.popover)
      .text_color(t.foreground)
      .track_focus(this.handle)
      .on_key_down((e) => {
        if (e.key === 'escape') this.dismiss();
      })
      .child(this.renderHeader(t, p))
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .w_full()
          .px(18)
          .py(14)
          .gap(12)
          .overflow_hidden()
          .child(this.renderStatusCard(t, p))
          .when(Boolean(resultsNode), (el) => el.child(resultsNode))
          .child(this.renderHandoffs(t, p)),
      );
  }
}
