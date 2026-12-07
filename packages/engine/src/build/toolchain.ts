import { KIT_TARGETS, type Target } from "@ce/game-kit";

/**
 * The build toolchain the engine is written against (Phase W+T §1.23). Exact versions: the kit manifest must name the
 * same ones, and the esbuild binary is pinned by sha256 per packaging target in that manifest.
 */
export const ESBUILD_VERSION = "0.28.2";
export const TYPESCRIPT_VERSION = "6.0.3";
/** Bumped whenever a lint rule changes what it reports, so the project key (and the build gate) moves with it. */
export const LINT_VERSION = "ce-lint-1";

/** Electron 45.6.1 ships Chromium 156 (b0 render spike); game bundles target exactly that. */
export const BROWSER_TARGET = "chrome156";
/** `import.meta.url` in a game bundle: Three only needs an absolute base, and the game never fetches it. */
export const GAME_BASE_URL = "https://game.invalid/";

/** This host's packaging target, or null when the kit pins no esbuild binary for it. */
export function currentTarget(
  platform: string = process.platform,
  arch: string = process.arch,
): Target | null {
  const t = `${platform}-${arch}`;
  return (KIT_TARGETS as readonly string[]).includes(t) ? (t as Target) : null;
}
