export function unsupportedReason(win = window) {
  if (!win.isSecureContext) return '无法进入：请通过 HTTPS 或 localhost 打开此页面。';
  const ua = win.navigator.userAgent;
  if (!/(Chrome|Chromium)\//.test(ua) || /Android|Mobile/.test(ua)) return '无法进入：请使用桌面 Chrome / Chromium 系列浏览器。';
  if (!win.document.fullscreenEnabled || !win.document.documentElement.requestFullscreen || !win.navigator.keyboard?.lock) return '无法进入：浏览器未提供全屏或键盘锁定能力。';
  return '';
}

export class Immersive {
  constructor({ active, blocked, win = window }) {
    this.win = win; this.onActive = active; this.onBlocked = blocked;
    this.ready = false; this.revision = 0;
    this.mode = null;
    win.document.addEventListener('fullscreenchange', () => {
      if (!win.document.fullscreenElement && this.mode !== 'limited') this.block('已退出全屏，请选择沉浸模式或受限模式重新接入。');
    });
    win.addEventListener('pagehide', () => this.block('连接已暂停。请重新进入全屏。'));
  }
  async enter() {
    const error = unsupportedReason(this.win);
    if (error) { this.onBlocked(error); return; }
    const revision = ++this.revision;
    this.mode = 'immersive';
    try {
      await this.win.document.documentElement.requestFullscreen();
      await this.win.navigator.keyboard.lock();
      if (revision !== this.revision || !this.win.document.fullscreenElement) return;
      this.ready = true;
      this.onActive();
    } catch {
      this.block('无法进入沉浸模式：全屏或键盘锁定被拒绝，请检查浏览器设置后重试。');
      if (this.win.document.fullscreenElement) await this.win.document.exitFullscreen().catch(() => {});
    }
  }
  enterLimited() {
    if (!this.win.isSecureContext) { this.onBlocked('请通过 HTTPS 或 localhost 打开此页面。'); return; }
    this.revision++; this.mode = 'limited'; this.ready = true;
    this.win.navigator.keyboard?.unlock?.();
    this.onActive();
  }
  block(message) {
    this.revision++; this.ready = false;
    this.win.navigator.keyboard?.unlock?.();
    this.onBlocked(message);
  }
}
