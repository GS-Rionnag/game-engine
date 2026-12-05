import { z } from "zod";
import { FactId } from "./world";

export const Provenance = z
  .discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("canon"),
      facts: z
        .array(FactId)
        .min(1)
        .describe("Ids of the world-pack facts that justify this element; at least one."),
    }),
    z.strictObject({
      kind: z.literal("invented"),
      buildsOn: z
        .array(FactId)
        .describe("Ids of the canon facts this invention extends or stays consistent with."),
      note: z.string().describe("One sentence on what was invented and why it fits the canon."),
    }),
  ])
  .describe(
    'Where this element comes from: "canon" if the world pack states it, "invented" if you made it up to fit.',
  );
export type Provenance = z.infer<typeof Provenance>;

const Value = z.union([z.boolean(), z.number(), z.string()]);
export const TilePos = z.strictObject({ x: z.number().int().min(0), y: z.number().int().min(0) });
export type TilePos = z.infer<typeof TilePos>;

export const ConditionLeaf = z.union([
  z.strictObject({ var: z.string(), eq: Value }),
  z.strictObject({ hasClue: z.string() }),
]);
export type ConditionLeaf = z.infer<typeof ConditionLeaf>;

export const Condition = z.union([
  ConditionLeaf,
  z.strictObject({ all: z.array(ConditionLeaf) }),
  z.strictObject({ any: z.array(ConditionLeaf) }),
]);
export type Condition = z.infer<typeof Condition>;

export const Effect = z.union([
  z.strictObject({ set: z.string(), to: Value }),
  z.strictObject({ giveClue: z.string() }),
]);
export type Effect = z.infer<typeof Effect>;

export const CastMember = z.object({
  characterId: FactId,
  name: z
    .string()
    .optional()
    .describe("Display name from the world pack; the player falls back to the id."),
  role: z.enum(["player", "suspect", "culprit", "witness", "npc", "hazard"]),
  placeId: FactId,
  tile: TilePos,
  behavior: z.enum(["idle", "wander", "patrol", "follow"]),
  portrait: z.string().optional(),
  sprite: z.string().optional(),
  provenance: Provenance,
});
export type CastMember = z.infer<typeof CastMember>;

export const BlueprintPlace = z
  .object({
    placeId: FactId,
    name: z
      .string()
      .optional()
      .describe("Display name from the world pack; the player falls back to the id."),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    tiles: z
      .array(z.array(z.number().int()))
      .describe("Tile ids as height rows of width columns each; row 0 is the top."),
    collision: z
      .array(z.array(z.boolean()))
      .describe("Same dimensions as tiles; true marks a blocked tile the player cannot enter."),
    exits: z.array(z.object({ to: FactId, at: TilePos })),
    provenance: Provenance,
  })
  .superRefine((place, ctx) => {
    for (const key of ["tiles", "collision"] as const) {
      const grid: readonly (readonly unknown[])[] = place[key];
      if (grid.length !== place.height) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: `${key} must have ${place.height} rows, got ${grid.length}`,
        });
      }
      grid.forEach((row, y) => {
        if (row.length !== place.width) {
          ctx.addIssue({
            code: "custom",
            path: [key, y],
            message: `${key} row ${y} must have ${place.width} columns, got ${row.length}`,
          });
        }
      });
    }
  });
export type BlueprintPlace = z.infer<typeof BlueprintPlace>;

export const BlueprintObject = z.object({
  objectId: FactId,
  name: z
    .string()
    .optional()
    .describe("Display name from the world pack; the player falls back to the id."),
  placeId: FactId,
  tile: TilePos,
  interaction: z.enum(["inspect", "collect", "use"]),
  clueId: z.string().optional(),
  provenance: Provenance,
});
export type BlueprintObject = z.infer<typeof BlueprintObject>;

export const DialogueNode = z
  .strictObject({
    id: z.string().describe("Unique within this graph; other nodes point here via next."),
    line: z.string(),
    kind: z
      .enum(["fact", "flavour"])
      .describe(
        '"fact" if the line states something about the world (then cite it); "flavour" for pure banter or mood.',
      ),
    traits: z
      .array(z.string())
      .describe("Speech-style traits from the character's profile that this line uses."),
    cites: z
      .array(FactId)
      .describe(
        "Ids of the canon facts this line states. Required and non-empty when kind is fact.",
      ),
    choices: z
      .array(
        z.strictObject({
          text: z.string(),
          next: z.string(),
          requires: Condition.optional(),
          effects: z.array(Effect).optional(),
        }),
      )
      .optional(),
    next: z.string().optional(),
  })
  .refine((node) => node.kind !== "fact" || node.cites.length > 0, {
    path: ["cites"],
    message: "a fact line must cite at least one fact",
  });
export type DialogueNode = z.infer<typeof DialogueNode>;

export const DialogueGraph = z.strictObject({
  characterId: FactId,
  start: z.string().describe("The id of the first node."),
  nodes: z.array(DialogueNode),
});
export type DialogueGraph = z.infer<typeof DialogueGraph>;

export const MysteryPlan = z.object({
  culprit: FactId,
  motive: z.string(),
  clues: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      foundAt: z.object({ objectId: FactId.optional(), characterId: FactId.optional() }),
      implies: FactId.describe(
        "The canon fact (usually the culprit's id) this clue points toward.",
      ),
      provenance: Provenance,
    }),
  ),
});
export type MysteryPlan = z.infer<typeof MysteryPlan>;

export const ExplorePlan = z.object({
  goal: z.string(),
  collectibles: z.array(FactId),
  hazards: z.array(z.object({ ruleId: FactId, characterId: FactId.optional() })),
});
export type ExplorePlan = z.infer<typeof ExplorePlan>;

export const AssetRef = z.object({
  id: z.string(),
  kind: z.enum(["portrait", "sprite", "tile", "prop"]),
  path: z.string(),
});
export type AssetRef = z.infer<typeof AssetRef>;

const shared = {
  meta: z.strictObject({
    id: z.string(),
    worldId: z.string(),
    title: z.string(),
    logline: z.string(),
    prompt: z.string(),
    setupAnswers: z.array(z.strictObject({ questionId: z.string(), answer: z.string() })),
    createdAt: z.string(),
  }),
  cast: z.array(CastMember),
  places: z.array(BlueprintPlace),
  objects: z.array(BlueprintObject),
  dialogue: z.array(DialogueGraph),
  logic: z.strictObject({
    variables: z.array(z.strictObject({ name: z.string(), initial: Value })),
    winWhen: Condition,
    loseWhen: Condition.optional(),
  }),
  art: z.strictObject({
    styleId: z.string(),
    palette: z.array(z.string()),
    assets: z.array(AssetRef),
  }),
};

// Discriminated on the top-level gameType so each variant requires its own plan
// and forbids the other (strictObject), and the schema stays a flat oneOf.
export const Blueprint = z.discriminatedUnion("gameType", [
  z.strictObject({ gameType: z.literal("mystery"), ...shared, mystery: MysteryPlan }),
  z.strictObject({ gameType: z.literal("explore"), ...shared, explore: ExplorePlan }),
]);
export type Blueprint = z.infer<typeof Blueprint>;
