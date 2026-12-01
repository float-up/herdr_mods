import { View, div } from 'gpui-kit';
import { checking, props, run, closeOverlay, layout, notify } from 'herdr';

// mod.open is available even while Files is hidden; a hidden mod's
// nextCommand listener cannot receive a shortcut.
export default class OpenFilesPanel extends View {
  init(_props, cx) {
    if (checking()) return;
    const overlay = props()?.overlay;
    cx.timer.after(0, () => {
      const find = (node, id) => node?.id === id ? node : node?.children?.map(child => find(child, id)).find(Boolean);
      const tree = layout();
      if (find(tree, 'panel') && find(tree, 'panel-body') && find(tree, 'files')) {
        if (!find(tree, 'panel').hidden && find(tree, 'panel-body').active === 'files') {
          run('layout.hide', { id: 'panel' });
        } else {
          run('layout.select', { stack: 'panel-body', child: 'files' });
          run('layout.show', { id: 'panel' });
        }
      } else {
        notify({ title: '无法打开 Files', body: '当前布局没有标准 Files 面板，请切换到 Herdr 或搜索增强布局。', level: 'info' });
      }
      if (overlay) closeOverlay(overlay);
    });
  }

  render() { return div().w(1).h(1); }
}
