import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../client/file-panel.js', import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '').replace('export class FilePanel', 'class FilePanel')
  .replace("import('./editor.js')", 'Promise.resolve({})');
const Panel = vm.runInNewContext(source + '\nFilePanel', {
  el: () => ({}), button: (label, action) => ({ label, action }),
});
function fixture() {
  let text = 'saved', complete;
  const panel = Object.create(Panel.prototype);
  Object.assign(panel, {
    revision: 0, saved: text, file: { path: '/a' }, context: { on: null },
    editor: { state: { doc: { toString: () => text } }, destroy: () => assert.fail('dirty editor must survive') },
    node: {}, info: {}, alert: { hidden: true, replaceChildren(...children) { this.children = children; } },
    update() {}, show: () => assert.fail('must not switch target'), notice() {},
    rpc: () => new Promise(resolve => { complete = resolve; }),
  });
  return { panel, edit: value => { text = value; }, complete: () => complete({ path: '/b', text: 'B' }) };
}
test('typing during a pending file read retains the old editor and asks again', async () => {
  const f = fixture();
  const job = f.panel.open({ on: null, root: '/' }, '/b');
  f.edit('new unsaved content'); f.complete(); await job;
  assert.equal(f.panel.file.path, '/a');
  assert.equal(f.panel.editor.state.doc.toString(), 'new unsaved content');
  assert.equal(f.panel.alert.hidden, false);
  assert.deepEqual(Array.from(f.panel.alert.children.slice(1), b => b.label), ['保存后继续', '放弃修改', '取消']);
});
test('a save started during the read also prevents replacement', async () => {
  const f = fixture();
  const job = f.panel.open({ on: null, root: '/' }, '/b');
  f.panel.saving = true; f.complete(); await job;
  assert.equal(f.panel.file.path, '/a');
});
