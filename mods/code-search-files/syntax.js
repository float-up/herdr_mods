// Keep language selection identical for EditorState and the search tokenizer.
const EDITOR_LANG = {
  ts: 'js', tsx: 'js', mts: 'js', cts: 'js', jsx: 'js', mjs: 'js', cjs: 'js',
  h: 'cpp', hh: 'cpp', hpp: 'cpp', hxx: 'cpp', cc: 'cpp', cxx: 'cpp',
  toml: 'yaml', jsonc: 'json', svelte: 'html', vue: 'html', mdx: 'markdown',
};
export function editorLanguageFor(path) {
  const name = String(path ?? '').split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return 'txt';
  const ext = name.slice(dot + 1).toLowerCase();
  return EDITOR_LANG[ext] ?? ext;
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
