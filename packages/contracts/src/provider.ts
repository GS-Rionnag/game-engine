import { z } from "zod";
import type { ProviderErrorKind, ProviderErrorShape } from "./errors";

export { ProviderErrorKind, ProviderErrorShape } from "./errors";

import type { StageId } from "./events";

export const ProviderId = z.enum(["claude", "codex"]);
export type ProviderId = z.infer<typeof ProviderId>;

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly detail?: string;
  readonly resetsAt?: number;

  constructor(kind: ProviderErrorKind, message: string, detail?: string, resetsAt?: number) {
    super(message);
    this.name = "ProviderError";
    this.kind = kind;
    if (detail !== undefined) this.detail = detail;
    if (resetsAt !== undefined) this.resetsAt = resetsAt;
  }

  toShape(): ProviderErrorShape {
    return {
      kind: this.kind,
      message: this.message,
      ...(this.detail !== undefined && { detail: this.detail }),
      ...(this.resetsAt !== undefined && { resetsAt: this.resetsAt }),
    };
  }
}

export const ProviderEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text-delta"), text: z.string() }),
  z.object({ type: z.literal("tool"), name: z.string() }),
  z.object({
    type: z.literal("rate-limit"),
    status: z.string(),
    window: z.string().optional(),
    utilization: z.number().optional(),
    resetsAt: z.number().optional(),
  }),
]);
export type ProviderEvent = z.infer<typeof ProviderEvent>;

export const ProviderStatus = z.object({
  installed: z.boolean(),
  version: z.string().optional(),
  signedIn: z.boolean().optional(),
  path: z.string().optional(),
});
export type ProviderStatus = z.infer<typeof ProviderStatus>;

/** The values `claude --permission-mode` accepts (taken from the CLI's own `--help`). */
export const PermissionMode = z.enum([
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "manual",
  "dontAsk",
  "plan",
]);
export type PermissionMode = z.infer<typeof PermissionMode>;

/** What the CLI reported it loaded, parsed from the stream's `system/init` line. */
export interface ProviderInit {
  /** Tool names, e.g. `["Read", "Skill", "StructuredOutput"]`. */
  tools: string[];
  /** Skill names; a plugin's skills are `<plugin>:<skill>`. Built-in skills are listed too. */
  skills: string[];
  /** Plugin names, built-in ones included (their `path` is `builtin`). */
  plugins: string[];
  /** MCP servers and their connection status (`connected`, `failed`, ...). */
  mcpServers: { name: string; status: string }[];
  model?: string;
}

export interface AgentRunRequest<T> {
  /**
   * The stage a run is reported under. `"bot"` is for Burrow bot runs (the bot type travels in `workKey`,
   * `bot-<type>`). It is deliberately not a `StageId`: adding it there would break the exhaustive
   * `StageId` records and switches in the build pipeline and the live-build view.
   */
  stage: StageId | "bot";
  systemPrompt: string;
  prompt: string;
  files?: Record<string, string>;
  /**
   * Additive: a stable cache key (e.g. the stage id; lowercase letters, digits and hyphens). Runs
   * that share it use the same working directory so the provider's prompt cache can hit.
   */
  workKey?: string;
  output: z.ZodType<T>;
  model?: string;
  tools?: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (e: ProviderEvent) => void;
  /** Additive: called for every non-blank stdout line the provider emits, heartbeats included. */
  onActivity?: () => void;
  /** Additive: called once, as soon as the child process has a pid (`startedAt` is epoch ms). */
  onSpawn?: (pid: number, startedAt: number) => void;
  /**
   * Additive: live content. Called with the growth of each STRING field of the structured output as the model
   * writes it (`fieldPath` like `dialogue.nodes[2].text`; keys, numbers and booleans never appear). Batched to at
   * most one call per field per `progressIntervalMs`. The text is provisional: the CLI retries invalid output as a
   * new attempt, which is signalled by `onProgress("", "")` (empty `fieldPath`): clear everything received so far.
   * Only the Claude provider emits progress; the final result is still the validated `output`.
   */
  onProgress?: (fieldPath: string, textDelta: string) => void;
  /** Additive: minimum ms between `onProgress` calls for one field (default 50). */
  progressIntervalMs?: number;
  /** Additive: per-run cap on agent turns (`--max-turns`). */
  maxTurns?: number;
  /** Additive: per-run spend cap in USD (`--max-budget-usd`). */
  maxBudgetUsd?: number;
  /** Additive: plugin directories to load for this run only (`--plugin-dir`, once each). */
  pluginDirs?: string[];
  /** Additive: permission rules that auto-allow tools (`--allowedTools`), e.g. `Skill(planner:*)`. */
  allowedTools?: string[];
  /** Additive: `--permission-mode`. With `dontAsk`, tools not in `allowedTools` are denied. */
  permissionMode?: PermissionMode;
  /**
   * Additive: `--setting-sources`. Unset keeps the provider's default, `""` (load no user, project or local
   * settings); `""` is passed explicitly as an empty argument.
   */
  settingSources?: string;
  /** Additive: `--strict-mcp-config` (default on, as before); `false` lets the CLI read other MCP configs too. */
  strictMcpConfig?: boolean;
  /**
   * Additive: MCP servers for this run. The provider writes them to a temp JSON file (`{"mcpServers": ...}`),
   * passes it with `--mcp-config`, and deletes it when the run ends. Header values are redacted from errors.
   * Each server `url` must be `http:` on 127.0.0.1, ::1 or localhost, without userinfo; the provider rejects anything else
   * before writing the file.
   */
  mcpConfig?: {
    servers: Record<string, { type: "http"; url: string; headers?: Record<string, string> }>;
  };
  /** Additive: extra environment for this run, merged like account env (the same deny rules apply). */
  env?: Record<string, string>;
  /** Additive: called with what the CLI reports it loaded, for each `system/init` line (normally once). */
  onInit?: (init: ProviderInit) => void;
}

export interface AgentRunResult<T> {
  output: T;
  costUsd?: number;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    /** Additive: prompt tokens served from the provider's cache. */
    cacheReadTokens?: number;
    /** Additive: prompt tokens written to the provider's cache. */
    cacheCreationTokens?: number;
  };
  durationMs: number;
}

export interface AgentProvider {
  readonly id: ProviderId;
  detect(): Promise<ProviderStatus>;
  run<T>(req: AgentRunRequest<T>): Promise<AgentRunResult<T>>;
}
