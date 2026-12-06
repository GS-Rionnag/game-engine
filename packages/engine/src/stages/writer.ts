/// <reference path="./md-raw.d.ts" />
import {
  type AgentProvider,
  type Character,
  type DatasetEntity,
  type DatasetWorld,
  type DesignerOutput,
  FactId,
  type LorekeeperOutput,
  ProviderError,
  type WorldPack,
  WriterOutput,
} from "@ce/contracts";
import { indexWorld, type RelatedEntry, related } from "@ce/world";
import { runStage, type StageRunContext } from "./run-stage";
import type { StageSpec } from "./spec";
import { createWorldView, type WorldView } from "./world-view";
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
  /** Legacy path: the world pack. Ignored when `dataset` is set. */
  world?: WorldPack;
  /** Dataset path: when set, the stage uses only this and ignores `world`. */
  dataset?: DatasetWorld;
}

const MAX_NODES = 8;
const MIN_NODES = 3;
/** The instructions ask for 25 words; the check allows a little slack so a 26th word is not a retry. */
const MAX_LINE_WORDS = 30;
const MAX_EVENTS = 14;
const MAX_RULES = 10;
/** Dataset path: relationship lines and participates_in events shown (and citable) per character. */
const MAX_REL_LINES = 8;
const MAX_EVENT_CITES = 4;
/** Dataset path: cap on each piece of voice material, in characters. */
const MAX_VOICE_CHARS = 320;
const MAX_LORE_ENTRIES = 3;

const wordCount = (line: string) => line.trim().split(/\s+/).filter(Boolean).length;

/** Cast members the Writer writes for: everyone but the player. */
function speakers(design: DesignerOutput): string[] {
  const ids = design.cast
    .filter((c) => c.role !== "player" && c.characterId !== design.playerCharacter)
    .map((c) => c.characterId);
  return [...new Set(ids)];
}

/** Ids the Writer may cite: the cast, the rooms, the placed objects, the Lorekeeper's picks, and relevant events and rules. */
function citableIds(input: WriterInput, world: WorldPack): Set<string> {
  const { design, selection } = input;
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

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).replace(/[\s,;:.!?-]+$/, "")}…`;
};

function dataSection(e: DatasetEntity, key: string): Record<string, unknown> {
  const v = (e.data as Record<string, unknown>)[key];
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

const textOf = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** What a dataset character may be cited alongside: itself, its capped 1-hop neighbours, its events. */
type DatasetContext = {
  record: string;
  /** Slugs the character's dialogue may cite. */
  allowed: Set<string>;
};

function relationLabel(type: string): string {
  return type.replace(/_/g, " ");
}

function datasetContext(
  dataset: DatasetWorld,
  view: WorldView,
  slug: string,
  cast: Set<string>,
): DatasetContext {
  const name = (ref: string) => view.nameOf(ref) ?? ref;
  const entity = dataset.characters.find((c) => c.slug === slug);

  const seen = new Set<string>();
  const hops = related(dataset, slug)
    .filter(
      (r): r is RelatedEntry & { entity: DatasetEntity } =>
        r.entity !== undefined && r.entity.slug !== slug,
    )
    .filter((r) => {
      const key = `${r.relationship.fromSlug}|${r.relationship.type}|${r.relationship.toSlug}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(
      (a, b) =>
        Number(cast.has(b.entity.slug)) - Number(cast.has(a.entity.slug)) ||
        a.relationship.type.localeCompare(b.relationship.type) ||
        name(a.entity.slug).localeCompare(name(b.entity.slug)) ||
        a.entity.slug.localeCompare(b.entity.slug),
    )
    .slice(0, MAX_REL_LINES);

  const events = related(dataset, slug, { types: ["participates_in"] })
    .filter((r) => r.entity?.type === "event")
    .map((r) => r.entity as DatasetEntity)
    .sort((a, b) => name(a.slug).localeCompare(name(b.slug)) || a.slug.localeCompare(b.slug))
    .slice(0, MAX_EVENT_CITES);

  const allowed = new Set<string>([
    slug,
    ...hops.map((h) => h.entity.slug),
    ...events.map((e) => e.slug),
  ]);

  const lines: string[] = [`## ${slug} — ${name(slug)}`];
  if (entity) {
    const overview = dataSection(entity, "characterOverview");
    const role = textOf(overview.occupationRole);
    const description = textOf(overview.characterDescription);
    const social = textOf(dataSection(entity, "personalityTraits").socialDynamics);
    const look = textOf(dataSection(entity, "visualIdentity").signatureLook);
    const lore = Object.values(dataSection(entity, "loreHighlights"))
      .map(textOf)
      .filter(Boolean)
      .slice(0, MAX_LORE_ENTRIES);
    if (role) lines.push(`Role: ${clip(role, MAX_VOICE_CHARS)}`);
    if (description) lines.push(`Description: ${clip(description, MAX_VOICE_CHARS)}`);
    if (social)
      lines.push(`Personality and how they deal with people: ${clip(social, MAX_VOICE_CHARS)}`);
    if (look) lines.push(`Signature look: ${clip(look, MAX_VOICE_CHARS)}`);
    if (lore.length > 0) {
      lines.push(`Background: ${lore.map((l) => clip(l, MAX_VOICE_CHARS)).join(" | ")}`);
    }
  }
  lines.push(`Relationships (as "A — relation — B"): ${hops.length > 0 ? "" : "(none)"}`.trimEnd());
  for (const h of hops) {
    const r = h.relationship;
    lines.push(`- ${name(r.fromSlug)} — ${relationLabel(r.type)} — ${name(r.toSlug)}`);
  }

  const cited = [...allowed].sort();
  lines.push(
    `Citable facts for ${name(slug)} (cite only these slugs in their graph):`,
    ...cited.map((id) => {
      const card = view.card(id);
      if (!card) return `- ${id}`;
      return `- ${id} — ${card.name}${card.gist ? `: ${card.gist}` : ""}`;
    }),
  );
  return { record: lines.join("\n"), allowed };
}

/** Per-speaker citable sets for the dataset path (also drives validation). */
function datasetCitables(input: WriterInput, dataset: DatasetWorld) {
  const view = createWorldView(dataset);
  const cast = new Set(input.design.cast.map((c) => c.characterId));
  const byCharacter = new Map<string, DatasetContext>();
  for (const id of speakers(input.design)) {
    byCharacter.set(id, datasetContext(dataset, view, id, cast));
  }
  return { view, byCharacter };
}

function legacyWorld(input: WriterInput): WorldPack {
  if (!input.world) throw new Error("writer: input needs a dataset or a world");
  return input.world;
}

/** The user message for the Writer: only the world records this game needs. */
export function buildWriterPrompt(input: WriterInput): string {
  const { design } = input;
  const dataset = input.dataset ? datasetCitables(input, input.dataset) : undefined;
  const world = dataset ? undefined : legacyWorld(input);
  const index = world ? indexWorld(world) : undefined;
  const cast = new Set(design.cast.map((c) => c.characterId));
  const castOrder = speakers(design);
  const name = (id: string) =>
    dataset
      ? (dataset.view.nameOf(id) ?? id)
      : ((index?.byId(id) as { name?: string } | undefined)?.name ?? id);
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
  if (dataset) {
    out.push(
      `# Character records (use their voice)\n\n${castOrder
        .map((id) => dataset.byCharacter.get(id)?.record)
        .filter((r): r is string => r !== undefined)
        .join("\n\n")}`,
    );
    return out.join("\n\n");
  }
  if (!world || !index) throw new Error("writer: no world");
  const records = world.characters.filter((c) => cast.has(c.id) && c.id !== design.playerCharacter);
  out.push(
    `# Character records (use their voice)\n\n${records.map((c) => describeCharacter(c, cast)).join("\n\n")}`,
  );

  const ids = citableIds(input, world);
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
  const { design } = input;
  const dataset = input.dataset ? datasetCitables(input, input.dataset) : undefined;
  const index = dataset ? undefined : indexWorld(legacyWorld(input));
  /** Why a cite is not allowed in `who`'s graph, or undefined when it is fine. */
  const citeProblem = (who: string, id: string): string | undefined => {
    if (dataset) {
      if (dataset.byCharacter.get(who)?.allowed.has(id)) return undefined;
      if (FactId.safeParse(id).success) {
        return `cites "${id}", a legacy id; cite dataset slugs from the character's citable facts`;
      }
      if (!dataset.view.slugs.has(id)) return `cites "${id}", which does not exist in the world`;
      return `cites "${id}", which is not among ${who}'s citable facts`;
    }
    return index?.byId(id) ? undefined : `cites "${id}", which does not exist in the world`;
  };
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
        const problem = citeProblem(who, id);
        if (problem) problems.push(`${at}: ${problem}`);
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
