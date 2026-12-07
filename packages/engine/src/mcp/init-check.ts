/**
 * The startup check for a bot run (WO12.W3, Phase W §1.8). The executor calls it with the CLI's `system/init` report;
 * on failure it aborts the run (`ProviderError("exited", …)`, a crash retry). It passes only when:
 *
 * 1. `mcpServers` is exactly one server, named `ce`, with status `connected`. `pending` (a hung server, W0 row 3),
 *    `failed` and `needs-auth` fail, and so does any second server (a plugin's or the user's).
 * 2. The `mcp__*` tools in `init.tools` are exactly the session's tools (a plugin's MCP tool fails it).
 * 3. Every other tool is in `allowedBuiltins` (catches `WebFetch`, `WebSearch`, `Bash`). A bot run passes
 *    `BOT_ALLOWED_BUILTINS`: only `StructuredOutput`, which the CLI always lists with `--json-schema` (S1 row 4).
 * 4. No plugin other than the CLI's builtin ones (`nonBuiltinPlugins` empty; S1 row 2c: builtin plugins are always
 *    listed and add no skills or commands), and no skills or slash commands at all (S1 row 2b: with the app's flags
 *    both lists are empty; anything there leaked in from the config dir or a plugin).
 *
 * **Clause 3 is not the guarantee.** W0 row 8: with the app's scrubbed env, `init.tools` lists only `mcp__*` tools even
 * when built-ins exist, so the clause is vacuous there. The guarantee that a bot has no `Bash`/`WebFetch` comes from
 * always passing `--tools` (the session's `runOptions().tools`, `[]` → `--tools ""`) and from an e2e run that asks the
 * model to call `Bash` and expects it to be missing. The clause stays as a second wall for envs that do list them.
 */
import type { ProviderInit } from "@ce/contracts";
import { MCP_SERVER_NAME } from "./registry";

/** What the checks read of `system/init` (the adapter always reports every field). */
type InitReport = Pick<
  ProviderInit,
  "tools" | "mcpServers" | "nonBuiltinPlugins" | "slashCommands"
> &
  Partial<Pick<ProviderInit, "skills">>;

/** The only built-in a bot run's `init.tools` may list: the CLI's synthetic structured-output tool (S1 row 4). */
export const BOT_ALLOWED_BUILTINS = ["StructuredOutput"] as const;

/** Names from the CLI are shown clipped: they are not ours. */
const clip = (s: string): string => JSON.stringify(s.length > 64 ? `${s.slice(0, 64)}…` : s);

export function checkMcpInit(
  init: InitReport,
  session: { toolPermissions(): readonly string[] },
  allowedBuiltins: readonly string[],
): { ok: true } | { ok: false; reason: string } {
  const servers = init.mcpServers;
  if (servers.length !== 1) {
    const names = servers.slice(0, 5).map((s) => clip(s.name));
    return {
      ok: false,
      reason: `expected exactly one MCP server "${MCP_SERVER_NAME}", got ${servers.length}${names.length > 0 ? ` (${names.join(", ")})` : ""}`,
    };
  }
  const [only] = servers;
  if (only === undefined || only.name !== MCP_SERVER_NAME) {
    return { ok: false, reason: `unexpected MCP server ${clip(only?.name ?? "")}` };
  }
  if (only.status !== "connected") {
    return { ok: false, reason: `MCP server "${MCP_SERVER_NAME}" is ${clip(only.status)}` };
  }

  const expected = new Set(session.toolPermissions());
  const mcp = init.tools.filter((t) => t.startsWith("mcp__"));
  const extra = mcp.filter((t) => !expected.has(t));
  if (extra.length > 0) {
    return { ok: false, reason: `unexpected MCP tools: ${extra.slice(0, 5).map(clip).join(", ")}` };
  }
  const listed = new Set(mcp);
  const missing = [...expected].filter((t) => !listed.has(t));
  if (missing.length > 0) {
    return { ok: false, reason: `MCP tools not loaded: ${missing.slice(0, 5).join(", ")}` };
  }

  const leak = leakCheck(init);
  if (leak !== null) return { ok: false, reason: leak };
  const plugins = init.nonBuiltinPlugins ?? [];
  if (plugins.length > 0) {
    return {
      ok: false,
      reason: `plugins not allowed for a bot: ${plugins.slice(0, 5).map(clip).join(", ")}`,
    };
  }

  const allowed = new Set(allowedBuiltins);
  const builtins = init.tools.filter((t) => !t.startsWith("mcp__") && !allowed.has(t));
  if (builtins.length > 0) {
    return {
      ok: false,
      reason: `tools not allowed for a bot: ${builtins.slice(0, 5).map(clip).join(", ")}`,
    };
  }
  return { ok: true };
}

/** Skills and slash commands must be absent (S1 row 2b). */
function leakCheck(init: InitReport): string | null {
  const skills = init.skills ?? [];
  if (skills.length > 0) {
    return `skills not allowed for a bot: ${skills.slice(0, 5).map(clip).join(", ")}`;
  }
  const commands = init.slashCommands ?? [];
  if (commands.length > 0) {
    return `slash commands not allowed for a bot: ${commands.slice(0, 5).map(clip).join(", ")}`;
  }
  return null;
}

/**
 * The startup check for a run with **no** MCP server (the Director, A8): no server at all, no tool but
 * `StructuredOutput`, no non-builtin plugin, no skill and no slash command.
 */
export function checkNoToolInit(init: InitReport): { ok: true } | { ok: false; reason: string } {
  if (init.mcpServers.length > 0) {
    return {
      ok: false,
      reason: `no MCP server expected, got ${init.mcpServers
        .slice(0, 5)
        .map((s) => clip(s.name))
        .join(", ")}`,
    };
  }
  const allowed = new Set<string>(BOT_ALLOWED_BUILTINS);
  const extra = init.tools.filter((t) => !allowed.has(t));
  if (extra.length > 0) {
    return { ok: false, reason: `tools not allowed: ${extra.slice(0, 5).map(clip).join(", ")}` };
  }
  const leak = leakCheck(init);
  if (leak !== null) return { ok: false, reason: leak };
  const plugins = init.nonBuiltinPlugins ?? [];
  if (plugins.length > 0) {
    return {
      ok: false,
      reason: `plugins not allowed: ${plugins.slice(0, 5).map(clip).join(", ")}`,
    };
  }
  return { ok: true };
}
