// Update detail & one-click updater dialog for Herdr Mods.
import { View, div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import {
  appHome,
  checking,
  closeOverlay,
  exec,
  notify,
  props,
  readTextFile,
  setShared,
  shared,
  theme,
} from 'herdr';
import {
  MANUAL_REFRESH_STALE_MS,
  UPDATER_STATE_KEY,
  buildManualUpdateCommand,
  checkForUpdates,
  markCheckSucceeded,
  markSkipped,
  markUpdated,
  normalizeState,
  readInstallMeta,
  runOneClickUpdate,
} from './model.js';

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

export default class ModsUpdaterDialog extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.overlayId = p.overlay ?? null;
    this.forceRefresh = Boolean(p.forceRefresh);
    this.meta = null;
    this.info = this.forceRefresh ? null : normalizeState(shared(UPDATER_STATE_KEY)).latest;
    this.phase = this.info ? 'ready' : 'checking'; // 'checking' | 'ready' | 'updating' | 'done' | 'error'
    this.statusText = '正在检查更新…';
    this.error = null;
    this.copiedCommand = false;
    this.requestGen = 0;

    this.handle = cx.focus_handle();
    this.focusTimer = null;
    if (!checking()) {
      this.focusTimer = cx.timer.after(15, () => {
        this.focusTimer = null;
        this.handle?.focus();
      });
      this.bootstrap(cx);
    }
  }

  dismiss() {
    if (this.phase === 'updating') return;
    const id = this.overlayId ?? props()?.overlay;
    if (id) closeOverlay(id);
  }

  close() {
    this.requestGen++;
    this.focusTimer?.cancel();
    this.focusTimer = null;
    try { this.handle?.release?.(); } catch { /* ignore */ }
    this.handle = null;
  }

  bootstrap(cx) {
    const gen = ++this.requestGen;
    cx.spawn(async (taskCx) => {
      const meta = await readInstallMeta(readTextFile, appHome());
      if (gen !== this.requestGen) return;
      this.meta = meta;
      if (!meta) {
        this.phase = 'error';
        this.error = '未找到安装元数据，请先在仓库目录运行 python3 scripts/install.py。';
        taskCx.notify();
        return;
      }

      const state = normalizeState(shared(UPDATER_STATE_KEY));
      const cached = state.latest;
      const cacheMatchesInstalled = Boolean(
        cached &&
        cached.installedCommit === meta.commit &&
        cached.repoPath === meta.repoPath,
      );
      const isFresh = !this.forceRefresh && cacheMatchesInstalled && (Date.now() - (cached.checkedAt ?? 0)) < MANUAL_REFRESH_STALE_MS;

      if (cacheMatchesInstalled && !this.forceRefresh) {
        this.info = cached;
        this.phase = 'ready';
        taskCx.notify();
      }
      if (!isFresh) {
        this.refresh(taskCx, this.forceRefresh || !cacheMatchesInstalled);
      }
    });
  }

  refresh(cx, showSpinner = true) {
    if (this.phase === 'updating') return;
    const gen = ++this.requestGen;
    if (showSpinner) {
      this.phase = 'checking';
      this.statusText = '正在拉取远端最新提交…';
      this.error = null;
      cx.notify();
    }

    cx.spawn(async (taskCx) => {
      try {
        const meta = this.meta ?? await readInstallMeta(readTextFile, appHome());
        if (gen !== this.requestGen) return;
        this.meta = meta;
        const res = await checkForUpdates(meta, exec, Date.now());
        if (gen !== this.requestGen) return;
        if (!res.ok) {
          if (!this.info) {
            this.phase = 'error';
            this.error = res.error || '检查更新失败';
          } else {
            this.phase = 'ready';
          }
          taskCx.notify();
          return;
        }
        this.info = res.info;
        this.phase = 'ready';
        this.error = null;
        setShared(UPDATER_STATE_KEY, markCheckSucceeded(shared(UPDATER_STATE_KEY), res.info, Date.now()));
        taskCx.notify();
      } catch (err) {
        if (gen !== this.requestGen) return;
        if (!this.info) {
          this.phase = 'error';
          this.error = String(err?.message || err || '检查更新失败');
        } else {
          this.phase = 'ready';
        }
        taskCx.notify();
      }
    });
  }

  skipCurrentVersion() {
    if (this.phase === 'updating') return;
    const commit = this.info?.latestCommit;
    if (commit) {
      setShared(UPDATER_STATE_KEY, markSkipped(shared(UPDATER_STATE_KEY), commit));
    }
    this.dismiss();
  }

  startUpdate(cx) {
    if (this.phase === 'updating') return;
    const gen = ++this.requestGen;
    this.phase = 'updating';
    this.error = null;
    this.copiedCommand = false;
    this.statusText = '正在准备更新…';
    cx.notify();

    cx.spawn(async (taskCx) => {
      try {
        const meta = this.meta ?? await readInstallMeta(readTextFile, appHome());
        if (gen !== this.requestGen) return;
        this.meta = meta;

        const res = await runOneClickUpdate(meta, exec, (msg) => {
          if (gen !== this.requestGen) return;
          this.statusText = msg;
          taskCx.notify();
        });
        if (gen !== this.requestGen) return;

        if (!res.ok) {
          this.phase = 'error';
          this.error = res.error || '自动更新失败';
          taskCx.notify();
          return;
        }

        const freshMeta = await readInstallMeta(readTextFile, appHome());
        if (gen !== this.requestGen) return;
        this.meta = freshMeta ?? this.meta;
        const nextState = markUpdated(shared(UPDATER_STATE_KEY), this.meta, Date.now());
        setShared(UPDATER_STATE_KEY, nextState);
        this.info = nextState.latest;
        this.phase = 'done';
        this.statusText = '已更新并重新安装完成';
        notify({
          title: 'Herdr Mods 已更新',
          body: this.meta?.shortCommit ? `当前版本 ${this.meta.shortCommit}` : '已完成重新安装',
          level: 'success',
          timeout: 6000,
        });
        taskCx.notify();
      } catch (err) {
        if (gen !== this.requestGen) return;
        this.phase = 'error';
        this.error = String(err?.message || err || '自动更新失败');
        taskCx.notify();
      }
    });
  }

  renderHeader(t, p) {
    const info = this.info;
    const hasUpdate = Boolean(info?.hasUpdate) && this.phase !== 'done';
    let badge = null;
    if (this.phase === 'done') {
      badge = { text: '已更新', color: p.green };
    } else if (this.phase === 'updating') {
      badge = { text: '更新中', color: p.accent };
    } else if (this.phase === 'checking') {
      badge = { text: '检查中', color: t.muted };
    } else if (hasUpdate) {
      const count = info.behindCount > 1 ? `落后 ${info.behindCount} 个提交` : '有新版本';
      badge = { text: count, color: p.accent };
    } else if (info) {
      badge = { text: '已是最新', color: p.green };
    }

    return h_flex()
      .w_full()
      .px(18)
      .py(14)
      .items_center()
      .justify_between()
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().text_size(14).font_semibold().text_color(t.foreground).child('Herdr Mods 更新'))
          .when(Boolean(badge), (el) =>
            el.child(
              div()
                .px(7)
                .py(2)
                .rounded(5)
                .bg(alpha(badge.color, '22'))
                .text_size(11)
                .font_medium()
                .text_color(badge.color)
                .child(badge.text),
            ),
          ),
      )
      .child(
        div()
          .id('mods-updater-close')
          .px(6)
          .py(2)
          .rounded(5)
          .text_size(13)
          .text_color(this.phase === 'updating' ? t.dim : t.muted)
          .when(this.phase !== 'updating', (el) =>
            el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.dismiss()),
          )
          .child('✕'),
      );
  }

  renderBody(t, p) {
    const info = this.info;

    if (this.phase === 'checking') {
      return v_flex()
        .flex_1()
        .w_full()
        .px(18)
        .py(24)
        .justify_center()
        .items_center()
        .gap(8)
        .child(div().text_size(13).text_color(t.foreground).child(this.statusText))
        .child(div().text_size(11).text_color(t.muted).child('只读拉取远端元数据，不会修改本地工作区'));
    }

    if (this.phase === 'updating') {
      return v_flex()
        .flex_1()
        .w_full()
        .px(18)
        .py(24)
        .justify_center()
        .items_center()
        .gap(8)
        .child(div().text_size(13).font_medium().text_color(t.foreground).child(this.statusText))
        .child(div().text_size(11).text_color(t.muted).child('请稍候，完成后将自动生效'));
    }

    if (this.phase === 'error') {
      const cmd = buildManualUpdateCommand(info ?? this.meta);
      return v_flex()
        .flex_1()
        .w_full()
        .px(18)
        .py(14)
        .gap(10)
        .overflow_hidden()
        .child(
          v_flex()
            .w_full()
            .p(10)
            .rounded(7)
            .bg(alpha(p.red, '18'))
            .border(1)
            .border_color(alpha(p.red, '55'))
            .gap(4)
            .child(div().text_size(12).font_semibold().text_color(p.red).child('无法自动完成操作'))
            .child(div().text_size(12).text_color(t.foreground).child(this.error || '发生未知错误')),
        )
        .child(
          v_flex()
            .w_full()
            .gap(5)
            .child(div().text_size(11).text_color(t.muted).child('手动更新命令'))
            .child(
              h_flex()
                .w_full()
                .px(10)
                .py(7)
                .gap(8)
                .rounded(6)
                .bg(t.raised)
                .border(1)
                .border_color(t.border)
                .items_center()
                .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.foreground).child(cmd))
                .child(
                  div()
                    .id('mods-updater-copy-cmd')
                    .flex_none()
                    .px(8)
                    .py(3)
                    .rounded(4)
                    .bg(t.surface)
                    .border(1)
                    .border_color(t.border)
                    .text_size(11)
                    .text_color(t.foreground)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click((_e, cx) => {
                      cx.write_to_clipboard(cmd);
                      this.copiedCommand = true;
                      cx.notify();
                    })
                    .child(this.copiedCommand ? '已复制' : '复制命令'),
                ),
            ),
        );
    }

    if (this.phase === 'done' || !info?.hasUpdate) {
      const shortSha = info?.installedShort || this.meta?.shortCommit || '';
      const subject = info?.installedSubject || this.meta?.subject || '';
      return v_flex()
        .flex_1()
        .w_full()
        .px(18)
        .py(20)
        .justify_center()
        .gap(8)
        .child(
          div()
            .text_size(13)
            .font_medium()
            .text_color(t.foreground)
            .child(this.phase === 'done' ? 'Herdr Mods 已更新到最新版本' : '当前已是最新版本'),
        )
        .when(Boolean(shortSha || subject), (el) =>
          el.child(
            v_flex()
              .w_full()
              .p(10)
              .rounded(7)
              .bg(t.raised)
              .border(1)
              .border_color(t.border)
              .gap(4)
              .child(div().text_size(11).text_color(t.muted).child(`当前版本 · ${shortSha}`))
              .when(Boolean(subject), (card) =>
                card.child(div().text_size(12).text_color(t.foreground).child(subject)),
              ),
          ),
        );
    }

    const metaLine = [info.latestAuthor, info.latestDate, `${info.remote}/${info.branch}`]
      .filter(Boolean)
      .join(' · ');

    return v_flex()
      .flex_1()
      .w_full()
      .px(18)
      .py(14)
      .gap(10)
      .overflow_hidden()
      .child(
        h_flex()
          .w_full()
          .items_center()
          .gap(8)
          .text_size(12)
          .child(div().px(6).py(2).rounded(4).bg(t.raised).text_color(t.muted).child(info.installedShort || '当前'))
          .child(div().text_color(t.dim).child('→'))
          .child(div().px(6).py(2).rounded(4).bg(alpha(p.accent, '22')).text_color(p.accent).font_medium().child(info.latestShort || '最新'))
          .when(Boolean(metaLine), (el) =>
            el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(metaLine)),
          ),
      )
      .child(
        v_flex()
          .id('mods-updater-commit-card')
          .flex_1()
          .w_full()
          .p(12)
          .rounded(8)
          .bg(t.raised)
          .border(1)
          .border_color(t.border)
          .gap(6)
          .overflow_y_scroll()
          .child(div().text_size(11).text_color(t.muted).child('最新提交说明'))
          .child(div().text_size(13).font_semibold().text_color(t.foreground).child(info.latestSubject || '(无提交说明)'))
          .when(Boolean(info.latestBody), (el) =>
            el.child(div().text_size(12).text_color(t.muted).child(info.latestBody)),
          ),
      );
  }

  renderFooter(t, p) {
    const hasUpdate = Boolean(this.info?.hasUpdate) && this.phase === 'ready';

    const btn = (id, label, primary, disabled, onClick) =>
      div()
        .id(id)
        .px(12)
        .py(6)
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

    return h_flex()
      .w_full()
      .px(18)
      .py(12)
      .border_t(1)
      .border_color(t.border)
      .items_center()
      .justify_between()
      .child(
        h_flex()
          .gap(8)
          .when(hasUpdate, (el) =>
            el.child(btn('mods-updater-skip', '省略此版本', false, false, () => this.skipCurrentVersion())),
          )
          .when(!hasUpdate && this.phase !== 'updating' && this.phase !== 'checking', (el) =>
            el.child(btn('mods-updater-recheck', '重新检查', false, false, (_e, cx) => this.refresh(cx, true))),
          ),
      )
      .child(
        h_flex()
          .gap(8)
          .child(btn('mods-updater-later', hasUpdate ? '稍后' : '关闭', false, this.phase === 'updating', () => this.dismiss()))
          .when(hasUpdate, (el) =>
            el.child(btn('mods-updater-apply', '一键更新', true, false, (_e, cx) => this.startUpdate(cx))),
          ),
      );
  }

  render() {
    const t = theme();
    const p = palette(t);
    return v_flex()
      .id('mods-updater-dialog')
      .size_full()
      .bg(t.popover)
      .text_color(t.foreground)
      .track_focus(this.handle)
      .on_key_down((e) => {
        if (e.key === 'escape') this.dismiss();
      })
      .child(this.renderHeader(t, p))
      .child(this.renderBody(t, p))
      .child(this.renderFooter(t, p));
  }
}
