/// <reference path="./md-raw.d.ts" />
import {
  type AgentProvider,
  type DatasetEntity,
  type DatasetWorld,
  DesignerOutput,
  type DirectorOutput,
  type LorekeeperOutput,
  ProviderError,
} from "@ce/contracts";
import { bySlug, related } from "@ce/world";
import designerInstructions from "./designer.md?raw";
import { runStage, type StageRunContext } from "./run-stage";
import type { StageSpec } from "./spec";
import { createWorldView, type WorldKind, type WorldView } from "./world-view";

export { DesignerOutput };

export const designerSpec: StageSpec<DesignerOutput> = {
  id: "designer",
  instructions: designerInstructions,
  output: DesignerOutput,
  model: "sonnet",
  timeoutMs: 180_000,
};

export interface DesignerInput {
  prompt: string;
  director: DirectorOutput;
  answers: { questionId: string; answer: string }[];
  selection: LorekeeperOutput;
  /** The dataset world (slugs) the design is built on. */
  dataset: DatasetWorld;
}

const ROLE_QUESTION_ID = /^(role|player|play-?as|who|character|protagonist)/i;
const ROLE_QUESTION_TEXT = /play(ing)? as|who (are|will|do) you|your character|you play/i;
const SUSPECT_ROLES = new Set(["suspect", "culprit"]);

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/^\s*the\s+/, "")
    .replace(/\s+/g, " ")
    .trim();

/** The normalised "who you play as" answer, or undefined when there is none. */
function roleAnswer(
  director: DirectorOutput,
  answers: DesignerInput["answers"],
): string | undefined {
  const questionIds = new Set(
    director.questions
      .filter((q) => ROLE_QUESTION_ID.test(q.id) || ROLE_QUESTION_TEXT.test(q.text))
      .map((q) => q.id),
  );
  const answer = answers.find(
    (a) => questionIds.has(a.questionId) || ROLE_QUESTION_ID.test(a.questionId),
  )?.answer;
  const wanted = answer === undefined ? "" : norm(answer);
  return wanted.length > 0 ? wanted : undefined;
}

/** The candidate whose names match `wanted` exactly, else the only partial match. */
function matchByName<T>(
  candidates: T[],
  namesOf: (c: T) => string[],
  wanted: string,
): T | undefined {
  const exact = candidates.find((c) => namesOf(c).includes(wanted));
  if (exact) return exact;
  const partial = candidates.filter((c) =>
    namesOf(c).some((n) => n.length >= 4 && (n.includes(wanted) || wanted.includes(n))),
  );
  return partial.length === 1 ? partial[0] : undefined;
}

/**
 * The character slug whose name the "who you play as" answer matches (entity
 * names only, no aliases exist), else the view's most connected character.
 */
export function playerCharacterFor(
  director: DirectorOutput,
  answers: DesignerInput["answers"],
  view: WorldView,
): string {
  const wanted = roleAnswer(director, answers);
  const characters = view.cards("character");
  const named =
    wanted === undefined ? undefined : matchByName(characters, (c) => [norm(c.name)], wanted);
  const player = named?.slug ?? view.defaultPlayer ?? characters[0]?.slug;
  if (player === undefined) throw new Error("the dataset has no characters to play");
  return player;
}

/** Ids the Designer may use: the Lorekeeper's picks plus the player character. */
function allowedIds(selection: LorekeeperOutput, player: string) {
  return {
    characters: new Set([...selection.characters.map((p) => p.id), player]),
    places: new Set(selection.places.map((p) => p.id)),
    objects: new Set(selection.objects.map((p) => p.id)),
  };
}

const article = (word: string) => (/^[aeiou]/.test(word) ? "an" : "a");

/** Why `id` cannot be used as a `kind`; undefined when fine. */
function kindMismatch(view: WorldView, id: string, kind: WorldKind): string | undefined {
  const actual = view.kindOf(id);
  if (actual === undefined) return `"${id}" is not an id in this world`;
  if (actual !== kind)
    return `"${id}" is ${article(actual)} ${actual}, not ${article(kind)} ${kind}`;
  return undefined;
}

/**
 * Everything wrong with a design, as readable lines; empty when valid. Covers ids (selected
 * only, and their kind), the mystery v1 shape, and fairness: the culprit is implied by at least two clues and
 * by more clues than anyone else, those clues sit in at least two rooms, every clue has exactly
 * one source, and every room holds a clue source. Tile positions are not checked: the layout
 * clamps and de-duplicates them.
 */
export function validateDesign(
  out: DesignerOutput,
  ctx: { selection: LorekeeperOutput; view: WorldView; player: string },
): string[] {
  const problems: string[] = [];
  const allowed = allowedIds(ctx.selection, ctx.player);
  const say = (p: string) => problems.push(p);
  const expectKind = (what: string, id: string, kind: WorldKind) => {
    const why = kindMismatch(ctx.view, id, kind);
    if (why) say(`${what}: ${why}`);
  };

  const checkProvenance = (what: string, p: DesignerOutput["rooms"][number]["provenance"]) => {
    const ids = p.kind === "canon" ? p.facts : p.buildsOn;
    for (const id of ids) {
      if (!ctx.view.slugs.has(id)) say(`${what}: provenance cites unknown fact "${id}"`);
    }
  };

  // Rooms and exits.
  const roomIds = new Set<string>();
  for (const room of out.rooms) {
    if (!allowed.places.has(room.placeId)) say(`rooms: "${room.placeId}" is not an allowed place`);
    expectKind("rooms", room.placeId, "place");
    if (roomIds.has(room.placeId)) say(`rooms: "${room.placeId}" appears more than once`);
    roomIds.add(room.placeId);
    checkProvenance(`room ${room.placeId}`, room.provenance);
  }
  const links = new Map([...roomIds].map((id) => [id, new Set<string>()]));
  for (const room of out.rooms) {
    for (const exit of room.exits) {
      expectKind(`room ${room.placeId} exit`, exit.toPlaceId, "place");
      if (exit.toPlaceId === room.placeId || !roomIds.has(exit.toPlaceId)) {
        say(`room ${room.placeId}: exit leads to "${exit.toPlaceId}", which is not another room`);
        continue;
      }
      links.get(room.placeId)?.add(exit.toPlaceId);
      links.get(exit.toPlaceId)?.add(room.placeId);
    }
  }
  const first = out.rooms[0]?.placeId;
  if (first !== undefined) {
    const reached = new Set([first]);
    const queue = [first];
    for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
      for (const next of links.get(at) ?? []) {
        if (!reached.has(next)) {
          reached.add(next);
          queue.push(next);
        }
      }
    }
    const cut = [...roomIds].filter((id) => !reached.has(id));
    if (cut.length > 0) say(`rooms: ${cut.join(", ")} cannot be reached from ${first}; add exits`);
  }

  // Cast.
  const cast = new Map<string, DesignerOutput["cast"][number]>();
  for (const c of out.cast) {
    if (!allowed.characters.has(c.characterId))
      say(`cast: "${c.characterId}" is not an allowed character`);
    expectKind("cast", c.characterId, "character");
    expectKind(`cast ${c.characterId}`, c.placeId, "place");
    if (cast.has(c.characterId)) say(`cast: "${c.characterId}" appears more than once`);
    cast.set(c.characterId, c);
    if (!roomIds.has(c.placeId))
      say(`cast ${c.characterId}: stands in "${c.placeId}", which is not one of the rooms`);
    if (c.role === "hazard") say(`cast ${c.characterId}: role hazard is not used in a mystery`);
    checkProvenance(`cast ${c.characterId}`, c.provenance);
  }
  expectKind("playerCharacter", out.playerCharacter, "character");
  expectKind("mystery.culpritId", out.mystery.culpritId, "character");
  if (out.playerCharacter !== ctx.player)
    say(
      `playerCharacter must be "${ctx.player}" (the player's choice), not "${out.playerCharacter}"`,
    );
  const players = out.cast.filter((c) => c.role === "player");
  if (players.length !== 1 || players[0]?.characterId !== ctx.player)
    say(`cast: exactly one member, "${ctx.player}", must have role player`);
  const culprits = out.cast.filter((c) => c.role === "culprit");
  if (culprits.length !== 1) say(`cast: exactly one member must have role culprit`);
  const culprit = out.mystery.culpritId;
  if (cast.get(culprit)?.role !== "culprit")
    say(`mystery.culpritId "${culprit}" must be in cast with role culprit`);
  const suspects = new Set(
    out.cast.filter((c) => SUSPECT_ROLES.has(c.role)).map((c) => c.characterId),
  );
  if (suspects.size < 3 || suspects.size > 4)
    say(`cast: need 3-4 suspects (role suspect or culprit), got ${suspects.size}`);
  const witnesses = out.cast.filter((c) => c.role === "witness").length;
  if (witnesses > 3) say(`cast: at most 3 witnesses, got ${witnesses}`);

  // Objects.
  const clueIds = new Set(out.mystery.clues.map((c) => c.id));
  const objects = new Map<string, DesignerOutput["objects"][number]>();
  for (const o of out.objects) {
    if (!allowed.objects.has(o.objectId)) say(`objects: "${o.objectId}" is not an allowed object`);
    expectKind("objects", o.objectId, "object");
    expectKind(`object ${o.objectId}`, o.placeId, "place");
    if (objects.has(o.objectId)) say(`objects: "${o.objectId}" appears more than once`);
    objects.set(o.objectId, o);
    if (!roomIds.has(o.placeId))
      say(`object ${o.objectId}: sits in "${o.placeId}", which is not one of the rooms`);
    if (o.clueId !== undefined) {
      if (!clueIds.has(o.clueId)) say(`object ${o.objectId}: clueId "${o.clueId}" is not a clue`);
      if (o.interaction === "use")
        say(`object ${o.objectId}: holds a clue, so interaction must be inspect or collect`);
    }
    checkProvenance(`object ${o.objectId}`, o.provenance);
  }

  // Clues.
  const seenClues = new Set<string>();
  const counts = new Map<string, number>();
  const clueRooms = new Set<string>();
  const culpritRooms = new Set<string>();
  for (const clue of out.mystery.clues) {
    const what = `clue ${clue.id}`;
    if (seenClues.has(clue.id)) say(`${what}: id is used more than once`);
    seenClues.add(clue.id);
    checkProvenance(what, clue.provenance);
    expectKind(what, clue.implies, "character");
    if (clue.foundAt.objectId !== undefined) expectKind(what, clue.foundAt.objectId, "object");
    if (clue.foundAt.characterId !== undefined)
      expectKind(what, clue.foundAt.characterId, "character");
    if (!suspects.has(clue.implies))
      say(`${what}: implies "${clue.implies}", which is not a suspect or the culprit`);
    counts.set(clue.implies, (counts.get(clue.implies) ?? 0) + 1);

    const { objectId, characterId } = clue.foundAt;
    let room: string | undefined;
    if ((objectId === undefined) === (characterId === undefined)) {
      say(`${what}: foundAt needs exactly one of objectId or characterId`);
    } else if (objectId !== undefined) {
      const o = objects.get(objectId);
      if (!o) say(`${what}: found at object "${objectId}", which is not in objects`);
      else if (o.clueId !== clue.id)
        say(`${what}: object ${objectId} must have clueId "${clue.id}"`);
      room = o?.placeId;
    } else if (characterId !== undefined) {
      const c = cast.get(characterId);
      if (!c || c.role === "player")
        say(`${what}: told by "${characterId}", who is not a non-player cast member`);
      if (characterId === clue.implies)
        say(`${what}: ${characterId} would be implicating themselves`);
      room = c?.placeId;
    }
    if (room !== undefined) {
      clueRooms.add(room);
      if (clue.implies === culprit) culpritRooms.add(room);
    }
  }
  const own = counts.get(culprit) ?? 0;
  if (own < 2) say(`mystery: the culprit must be implied by at least 2 clues, got ${own}`);
  for (const [id, n] of counts) {
    if (id !== culprit && n >= own)
      say(`mystery: ${id} is implied by ${n} clues, not fewer than the culprit's ${own}`);
  }
  if (out.rooms.length >= 2 && culpritRooms.size < 2)
    say("mystery: the clues implying the culprit must be found in at least two different rooms");
  for (const id of roomIds) {
    if (!clueRooms.has(id)) say(`room ${id}: has no clue source; give it one or drop the room`);
  }
  return [...new Set(problems)];
}

type Allowed = ReturnType<typeof allowedIds>;

/** The prompt sections every prompt starts with: request, answers, the fixed player and allowed ids. */
function promptHead(input: DesignerInput, player: string, allowed: Allowed): string[] {
  const answers = input.answers.length
    ? input.answers.map((a) => `- ${a.questionId}: ${a.answer}`).join("\n")
    : "(none; use the defaults)";
  return [
    `# Game request\n\n${input.prompt}`,
    `# Director\n\nGame type: ${input.director.gameType}\nWorking title: ${input.director.title}`,
    `# Player's answers\n\n${answers}`,
    `# Player character\n\n${player} (fixed: use exactly this id as playerCharacter and the cast member with role player)`,
    [
      "# Allowed ids",
      `Characters: ${[...allowed.characters].join(", ")}`,
      `Places: ${[...allowed.places].join(", ")}`,
      `Objects: ${[...allowed.objects].join(", ")}`,
    ].join("\n"),
  ];
}

const fieldOf = (e: DatasetEntity, sectionKey: string, key: string): string => {
  const section = (e.data as Record<string, unknown>)[sectionKey];
  const v = section && typeof section === "object" ? (section as Record<string, unknown>)[key] : "";
  return typeof v === "string" ? v.trim() : "";
};

/** A JSON record without its empty fields. */
const record = (fields: Record<string, string | undefined>): string =>
  JSON.stringify(Object.fromEntries(Object.entries(fields).filter(([, v]) => v)));

/** One compact record per picked entity, from its overview sections. */
function datasetRecord(e: DatasetEntity, why: string | undefined): string {
  const base = { id: e.slug, name: e.name };
  switch (e.type) {
    case "character":
      return record({
        ...base,
        role: fieldOf(e, "characterOverview", "occupationRole"),
        description: fieldOf(e, "characterOverview", "characterDescription"),
        socialDynamics: fieldOf(e, "personalityTraits", "socialDynamics"),
        signatureLook: fieldOf(e, "visualIdentity", "signatureLook"),
        originStory: fieldOf(e, "loreHighlights", "originStory"),
        why,
      });
    case "landmark":
      return record({
        ...base,
        kind: "landmark",
        summary: fieldOf(e, "landmarkOverview", "summary"),
        within: fieldOf(e, "landmarkOverview", "locationParent"),
        why,
      });
    case "location":
      return record({
        ...base,
        kind: "location",
        summary: fieldOf(e, "locationOverview", "summary"),
        context: fieldOf(e, "locationOverview", "worldContext"),
        why,
      });
    default:
      return record({
        ...base,
        origin: fieldOf(e, "objectOverview", "origin"),
        summary: fieldOf(e, "objectOverview", "summary"),
        why,
      });
  }
}

function buildDatasetPrompt(
  input: DesignerInput,
  dataset: DatasetWorld,
  view: WorldView,
  player: string,
): string {
  const { selection } = input;
  const allowed = allowedIds(selection, player);
  const why = new Map(
    [...selection.characters, ...selection.places, ...selection.objects].map((p) => [p.id, p.why]),
  );
  const recordsOf = (ids: Set<string>) =>
    [...ids]
      .map((id) => bySlug(dataset, id))
      .filter((e): e is DatasetEntity => e !== undefined)
      .map((e) => datasetRecord(e, why.get(e.slug)))
      .join("\n");

  // Events of picked non-player characters or in picked places, and factions any pick belongs to.
  const picked = new Set([...allowed.characters, ...allowed.places, ...allowed.objects]);
  const people = new Set([...allowed.characters].filter((id) => id !== player));
  const extra = new Set<string>();
  for (const id of picked) {
    for (const { relationship: r, entity } of related(dataset, id)) {
      if (!entity) continue;
      const other = entity.slug;
      if (entity.type === "faction") extra.add(other);
      else if (entity.type === "event") {
        const person = r.fromSlug === id ? id : other;
        if (people.has(person) || allowed.places.has(id)) extra.add(other);
      }
    }
  }
  const shown = new Set([...picked, ...extra]);
  const ties: string[] = [];
  for (const id of shown) {
    for (const { relationship: r } of related(dataset, id, { direction: "out" })) {
      if (!shown.has(r.toSlug)) continue;
      const note = r.metadata?.description?.trim();
      ties.push(`${r.fromSlug} ${r.type} ${r.toSlug}${note ? `: ${note}` : ""}`);
    }
  }
  const cards = [...extra].flatMap((id) => {
    const c = view.card(id);
    return c ? [c.gist ? `${c.slug}: ${c.name} — ${c.gist}` : `${c.slug}: ${c.name}`] : [];
  });

  return [
    ...promptHead(input, player, allowed),
    `# Characters\n\n${recordsOf(allowed.characters)}`,
    `# Places (landmark = a specific spot, location = a wider area; prefer landmarks as rooms)\n\n${recordsOf(allowed.places)}`,
    `# Objects\n\n${recordsOf(allowed.objects)}`,
    ...(ties.length
      ? [
          `# Ties (who lives, owns or takes part where; use them to place people)\n\n${ties.join("\n")}`,
        ]
      : []),
    ...(cards.length
      ? [
          `# Related events and factions (canon; cite in provenance, build motives on them)\n\n${cards.join("\n")}`,
        ]
      : []),
  ].join("\n\n");
}

export async function runDesigner(
  provider: AgentProvider,
  input: DesignerInput,
  ctx: StageRunContext = {},
): Promise<DesignerOutput> {
  const dataset = input.dataset;
  const view = createWorldView(dataset);
  const player = playerCharacterFor(input.director, input.answers, view);
  const prompt = buildDatasetPrompt(input, dataset, view, player);
  const check = (out: DesignerOutput) =>
    validateDesign(out, { selection: input.selection, view, player });

  const first = await runStage(provider, designerSpec, prompt, ctx);
  const problems = check(first);
  if (problems.length === 0) return first;

  const retry = [
    prompt,
    `# Your previous design\n\n${JSON.stringify(first)}`,
    `# Problems with it\n\nFix every one of these, keep what already works, and answer again:\n${problems.map((p) => `- ${p}`).join("\n")}`,
  ].join("\n\n");
  const second = await runStage(provider, designerSpec, retry, ctx);
  const remaining = check(second);
  if (remaining.length === 0) return second;
  throw new ProviderError(
    "bad-output",
    "Designer produced an invalid design",
    remaining.join("\n"),
  );
}
