import type { AgentProvider, AgentRunResult, ProviderEvent, StageId } from "@ce/contracts";
import type { StageSpec } from "./spec";

export interface StageRunContext {
  signal?: AbortSignal;
  onEvent?: (e: ProviderEvent) => void;
  /** Overrides the registry defaults. */
  model?: string;
  timeoutMs?: number;
  /** Called after each successful call with its cost, duration and token counts (incl. cache). */
  onUsage?: (u: StageUsage) => void;
}

/** What one provider call cost; `usage` carries the cache read/creation tokens when reported. */
export interface StageUsage {
  stage: StageId;
  costUsd?: number;
  durationMs: number;
  usage?: AgentRunResult<unknown>["usage"];
}

/** Runs one agent stage: instructions, schema, model and timeout come from its registry spec. */
export async function runStage<T>(
  provider: AgentProvider,
  spec: StageSpec<T>,
  prompt: string,
  ctx: StageRunContext = {},
): Promise<T> {
  const result = await provider.run({
    stage: spec.id,
    // A stable per-stage working dir lets the provider's prompt cache hit across calls.
    workKey: spec.id,
    systemPrompt: spec.instructions,
    prompt,
    output: spec.output,
    model: ctx.model ?? spec.model,
    timeoutMs: ctx.timeoutMs ?? spec.timeoutMs,
    ...(spec.tools !== undefined && { tools: spec.tools }),
    ...(ctx.signal !== undefined && { signal: ctx.signal }),
    ...(ctx.onEvent !== undefined && { onEvent: ctx.onEvent }),
  });
  ctx.onUsage?.({
    stage: spec.id,
    ...(result.costUsd !== undefined && { costUsd: result.costUsd }),
    durationMs: result.durationMs,
    ...(result.usage !== undefined && { usage: result.usage }),
  });
  return result.output;
}
