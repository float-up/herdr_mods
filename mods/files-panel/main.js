import { View, div } from 'gpui-kit';
import { checking, props, run, closeOverlay, spaces, panes, focused, setShared, notify } from 'herdr';
import { toggleExplorerInTab } from './editor-router.js';

// mod.open launcher for ⌘⇧E: opens a standalone code-search-files split pane
// with Explorer in the active tab, or toggles Explorer / closes if already open.
export default class OpenFilesPanel extends View {
  init(_props, cx) {
    if (checking()) return;
    const overlay = props()?.overlay;
    cx.timer.after(0, () => {
      const res = toggleExplorerInTab({ spaces, panes, focused, run, setShared });
      if (!res.ok) {
        notify({ title: '无法打开文件编辑器', body: '请先打开一个工作区（Space）。', level: 'info' });
      }
      if (overlay) closeOverlay(overlay);
    });
  }

  render() { return div().w(1).h(1); }
}
