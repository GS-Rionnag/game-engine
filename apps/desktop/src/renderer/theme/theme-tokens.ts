import { type ResolvedTheme, readThemeTokens } from "./themes";

/**
 * Computed token values for `mode`, to post to the player frame. Reads the live document; when `mode`
 * is not the active theme it briefly sets data-theme, reads, and restores (synchronous, so it never paints).
 */
export function getThemeTokens(mode: ResolvedTheme): Record<string, string> {
  const root = document.documentElement;
  const previous = root.dataset.theme;
  if (previous !== mode) root.dataset.theme = mode;
  try {
    const style = getComputedStyle(root);
    return readThemeTokens((name) => style.getPropertyValue(name));
  } finally {
    if (previous === undefined) delete root.dataset.theme;
    else root.dataset.theme = previous;
  }
}
