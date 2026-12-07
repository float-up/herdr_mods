import test from 'node:test';
import assert from 'node:assert/strict';
import {
  under,
  relativeToRoot,
  ancestorFolders,
  findTreeRowIndex,
} from '../mods/code-search-files/explorer.js';

test('ancestorFolders returns shallowest-to-deepest relative folders and handles root/outside paths', () => {
  assert.deepEqual(
    ancestorFolders('/repo', '/repo/mods/code-search-files/main.js'),
    ['mods', 'mods/code-search-files'],
  );
  assert.deepEqual(ancestorFolders('/repo/', '/repo/README.md'), []);
  assert.deepEqual(ancestorFolders('/', '/etc/nginx/nginx.conf'), ['etc', 'etc/nginx']);
  assert.deepEqual(ancestorFolders('/', '/hosts'), []);
  assert.equal(ancestorFolders('/repo', '/repo2/a.js'), null);
  assert.equal(ancestorFolders('/repo', '/other/a.js'), null);
  assert.equal(ancestorFolders('/repo', '/repo'), null);
});

test('findTreeRowIndex matches pre-order rendered row index across expanded nested folders', () => {
  const entries = new Map([
    ['', [
      { name: 'bin', dir: true },
      { name: 'mods', dir: true },
      { name: 'README.md', dir: false },
    ]],
    ['bin', [
      { name: 'hopen', dir: false },
    ]],
    ['mods', [
      { name: 'code-search', dir: true },
      { name: 'code-search-files', dir: true },
    ]],
    ['mods/code-search-files', [
      { name: 'explorer.js', dir: false },
      { name: 'main.js', dir: false },
    ]],
  ]);

  // Only `mods` and `mods/code-search-files` expanded (bin collapsed):
  // 0: bin, 1: mods, 2: code-search, 3: code-search-files, 4: explorer.js, 5: main.js, 6: README.md
  const expanded = new Set(['mods', 'mods/code-search-files']);
  assert.equal(findTreeRowIndex(entries, expanded, '/repo', '/repo/mods/code-search-files/main.js'), 5);
  assert.equal(findTreeRowIndex(entries, expanded, '/repo', '/repo/README.md'), 6);
  // Hidden inside collapsed `bin`
  assert.equal(findTreeRowIndex(entries, expanded, '/repo', '/repo/bin/hopen'), -1);

  // Expanding `bin` shifts indices by +1
  expanded.add('bin');
  assert.equal(findTreeRowIndex(entries, expanded, '/repo', '/repo/bin/hopen'), 1);
  assert.equal(findTreeRowIndex(entries, expanded, '/repo', '/repo/mods/code-search-files/main.js'), 6);

  assert.equal(under('/repo', 'mods/a.js'), '/repo/mods/a.js');
  assert.equal(under('/', 'etc/hosts'), '/etc/hosts');
  assert.equal(relativeToRoot('/repo', '/repo/mods/a.js'), 'mods/a.js');
});
