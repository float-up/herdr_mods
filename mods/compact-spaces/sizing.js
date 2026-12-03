// Compute compact height for the Spaces sidebar block so Agents sits right below it.
export const SPACES_HEADER_PX = 26;
export const SPACES_ROW_PX = 26;
export const SPACES_PADDING_PX = 6;
export const SPACES_MIN_PX = 76;
export const SPACES_MAX_PX = 440;

export function compactSpacesHeight(itemCount, collapsed = false) {
  const count = Math.max(1, Number(itemCount) || 0);
  const perItem = collapsed ? 30 : SPACES_ROW_PX;
  const desired = SPACES_HEADER_PX + count * perItem + SPACES_PADDING_PX;
  return Math.max(SPACES_MIN_PX, Math.min(SPACES_MAX_PX, desired));
}
