import type { AgentProvider } from "@ce/contracts";
import { DirectorOutput } from "@ce/contracts";
import { stageSpec } from "./registry";
import { runStage, type StageRunContext } from "./run-stage";

export { DirectorOutput };
export const directorInstructions: string = stageSpec("director").instructions;

export function runDirector(
  provider: AgentProvider,
  input: { prompt: string; worldSummary: string },
  ctx: StageRunContext = {},
): Promise<DirectorOutput> {
  return runStage(
    provider,
    stageSpec("director"),
    `# World summary\n\n${input.worldSummary}\n\n# Game request\n\n${input.prompt}`,
    ctx,
  );
}
