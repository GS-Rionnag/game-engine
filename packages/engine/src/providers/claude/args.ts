import type { PermissionMode } from "@ce/contracts";

export interface ClaudeArgsOptions {
  jsonSchema: object;
  model?: string;
  systemPrompt: string;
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

/** Builds the `claude` CLI arguments. The prompt itself goes over stdin. Never passes `--bare`. */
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
    "--append-system-prompt",
    opts.systemPrompt,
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
