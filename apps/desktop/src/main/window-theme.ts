import type { Settings } from "@ce/contracts";

/** `--ce-canvas` of each theme (renderer/theme/tokens.css; a test keeps them in sync). */
const CANVAS = { light: "#e9ece8", dark: "#121726" } as const;

/** BrowserWindow background for a theme setting, so a window never flashes the wrong colour. */
export function windowBackground(theme: Settings["theme"], systemDark: boolean): string {
  const resolved = theme === "system" ? (systemDark ? "dark" : "light") : theme;
  return CANVAS[resolved];
}
