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
