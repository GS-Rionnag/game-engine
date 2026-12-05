import type { AgentProvider, WorldPack } from "@ce/contracts";
import { DirectorOutput, ProviderError } from "@ce/contracts";
import { indexWorld, worldSummary } from "@ce/world";
import { stageSpec } from "./registry";
import { runStage, type StageRunContext } from "./run-stage";

export { DirectorOutput };
export const directorInstructions: string = stageSpec("director").instructions;

/** Problems with the Director's `featured` ids, as readable lines; empty when valid. */
function validateDirector(out: DirectorOutput, world: WorldPack): string[] {
  const index = indexWorld(world);
  const problems: string[] = [];
  for (const id of out.featured ?? []) {
    const kind = index.kindOf(id);
    if (kind === undefined) problems.push(`featured: "${id}" does not exist in the world`);
    else if (kind === "event" || kind === "rule")
      problems.push(`featured: "${id}" is a ${kind}; feature only characters, places or objects`);
  }
  return problems;
}

export async function runDirector(
  provider: AgentProvider,
  input: { prompt: string; world: WorldPack },
  ctx: StageRunContext = {},
): Promise<DirectorOutput> {
  const spec = stageSpec("director");
  const prompt = `# World summary\n\n${worldSummary(input.world)}\n\n# Game request\n\n${input.prompt}`;
  const first = await runStage(provider, spec, prompt, ctx);
  const problems = validateDirector(first, input.world);
  if (problems.length === 0) return first;

  const retryPrompt = `${prompt}\n\n# Problems with your previous answer\n\nFix every one of these and answer again, using only ids from the world summary:\n${problems.map((p) => `- ${p}`).join("\n")}`;
  const second = await runStage(provider, spec, retryPrompt, ctx);
  const remaining = validateDirector(second, input.world);
  if (remaining.length === 0) return second;
  throw new ProviderError("bad-output", remaining.join("; "), remaining.join("\n"));
}
