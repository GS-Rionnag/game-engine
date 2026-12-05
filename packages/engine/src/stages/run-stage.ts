import type { AgentProvider, ProviderEvent } from "@ce/contracts";
import type { StageSpec } from "./registry";

export interface StageRunContext {
  signal?: AbortSignal;
  onEvent?: (e: ProviderEvent) => void;
  /** Overrides the registry defaults. */
  model?: string;
  timeoutMs?: number;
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
    systemPrompt: spec.instructions,
    prompt,
    output: spec.output,
    model: ctx.model ?? spec.model,
    timeoutMs: ctx.timeoutMs ?? spec.timeoutMs,
    ...(spec.tools !== undefined && { tools: spec.tools }),
    ...(ctx.signal !== undefined && { signal: ctx.signal }),
    ...(ctx.onEvent !== undefined && { onEvent: ctx.onEvent }),
  });
  return result.output;
}
