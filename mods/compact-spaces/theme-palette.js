// Pure, theme-aware color resolution for Spaces and Agents across dark and light themes.
// Shared via install-time bundling into compact-spaces, session-agents, and git-tabs.

export const SPACE_COLOR_TOKENS = ['ansi6', 'ansi3', 'ansi4', 'ansi5', 'ansi2', 'ansi1'];

const HEX6_RE = /^#[0-9a-fA-F]{6}$/;
const HEX8_RE = /^#[0-9a-fA-F]{8}$/;

const FALLBACK_DARK = {
  ansi1: '#f46d86',
  ansi2: '#45cc84',
  ansi3: '#f0a356',
  ansi4: '#5b9dff',
  ansi5: '#a58bff',
  ansi6: '#3ec9be',
};

const FALLBACK_LIGHT = {
  ansi1: '#be1f46',
  ansi2: '#11703f',
  ansi3: '#9c4a04',
  ansi4: '#185cc7',
  ansi5: '#663ede',
  ansi6: '#0b6b70',
};

const AGENT_BRAND_HUES = {
  codex: { dark: '#8da4ff', light: '#4350d8' },
  claude: { dark: '#e58967', light: '#b84c27' },
  'claude-code': { dark: '#e58967', light: '#b84c27' },
  antigravity: { dark: '#5b9dff', light: '#185cc7' },
  agy: { dark: '#5b9dff', light: '#185cc7' },
  gemini: { dark: '#78a9ff', light: '#2563eb' },
  cursor: { dark: '#3ec9be', light: '#0b6b70' },
  copilot: { dark: '#45cc84', light: '#11703f' },
  opencode: { dark: '#f0a356', light: '#9c4a04' },
  kimi: { dark: '#4da3ff', light: '#145ec4' },
  amp: { dark: '#f46d86', light: '#be1f46' },
  kiro: { dark: '#a58bff', light: '#663ede' },
  goose: { dark: '#c084fc', light: '#7c3aed' },
  freehand: { dark: '#f0a356', light: '#9c4a04' },
  hermes: { dark: '#3ec9be', light: '#0b6b70' },
  crush: { dark: '#f46d86', light: '#be1f46' },
  pi: { dark: '#45cc84', light: '#11703f' },
};

function normalizeHex6(color) {
  if (typeof color !== 'string') return null;
  const trimmed = color.trim();
  if (HEX6_RE.test(trimmed)) return trimmed.toLowerCase();
  if (HEX8_RE.test(trimmed)) return trimmed.slice(0, 7).toLowerCase();
  return null;
}

function rgbOf(hex6) {
  return [
    parseInt(hex6.slice(1, 3), 16),
    parseInt(hex6.slice(3, 5), 16),
    parseInt(hex6.slice(5, 7), 16),
  ];
}

function luminance(hex6) {
  const [r, g, b] = rgbOf(hex6).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function chromaSpan(hex6) {
  const [r, g, b] = rgbOf(hex6);
  return Math.max(r, g, b) - Math.min(r, g, b);
}

function hashIndex(text, mod) {
  const str = String(text ?? '');
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % mod;
}

export function isDarkTheme(theme) {
  const surface = normalizeHex6(theme?.chrome) ?? normalizeHex6(theme?.background);
  if (!surface) return true;
  return luminance(surface) < 0.45;
}

export function withAlpha(color, alphaHex) {
  const hex6 = normalizeHex6(color);
  if (!hex6) return color;
  return `${hex6}${alphaHex}`;
}

export function resolveSpaceColor(spaceOrId, colorMap, theme) {
  const dark = isDarkTheme(theme);
  const fallbackTable = dark ? FALLBACK_DARK : FALLBACK_LIGHT;
  const isObj = spaceOrId && typeof spaceOrId === 'object';
  const id = isObj ? spaceOrId.id : (typeof spaceOrId === 'string' ? spaceOrId : '');
  const name = isObj ? spaceOrId.name : '';

  const stored = id && colorMap && typeof colorMap === 'object' ? colorMap[id] : null;
  const directHex = normalizeHex6(stored);
  if (directHex) return directHex;

  if (stored && typeof stored === 'string') {
    const themeHex = normalizeHex6(theme?.[stored]);
    if (themeHex) return themeHex;
    if (fallbackTable[stored]) return fallbackTable[stored];
  }

  if (name === '~') {
    return normalizeHex6(theme?.accent) ?? fallbackTable.ansi4;
  }

  const token = id
    ? SPACE_COLOR_TOKENS[hashIndex(id, SPACE_COLOR_TOKENS.length)]
    : SPACE_COLOR_TOKENS[0];
  return normalizeHex6(theme?.[token]) ?? fallbackTable[token];
}

export function resolveAgentColor(program, theme, fallbackColor = null) {
  const dark = isDarkTheme(theme);
  const fallbackTable = dark ? FALLBACK_DARK : FALLBACK_LIGHT;
  if (program?.shell) {
    return normalizeHex6(theme?.muted) ?? normalizeHex6(theme?.dim) ?? (dark ? '#b8bfcc' : '#484e5c');
  }
  const key = String(program?.key ?? '').trim().toLowerCase();
  const name = String(program?.name ?? '').trim().toLowerCase();

  const known = AGENT_BRAND_HUES[key]
    ?? (name.includes('claude') ? AGENT_BRAND_HUES.claude
      : name.includes('codex') ? AGENT_BRAND_HUES.codex
        : name.includes('antigravity') ? AGENT_BRAND_HUES.antigravity
          : name.includes('gemini') ? AGENT_BRAND_HUES.gemini
            : name.includes('cursor') ? AGENT_BRAND_HUES.cursor
              : name.includes('copilot') ? AGENT_BRAND_HUES.copilot
                : name.includes('opencode') ? AGENT_BRAND_HUES.opencode
                  : name.includes('kimi') ? AGENT_BRAND_HUES.kimi
                    : name.includes('freehand') ? AGENT_BRAND_HUES.freehand
                      : null);
  if (known) return dark ? known.dark : known.light;

  const surface = normalizeHex6(theme?.chrome) ?? (dark ? '#141518' : '#eceef1');
  for (const candidate of [program?.tile, program?.color]) {
    const hex6 = normalizeHex6(candidate);
    if (hex6 && chromaSpan(hex6) >= 36 && contrastRatio(hex6, surface) >= 3.2) {
      return hex6;
    }
  }

  const fb = normalizeHex6(fallbackColor);
  if (fb) return fb;

  if (key && key !== 'agent' && key !== 'program' && key !== 'shell') {
    const token = SPACE_COLOR_TOKENS[hashIndex(key, SPACE_COLOR_TOKENS.length)];
    return normalizeHex6(theme?.[token]) ?? fallbackTable[token];
  }
  return normalizeHex6(theme?.ansi5) ?? fallbackTable.ansi5;
}

export function spaceRowStyle(color, theme, active = false) {
  const dark = isDarkTheme(theme);
  const hex6 = normalizeHex6(color) ?? normalizeHex6(theme?.accent) ?? (dark ? '#58a6ff' : '#155ec9');
  return {
    color: hex6,
    rowBg: active ? withAlpha(hex6, dark ? '20' : '18') : null,
    badgeBg: withAlpha(hex6, active ? (dark ? '38' : '2c') : (dark ? '22' : '1a')),
    badgeBorder: active ? withAlpha(hex6, dark ? '66' : '55') : withAlpha(hex6, dark ? '20' : '18'),
    iconColor: hex6,
    barColor: hex6,
    treeIconColor: active ? hex6 : withAlpha(hex6, dark ? 'cc' : 'b8'),
  };
}

export function agentBadgeStyle(color, theme, { focused = false, activeStatus = false } = {}) {
  const dark = isDarkTheme(theme);
  const hex6 = normalizeHex6(color) ?? normalizeHex6(theme?.accent) ?? (dark ? '#58a6ff' : '#155ec9');
  const lively = focused || activeStatus;
  return {
    color: hex6,
    bg: withAlpha(hex6, lively ? (dark ? '2e' : '22') : (dark ? '1a' : '12')),
    border: withAlpha(hex6, focused ? (dark ? '66' : '50') : lively ? (dark ? '3d' : '30') : (dark ? '24' : '1c')),
  };
}

export function activeTabAccentStyle(color, theme) {
  const dark = isDarkTheme(theme);
  const hex6 = normalizeHex6(color) ?? normalizeHex6(theme?.accent) ?? (dark ? '#58a6ff' : '#155ec9');
  return {
    color: hex6,
    border: withAlpha(hex6, dark ? '58' : '4c'),
    indicator: hex6,
  };
}
