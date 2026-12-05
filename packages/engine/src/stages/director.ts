import { readFileSync } from "node:fs";
import { type AgentProvider, DirectorOutput, type ProviderEvent } from "@ce/contracts";

export { DirectorOutput };

// TODO(bundling): this reads director.md from disk next to this module, which only works when
// the engine runs as unbundled Node/tsx. When the engine is bundled for Electron, replace this
// with a Vite `?raw` import (`import md from "./director.md?raw"`) or copy the file next to the bundle.
export const directorInstructions: string = readFileSync(
  new URL("./director.md", import.meta.url),
  "utf8",
);

export interface DirectorContext {
  signal?: AbortSignal;
  onEvent?: (e: ProviderEvent) => void;
  model?: string;
  timeoutMs?: number;
}

export async function runDirector(
  provider: AgentProvider,
  input: { prompt: string; worldSummary: string },
  ctx: DirectorContext = {},
): Promise<DirectorOutput> {
  const result = await provider.run({
    stage: "director",
    systemPrompt: directorInstructions,
    prompt: `# World summary\n\n${input.worldSummary}\n\n# Game request\n\n${input.prompt}`,
    output: DirectorOutput,
    ...(ctx.signal !== undefined && { signal: ctx.signal }),
    ...(ctx.onEvent !== undefined && { onEvent: ctx.onEvent }),
    ...(ctx.model !== undefined && { model: ctx.model }),
    ...(ctx.timeoutMs !== undefined && { timeoutMs: ctx.timeoutMs }),
  });
  return result.output;
}
