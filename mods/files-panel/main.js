import { View, div } from 'gpui-kit';
import { checking, props, run, closeOverlay, spaces, panes, focused, layout, setShared, notify } from 'herdr';
import { toggleFilesPanelInTab } from './editor-router.js';

// mod.open launcher for ⌘⇧E: toggles the standalone code-search-files split pane
// in the active tab (unified with the top-bar Files button).
export default class OpenFilesPanel extends View {
  init(_props, cx) {
    if (checking()) return;
    const overlay = props()?.overlay;
    cx.timer.after(0, () => {
      if (overlay) closeOverlay(overlay);
      const res = toggleFilesPanelInTab({ spaces, panes, focused, layout, run, setShared });
      if (!res.ok) {
        notify({ title: '无法打开文件编辑器', body: '请先打开一个工作区（Space）。', level: 'info' });
      }
    });
  }

  render() { return div().w(1).h(1); }
}
