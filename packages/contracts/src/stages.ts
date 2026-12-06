import { z } from "zod";
import { BlueprintObject, CastMember, DialogueGraph, Provenance, WorldRef } from "./blueprint";

export const Question = z.object({
  id: z.string().describe("Short stable id, e.g. tone."),
  text: z.string().describe("The question as shown to the player, one sentence."),
  options: z.array(z.string()).min(2).max(4).describe("2-4 short, mutually exclusive answers."),
  default: z.string().describe("The recommended answer; must be exactly one of options."),
});

export type Question = z.infer<typeof Question>;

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
  featured: z
    .array(WorldRef)
    .max(12)
    .optional()
    .describe("Optional ids of world characters/places/objects the game should feature."),
});
export type DirectorOutput = z.infer<typeof DirectorOutput>;

const Pick = z.object({
  id: WorldRef.describe("A world entity id that exists in the world summary; never invent ids."),
  why: z.string().describe("One sentence on why this belongs in the game."),
});

export const LorekeeperOutput = z.object({
  characters: z
    .array(Pick)
    .min(4)
    .max(8)
    .describe("Characters to feature, the player character included."),
  places: z.array(Pick).min(2).max(4).describe("Places that become rooms."),
  objects: z.array(Pick).min(2).max(8).describe("Objects that can appear in rooms or hold clues."),
  rules: z.array(Pick).max(5).describe("World rules that should shape the game; may be empty."),
});
export type LorekeeperOutput = z.infer<typeof LorekeeperOutput>;

const Side = z.enum(["north", "south", "east", "west"]);

const DesignRoom = z.object({
  placeId: WorldRef.describe("A place id chosen by the Lorekeeper."),
  width: z.number().int().min(6).max(14).describe("Room width in tiles."),
  height: z.number().int().min(5).max(10).describe("Room height in tiles."),
  exits: z
    .array(
      z.object({
        toPlaceId: WorldRef.describe("The room this door leads to; that room needs a door back."),
        side: Side.describe("Which wall the door is on; a layout step centres it on that wall."),
      }),
    )
    .describe("Doors to other rooms. Every room must be reachable from every other."),
  provenance: Provenance,
});

const DesignCast = z.object({
  characterId: CastMember.shape.characterId,
  role: CastMember.shape.role.describe(
    "player for the one playable character; culprit for exactly one suspect; witness or npc for others.",
  ),
  placeId: WorldRef.describe("The room this character stands in."),
  x: z.number().int().min(0).describe("Tile column inside the room's floor (not on a wall)."),
  y: z.number().int().min(0).describe("Tile row inside the room's floor (not on a wall)."),
  behavior: CastMember.shape.behavior,
  provenance: Provenance,
});

const DesignObject = z.object({
  objectId: BlueprintObject.shape.objectId,
  placeId: WorldRef.describe("The room this object sits in."),
  x: z.number().int().min(0).describe("Tile column inside the room's floor."),
  y: z.number().int().min(0).describe("Tile row inside the room's floor."),
  interaction: BlueprintObject.shape.interaction,
  clueId: z
    .string()
    .optional()
    .describe("Id of the clue found here, if any; must match a mystery clue id."),
  provenance: Provenance,
});

const DesignClue = z.object({
  id: z.string().describe("Unique clue id, e.g. clue.torn-glove."),
  text: z.string().describe("What the player learns, one or two sentences."),
  foundAt: z
    .object({
      objectId: WorldRef.optional().describe("Set when the clue is found by inspecting an object."),
      characterId: WorldRef.optional().describe(
        "Set when a character reveals the clue in dialogue.",
      ),
    })
    .describe("Exactly one of objectId or characterId."),
  implies: WorldRef.describe("The canon fact (usually the culprit's id) this clue points toward."),
  provenance: Provenance,
});

export const DesignerOutput = z.object({
  title: z.string(),
  logline: z.string().describe("One sentence pitch."),
  playerCharacter: WorldRef.describe(
    "The playable character's id; also appears in cast with role player.",
  ),
  rooms: z.array(DesignRoom).min(2).max(4),
  cast: z.array(DesignCast),
  objects: z.array(DesignObject),
  mystery: z.object({
    culpritId: WorldRef.describe("The suspect who did it; must be in cast with role culprit."),
    motive: z.string().describe("Why the culprit did it, consistent with canon."),
    clues: z
      .array(DesignClue)
      .min(3)
      .max(6)
      .describe("Every clue must be reachable, and together they must single out the culprit."),
  }),
});
export type DesignerOutput = z.infer<typeof DesignerOutput>;

export const WriterOutput = z.object({
  dialogue: z
    .array(DialogueGraph)
    .describe("One graph per cast member except the player character."),
});
export type WriterOutput = z.infer<typeof WriterOutput>;
