// Confirmation & progress dialog for `hget` remote-to-local downloads.
import { View, div } from 'gpui-kit';
import { v_flex, h_flex } from 'gpui-base';
import {
  props, home, theme, shared, setShared, closeOverlay, pickFolder, exec, notify, checking,
} from 'herdr';
import { formatBytes, shortenHome, computeProgressPercent, sanitizeSaveName, totalKnownBytes } from './model.js';
import { downloadItem, cleanupDownloadTemps, revealInFinder } from './downloader.js';

const DEST_SHARED_KEY = 'remote-download.dest-dir';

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
    blue: (dark ? t.ansi12 : null) ?? t.ansi4,
    green: (dark ? t.ansi10 : null) ?? t.ansi2,
    amber: (dark ? t.ansi11 : null) ?? t.ansi3 ?? t.blocked,
    red: (dark ? t.ansi9 : null) ?? t.ansi1,
    blueFill: t.ansi4,
    greenFill: t.ansi2,
    amberFill: t.ansi3 ?? t.blocked,
    redFill: t.ansi1,
  };
}

export default class RemoteDownloadDialog extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.overlayId = p.overlay ?? null;
    this.request = p.request ?? null;
    this.machine = p.machine ?? null;
    this.spaceName = p.spaceName ?? this.machine ?? '本机';
    this.items = (this.request?.items ?? []).map(it => ({
      ...it,
      name: sanitizeSaveName(it.name, it.kind === 'dir' ? 'archive.tar.gz' : 'download'),
    }));

    const homeDir = home();
    const savedDir = shared(DEST_SHARED_KEY);
    this.homeDir = homeDir;
    this.destDir = typeof savedDir === 'string' && savedDir.startsWith('/')
      ? savedDir
      : `${homeDir}/Downloads`;

    this.phase = 'confirm'; // 'confirm' | 'downloading' | 'done' | 'error'
    this.cancelled = false;
    this.error = null;
    this.currentIndex = 0;
    this.currentStatus = '';
    this.itemDoneBytes = 0;
    this.itemTotalBytes = 0;
    this.savedPaths = [];
    this.copiedNotice = false;
    this.activeLocalPart = null;
    this.activeRemoteTmpTar = null;

    this.handle = cx.focus_handle();
    this.focusTimer = null;
    if (!checking()) {
      this.focusTimer = cx.timer.after(15, () => {
        this.focusTimer = null;
        this.handle?.focus();
      });
    }
  }

  dismiss() {
    this.cancelled = true;
    const id = this.overlayId ?? props()?.overlay;
    if (id) closeOverlay(id);
  }

  async close() {
    this.cancelled = true;
    this.focusTimer?.cancel();
    this.focusTimer = null;
    try { this.handle?.release?.(); } catch { /* ignore */ }
    this.handle = null;
    const localPart = this.activeLocalPart;
    const remoteTmpTar = this.activeRemoteTmpTar;
    this.activeLocalPart = null;
    this.activeRemoteTmpTar = null;
    if (localPart || remoteTmpTar) {
      await cleanupDownloadTemps({ machine: this.machine, localPart, remoteTmpTar, exec });
    }
  }

  chooseFolder(cx) {
    if (this.phase === 'downloading') return;
    cx.spawn(async cx => {
      try {
        const picked = await pickFolder({ prompt: '选择保存目录' });
        if (picked) {
          this.destDir = picked;
          setShared(DEST_SHARED_KEY, picked);
          cx.notify();
        }
      } catch { /* User cancelled or picker unavailable. */ }
    });
  }

  startDownload(cx) {
    if (this.phase === 'downloading' || !this.items.length) return;
    this.phase = 'downloading';
    this.cancelled = false;
    this.error = null;
    this.savedPaths = [];
    this.currentIndex = 0;
    this.itemDoneBytes = 0;
    this.itemTotalBytes = 0;
    this.currentStatus = '正在准备下载…';
    cx.notify();

    cx.spawn(async cx => {
      try {
        for (let i = 0; i < this.items.length; i++) {
          if (this.cancelled) throw new Error('已取消下载');
          const item = this.items[i];
          this.currentIndex = i;
          this.itemDoneBytes = 0;
          this.itemTotalBytes = item.size ?? 0;
          this.currentStatus = item.kind === 'dir'
            ? `正在远端打包 ${item.name}…`
            : `正在下载 ${item.name}…`;
          cx.notify();

          const res = await downloadItem({
            item,
            machine: this.machine,
            destDir: this.destDir,
            exec,
            isCancelled: () => this.cancelled,
            onTempChange: ({ localPart, remoteTmpTar }) => {
              this.activeLocalPart = localPart;
              this.activeRemoteTmpTar = remoteTmpTar;
            },
            onProgress: ({ phase, done, total }) => {
              if (phase === 'packing') {
                this.currentStatus = `正在远端打包 ${item.name}…`;
              } else {
                this.currentStatus = `正在下载 ${item.name}…`;
                this.itemDoneBytes = done ?? 0;
                this.itemTotalBytes = total ?? item.size ?? 0;
              }
              cx.notify();
            },
          });
          this.savedPaths.push(res.path);
        }

        this.phase = 'done';
        this.currentStatus = '下载完成';
        notify({
          title: '远端文件下载完成',
          body: this.savedPaths.length === 1
            ? shortenHome(this.savedPaths[0], this.homeDir)
            : `已保存 ${this.savedPaths.length} 个文件到 ${shortenHome(this.destDir, this.homeDir)}`,
          level: 'success',
        });
        cx.notify();
      } catch (err) {
        if (this.cancelled) {
          this.phase = 'confirm';
          this.error = null;
        } else {
          this.phase = 'error';
          this.error = String(err?.message ?? err);
        }
        cx.notify();
      }
    });
  }

  render(cx) {
    if (checking()) return div().child('Remote Download');
    const t = theme();
    const p = palette(t);
    const totalBytes = totalKnownBytes(this.items);
    const hasDir = this.items.some(i => i.kind === 'dir');
    const pct = computeProgressPercent(this.itemDoneBytes, this.itemTotalBytes);
    const primarySaved = this.savedPaths[0] ?? null;

    return v_flex().id('remote-download').size_full().rounded(12).overflow_hidden()
      .bg(t.popover ?? t.surface).border_1().border_color(t.border)
      .text_color(t.foreground).text_size(13)
      .track_focus(this.handle)
      .on_key_down((event, cx) => {
        const chord = event.keystroke ?? event.key;
        if (chord === 'escape') {
          cx.stop_propagation();
          if (this.phase === 'downloading') {
            this.cancelled = true;
            this.currentStatus = '正在取消…';
            cx.notify();
          } else {
            this.dismiss();
          }
        } else if (chord === 'enter' || chord === 'return') {
          cx.stop_propagation();
          if (this.phase === 'confirm' || this.phase === 'error') this.startDownload(cx);
          else if (this.phase === 'done') this.dismiss();
        }
      })
      // Header
      .child(h_flex().h(46).flex_none().px(16).gap(8).items_center().bg(t.surface)
        .border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(14).child('下载远端文件'))
        .child(div().px(7).py(2).rounded(5).bg(alpha(p.blueFill, p.dark ? '28' : '18'))
          .border_1().border_color(alpha(p.blueFill, '66'))
          .text_size(11).font_semibold().text_color(p.blue)
          .child(this.machine ? `SSH · ${this.machine}` : '本机'))
        .child(div().flex_1())
        .child(div().id('rd-close').w(24).h(24).flex().items_center().justify_center().rounded(5)
          .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => {
            if (this.phase === 'downloading') {
              this.cancelled = true;
              this.currentStatus = '正在取消…';
              cx.notify();
            } else {
              this.dismiss();
            }
          }).child('✕')))
      // Body
      .child(v_flex().flex_1().min_h(0).p(16).gap(12)
        // File list card
        .child(v_flex().flex_1().min_h(0).rounded(8).bg(t.background).border_1().border_color(t.border)
          .overflow_y_scrollbar().p(8).gap(6)
          .children(this.items.map((item, idx) => {
            const done = idx < this.savedPaths.length;
            const active = this.phase === 'downloading' && idx === this.currentIndex;
            const badge = item.kind === 'dir' ? '目录 → .tar.gz' : formatBytes(item.size);
            return h_flex().id(`rd-item-${idx}`).px(8).py(6).rounded(6).gap(8).items_center()
              .when(active, el => el.bg(alpha(p.blueFill, p.dark ? '20' : '12')))
              .child(div().w(16).flex_none().text_size(12).font_semibold()
                .text_color(done ? p.green : active ? p.blue : t.muted)
                .child(done ? '✓' : item.kind === 'dir' ? '▤' : '▪'))
              .child(v_flex().flex_1().min_w(0).gap(2)
                .child(div().font_semibold().text_size(12).truncate().child(item.name))
                .child(div().text_size(11).text_color(t.muted).truncate().child(item.path)))
              .when(Boolean(badge), el => el.child(div().flex_none().px(6).py(1).rounded(4)
                .bg(t.chrome).border_1().border_color(t.border)
                .text_size(10).text_color(t.muted).child(badge)));
          })))
        // Destination folder selector
        .child(h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(8)
          .bg(t.surface).border_1().border_color(t.border)
          .child(div().flex_none().text_size(12).text_color(t.muted).child('保存到'))
          .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold()
            .tooltip(this.destDir).child(shortenHome(this.destDir, this.homeDir)))
          .when(this.phase !== 'downloading' && this.phase !== 'done', el => el
            .child(div().id('rd-pick-folder').px(8).h(24).flex_none().flex().items_center().rounded(5)
              .bg(t.raised).border_1().border_color(t.border).text_size(11).cursor_pointer()
              .hover(s => s.bg(t.hover))
              .on_click((_e, cx) => this.chooseFolder(cx))
              .child('更改目录…'))))
        // Progress / Done / Error status
        .when(this.phase === 'downloading', el => el.child(v_flex().flex_none().gap(6)
          .child(h_flex().items_center().justify_between().text_size(11)
            .child(div().text_color(t.foreground).truncate().child(this.currentStatus))
            .child(div().flex_none().text_color(t.muted).child(
              this.itemTotalBytes > 0
                ? `${formatBytes(this.itemDoneBytes)} / ${formatBytes(this.itemTotalBytes)} (${pct}%)`
                : formatBytes(this.itemDoneBytes) || '处理中…',
            )))
          .child(div().w_full().h(6).rounded(3).bg(t.chrome).overflow_hidden()
            .child(div().h_full().rounded(3).bg(p.blueFill).w(`${Math.max(4, pct)}%`)))))
        .when(this.phase === 'done', el => el.child(h_flex().flex_none().px(10).py(8).gap(8).items_center()
          .rounded(8).bg(alpha(p.greenFill, p.dark ? '22' : '14'))
          .border_1().border_color(alpha(p.greenFill, '66'))
          .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(p.green)
            .tooltip(primarySaved || this.destDir)
            .child(this.savedPaths.length === 1
              ? `✓ 已保存到 ${shortenHome(primarySaved, this.homeDir)}`
              : `✓ 已保存 ${this.savedPaths.length} 个文件到 ${shortenHome(this.destDir, this.homeDir)}`))
          .child(div().id('rd-reveal').px(8).h(24).flex_none().flex().items_center().rounded(5)
            .bg(t.raised).border_1().border_color(t.border).text_size(11).cursor_pointer()
            .hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.spawn(async () => revealInFinder(primarySaved || this.destDir, exec)); })
            .child('在 Finder 中显示'))
          .child(div().id('rd-copy').px(8).h(24).flex_none().flex().items_center().rounded(5)
            .bg(t.raised).border_1().border_color(t.border).text_size(11).cursor_pointer()
            .hover(s => s.bg(t.hover))
            .on_click((_e, cx) => {
              cx.write_to_clipboard(primarySaved || this.destDir);
              this.copiedNotice = true;
              cx.notify();
            })
            .child(this.copiedNotice ? '已复制 ✓' : '复制路径'))))
        .when(this.phase === 'error', el => el.child(h_flex().flex_none().px(10).py(8).gap(8).items_center()
          .rounded(8).bg(alpha(p.redFill, p.dark ? '22' : '14'))
          .border_1().border_color(alpha(p.redFill, '66'))
          .child(div().flex_1().min_w(0).text_size(11).text_color(p.red)
            .child(`下载失败：${this.error || '未知错误'}`)))))
      // Footer
      .child(h_flex().h(52).flex_none().px(16).gap(8).items_center().bg(t.surface)
        .border_t(1).border_color(t.border)
        .child(div().flex_1().text_size(11).text_color(t.muted).child(
          this.phase === 'confirm'
            ? `共 ${this.items.length} 项${totalBytes > 0 ? ` · ${formatBytes(totalBytes)}` : ''}${hasDir ? '（含目录打包）' : ''} · 同名自动重命名`
            : this.phase === 'downloading'
              ? `第 ${this.currentIndex + 1} / ${this.items.length} 项`
              : '',
        ))
        .when(this.phase === 'confirm' || this.phase === 'error', el => el
          .child(div().id('rd-cancel').px(12).h(30).flex().items_center().rounded(6)
            .bg(t.raised).border_1().border_color(t.border).text_size(12).cursor_pointer()
            .hover(s => s.bg(t.hover))
            .on_click(() => this.dismiss())
            .child('取消'))
          .child(div().id('rd-confirm').px(14).h(30).flex().items_center().rounded(6)
            .bg(p.blueFill).text_color(t.accent_foreground ?? '#ffffff').font_semibold().text_size(12)
            .cursor_pointer().hover(s => s.opacity(0.9))
            .on_click((_e, cx) => this.startDownload(cx))
            .child(this.phase === 'error' ? '重试下载' : '确认下载')))
        .when(this.phase === 'downloading', el => el
          .child(div().id('rd-abort').px(12).h(30).flex().items_center().rounded(6)
            .bg(t.raised).border_1().border_color(t.border).text_color(p.red).text_size(12)
            .cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => {
              this.cancelled = true;
              this.currentStatus = '正在取消…';
              cx.notify();
            })
            .child('取消下载')))
        .when(this.phase === 'done', el => el
          .child(div().id('rd-done').px(14).h(30).flex().items_center().rounded(6)
            .bg(p.blueFill).text_color(t.accent_foreground ?? '#ffffff').font_semibold().text_size(12)
            .cursor_pointer().hover(s => s.opacity(0.9))
            .on_click(() => this.dismiss())
            .child('完成'))));
  }
}
