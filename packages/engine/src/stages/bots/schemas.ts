/**
 * Structured-output schemas of the Burrow bots (WO11.B4-2). One zod schema per bot run; the catalogue names them,
 * `to-patch.ts` (B4-3) maps them onto workbench patches. They evolve from the stage outputs in `@ce/contracts`
 * (`DesignerOutput`, `WriterOutput`) and follow the sketches in `work-orders/2026-12-06-m11-b4-split.md`.
 *
 * Rules: every array and string is bounded; every field has a `.describe()` the model reads; every maker schema
 * allows `noop` (nothing to change) and `decline` (cannot do this), and lists them FIRST (models fill fields in
 * schema order, so a model can say noop before writing the rest). With either set the rest of the output is
 * ignored, so the minimum list lengths (`ZOD_ONLY_MINIMUMS`) are enforced by zod only (not in the JSON Schema
 * sent to the CLI) and are waived then. Rules the CLI can see (one key of `foundAt`, two keys of a clue link) are
 * stated as JSON Schema keywords through `.meta()`. Cross-references (does this slug exist, is the clue reachable) are checked by canon v2 and
 * the tester, not here.
 */
import {
  CanonClaim,
  CriticReport,
  CrossExamination,
  DatasetEntityType,
  DatasetSlug,
  DirectorTurn,
  FindingId,
  MakerBotType,
  VoteBallot,
} from "@ce/contracts";
import { z } from "zod";

const Slug = DatasetSlug.max(80).describe("Dataset slug (lowercase letters, digits, dashes).");
const ClueId = z
  .string()
  .regex(/^clue\.[a-z0-9-]+$/)
  .max(64)
  .describe(
    "Clue id: clue. followed by lowercase letters, digits and dashes, e.g. clue.torn-glove.",
  );
const ItemId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9.-]{0,63}$/)
  .max(64)
  .describe("Unique id: lowercase letters, digits, dots and dashes.");
const NodeId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,47}$/)
  .max(48)
  .describe("Dialogue node id: lowercase letters, digits and dashes, unique in this dialogue.");
const Hex = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .max(7)
  .describe("Colour as #rrggbb.");
const Side = z.enum(["north", "south", "east", "west"]).describe("Which wall the door is on.");
const Tile = (what: string) =>
  z.number().int().min(0).max(13).describe(`${what} (tile index inside the room's floor).`);

/** The contract's claim with its strings bounded (the contract leaves them open). */
const Claim = CanonClaim.extend({
  subject: CanonClaim.shape.subject.max(80).describe(CanonClaim.shape.subject.description ?? ""),
  relation: CanonClaim.shape.relation.max(64).describe(CanonClaim.shape.relation.description ?? ""),
  object: CanonClaim.shape.object.max(80).describe(CanonClaim.shape.object.description ?? ""),
});

const Claims = z
  .array(Claim)
  .max(6)
  .describe(
    "Every dataset relationship this text asserts, as slug triples (at most 6). Empty when it asserts none. Canon is checked against these.",
  );

const Provenance = z
  .discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("canon").describe("The dataset states it."),
      facts: z.array(Slug).min(1).max(8).describe("Slugs of the dataset entities that justify it."),
    }),
    z.strictObject({
      kind: z.literal("invented").describe("You made it up to fit."),
      buildsOn: z.array(Slug).max(8).describe("Slugs of the entities this invention extends."),
      note: z.string().max(160).describe("One sentence: what was invented and why it fits."),
    }),
  ])
  .describe('"canon" if the dataset states it, "invented" if you made it up to fit.');

const noop = z
  .string()
  .max(200)
  .optional()
  .describe(
    "Set only when nothing needs to change: one sentence why. The rest of the output is then ignored.",
  );
const decline = z
  .string()
  .max(200)
  .optional()
  .describe(
    "Set only when you cannot or should not do this task: one sentence why. The rest of the output is then ignored.",
  );

/**
 * Minimum list lengths that only zod enforces (the JSON Schema sent to the CLI has none, because `noop` and
 * `decline` waive them): schema name -> field -> minimum. The maker refinements read this table, and
 * `promptPin` hashes it, so changing a minimum changes the pin of the types that use that schema.
 */
export const ZOD_ONLY_MINIMUMS = {
  PlannerCase: { cast: 2, clues: 3 },
  PlannerBoard: { rooms: 2 },
  ScribeDialogue: { nodes: 3 },
} as const satisfies Record<string, Record<string, number>>;

/** A maker output: `noop`/`decline` first, then `shape`; the `ZOD_ONLY_MINIMUMS` of `name` apply unless either is set. */
function maker<S extends z.ZodRawShape>(name: string, description: string, shape: S) {
  const mins: Readonly<Record<string, number>> =
    (ZOD_ONLY_MINIMUMS as Record<string, Record<string, number>>)[name] ?? {};
  return z
    .strictObject({ noop, decline, ...shape })
    .superRefine((value, ctx) => {
      const v = value as Record<string, unknown>;
      if (v.noop !== undefined || v.decline !== undefined) return;
      for (const [field, min] of Object.entries(mins)) {
        const list = v[field];
        if (Array.isArray(list) && list.length < min) {
          ctx.addIssue({
            code: "custom",
            path: [field],
            message: `${field} needs at least ${min} items`,
          });
        }
      }
    })
    .describe(description);
}

/** Archivist, free-text need only: Haiku picks which dataset entries to open. */
export const ArchivistSelect = maker(
  "ArchivistSelect",
  "The dataset entries that answer the need.",
  {
    slugs: z
      .array(Slug)
      .max(16)
      .describe("Slugs of the entries to open, best first. Only slugs you were shown."),
    why: z.string().max(200).describe("One sentence on why these answer the need."),
  },
);

/** One lore card (built by code from the dataset; not an LLM output). */
export const LoreCard = z
  .strictObject({
    id: Slug.describe("The entry's slug."),
    type: DatasetEntityType.describe("What kind of entity this is."),
    name: z.string().max(80).describe("Display name."),
    oneLiner: z.string().max(200).describe("One sentence on who or what this is."),
    fields: z
      .record(z.string().max(40), z.string().max(400))
      .refine((r) => Object.keys(r).length <= 12, { message: "at most 12 fields" })
      .describe("Named facts from the entry (at most 12), e.g. occupation, signatureLook."),
    related: z
      .array(
        z.strictObject({
          relation: z
            .string()
            .regex(/^[a-z][a-z_]{0,63}$/)
            .max(64)
            .describe("Relationship type, snake_case."),
          slug: Slug.describe("The other entity."),
        }),
      )
      .max(12)
      .describe("Relationships to other entities (at most 12)."),
  })
  .describe("A lore card: the facts a maker may rely on for one dataset entry.");

const CaseCast = z.strictObject({
  id: Slug.describe("Dataset slug of the character."),
  role: z.enum(["player", "suspect", "witness", "victim"]).describe("Their part in the case."),
  why: z.string().max(160).describe("Why this character belongs in the case."),
  claims: Claims,
});
const CaseClue = z.strictObject({
  id: ClueId,
  text: z.string().max(240).describe("What the player learns, one or two sentences."),
  foundAt: z
    .strictObject({
      characterId: Slug.optional().describe("Set when a character reveals the clue."),
      objectId: Slug.optional().describe("Set when the clue is found by inspecting an object."),
      placeId: Slug.optional().describe("Set when the clue is found by searching a place."),
    })
    .refine(
      (f) => [f.characterId, f.objectId, f.placeId].filter((x) => x !== undefined).length === 1,
      { message: "exactly one of characterId, objectId, placeId" },
    )
    .describe("Where the clue is found: exactly one of characterId, objectId, placeId.")
    // the same rule as the refinement above, for the CLI (which cannot see refinements)
    .meta({ minProperties: 1, maxProperties: 1 }),
  implies: Slug.describe("The entity this clue points toward (usually the culprit)."),
  deduction: z.string().max(200).describe("The step of reasoning this clue gives the player."),
  claims: Claims,
});
const RedHerring = z.strictObject({
  id: ItemId,
  text: z.string().max(200).describe("The misleading detail the player sees."),
  pointsTo: Slug.describe("The innocent character it wrongly suggests."),
  debunkedBy: ClueId.describe("The clue that proves it misleading."),
  claims: Claims,
});

/** Planner, write slot `case`: the case file. Locked by the engine once canon and the solver pass. */
export const PlannerCase = maker(
  "PlannerCase",
  "The case file: who did it and how the player can prove it.",
  {
    title: z.string().max(80).describe("Title of the game."),
    logline: z.string().max(200).describe("One-sentence pitch."),
    playerCharacter: Slug.describe(
      "The playable character; also appears in cast with role player.",
    ),
    cast: z.array(CaseCast).max(8).describe("2 to 8 characters in the case."),
    culprit: Slug.describe("The suspect who did it; must be a suspect in cast."),
    motive: z.string().max(300).describe("Why the culprit did it, consistent with canon."),
    means: z.string().max(300).describe("How the culprit did it."),
    opportunity: z.string().max(300).describe("When and where the culprit could do it."),
    clues: z
      .array(CaseClue)
      .max(8)
      .describe("3 to 8 clues that together single out the culprit; each must be findable."),
    redHerrings: z
      .array(RedHerring)
      .max(4)
      .describe("Up to 4 misleading details; each is debunked by a clue."),
    whoIsWhere: z
      .array(
        z.strictObject({
          characterId: Slug.describe("A cast member."),
          placeId: Slug.describe("The place they are in when the player first arrives."),
        }),
      )
      .max(24)
      .describe("Where each cast member starts."),
    art: z
      .array(
        z.strictObject({
          id: ItemId,
          kind: z.enum(["prop", "room", "token"]).describe("What to draw."),
          subject: Slug.describe("The entity it depicts."),
        }),
      )
      .max(6)
      .optional()
      .describe("Up to 6 pieces of art worth commissioning."),
  },
);

const BoardRoom = z.strictObject({
  id: Slug.describe("The place this room is; equals its dataset slug."),
  width: z.number().int().min(6).max(14).describe("Room width in tiles."),
  height: z.number().int().min(5).max(10).describe("Room height in tiles."),
  exits: z
    .array(
      z.strictObject({
        to: Slug.describe("The room this door leads to; that room needs a door back."),
        side: Side,
      }),
    )
    .max(6)
    .describe("Doors to other rooms. Every room must be reachable from every other."),
  cast: z
    .array(
      z.strictObject({
        characterId: Slug.describe("A cast member of the case."),
        x: Tile("Column"),
        y: Tile("Row"),
        behavior: z.enum(["idle", "wander", "patrol", "follow"]).describe("How they move."),
      }),
    )
    .max(12)
    .describe("Characters standing in this room."),
  objects: z
    .array(
      z.strictObject({
        objectId: Slug.describe("Dataset slug of the object."),
        x: Tile("Column"),
        y: Tile("Row"),
        interaction: z.enum(["inspect", "collect", "use"]).describe("What the player can do."),
        clueId: ClueId.optional().describe("The case clue found here, if any."),
      }),
    )
    .max(12)
    .describe("Objects in this room."),
  provenance: Provenance,
});

/** Planner, write slot `board`: the rooms and where everything stands. */
export const PlannerBoard = maker(
  "PlannerBoard",
  "The board: rooms, doors, and where characters and objects stand.",
  {
    layout: z
      .strictObject({ startPlaceId: Slug.describe("The room where the player starts.") })
      .describe("Board-wide layout."),
    rooms: z.array(BoardRoom).max(4).describe("2 to 4 rooms."),
  },
);

const DialogueNodeShape = z.strictObject({
  id: NodeId,
  text: z.string().max(280).describe("What the character says at this node, in their voice."),
  choices: z
    .array(
      z.strictObject({
        text: z.string().max(80).describe("What the player says."),
        next: NodeId.nullable().describe("The node this leads to, or null to end the talk."),
      }),
    )
    .max(4)
    .describe("Up to 4 player replies; empty ends the talk."),
  gives: ClueId.optional().describe("The clue the player learns at this node, if any."),
  cites: z.array(Slug).max(8).describe("Slugs of the dataset entries this line relies on."),
  claims: Claims,
});

/** Scribe, write slot `dialogue/<slug>`: one character's conversation graph. */
export const ScribeDialogue = maker("ScribeDialogue", "One character's dialogue graph.", {
  voice: z
    .string()
    .max(300)
    .describe("How this character speaks: diction, tics, attitude. Later lines must match it."),
  nodes: z
    .array(DialogueNodeShape)
    .max(24)
    .describe("3 to 24 nodes; the first is where the talk starts."),
});

/** Inspector, write slot `report`: rulings on the canon warnings it was given. */
export const InspectorReport = maker("InspectorReport", "Your ruling on each canon warning.", {
  verdict: z.enum(["pass", "fail"]).describe("pass only if every warning is dismissed."),
  summary: z.string().max(400).describe("Two or three sentences for the Director."),
  rulings: z
    .array(
      z.strictObject({
        issueId: z.string().min(1).max(64).describe("Id of the warning, exactly as given."),
        ruling: z.enum(["uphold", "dismiss"]).describe("uphold: it is a real problem."),
        reason: z.string().max(200).describe("One sentence why."),
        route: MakerBotType.optional().describe("Who should fix it when upheld."),
      }),
    )
    .max(40)
    .describe("Exactly one ruling per warning in the brief; none for errors."),
  suspicions: z
    .array(
      z.strictObject({
        slugs: z.array(Slug).max(6).describe("Entities involved."),
        lineId: z.string().max(128).optional().describe("The line concerned, if one."),
        note: z.string().max(200).describe("What seems off."),
      }),
    )
    .max(8)
    .optional()
    .describe("Things that look wrong but no warning covers."),
});

/** Tinker, only when assembly fails: structural repair ops that code applies and re-tests. */
export const TinkerRepair = maker(
  "TinkerRepair",
  "Structural repairs for a board that failed the tester.",
  {
    moves: z
      .array(
        z.strictObject({
          kind: z.enum(["cast", "object"]).describe("What to move."),
          id: Slug.describe("The character or object."),
          placeId: Slug.describe("The room it goes to."),
          x: Tile("Column"),
          y: Tile("Row"),
        }),
      )
      .max(24)
      .describe("Characters or objects to move."),
    exits: z
      .array(
        z.strictObject({
          placeId: Slug.describe("The room the door is in."),
          to: Slug.describe("The room it leads to."),
          side: Side,
          op: z.enum(["add", "remove"]).describe("Add or remove the door."),
        }),
      )
      .max(12)
      .describe("Doors to add or remove."),
    clueLinks: z
      .array(
        z
          .strictObject({
            clueId: ClueId,
            objectId: Slug.optional().describe("Find the clue on this object."),
            characterId: Slug.optional().describe("Have this character reveal the clue."),
          })
          .refine((l) => (l.objectId === undefined) !== (l.characterId === undefined), {
            message: "exactly one of objectId, characterId",
          })
          // clueId plus exactly one of objectId, characterId: two keys (stated for the CLI, as for foundAt)
          .meta({ minProperties: 2, maxProperties: 2 }),
      )
      .max(8)
      .describe("Where unreachable clues should be found instead."),
    rationale: z.string().max(300).describe("Why these repairs fix the failure."),
  },
);

/** Artist, write slot `art/<id>`: one prop, room style or token. */
export const ArtistArt = maker("ArtistArt", "One piece of art.", {
  style: z.string().max(60).describe("The art style in a few words."),
  palette: z.array(Hex).max(6).describe("Up to 6 colours used."),
  prompt: z.string().max(300).describe("What the art shows, as a short description."),
  asset: z
    .discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("svg").describe("A vector drawing."),
        svg: z
          .string()
          .max(12000)
          .describe(
            "A complete <svg> element: shapes and gradients only, no script, no images, no text.",
          ),
      }),
      z.strictObject({
        kind: z.literal("token").describe("A simple glyph on a coloured disc."),
        glyph: z.string().min(1).max(2).describe("One or two characters shown on the token."),
        color: Hex,
      }),
    ])
    .describe("The art itself: an SVG, or a simple glyph token."),
});

/** Tuner, write slot `tuning`. */
export const TunerTuning = maker("TunerTuning", "Difficulty and hint tuning.", {
  difficulty: z.enum(["easy", "normal", "hard"]).describe("Overall difficulty."),
  hints: z
    .array(
      z.strictObject({
        clueId: ClueId.describe("The clue this hint nudges toward."),
        text: z.string().max(160).describe("The hint, without giving the answer away."),
      }),
    )
    .max(8)
    .describe("Up to 8 hints."),
  params: z
    .strictObject({
      hintAfterTurns: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe("Offer a hint after this many turns without progress."),
      maxAccusations: z
        .number()
        .int()
        .min(1)
        .max(3)
        .optional()
        .describe("Wrong accusations allowed."),
    })
    .describe("Numeric tuning parameters."),
});

/** Critic judge (Haiku): clusters duplicate findings. Not a maker output, so no noop/decline. */
export const CriticJudge = z
  .strictObject({
    clusters: z
      .array(
        z.strictObject({
          findingIds: z
            .array(FindingId.max(12))
            .min(1)
            .max(12)
            .describe("Findings that are the same problem."),
          summary: z.string().max(200).describe("One sentence naming the shared problem."),
        }),
      )
      .max(5)
      .describe("Up to 5 groups of duplicate findings, most serious first."),
  })
  .describe("Your grouping of the pooled findings.");

/** Every schema a catalogue entry may name, by name. The contracts' own schemas are listed here too. */
export const BOT_SCHEMAS = {
  DirectorTurn,
  ArchivistSelect,
  LoreCard,
  PlannerCase,
  PlannerBoard,
  ScribeDialogue,
  InspectorReport,
  TinkerRepair,
  ArtistArt,
  TunerTuning,
  CriticReport,
  VoteBallot,
  CrossExamination,
  CriticJudge,
} as const satisfies Record<string, z.ZodType>;
