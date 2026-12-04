// Only UI dimensions are persisted, never terminal content or machine metadata.
export function initSidebar() {
  const root = document.documentElement, sidebar = document.querySelector('.sidebar');
  const sections = document.getElementById('sidebar-sections');
  const widthHandle = document.getElementById('sidebar-resize');
  const splitHandle = document.getElementById('sidebar-split');
  let width = 264, ratio = .36;
  try {
    const saved = JSON.parse(localStorage.getItem('herdr-web.sidebar.v1'));
    if (Number.isFinite(saved?.width)) width = saved.width;
    if (Number.isFinite(saved?.ratio)) ratio = saved.ratio;
  } catch { /* Storage may be disabled. */ }
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  function apply() {
    const maxWidth = Math.max(200, Math.min(480, innerWidth - 360));
    const actualWidth = clamp(width, 200, maxWidth);
    ratio = clamp(ratio, .2, .7);
    root.style.setProperty('--sidebar-width', `${actualWidth}px`);
    root.style.setProperty('--spaces-share', `${ratio * 100}%`);
    for (const [handle, value, min, max] of [[widthHandle, actualWidth, 200, maxWidth], [splitHandle, Math.round(ratio * 100), 20, 70]]) {
      handle.setAttribute('aria-valuenow', Math.round(value));
      handle.setAttribute('aria-valuemin', min); handle.setAttribute('aria-valuemax', max);
    }
  }
  function save() {
    try { localStorage.setItem('herdr-web.sidebar.v1', JSON.stringify({ width, ratio })); } catch { /* Optional preference. */ }
  }
  function bind(handle, vertical) {
    let drag;
    const finish = () => {
      if (!drag) return;
      drag = null; root.classList.remove('resizing-width', 'resizing-sections'); save();
    };
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      drag = { id: event.pointerId, origin: vertical ? event.clientY : event.clientX,
        value: vertical ? ratio : sidebar.getBoundingClientRect().width };
      handle.setPointerCapture(event.pointerId);
      root.classList.add(vertical ? 'resizing-sections' : 'resizing-width');
    });
    handle.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.id) return;
      if (vertical) ratio = drag.value + (event.clientY - drag.origin) / Math.max(1, sections.clientHeight);
      else width = clamp(drag.value + event.clientX - drag.origin, 200, Math.max(200, Math.min(480, innerWidth - 360)));
      apply();
    });
    handle.addEventListener('pointerup', event => { if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId); finish(); });
    handle.addEventListener('pointercancel', finish);
    handle.addEventListener('lostpointercapture', finish);
    window.addEventListener('blur', finish);
    document.addEventListener('fullscreenchange', finish);
    handle.addEventListener('dblclick', () => { if (vertical) ratio = .36; else width = 264; apply(); save(); });
    handle.addEventListener('keydown', event => {
      const keys = vertical ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const delta = event.key === keys[0] ? -1 : 1;
      if (vertical) ratio += delta * .03; else width = sidebar.getBoundingClientRect().width + delta * 16;
      apply(); save();
    });
  }
  bind(widthHandle, false); bind(splitHandle, true);
  window.addEventListener('resize', apply);
  apply();
}
