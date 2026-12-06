import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isNonTextFile,
  normalizePosixPath,
  stripLinkLocation,
  resolveLinkClick,
} from '../mods/code-search-files/link-model.js';

test('isNonTextFile passes binary/media assets to native opener while keeping source files', () => {
  for (const name of ['diagram.png', 'photo.JPG', 'report.pdf', 'archive.tar.gz', 'bin.wasm', 'font.woff2']) {
    assert.equal(isNonTextFile(`/repo/${name}`), true, name);
  }
  for (const name of ['main.cc', 'README.md', 'Makefile', 'script.py', 'app.tsx', 'config.json']) {
    assert.equal(isNonTextFile(`/repo/${name}`), false, name);
  }
});

test('stripLinkLocation parses :line, :line:col, :line-end, #Lline and file:// URIs', () => {
  assert.deepEqual(stripLinkLocation('src/main.cc:42:10'), { rawPath: 'src/main.cc', line: 42, column: 10 });
  assert.deepEqual(stripLinkLocation('src/main.cc:42-50'), { rawPath: 'src/main.cc', line: 42, column: null });
  assert.deepEqual(stripLinkLocation('src/main.cc#L18-L25'), { rawPath: 'src/main.cc', line: 18, column: null });
  assert.deepEqual(stripLinkLocation('file:///tmp/my%20file.txt'), { rawPath: '/tmp/my file.txt', line: null, column: null });
  assert.deepEqual(stripLinkLocation('https://example.com/a.js'), { rawPath: '', line: null, column: null });
});

test('resolveLinkClick handles verified local links and passes non-text or unresolved local links', () => {
  const localHit = resolveLinkClick({
    link: { kind: 'file', raw: 'src/a.js:12:4', path: '/repo/src/a.js', line: 12, column: 4 },
    source: { terminal: 't1', machine: null, cwd: '/repo', pane: 'p1', tab: 'tab1', space: 'sp1' },
  });
  assert.deepEqual(localHit, {
    path: '/repo/src/a.js',
    needsRemoteResolve: false,
    line: 12,
    column: 4,
    machine: null,
    cwd: '/repo',
    space: 'sp1',
    tab: 'tab1',
    pane: 'p1',
  });

  // Unresolved local file passes
  assert.equal(resolveLinkClick({
    link: { kind: 'file', raw: 'missing.js', path: null },
    source: { machine: null, cwd: '/repo' },
  }), null);

  // Local image passes to macOS Preview
  assert.equal(resolveLinkClick({
    link: { kind: 'file', raw: 'shot.png', path: '/repo/shot.png' },
    source: { machine: null, cwd: '/repo' },
  }), null);
});

test('resolveLinkClick resolves SSH remote relative, absolute, and tilde paths with coordinates', () => {
  const rel = resolveLinkClick({
    link: { kind: 'file', raw: '../lib/util.py:88:3', path: null, line: 88, column: 3 },
    source: { terminal: 'dev/t5', machine: 'dev', cwd: '/home/me/app/src', pane: 'dev/p1', tab: 'dev/tab1', space: 'dev/sp1' },
  });
  assert.equal(rel.path, '/home/me/app/lib/util.py');
  assert.equal(rel.needsRemoteResolve, true);
  assert.equal(rel.line, 88);
  assert.equal(rel.column, 3);
  assert.equal(rel.machine, 'dev');

  const tilde = resolveLinkClick({
    link: { kind: 'file', raw: '~/.zshrc#L5', path: null },
    source: { terminal: 'dev/t5', machine: 'dev', cwd: '/work' },
  });
  assert.equal(tilde.path, '~/.zshrc');
  assert.equal(tilde.needsTilde, true);
  assert.equal(tilde.line, 5);

  assert.equal(normalizePosixPath('/a/b/../c/./d'), '/a/c/d');
});
