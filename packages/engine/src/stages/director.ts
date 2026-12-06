import type { AgentProvider, DatasetWorld, WorldPack } from "@ce/contracts";
import { DirectorOutput, ProviderError } from "@ce/contracts";
import { indexWorld, worldSummary } from "@ce/world";
import { stageSpec } from "./registry";
import { runStage, type StageRunContext } from "./run-stage";
import { createWorldView, type WorldView } from "./world-view";

export { DirectorOutput };
export const directorInstructions: string = stageSpec("director").instructions;

/**
 * Cap on the dataset world summary the Director sees. The Director only names options and
 * optionally features a few entities, so it needs the roster, not the whole world: 8000 chars
 * (about 2k tokens) keeps the prompt small while the summary lists characters first, then
 * places and objects, whole lines only, with "… (+N more)" when it is cut.
 */
export const DIRECTOR_SUMMARY_MAX_CHARS = 8000;

export type DirectorInput = { prompt: string } & (
  | { world: WorldPack; dataset?: undefined }
  /** When `dataset` is set the stage uses only the dataset (slugs) and ignores `world`. */
  | { dataset: DatasetWorld; world?: WorldPack }
);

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

/** Same check on the dataset: unknown (or legacy) ids and non character/place/object kinds. */
function validateDirectorDataset(out: DirectorOutput, view: WorldView): string[] {
  const problems: string[] = [];
  for (const id of out.featured ?? []) {
    const kind = view.kindOf(id);
    if (kind === undefined) problems.push(`featured: "${id}" does not exist in the world`);
    else if (kind !== "character" && kind !== "place" && kind !== "object")
      problems.push(`featured: "${id}" is a ${kind}; feature only characters, places or objects`);
  }
  return problems;
}

export async function runDirector(
  provider: AgentProvider,
  input: DirectorInput,
  ctx: StageRunContext = {},
): Promise<DirectorOutput> {
  const spec = stageSpec("director");
  let summary: string;
  let validate: (out: DirectorOutput) => string[];
  if (input.dataset) {
    const view = createWorldView(input.dataset);
    summary = view.summary(DIRECTOR_SUMMARY_MAX_CHARS);
    validate = (out) => validateDirectorDataset(out, view);
  } else {
    const world = input.world;
    summary = worldSummary(world);
    validate = (out) => validateDirector(out, world);
  }
  const prompt = `# World summary\n\n${summary}\n\n# Game request\n\n${input.prompt}`;
  const first = await runStage(provider, spec, prompt, ctx);
  const problems = validate(first);
  if (problems.length === 0) return first;

  const retryPrompt = `${prompt}\n\n# Problems with your previous answer\n\nFix every one of these and answer again, using only ids from the world summary:\n${problems.map((p) => `- ${p}`).join("\n")}`;
  const second = await runStage(provider, spec, retryPrompt, ctx);
  const remaining = validate(second);
  if (remaining.length === 0) return second;
  throw new ProviderError("bad-output", remaining.join("; "), remaining.join("\n"));
}
