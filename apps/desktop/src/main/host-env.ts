import type { KitPaths } from "./kit-paths";

/**
 * Environment handed to the engine utility process. Dev/test overrides (CE_CLAUDE_PATH, CE_CODEX_PATH,
 * FAKE_CLAUDE_*, FAKE_CODEX_*, the kit paths and the kit self-test switch), plus NODE_OPTIONS and
 * ELECTRON_RUN_AS_NODE as defence in depth, must never reach a packaged build's engine host. Names match
 * case-insensitively (Windows env). The paths main resolved (worlds, games, kit, esbuild binary) always win.
 */
const OVERRIDE_NAMES = new Set([
  "CE_CLAUDE_PATH",
  "CE_CODEX_PATH",
  "CE_GAMES_DIR",
  "CE_GAME_KIT_DIR",
  "CE_KIT_FLAVOR",
  "CE_KIT_SELFTEST",
  "ESBUILD_BINARY_PATH",
  "NODE_OPTIONS",
  "ELECTRON_RUN_AS_NODE",
]);
const OVERRIDE_PREFIXES = ["FAKE_CLAUDE_", "FAKE_CODEX_"];

function isCliOverride(name: string): boolean {
  const upper = name.toUpperCase();
  return OVERRIDE_NAMES.has(upper) || OVERRIDE_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

/** Kit variables main sets itself: an inherited copy in another letter case must not survive next to them. */
const KIT_VARS = ["CE_GAMES_DIR", "CE_GAME_KIT_DIR", "ESBUILD_BINARY_PATH"];

export function hostEnv(
  source: NodeJS.ProcessEnv,
  opts: { packaged: boolean; worldsDir: string; kit?: KitPaths },
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source };
  if (opts.packaged) {
    for (const name of Object.keys(env)) {
      if (isCliOverride(name)) delete env[name];
    }
  }
  env.CE_WORLDS_DIR = opts.worldsDir;
  if (opts.kit) {
    for (const name of Object.keys(env)) {
      if (KIT_VARS.includes(name.toUpperCase())) delete env[name];
    }
    env.CE_GAMES_DIR = opts.kit.gamesDir;
    env.CE_GAME_KIT_DIR = opts.kit.kitDir;
    env.ESBUILD_BINARY_PATH = opts.kit.esbuildBinary;
  }
  return env;
}
