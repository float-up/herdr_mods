import { spaces, panes, focused, layout, run, setShared, notify } from 'herdr';
import { isEditorOpenInTab, toggleFilesPanelInTab } from './editor-router.js';

export function isFilesPaneActive() {
  return isEditorOpenInTab({ spaces, panes });
}

export function toggleFilesPane() {
  const res = toggleFilesPanelInTab({ spaces, panes, focused, layout, run, setShared });
  if (!res.ok) {
    notify({ title: '无法打开文件编辑器', body: '请先打开一个工作区（Space）。', level: 'info' });
  }
  return res;
}
