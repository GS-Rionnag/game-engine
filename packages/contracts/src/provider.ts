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

export interface AgentRunRequest<T> {
  stage: StageId;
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
