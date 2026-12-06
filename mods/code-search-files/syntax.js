import hljs from './syntax-vendor.js';

const MAX_SPANS = 60_000;
// Syntect (Herdr's editor) tags C/C++ primitives and storage modifiers as
// storage.type / storage.modifier, which Herdr maps to keyword purple.
// highlight.js tags these as type alongside real class/type names.
const C_STORAGE = /^(?:bool|char(?:8_t|16_t|32_t)?|wchar_t|double|float|int|long|short|void|unsigned|signed|const|static|constexpr|_Bool|_BitInt|_Complex|_Imaginary|_Decimal\d+x?|_Float\d+x?)$/;
const ALIASES = {
  h: 'cpp', hh: 'cpp', hpp: 'cpp', hxx: 'cpp', cc: 'cpp', cxx: 'cpp',
  py: 'python', pyi: 'python', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  sh: 'bash', zsh: 'bash', yml: 'yaml', rs: 'rust', cs: 'csharp',
  html: 'xml', htm: 'xml', svg: 'xml', vue: 'xml', md: 'markdown', mdx: 'markdown',
  toml: 'ini', conf: 'ini', cfg: 'ini', mk: 'makefile', patch: 'diff',
};

export function syntaxLanguage(path) {
  const name = String(path ?? '').split('/').pop().toLowerCase();
  if (/^(gnu)?makefile$/.test(name)) return 'makefile';
  if (/^dockerfile(?:\.|$)/.test(name)) return 'dockerfile';
  const ext = name.split('.').pop();
  const language = ALIASES[ext] ?? ext;
  return hljs.getLanguage(language) ? language : null;
}

function semantic(scope = '') {
  const [kind, detail] = scope.split('.');
  if (kind === 'comment' || kind === 'quote') return 'comment';
  if (['string', 'regexp', 'addition'].includes(kind)) return 'string';
  if (['number', 'deletion'].includes(kind)) return 'number';
  if (['keyword', 'selector-tag', 'doctag', 'meta'].includes(kind)) return 'keyword';
  if (kind === 'title') return detail === 'class' ? 'type' : 'function';
  if (['type', 'built_in', 'attr', 'attribute', 'selector-class'].includes(kind)) return 'type';
  if (['literal', 'symbol', 'bullet'].includes(kind)) return 'constant';
  if (kind === 'section' || kind === 'name') return 'function';
  return null;
}

// Direct UTF-16 span emitter: no HTML strings, DOM, token tree or Node APIs.
// This is highlight.js's emitter contract, pinned by the vendored version.
class SpanEmitter {
  constructor() { this.offset = 0; this.stack = []; this.spans = []; }
  openNode(scope) { this.stack.push(semantic(scope)); }
  closeNode() { this.stack.pop(); }
  startScope(scope) { this.openNode(scope); }
  endScope() { this.closeNode(); }
  append(start, end, kind) {
    if (!kind || start === end) return;
    const last = this.spans[this.spans.length - 1];
    if (last?.end === start && last.kind === kind) last.end = end;
    else if (this.spans.length < MAX_SPANS) this.spans.push({ start, end, kind });
  }
  addText(text) {
    const start = this.offset;
    this.offset += text.length;
    let kind = null;
    for (let i = this.stack.length - 1; i >= 0 && !kind; i--) kind = this.stack[i];
    this.append(start, this.offset, kind);
  }
  __addSublanguage(emitter) {
    for (const span of emitter.spans) this.append(this.offset + span.start, this.offset + span.end, span.kind);
    this.offset += emitter.offset;
  }
  finalize() { this.stack.length = 0; return true; }
  toHTML() { return ''; }
}

hljs.configure({ __emitter: SpanEmitter });

export function syntaxSpans(text, path) {
  const language = syntaxLanguage(path);
  if (!language || !text) return [];
  try {
    const spans = hljs.highlight(text, { language, ignoreIllegals: true })._emitter.spans;
    if (language === 'c' || language === 'cpp') {
      for (const span of spans) {
        if (span.kind === 'type' && C_STORAGE.test(text.slice(span.start, span.end))) span.kind = 'keyword';
      }
    }
    return spans;
  } catch {
    return [];
  }
}

// One palette for both EditorState (including native Markdown highlighting) and the find view.
export function editorSyntax(theme) {
  return {
    keyword: theme.ansi5,
    string: theme.ansi2,
    comment: theme.dim,
    function: theme.ansi4,
    type: theme.ansi3,
    number: theme.ansi1,
    constant: theme.ansi6,
    heading: theme.ansi4,
    strong: theme.ansi3,
    emphasis: theme.ansi5,
    code: theme.ansi2,
    quote: theme.dim,
    list: theme.ansi6,
    link: theme.ansi4,
  };
}
