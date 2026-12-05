import { readFileSync } from "node:fs";
import type { AgentProvider, ProviderEvent } from "@ce/contracts";
import { z } from "zod";

const Question = z.object({
  id: z.string(),
  text: z.string(),
  options: z.array(z.string()).min(2).max(4),
  default: z.string(),
});

export const DirectorOutput = z.object({
  gameType: z.enum(["mystery", "explore"]),
  title: z.string(),
  questions: z
    .array(
      // `refine` is not representable in JSON Schema, so the CLI schema is unaffected;
      // it only rejects a default that is not one of the options after the model answers.
      Question.refine((q) => q.options.includes(q.default), {
        message: "default must be one of the options",
      }),
    )
    .min(3)
    .max(5),
});
export type DirectorOutput = z.infer<typeof DirectorOutput>;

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
