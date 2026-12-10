import hljs from './syntax-vendor.js';

const MAX_SPANS = 60_000;
// Syntect (Herdr's editor) tags C/C++ primitives, storage modifiers, and cast/type
// keywords as storage/keyword (purple), while highlight.js tags them as type/built_in.
const C_KEYWORDS = /^(?:bool|char(?:8_t|16_t|32_t)?|wchar_t|double|float|int|long|short|void|unsigned|signed|const|static|constexpr|consteval|constinit|thread_local|inline|virtual|override|final|explicit|mutable|volatile|register|extern|friend|typedef|typename|template|operator|namespace|using|auto|decltype|sizeof|alignof|alignas|typeid|noexcept|static_cast|dynamic_cast|reinterpret_cast|const_cast|co_await|co_return|co_yield|_Bool|_BitInt|_Complex|_Imaginary|_Decimal\d+x?|_Float\d+x?)$/;
const PY_BUILTIN_TYPES = /^(?:int|float|str|bytes|bytearray|bool|list|dict|set|frozenset|tuple|object|complex|memoryview|slice|type|super|property|classmethod|staticmethod|BaseException|Exception|[A-Z][A-Za-z0-9_]*(?:Error|Warning|Exception))$/;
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

function semantic(scope = '', language = '') {
  const [kind, detail] = scope.split('.');
  if (language === 'markdown') {
    if (kind === 'section') return 'heading';
    if (kind === 'strong') return 'strong';
    if (kind === 'emphasis') return 'emphasis';
    if (kind === 'code') return 'code';
    if (kind === 'quote') return 'quote';
    if (kind === 'bullet') return 'list';
    if (kind === 'link') return 'link';
    // Herdr's native Markdown highlights link URLs (`link`) but keeps `[label]` in foreground.
    if (kind === 'string') return null;
  }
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
  constructor() { this.offset = 0; this.stack = []; this.spans = []; this.language = ''; }
  openNode(scope) { this.stack.push(scope ?? ''); }
  closeNode() { this.stack.pop(); }
  startScope(scope) { this.openNode(scope); }
  endScope() { this.closeNode(); }
  append(start, end, kind, rawScope = '') {
    if (!kind || start === end) return;
    const last = this.spans[this.spans.length - 1];
    if (last?.end === start && last.kind === kind && last.rawScope === rawScope) last.end = end;
    else if (this.spans.length < MAX_SPANS) this.spans.push({ start, end, kind, rawScope });
  }
  addText(text) {
    const start = this.offset;
    this.offset += text.length;
    let kind = null;
    let rawScope = '';
    for (let i = this.stack.length - 1; i >= 0 && !kind; i--) {
      const scope = this.stack[i];
      // JSON emits `literal > keyword` for true/false/null; treat them as constants.
      if (this.language === 'json' && scope === 'keyword' && i > 0 && this.stack[i - 1] === 'literal') {
        kind = 'constant';
        rawScope = 'literal';
        break;
      }
      const mapped = semantic(scope, this.language);
      if (mapped) {
        kind = mapped;
        rawScope = scope;
      }
    }
    this.append(start, this.offset, kind, rawScope);
  }
  __addSublanguage(emitter) {
    for (const span of emitter.spans) this.append(this.offset + span.start, this.offset + span.end, span.kind, span.rawScope);
    this.offset += emitter.offset;
  }
  finalize() { this.stack.length = 0; return true; }
  toHTML() { return ''; }
}

hljs.configure({ __emitter: SpanEmitter });

function isLineLeadingStatement(text, start) {
  let i = start - 1;
  while (i >= 0 && (text[i] === ' ' || text[i] === '\t')) i--;
  return i < 0 || text[i] === '\n' || text[i] === '\r';
}

function splitMarkdownInlineCode(text, spans) {
  const out = [];
  for (const span of spans) {
    if ((span.kind === 'heading' || span.kind === 'strong' || span.kind === 'quote') && out.length < MAX_SPANS) {
      const slice = text.slice(span.start, span.end);
      if (slice.includes('`')) {
        let pos = 0;
        const bold = span.kind === 'heading' || span.kind === 'strong';
        while (pos < slice.length && out.length < MAX_SPANS) {
          const open = slice.indexOf('`', pos);
          if (open < 0) {
            out.push({ start: span.start + pos, end: span.end, kind: span.kind });
            break;
          }
          const close = slice.indexOf('`', open + 1);
          if (close < 0) {
            out.push({ start: span.start + pos, end: span.end, kind: span.kind });
            break;
          }
          if (open > pos) out.push({ start: span.start + pos, end: span.start + open, kind: span.kind });
          out.push({ start: span.start + open, end: span.start + close + 1, kind: 'code', ...(bold ? { bold: true } : {}) });
          pos = close + 1;
        }
        continue;
      }
    }
    out.push({ start: span.start, end: span.end, kind: span.kind });
  }
  return out;
}

function normalizeSpans(language, text, rawSpans) {
  if (language === 'markdown') return splitMarkdownInlineCode(text, rawSpans);

  const out = [];
  for (const span of rawSpans) {
    let kind = span.kind;
    const token = text.slice(span.start, span.end);

    if (language === 'c' || language === 'cpp') {
      if (kind === 'type' && C_KEYWORDS.test(token)) kind = 'keyword';
    } else if (language === 'python') {
      if (kind === 'string' && /^(?:[rRuU]{0,2})(?:"""|''')/.test(token) && isLineLeadingStatement(text, span.start)) {
        kind = 'comment';
      } else if (span.rawScope === 'built_in' && !PY_BUILTIN_TYPES.test(token)) {
        kind = 'function';
      }
    } else if (language === 'javascript') {
      // Syntect JS only highlights class declarations and `extends` targets as types,
      // not every PascalCase import/constructor/namespace identifier.
      if (span.rawScope === 'title.class') {
        const before = text.slice(Math.max(0, span.start - 24), span.start);
        if (!/\bclass\s+$/.test(before)) continue;
      }
    } else if (language === 'bash') {
      if (span.rawScope === 'meta' && token.startsWith('#!')) kind = 'comment';
      else if (span.rawScope === 'built_in') kind = 'function';
    }

    const last = out[out.length - 1];
    if (last?.end === span.start && last.kind === kind) last.end = span.end;
    else out.push({ start: span.start, end: span.end, kind });
  }
  return out;
}

export function syntaxSpans(text, path) {
  const language = syntaxLanguage(path);
  if (!language || !text) return [];
  try {
    // Pass active language through a scoped emitter subclass so highlight.js scopes
    // know whether they are tokenizing markdown, json, etc.
    class ScopedEmitter extends SpanEmitter {
      constructor() { super(); this.language = language; }
    }
    hljs.configure({ __emitter: ScopedEmitter });
    const rawSpans = hljs.highlight(text, { language, ignoreIllegals: true })._emitter.spans;
    return normalizeSpans(language, text, rawSpans);
  } catch {
    return [];
  } finally {
    hljs.configure({ __emitter: SpanEmitter });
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
    boolean: theme.ansi6,
    operator: theme.foreground,
    punctuation: theme.foreground,
    variable: theme.foreground,
    'string.escape': theme.ansi6,
    heading: theme.ansi4,
    strong: theme.ansi3,
    emphasis: theme.ansi5,
    code: theme.ansi2,
    quote: theme.dim,
    list: theme.ansi6,
    link: theme.ansi4,
  };
}
