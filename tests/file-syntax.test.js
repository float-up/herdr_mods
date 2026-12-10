import test from 'node:test';
import assert from 'node:assert/strict';
import { syntaxLanguage, syntaxSpans, editorSyntax } from '../mods/code-search-files/syntax.js';
import { buildFindDocument, findDocumentLine, findLineParts } from '../mods/code-search-files/find-view.js';
import { findMatches } from '../mods/code-search-files/find.js';

test('syntax language follows source extensions and special filenames', () => {
  for (const [path, expected] of Object.entries({ 'x.cc': 'cpp', 'X.HPP': 'cpp', 'x.py': 'python',
    'x.tsx': 'typescript', 'x.json': 'json', Makefile: 'makefile', 'Dockerfile.dev': 'dockerfile', 'x.txt': null })) {
    assert.equal(syntaxLanguage(path), expected);
  }
});

test('syntax spans cover comments, strings, keywords and numbers with UTF-16 positions', () => {
  const source = '// 中文😀\nconst char* name = "hello";\nint main() { return 42; }';
  const spans = syntaxSpans(source, 'test.cc');
  const tokens = spans.map(s => [source.slice(s.start, s.end), s.kind]);
  for (const token of [['// 中文😀', 'comment'], ['return', 'keyword'], ['"hello"', 'string'], ['42', 'number']]) {
    assert.ok(tokens.some(([text, kind]) => text === token[0] && kind === token[1]), JSON.stringify(token));
  }
  for (let i = 1; i < spans.length; i++) assert.ok(spans[i].start >= spans[i - 1].end);
});

test('multiline syntax and embedded languages preserve positions', () => {
  const text = '/* first\nneedle comment */\nconst name = "needle";';
  const doc = buildFindDocument(text, undefined, 'x.js');
  const matches = findMatches(text, 'needle').matches;
  const comment = findLineParts(findDocumentLine(doc, 1), matches, doc.syntax).find(p => p.matchIndex === 0);
  const string = findLineParts(findDocumentLine(doc, 2), matches, doc.syntax).find(p => p.matchIndex === 1);
  assert.equal(comment.kind, 'comment');
  assert.equal(string.kind, 'string');
  const html = '<script>const n = 42;</script>';
  assert.ok(syntaxSpans(html, 'x.html').some(s => html.slice(s.start, s.end) === '42' && s.kind === 'number'));
});

test('C/C++ primitive and storage words use the editor keyword color, classes keep type color', () => {
  const text = 'const int n = 42; static unsigned long count; struct Widget { char c; };';
  const spans = syntaxSpans(text, 'test.cc');
  for (const word of ['const', 'int', 'static', 'unsigned', 'long', 'char']) {
    assert.equal(spans.find(s => text.slice(s.start, s.end) === word)?.kind, 'keyword', word);
  }
  assert.equal(spans.find(s => text.slice(s.start, s.end) === 'Widget')?.kind, 'type');
  const palette = editorSyntax({ ansi5: '#aa00ff', ansi3: '#ffff00' });
  assert.equal(palette[spans.find(s => text.slice(s.start, s.end) === 'int').kind], '#aa00ff');
  assert.equal(palette.type, '#ffff00');
});

test('search overlays keep syntax colors when a match crosses token boundaries', () => {
  const text = 'const value = 42;';
  const doc = buildFindDocument(text, undefined, 'x.js');
  const parts = findLineParts(findDocumentLine(doc, 0), findMatches(text, text).matches, doc.syntax);
  assert.equal(parts.map(p => p.text).join(''), text);
  assert.ok(parts.every(p => p.matchIndex === 0));
  assert.ok(parts.some(p => p.kind === 'keyword'));
  assert.ok(parts.some(p => p.kind === 'number'));
});

test('markdown spans align with Herdr EditorState semantics including inline code in headings', () => {
  const md = '# Title (`code-search`)\n\nSee [Herdr](https://herdr.dev) **bold `cmd`** *em* `inline`\n- item\n> quote\n';
  const spans = syntaxSpans(md, 'README.md');
  const byText = t => spans.find(s => md.slice(s.start, s.end) === t);
  assert.equal(byText('# Title (')?.kind, 'heading');
  assert.equal(byText('`code-search`')?.kind, 'code');
  assert.equal(byText('`code-search`')?.bold, true);
  assert.equal(byText('Herdr'), undefined);
  assert.equal(byText('https://herdr.dev')?.kind, 'link');
  assert.equal(byText('**bold ')?.kind, 'strong');
  assert.equal(byText('`cmd`')?.kind, 'code');
  assert.equal(byText('`cmd`')?.bold, true);
  assert.equal(byText('*em*')?.kind, 'emphasis');
  assert.equal(byText('`inline`')?.kind, 'code');
  assert.equal(byText('-')?.kind, 'list');
  assert.equal(byText('> quote')?.kind, 'quote');

  const doc = buildFindDocument(md, undefined, 'README.md');
  const headingParts = findLineParts(findDocumentLine(doc, 0), findMatches(md, 'code-search').matches, doc.syntax);
  const codeHit = headingParts.find(p => p.text === 'code-search');
  assert.equal(codeHit?.kind, 'code');
  assert.equal(codeHit?.bold, true);
  assert.equal(codeHit?.matchIndex, 0);
});

test('Python, C++, JS, JSON, and Bash token kinds match Herdr EditorState', () => {
  const py = '"""Module docstring."""\ndef f(x: int):\n    s = """value"""\n    print(len(x))\n';
  const pySpans = syntaxSpans(py, 'a.py');
  assert.equal(pySpans.find(s => py.slice(s.start, s.end).startsWith('"""Module'))?.kind, 'comment');
  assert.equal(pySpans.find(s => py.slice(s.start, s.end) === '"""value"""')?.kind, 'string');
  assert.equal(pySpans.find(s => py.slice(s.start, s.end) === 'print')?.kind, 'function');
  assert.equal(pySpans.find(s => py.slice(s.start, s.end) === 'int')?.kind, 'type');

  const cpp = 'auto v = static_cast<float>(x);';
  const cppSpans = syntaxSpans(cpp, 'a.cc');
  assert.equal(cppSpans.find(s => cpp.slice(s.start, s.end) === 'static_cast')?.kind, 'keyword');

  const js = 'import { View, Editor } from "gpui";\nclass Foo extends View { m() { return new Map(); } }\n';
  const jsSpans = syntaxSpans(js, 'a.js');
  assert.equal(jsSpans.find(s => js.slice(s.start, s.end) === 'Editor'), undefined);
  assert.equal(jsSpans.find(s => js.slice(s.start, s.end) === 'Map'), undefined);
  assert.equal(jsSpans.find(s => js.slice(s.start, s.end) === 'Foo')?.kind, 'type');
  assert.equal(jsSpans.find(s => js.slice(s.start, s.end) === 'View' && s.start > 40)?.kind, 'type');

  const json = '{"ok": true, "empty": null}';
  const jsonSpans = syntaxSpans(json, 'a.json');
  assert.equal(jsonSpans.find(s => json.slice(s.start, s.end) === 'true')?.kind, 'constant');
  assert.equal(jsonSpans.find(s => json.slice(s.start, s.end) === 'null')?.kind, 'constant');

  const sh = '#!/bin/bash\necho hi\n';
  const shSpans = syntaxSpans(sh, 'a.sh');
  assert.equal(shSpans.find(s => sh.slice(s.start, s.end) === '#!/bin/bash')?.kind, 'comment');
  assert.equal(shSpans.find(s => sh.slice(s.start, s.end) === 'echo')?.kind, 'function');

  const palette = editorSyntax({ foreground: '#eee', dim: '#888', ansi1: '#1', ansi2: '#2', ansi3: '#3', ansi4: '#4', ansi5: '#5', ansi6: '#6' });
  assert.equal(palette.boolean, '#6');
  assert.equal(palette.operator, '#eee');
  assert.equal(palette.punctuation, '#eee');
});
