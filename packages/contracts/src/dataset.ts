import { z } from "zod";

/** Lenient schemas for the story-world dataset (`worlds/<id>/data/*.json`). Unknown keys pass through; `""` means "the book doesn't say". */

export const DatasetSlug = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);

const text = z.string().optional();
const section = <T extends z.core.$ZodLooseShape>(shape: T) => z.looseObject(shape).optional();

export const DatasetEntityType = z.enum([
  "world",
  "faction",
  "location",
  "landmark",
  "character",
  "object",
  "event",
  "narrative",
]);
export type DatasetEntityType = z.infer<typeof DatasetEntityType>;

export const DatasetEntity = z.looseObject({
  type: DatasetEntityType,
  name: z.string(),
  slug: DatasetSlug,
  data: z.looseObject({
    id: text,
    characterOverview: section({
      name: text,
      age: text,
      timePeriod: text,
      occupationRole: text,
      characterDescription: text,
    }),
    personalityTraits: section({ socialDynamics: text }),
    visualIdentity: section({ signatureLook: text }),
    loreHighlights: section({ originStory: text, developmentArc: text, worldConnection: text }),
    eventOverview: section({ name: text, summary: text, timeline: text, classification: text }),
    causeAndEffect: section({ consequences: text }),
    locationAndContext: section({
      conflictType: text,
      primaryLandmarkId: text,
      primaryLocationId: text,
    }),
    landmarkOverview: section({ name: text, summary: text, locationParent: text }),
    locationOverview: section({ name: text, summary: text, worldContext: text }),
    objectOverview: section({ name: text, origin: text, summary: text }),
    factionOverview: section({ name: text, origin: text, summary: text }),
    worldOverview: section({ name: text, description: text, primaryTone: text }),
    narrativeOverview: section({ name: text, tone: text, summary: text }),
  }),
});
export type DatasetEntity = z.infer<typeof DatasetEntity>;

export const DatasetRelationship = z.looseObject({
  fromSlug: DatasetSlug,
  toSlug: DatasetSlug,
  type: z.string(),
  metadata: z.looseObject({ description: text }).optional(),
});
export type DatasetRelationship = z.infer<typeof DatasetRelationship>;

export const DatasetWorld = z.looseObject({
  world: DatasetEntity,
  narrative: DatasetEntity,
  factions: z.array(DatasetEntity),
  locations: z.array(DatasetEntity),
  landmarks: z.array(DatasetEntity),
  characters: z.array(DatasetEntity),
  objects: z.array(DatasetEntity),
  events: z.array(DatasetEntity),
  relationships: z.array(DatasetRelationship),
});
export type DatasetWorld = z.infer<typeof DatasetWorld>;

/** One relationship a line of player-facing text asserts, as a slug triple checked against `relationships`. */
export const CanonClaim = z
  .strictObject({
    subject: DatasetSlug.describe(
      "Dataset slug of the entity the line is about, e.g. the speaker or the character named.",
    ),
    relation: z
      .string()
      .regex(/^[a-z][a-z_]{0,63}$/)
      .describe(
        "Relationship type in snake_case, as the dataset spells it: lives_in, located_in, owns, member_of, participates_in, allied_with, conflicts_with, knows, ...",
      ),
    object: DatasetSlug.describe("Dataset slug of the entity the subject is related to."),
    lineId: z
      .string()
      .max(128)
      .optional()
      .describe("Id of the dialogue node or clue whose text makes this claim, if any."),
  })
  .describe('One fact a line asserts: "this line asserts <subject> <relation> <object>".');
export type CanonClaim = z.infer<typeof CanonClaim>;
