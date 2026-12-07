// `npm run kit:install`: the one pinned, networked engine install, into tools/game-kit/ only.
//
// `npm run` hands every config value it read to the scripts it runs as `npm_config_*` environment variables, so a
// user-level `.npmrc` `allow-scripts` reaches the inner `npm ci` as if passed on its command line, and npm >= 11.17
// refuses that in a project-scoped install (EALLOWSCRIPTS). This wrapper drops those inherited keys, then runs the
// install with scripts off; nothing else changes.
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** `npm_config_*` keys npm refuses to take from the command line or the environment in a project install. */
const REFUSED = new Set(["allow_scripts", "allow-scripts"]);

/** A copy of `env` without the inherited npm config keys a project-scoped install refuses (any letter case). */
export function scrubEnv(env) {
  const out = {};
  for (const [name, value] of Object.entries(env)) {
    const m = /^npm_config_(.+)$/i.exec(name);
    if (m && REFUSED.has(m[1].toLowerCase())) continue;
    out[name] = value;
  }
  return out;
}

/** The install's argv (after `npm`). */
export const INSTALL_ARGS = [
  "ci",
  "--prefix",
  "tools/game-kit",
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
];

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  // One command line of fixed words (no user input): the shell finds npm (npm.cmd on Windows).
  const r = spawnSync(`npm ${INSTALL_ARGS.join(" ")}`, {
    cwd: repo,
    stdio: "inherit",
    shell: true,
    env: scrubEnv(process.env),
  });
  process.exit(r.status ?? 1);
}
