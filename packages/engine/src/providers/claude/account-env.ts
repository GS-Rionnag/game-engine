import { isDeniedAccountEnvName } from "@ce/contracts";

const isWin = process.platform === "win32";

/** These come only from the account's own env, never from the process env. */
const ACCOUNT_ONLY_PREFIXES = ["ANTHROPIC_", "CLAUDE_CODE_USE_"];
const CONFIG_DIR = "CLAUDE_CONFIG_DIR";

export interface AccountEnvInput {
  env: Record<string, string>;
  configDir?: string | undefined;
}

/**
 * The child's environment for one account. Pure: `base` is the allowlisted process env and is never
 * mutated. Account env goes on top; denied names are dropped silently (the UI validated them already,
 * so a spawn must not throw); `ANTHROPIC_*` / `CLAUDE_CODE_USE_*` survive only when the account set
 * them; `CLAUDE_CONFIG_DIR` comes from `configDir` alone and is omitted otherwise, because an empty
 * value reads as signed out. Names compare case-insensitively on Windows, where env names are.
 */
export function mergeAccountEnv(
  base: NodeJS.ProcessEnv,
  account: AccountEnvInput,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (upper === CONFIG_DIR) continue;
    if (ACCOUNT_ONLY_PREFIXES.some((p) => upper.startsWith(p))) continue;
    out[key] = value;
  }

  for (const [key, value] of Object.entries(account.env)) {
    if (isDeniedAccountEnvName(key) !== undefined) continue;
    set(out, key, value);
  }

  if (account.configDir !== undefined && account.configDir !== "") {
    set(out, CONFIG_DIR, account.configDir);
  }
  return out;
}

/** Sets a key; on Windows first removes any key that differs only in case, so none is duplicated. */
function set(env: NodeJS.ProcessEnv, key: string, value: string): void {
  if (isWin) {
    const upper = key.toUpperCase();
    for (const existing of Object.keys(env)) {
      if (existing !== key && existing.toUpperCase() === upper) delete env[existing];
    }
  }
  env[key] = value;
}
