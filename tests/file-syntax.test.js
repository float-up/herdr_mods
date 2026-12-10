import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { editorLanguageFor, editorSyntax } from '../mods/code-search-files/syntax.js';
import { buildFindDocument, findDocumentLine, findLineParts } from '../mods/code-search-files/find-view.js';
import { findMatches } from '../mods/code-search-files/find.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const build = spawnSync('cargo', ['build', '--release', '--locked', '--manifest-path', 'tools/syntax/Cargo.toml'], { cwd: root, encoding: 'utf8' });
assert.equal(build.status, 0, build.stderr);
const binary = root + 'tools/syntax/target/release/herdr-syntax';
function syntaxSpans(text, path) {
  const result = spawnSync(binary, ['--stdio'], { input: JSON.stringify([editorLanguageFor(path), text]), encoding: 'utf8', maxBuffer: 8*1024*1024 });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).map(([start,end,kind]) => ({ start,end,kind }));
}
function kindAt(text, spans, token, skip = 0) {
  const offset = text.indexOf(token, skip);
  assert.ok(offset >= 0, token);
  return spans.find(s => s.start <= offset && s.end > offset)?.kind;
}

test('both views use the same native language aliases, including unsupported names', () => {
  for (const [path, language] of Object.entries({ 'a.tsx':'js', 'a.HPP':'cpp', 'a.toml':'yaml', 'a.mdx':'markdown', 'a.py':'py', Makefile:'txt', 'a.unknown':'unknown' })) {
    assert.equal(editorLanguageFor(path),language);
  }
  assert.deepEqual(syntaxSpans('const int n = 4;', 'a.unknown'), []);
});

test('native grammar keeps punctuation inside comments/strings distinct and handles UTF-16', () => {
  const text = '// 中文😀\nconst name = "hello";\nfunction f() { return 42; }';
  const spans = syntaxSpans(text,'a.js');
  for (const [token,kind] of [['//','punctuation'],[' 中文','comment'],['const','keyword'],['name','variable'],['"','punctuation'],['hello','string'],['f()','function'],['42','number']]) {
    assert.equal(kindAt(text,spans,token),kind,token);
  }
  for (let i=1;i<spans.length;i++) assert.ok(spans[i].start>=spans[i-1].end);
  assert.ok(spans.every(s => s.end<=text.length));
});

test('native parsing handles multiline state, embedded code and escape scopes', () => {
  const text = '/* first\r\nneedle comment */\r\nconst name = "needle\\n";';
  const spans = syntaxSpans(text, 'a.js');
  const doc=buildFindDocument(text,undefined,'a.js',4,spans);
  const matches=findMatches(text,'needle').matches;
  assert.equal(findLineParts(findDocumentLine(doc,1),matches,spans).find(p=>p.matchIndex===0).kind,'comment');
  assert.equal(findLineParts(findDocumentLine(doc,2),matches,spans).find(p=>p.matchIndex===1).kind,'string');
  assert.equal(kindAt(text,spans,'\\n'),'string.escape');
  const html='<script>const x = 42;</script>';
  assert.equal(kindAt(html,syntaxSpans(html,'a.html'),'42'),'number');
});

test('native Markdown scope precedence is retained without invented bold inline code', () => {
  const text='# Title `code`\n**strong** *em* [label](https://example.org)\n- item\n';
  const spans=syntaxSpans(text,'README.md');
  for (const [token,kind] of [['Title','heading'],['code','code'],['strong','strong'],['em','emphasis'],['https://','link'],['-','list']]) {
    assert.equal(kindAt(text,spans,token),kind,token);
  }
  const doc=buildFindDocument(text,undefined,'README.md',4,spans);
  const hit=findLineParts(findDocumentLine(doc,0),findMatches(text,'code').matches,spans).find(p=>p.matchIndex===0);
  assert.equal(hit.kind,'code');
  assert.equal(hit.bold,undefined);
});

test('search segmentation preserves every native foreground even across token boundaries', () => {
  for (const [path,text] of Object.entries({
    'a.cc':'const int n = static_cast<int>(42); // comment',
    'a.py':'def foo(x: int):\n    print("hello", x)',
    'a.ts':'const data: string = "hello";',
    'a.json':'{"ok":true,"value":42}',
    'a.sh':'#!/bin/bash\necho "hello"',
    'a.rs':'fn main() { let value = Some(42); }',
  })) {
    const spans=syntaxSpans(text,path);
    const doc=buildFindDocument(text,undefined,path,4,spans);
    const matches=findMatches(text,text).matches;
    for(let i=0;i<doc.offsets.length;i++) {
      const plain=findLineParts(findDocumentLine(doc,i),[],spans);
      const marked=findLineParts(findDocumentLine(doc,i),matches,spans);
      const expand=parts=>parts.flatMap(p=>[...p.text].map(c=>[c,p.kind??null]));
      assert.deepEqual(expand(marked),expand(plain),path);
    }
  }
});

test('tokenizer bounds output and rejects oversized input', () => {
  const spans=syntaxSpans('const x = 42;\n'.repeat(14000),'a.js');
  assert.equal(spans.length,60000);
  const result=spawnSync(binary,['--stdio'],{input:JSON.stringify(['js','x'.repeat(1024*1024+1)]),encoding:'utf8'});
  assert.notEqual(result.status,0);
});

test('palette preserves native punctuation/variable foreground and escape colors', () => {
  const palette=editorSyntax({foreground:'#eee',dim:'#888',ansi1:'#1',ansi2:'#2',ansi3:'#3',ansi4:'#4',ansi5:'#5',ansi6:'#6'});
  assert.equal(palette.punctuation,'#eee');
  assert.equal(palette.variable,'#eee');
  assert.equal(palette['string.escape'],'#6');
});
