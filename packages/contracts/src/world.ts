import { z } from "zod";

export const SourceRef = z.object({
  chapter: z.number(),
  start: z.number(),
  end: z.number(),
  quote: z.string(),
});
export type SourceRef = z.infer<typeof SourceRef>;

export const FactId = z.string().regex(/^(char|place|obj|event|rule)\.[a-z0-9-]+$/);
export type FactId = z.infer<typeof FactId>;

const Sources = z.array(SourceRef).min(1);

export const Character = z.object({
  id: FactId,
  name: z.string(),
  aliases: z.array(z.string()),
  description: z.string(),
  appearance: z.string(),
  personality: z.array(z.string()),
  speech: z.object({
    diction: z.string(),
    catchphrases: z.array(z.string()),
    sampleLines: z.array(z.string()),
  }),
  abilities: z.array(z.string()),
  relationships: z.array(z.object({ to: FactId, kind: z.string() })),
  usualPlaces: z.array(FactId),
  sources: Sources,
});
export type Character = z.infer<typeof Character>;

export const Place = z.object({
  id: FactId,
  name: z.string(),
  description: z.string(),
  connections: z.array(FactId),
  atmosphere: z.string(),
  inhabitants: z.array(FactId),
  sources: Sources,
});
export type Place = z.infer<typeof Place>;

export const WorldObject = z.object({
  id: FactId,
  name: z.string(),
  description: z.string(),
  properties: z.array(z.string()),
  foundIn: z.array(FactId),
  sources: Sources,
});
export type WorldObject = z.infer<typeof WorldObject>;

export const WorldEvent = z.object({
  id: FactId,
  summary: z.string(),
  participants: z.array(FactId),
  place: FactId.nullable(),
  order: z.number(),
  sources: Sources,
});
export type WorldEvent = z.infer<typeof WorldEvent>;

export const WorldRule = z.object({
  id: FactId,
  statement: z.string(),
  appliesTo: z.array(FactId),
  kind: z.enum(["ability", "constraint", "physics", "social"]),
  sources: Sources,
});
export type WorldRule = z.infer<typeof WorldRule>;

export const WorldMeta = z.object({
  id: z.string(),
  title: z.string(),
  sourceEdition: z.string(),
  summary: z.string(),
  tone: z.array(z.string()),
  themes: z.array(z.string()),
  artStyles: z.array(z.string()),
});
export type WorldMeta = z.infer<typeof WorldMeta>;

export const WorldPack = z.object({
  meta: WorldMeta,
  characters: z.array(Character),
  places: z.array(Place),
  objects: z.array(WorldObject),
  events: z.array(WorldEvent),
  rules: z.array(WorldRule),
});
export type WorldPack = z.infer<typeof WorldPack>;

export type WorldIssue = { factId: string; message: string };

export function validateWorldPack(pack: WorldPack): WorldIssue[] {
  const issues: WorldIssue[] = [];
  const known = new Set<string>();

  const collections: [string, { id: string }[]][] = [
    ["char", pack.characters],
    ["place", pack.places],
    ["obj", pack.objects],
    ["event", pack.events],
    ["rule", pack.rules],
  ];

  for (const [prefix, items] of collections) {
    for (const { id } of items) {
      if (known.has(id)) issues.push({ factId: id, message: `duplicate id ${id}` });
      known.add(id);
      if (!id.startsWith(`${prefix}.`)) {
        issues.push({
          factId: id,
          message: `id ${id} must start with "${prefix}." for its collection`,
        });
      }
    }
  }

  const check = (owner: string, refs: readonly (string | null)[]) => {
    for (const ref of refs) {
      if (ref !== null && !known.has(ref)) {
        issues.push({ factId: owner, message: `${owner} references unknown fact ${ref}` });
      }
    }
  };

  for (const c of pack.characters) {
    check(c.id, [...c.relationships.map((r) => r.to), ...c.usualPlaces]);
  }
  for (const p of pack.places) check(p.id, [...p.connections, ...p.inhabitants]);
  for (const o of pack.objects) check(o.id, o.foundIn);
  for (const e of pack.events) check(e.id, [...e.participants, e.place]);
  for (const r of pack.rules) check(r.id, r.appliesTo);

  return issues;
}
