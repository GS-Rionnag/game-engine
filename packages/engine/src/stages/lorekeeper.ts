/// <reference path="./md-raw.d.ts" />
import {
  type AgentProvider,
  type DatasetWorld,
  type DirectorOutput,
  LorekeeperOutput,
  ProviderError,
} from "@ce/contracts";
import lorekeeperInstructions from "./lorekeeper.md?raw";
import { runStage, type StageRunContext } from "./run-stage";
import type { StageSpec } from "./spec";
import { createWorldView, type WorldCard, type WorldKind, type WorldView } from "./world-view";

export { LorekeeperOutput };

export const lorekeeperSpec: StageSpec<LorekeeperOutput> = {
  id: "lorekeeper",
  instructions: lorekeeperInstructions,
  output: LorekeeperOutput,
  model: "haiku",
  timeoutMs: 90_000,
};

/**
 * Cap on the gist section of the dataset prompt. The roster (every pickable slug, never cut) is
 * what keeps picks valid; gists only add colour for a subset, so they get a bounded budget:
 * 4000 chars (~1k tokens, about 20 gist lines) on top of a roster of ~130 entities (~3k chars).
 */
export const LOREKEEPER_GIST_MAX_CHARS = 4000;

/** How many of the best-connected characters get a gist after the player and named entities. */
const GIST_TOP_CHARACTERS = 8;

interface LorekeeperInputBase {
  prompt: string;
  director: DirectorOutput;
  answers: { questionId: string; answer: string }[];
}

export type LorekeeperInput = LorekeeperInputBase & { dataset: DatasetWorld };

/** Everything wrong with the picks (slugs); empty when valid. `rules` is ignored. */
function validateLorekeeper(out: LorekeeperOutput, view: WorldView): string[] {
  const problems: string[] = [];
  const lists = [
    ["characters", "character", out.characters],
    ["places", "place", out.places],
    ["objects", "object", out.objects],
  ] as const;
  const seen = new Set<string>();
  for (const [list, kind, picks] of lists) {
    for (const { id } of picks) {
      const actual = view.kindOf(id);
      if (actual === undefined) problems.push(`${list}: "${id}" does not exist in the world`);
      else if (actual !== kind)
        problems.push(`${list}: "${id}" is a ${actual}, not a ${kind}; put it in the right list`);
      if (seen.has(id)) problems.push(`${list}: "${id}" is listed more than once`);
      seen.add(id);
    }
  }
  const player = view.defaultPlayer;
  const suspects = new Set(
    out.characters
      .filter((c) => c.id !== player && view.kindOf(c.id) === "character")
      .map((c) => c.id),
  );
  if (suspects.size < 3)
    problems.push(
      player === undefined
        ? "characters: need at least 3 characters"
        : `characters: need at least 3 characters other than ${player}`,
    );
  const rooms = new Set(out.places.filter((p) => view.kindOf(p.id) === "place").map((p) => p.id));
  if (rooms.size < 2) problems.push("places: need at least 2 valid places");
  return problems;
}

const ROSTER_KINDS: [WorldKind, string][] = [
  ["character", "Characters"],
  ["place", "Places (landmarks first)"],
  ["object", "Objects"],
  ["event", "Events (context only, never picks)"],
];

/** One line per pickable entity, `slug: Name (kind)`, grouped by kind. Never truncated. */
function buildRoster(view: WorldView): string {
  const out: string[] = [];
  for (const [kind, title] of ROSTER_KINDS) {
    let cards = view.cards(kind);
    if (kind === "place")
      cards = [
        ...cards.filter((c) => c.type === "landmark"),
        ...cards.filter((c) => c.type !== "landmark"),
      ];
    if (cards.length === 0) continue;
    out.push(`## ${title}`, ...cards.map((c) => `${c.slug}: ${c.name} (${c.kind})`));
  }
  return out.join("\n");
}

/**
 * Gists for a bounded subset, in priority order: the default player, entities whose name the
 * request or answers mention, then the best-connected characters. Whole lines, within `maxChars`.
 */
function buildGists(input: LorekeeperInputBase, dataset: DatasetWorld, view: WorldView): string {
  const text = [input.prompt, ...input.answers.map((a) => a.answer)].join("\n").toLowerCase();
  const degree = new Map<string, number>();
  for (const r of dataset.relationships) {
    degree.set(r.fromSlug, (degree.get(r.fromSlug) ?? 0) + 1);
    degree.set(r.toSlug, (degree.get(r.toSlug) ?? 0) + 1);
  }
  const pickable = view.cards().filter((c) => ROSTER_KINDS.some(([k]) => k === c.kind));
  const ordered: WorldCard[] = [];
  const add = (c: WorldCard | undefined) => {
    if (c && !ordered.includes(c)) ordered.push(c);
  };
  if (view.defaultPlayer) add(view.card(view.defaultPlayer));
  for (const c of pickable) if (c.name.length >= 3 && text.includes(c.name.toLowerCase())) add(c);
  const top = view
    .cards("character")
    .sort((a, b) => (degree.get(b.slug) ?? 0) - (degree.get(a.slug) ?? 0));
  for (const c of top.slice(0, GIST_TOP_CHARACTERS)) add(c);

  const lines: string[] = [];
  let size = 0;
  for (const c of ordered) {
    if (!c.gist) continue;
    const l = `${c.slug}: ${c.name} — ${c.gist}`;
    if (size + l.length + (lines.length ? 1 : 0) > LOREKEEPER_GIST_MAX_CHARS) break;
    size += l.length + (lines.length ? 1 : 0);
    lines.push(l);
  }
  return lines.join("\n");
}

function buildDatasetPrompt(
  input: LorekeeperInputBase,
  dataset: DatasetWorld,
  view: WorldView,
): string {
  const player = view.defaultPlayer;
  const answers = input.answers.length
    ? input.answers.map((a) => `- ${a.questionId}: ${a.answer}`).join("\n")
    : `(none; use sensible defaults${player ? `, player is ${player}` : ""})`;
  const landmarks = view
    .cards("place")
    .filter((c) => c.type === "landmark")
    .map((c) => c.slug);
  const gists = buildGists(input, dataset, view);
  return [
    "# World roster",
    buildRoster(view),
    ...(gists ? [`# Entity gists\n\nA few entities in more detail:\n${gists}`] : []),
    ...(player
      ? [
          `# Default player\n\n${player} (${view.nameOf(player) ?? player}), unless the answers say otherwise.`,
        ]
      : []),
    ...(landmarks.length
      ? [`# Place preference\n\nPrefer landmarks as places: ${landmarks.join(", ")}.`]
      : []),
    `# Game request\n\n${input.prompt}`,
    `# Director\n\nGame type: ${input.director.gameType}\nTitle: ${input.director.title}`,
    `# Player's answers\n\n${answers}`,
  ].join("\n\n");
}

export async function runLorekeeper(
  provider: AgentProvider,
  input: LorekeeperInput,
  ctx: StageRunContext = {},
): Promise<LorekeeperOutput> {
  const view = createWorldView(input.dataset);
  const prompt = buildDatasetPrompt(input, input.dataset, view);
  const validate = (out: LorekeeperOutput) => validateLorekeeper(out, view);
  // The dataset has no rules: whatever the model put there is dropped.
  const finish = (out: LorekeeperOutput): LorekeeperOutput => ({ ...out, rules: [] });
  const first = await runStage(provider, lorekeeperSpec, prompt, ctx);
  const problems = validate(first);
  if (problems.length === 0) return finish(first);

  const retryPrompt = `${prompt}\n\n# Problems with your previous answer\n\nFix every one of these and answer again, using only slugs from the world roster:\n${problems.map((p) => `- ${p}`).join("\n")}`;
  const second = await runStage(provider, lorekeeperSpec, retryPrompt, ctx);
  const remaining = validate(second);
  if (remaining.length === 0) return finish(second);
  throw new ProviderError("bad-output", remaining.join("; "), remaining.join("\n"));
}
