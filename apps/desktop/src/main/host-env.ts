/**
 * Environment handed to the engine utility process. Dev/test CLI overrides
 * (CE_CLAUDE_PATH, CE_CODEX_PATH, FAKE_CLAUDE_*, FAKE_CODEX_*), plus NODE_OPTIONS and
 * ELECTRON_RUN_AS_NODE as defence in depth, must never reach
 * a packaged build's engine host. Names match case-insensitively (Windows env).
 */
const OVERRIDE_NAMES = new Set([
  "CE_CLAUDE_PATH",
  "CE_CODEX_PATH",
  "NODE_OPTIONS",
  "ELECTRON_RUN_AS_NODE",
]);
const OVERRIDE_PREFIXES = ["FAKE_CLAUDE_", "FAKE_CODEX_"];

function isCliOverride(name: string): boolean {
  const upper = name.toUpperCase();
  return OVERRIDE_NAMES.has(upper) || OVERRIDE_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

export function hostEnv(
  source: NodeJS.ProcessEnv,
  opts: { packaged: boolean; worldsDir: string },
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source };
  if (opts.packaged) {
    for (const name of Object.keys(env)) {
      if (isCliOverride(name)) delete env[name];
    }
  }
  env.CE_WORLDS_DIR = opts.worldsDir;
  return env;
}
