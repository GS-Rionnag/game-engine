import type { PermissionMode } from "@ce/contracts";

/**
 * Bot-run CLI settings, **confirmed by the S1 real-CLI spike** (`research/2026-12-07-m12-r-spike.md`, CLI 2.1.337):
 * - `env.MCP_TIMEOUT` bounds the MCP server's startup (W0 row 3).
 * - `env.MCP_TOOL_TIMEOUT` and the per-server `timeout` key (`mcpServerTimeoutMs`) both let a tool call run past the
 *   CLI's 60 s default (S1 row 3); both are set, belt and braces. They exceed `build_check`'s 120 s + the 30 s queue
 *   wait.
 * The required flags (`--setting-sources ""`, `--disable-slash-commands`, `--exclude-dynamic-system-prompt-sections`)
 * are not settings: `buildClaudeArgs` always passes them.
 */
export const CLI_RUN_SETTINGS = {
  env: { MCP_TIMEOUT: "10000", MCP_TOOL_TIMEOUT: "180000" },
  mcpServerTimeoutMs: 180_000,
} as const;

export interface ClaudeArgsOptions {
  jsonSchema: object;
  model?: string;
  /**
   * The appended system prompt as text (`--append-system-prompt`). Small prompts only: Windows refuses a command line
   * past ~32,000 chars (S1 row 11). Ignored when `systemPromptFile` is given.
   */
  systemPrompt?: string;
  /** A file holding the appended system prompt (`--append-system-prompt-file`); what the adapter always uses. */
  systemPromptFile?: string;
  tools?: string[];
  maxTurns?: number;
  maxBudgetUsd?: number;
  /** `--plugin-dir`, once per directory. */
  pluginDirs?: string[];
  /** `--allowedTools` (one comma-joined value); omitted when empty. */
  allowedTools?: string[];
  permissionMode?: PermissionMode;
  /** Default `""` (no settings sources). An empty string is passed as its own argument. */
  settingSources?: string;
  /** Default true. */
  strictMcpConfig?: boolean;
  /** Path of the MCP config file (never its contents, which may hold a token). */
  mcpConfigPath?: string;
}

/**
 * Builds the `claude` CLI arguments. The prompt itself goes over stdin. Never passes `--bare`. Every run gets
 * `--setting-sources` (default `""`, which is what keeps the user's CLAUDE.md files and config-dir skills out, S1 row
 * 2b), `--disable-slash-commands` (no bundled skills or commands) and `--exclude-dynamic-system-prompt-sections` (no
 * cwd/env/date in the system prompt, so the appended text caches across runs, S1 row 6).
 */
export function buildClaudeArgs(opts: ClaudeArgsOptions): string[] {
  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--json-schema",
    JSON.stringify(opts.jsonSchema),
    "--tools",
    opts.tools && opts.tools.length > 0 ? opts.tools.join(",") : "",
    "--setting-sources",
    opts.settingSources ?? "",
    "--no-session-persistence",
    ...(opts.systemPromptFile !== undefined
      ? ["--append-system-prompt-file", opts.systemPromptFile]
      : ["--append-system-prompt", opts.systemPrompt ?? ""]),
    "--disable-slash-commands",
    "--exclude-dynamic-system-prompt-sections",
  ];
  if (opts.strictMcpConfig !== false) args.push("--strict-mcp-config");
  if (opts.model !== undefined) args.push("--model", opts.model);
  if (opts.maxTurns !== undefined) args.push("--max-turns", String(opts.maxTurns));
  if (opts.maxBudgetUsd !== undefined) args.push("--max-budget-usd", String(opts.maxBudgetUsd));
  for (const dir of opts.pluginDirs ?? []) args.push("--plugin-dir", dir);
  if (opts.allowedTools !== undefined && opts.allowedTools.length > 0) {
    args.push("--allowedTools", opts.allowedTools.join(","));
  }
  if (opts.permissionMode !== undefined) args.push("--permission-mode", opts.permissionMode);
  if (opts.mcpConfigPath !== undefined) args.push("--mcp-config", opts.mcpConfigPath);
  return args;
}
