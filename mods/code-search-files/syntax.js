// Language selection for native EditorState.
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

// Syntax palette for native EditorState (including Markdown highlighting).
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

function parseHexRgb(hex) {
  if (typeof hex !== 'string') return null;
  const raw = hex.trim().replace(/^#/, '');
  if (raw.length !== 6 && raw.length !== 8) return null;
  const r = Number.parseInt(raw.slice(0, 2), 16);
  const g = Number.parseInt(raw.slice(2, 4), 16);
  const b = Number.parseInt(raw.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  return [r, g, b];
}

function toHex2(n) {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
}

// Compute a low-contrast inactive line number color (gpui-base muted_foreground)
// while Cmd+F is open, so the active match's line number (rendered in foreground)
// pops out like a spotlight without affecting sidebar/tabs or code syntax colors.
export function findSpotlightMutedColor(surfaceHex, foregroundHex, isDark = true) {
  const bg = parseHexRgb(surfaceHex);
  const fg = parseHexRgb(foregroundHex);
  if (!bg || !fg) return isDark ? '#3e4656' : '#cbd1dc';
  const alpha = isDark ? 0.16 : 0.18;
  const r = bg[0] * (1 - alpha) + fg[0] * alpha;
  const g = bg[1] * (1 - alpha) + fg[1] * alpha;
  const b = bg[2] * (1 - alpha) + fg[2] * alpha;
  return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
}
