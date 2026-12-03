// Compute compact height and backgroundless icon metadata for the Spaces sidebar.
export const SPACES_HEADER_PX = 28;
export const SPACES_ROW_PX = 28;
export const SPACES_DIVIDER_PX = 12;
export const SPACES_PADDING_PX = 8;
export const SPACES_MIN_PX = 76;
export const SPACES_MAX_PX = 460;

const LEADING_EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u{200D}])/u;

export function compactSpacesHeight(itemCount, collapsed = false, dividerCount = 0) {
  const count = Math.max(1, Number(itemCount) || 0);
  const dividers = Math.max(0, Number(dividerCount) || 0);
  const perItem = collapsed ? 30 : SPACES_ROW_PX;
  const dividerExtra = collapsed ? 11 : SPACES_DIVIDER_PX;
  const desired = SPACES_HEADER_PX + count * perItem + dividers * dividerExtra + SPACES_PADDING_PX;
  return Math.max(SPACES_MIN_PX, Math.min(SPACES_MAX_PX, desired));
}

export function spaceLeadingEmoji(name) {
  return LEADING_EMOJI.exec(String(name ?? ''))?.[0] ?? null;
}

export function spaceDisplayName(name) {
  const raw = String(name ?? '');
  const emoji = spaceLeadingEmoji(raw);
  if (!emoji) return raw;
  const rest = raw.slice(emoji.length).trim();
  return rest || raw;
}

export function spaceIconSpec(space, gitInfo, tree) {
  if (tree) {
    return { kind: 'svg', path: 'mods/workspace-chrome/branch.svg', size: 13 };
  }
  const emoji = spaceLeadingEmoji(space?.name);
  if (emoji) {
    return { kind: 'emoji', glyph: emoji };
  }
  if (space?.name === '~') {
    return { kind: 'svg', path: 'mods/compact-spaces/space-home.svg', size: 14 };
  }
  if (gitInfo || space?.branch) {
    return { kind: 'svg', path: 'mods/compact-spaces/space-repo.svg', size: 14 };
  }
  return { kind: 'svg', path: 'mods/compact-spaces/space-folder.svg', size: 14 };
}
