/// <reference path="./md-raw.d.ts" />
import {
  type AgentProvider,
  type Character,
  type DesignerOutput,
  type LorekeeperOutput,
  ProviderError,
  type WorldPack,
  WriterOutput,
} from "@ce/contracts";
import { indexWorld } from "@ce/world";
import type { StageSpec } from "./registry";
import { runStage, type StageRunContext } from "./run-stage";
import writerInstructions from "./writer.md?raw";

export const writerSpec: StageSpec<WriterOutput> = {
  id: "writer",
  instructions: writerInstructions,
  output: WriterOutput,
  model: "sonnet",
  timeoutMs: 180_000,
};

export interface WriterInput {
  prompt: string;
  answers: { questionId: string; answer: string }[];
  selection: LorekeeperOutput;
  design: DesignerOutput;
  world: WorldPack;
}

const MAX_NODES = 8;
const MIN_NODES = 3;
/** The instructions ask for 25 words; the check allows a little slack so a 26th word is not a retry. */
const MAX_LINE_WORDS = 30;
const MAX_EVENTS = 14;
const MAX_RULES = 10;

const wordCount = (line: string) => line.trim().split(/\s+/).filter(Boolean).length;

/** Cast members the Writer writes for: everyone but the player. */
function speakers(design: DesignerOutput): string[] {
  const ids = design.cast
    .filter((c) => c.role !== "player" && c.characterId !== design.playerCharacter)
    .map((c) => c.characterId);
  return [...new Set(ids)];
}

/** Ids the Writer may cite: the cast, the rooms, the placed objects, the Lorekeeper's picks, and relevant events and rules. */
function citableIds(input: WriterInput): Set<string> {
  const { design, selection, world } = input;
  const cast = new Set(design.cast.map((c) => c.characterId));
  const places = new Set(design.rooms.map((r) => r.placeId));
  const objects = new Set(design.objects.map((o) => o.objectId));
  const ids = new Set<string>([...cast, ...places, ...objects]);
  for (const pick of [
    ...selection.characters,
    ...selection.places,
    ...selection.objects,
    ...selection.rules,
  ]) {
    ids.add(pick.id);
  }

  const castCount = (participants: string[]) => participants.filter((p) => cast.has(p)).length;
  const events = world.events
    .filter((e) => castCount(e.participants) >= 2 || (e.place !== null && places.has(e.place)))
    .filter((e) => castCount(e.participants) >= 1)
    .sort((a, b) => castCount(b.participants) - castCount(a.participants) || a.order - b.order)
    .slice(0, MAX_EVENTS);
  for (const e of events) ids.add(e.id);

  const touches = (appliesTo: string[]) =>
    appliesTo.some((a) => cast.has(a) || places.has(a) || objects.has(a));
  for (const r of world.rules.filter((r) => touches(r.appliesTo)).slice(0, MAX_RULES)) {
    ids.add(r.id);
  }
  return ids;
}

function describeCharacter(c: Character, cast: Set<string>): string {
  const rel = c.relationships
    .filter((r) => cast.has(r.to))
    .map((r) => `${r.kind} ${r.to}`)
    .join("; ");
  return [
    `## ${c.id} — ${c.name}${c.aliases.length > 0 ? ` (also: ${c.aliases.join(", ")})` : ""}`,
    `Description: ${c.description}`,
    `Personality: ${c.personality.join(", ")}`,
    `Diction: ${c.speech.diction}`,
    `Catchphrases: ${c.speech.catchphrases.length > 0 ? c.speech.catchphrases.join(" | ") : "(none)"}`,
    `Sample lines (style references, do not repeat): ${
      c.speech.sampleLines.length > 0 ? c.speech.sampleLines.join(" | ") : "(none)"
    }`,
    `Abilities: ${c.abilities.length > 0 ? c.abilities.join("; ") : "(none)"}`,
    `Relationships within this game: ${rel || "(none)"}`,
  ].join("\n");
}

/** The user message for the Writer: only the world records this game needs. */
export function buildWriterPrompt(input: WriterInput): string {
  const { design, world } = input;
  const index = indexWorld(world);
  const cast = new Set(design.cast.map((c) => c.characterId));
  const castOrder = speakers(design);
  const name = (id: string) => (index.byId(id) as { name?: string } | undefined)?.name ?? id;
  const out: string[] = [];

  out.push(`# Game request\n\n${input.prompt}`);
  if (input.answers.length > 0) {
    out.push(
      `# Player's setup answers\n\n${input.answers.map((a) => `- ${a.questionId}: ${a.answer}`).join("\n")}`,
    );
  }

  out.push(
    `# The design (fixed; do not change it)\n\nTitle: ${design.title}\nLogline: ${design.logline}\n` +
      `Player character: ${design.playerCharacter} (${name(design.playerCharacter)}); write no graph for them.\n` +
      `Culprit: ${design.mystery.culpritId} (${name(design.mystery.culpritId)}). Motive: ${design.mystery.motive}`,
  );
  out.push(
    `## Cast and rooms\n\n${design.cast
      .map((c) => `- ${c.characterId} (${name(c.characterId)}): ${c.role}, in ${c.placeId}`)
      .join(
        "\n",
      )}\n\nRooms: ${design.rooms.map((r) => `${r.placeId} (${name(r.placeId)})`).join(", ")}`,
  );
  out.push(
    `## Clues\n\n${design.mystery.clues
      .map((c) => {
        const where = c.foundAt.characterId
          ? `told by ${c.foundAt.characterId} in dialogue, so that graph needs a choice with {"giveClue": "${c.id}"}`
          : `found at ${c.foundAt.objectId ?? "an object"} (not given in dialogue)`;
        return `- ${c.id}: "${c.text}" — points to ${c.implies}; ${where}`;
      })
      .join("\n")}`,
  );

  out.push(`# Write one graph for each of these characters\n\n${castOrder.join("\n")}`);
  const records = world.characters.filter((c) => cast.has(c.id) && c.id !== design.playerCharacter);
  out.push(
    `# Character records (use their voice)\n\n${records.map((c) => describeCharacter(c, cast)).join("\n\n")}`,
  );

  const ids = citableIds(input);
  const factLine = (id: string): string | undefined => {
    const f = index.byId(id);
    if (!f) return undefined;
    if ("name" in f) {
      const brief = "description" in f ? f.description.split(/(?<=\.)\s/)[0] : "";
      return `${f.id} — ${f.name}${brief ? `: ${brief}` : ""}`;
    }
    if ("summary" in f) return `${f.id} — ${f.summary}`;
    return `${f.id} — ${f.statement}`;
  };
  out.push(
    `# Citable facts (cite only these ids)\n\n${[...ids]
      .sort()
      .map(factLine)
      .filter((l): l is string => l !== undefined)
      .join("\n")}`,
  );
  return out.join("\n\n");
}

/** Everything the schema cannot say: ids, graph shape, clue wiring, line length. Empty means valid. */
export function validateWriting(output: WriterOutput, input: WriterInput): string[] {
  const { design, world } = input;
  const index = indexWorld(world);
  const problems: string[] = [];
  const wanted = speakers(design);
  const clueIds = new Set(design.mystery.clues.map((c) => c.id));

  const seen = new Set<string>();
  for (const graph of output.dialogue) {
    if (seen.has(graph.characterId)) problems.push(`two graphs for ${graph.characterId}`);
    seen.add(graph.characterId);
    if (graph.characterId === design.playerCharacter) {
      problems.push(`${graph.characterId} is the player character; remove their graph`);
    } else if (!wanted.includes(graph.characterId)) {
      problems.push(`${graph.characterId} is not a non-player cast member; remove their graph`);
    }
  }
  for (const id of wanted) {
    if (!seen.has(id)) problems.push(`missing a dialogue graph for ${id}`);
  }

  for (const graph of output.dialogue) {
    const who = graph.characterId;
    const ids = new Set(graph.nodes.map((n) => n.id));
    if (ids.size !== graph.nodes.length) problems.push(`${who}: node ids are not unique`);
    if (graph.nodes.length < MIN_NODES || graph.nodes.length > MAX_NODES) {
      problems.push(`${who}: has ${graph.nodes.length} nodes, need ${MIN_NODES} to ${MAX_NODES}`);
    }
    if (!ids.has(graph.start)) problems.push(`${who}: start node "${graph.start}" does not exist`);

    const given = new Set<string>();
    for (const node of graph.nodes) {
      const at = `${who}/${node.id}`;
      const words = wordCount(node.line);
      if (words > MAX_LINE_WORDS) problems.push(`${at}: line has ${words} words, keep it to 25`);
      const targets = [node.next, ...(node.choices ?? []).map((c) => c.next)];
      for (const t of targets) {
        if (t !== undefined && !ids.has(t)) problems.push(`${at}: points to missing node "${t}"`);
      }
      for (const id of node.cites) {
        if (!index.byId(id))
          problems.push(`${at}: cites "${id}", which does not exist in the world`);
      }
      for (const choice of node.choices ?? []) {
        for (const effect of choice.effects ?? []) {
          if (!("giveClue" in effect)) continue;
          if (!clueIds.has(effect.giveClue)) {
            problems.push(`${at}: gives unknown clue "${effect.giveClue}"`);
          }
        }
      }
    }

    // Reachability: unreachable nodes are dead text, and an unreachable giveClue breaks the game.
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const reached = new Set<string>();
    const queue = ids.has(graph.start) ? [graph.start] : [];
    while (queue.length > 0) {
      const id = queue.pop() as string;
      if (reached.has(id)) continue;
      reached.add(id);
      const node = byId.get(id);
      if (!node) continue;
      for (const t of [node.next, ...(node.choices ?? []).map((c) => c.next)]) {
        if (t !== undefined && ids.has(t)) queue.push(t);
      }
      for (const choice of node.choices ?? []) {
        for (const e of choice.effects ?? []) if ("giveClue" in e) given.add(e.giveClue);
      }
    }
    for (const node of graph.nodes) {
      if (!reached.has(node.id)) problems.push(`${who}/${node.id}: unreachable from start`);
    }

    for (const clue of design.mystery.clues) {
      if (clue.foundAt.characterId === who && !given.has(clue.id)) {
        problems.push(
          `${who}: must give clue "${clue.id}" through a reachable choice with a giveClue effect`,
        );
      }
    }
  }
  return problems;
}

/**
 * Writes the dialogue graphs. The output is checked against the design and the world; on
 * violations the stage retries once with the list appended, then fails with `bad-output`.
 */
export async function runWriter(
  provider: AgentProvider,
  input: WriterInput,
  ctx: StageRunContext = {},
): Promise<WriterOutput> {
  const prompt = buildWriterPrompt(input);
  const first = await runStage(provider, writerSpec, prompt, ctx);
  const problems = validateWriting(first, input);
  if (problems.length === 0) return first;

  const retryPrompt = `${prompt}\n\n# Problems with your previous answer\n\nFix every one of these and return the complete corrected result:\n${problems.map((p) => `- ${p}`).join("\n")}`;
  const second = await runStage(provider, writerSpec, retryPrompt, ctx);
  const remaining = validateWriting(second, input);
  if (remaining.length === 0) return second;
  throw new ProviderError("bad-output", `Writer output invalid: ${remaining.join("; ")}`);
}
