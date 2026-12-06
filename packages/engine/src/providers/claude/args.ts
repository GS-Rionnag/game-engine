export interface ClaudeArgsOptions {
  jsonSchema: object;
  model?: string;
  systemPrompt: string;
  tools?: string[];
  maxTurns?: number;
  maxBudgetUsd?: number;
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
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--no-session-persistence",
    "--append-system-prompt",
    opts.systemPrompt,
  ];
  if (opts.model !== undefined) args.push("--model", opts.model);
  if (opts.maxTurns !== undefined) args.push("--max-turns", String(opts.maxTurns));
  if (opts.maxBudgetUsd !== undefined) args.push("--max-budget-usd", String(opts.maxBudgetUsd));
  return args;
}
