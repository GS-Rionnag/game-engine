import { fileURLToPath } from "node:url";
import { loadDataset } from "@ce/world";
import { describe, expect, it } from "vitest";

const FIXTURE = fileURLToPath(new URL("./", import.meta.url));

const REQUIRED_TYPES = [
  "lives_in",
  "located_in",
  "owns",
  "belongs_to",
  "member_of",
  "participates_in",
  "occurs_at",
  "works_for",
  "allied_with",
  "conflicts_with",
  "related_to",
  "knows",
  "guards",
  "references_character",
  "references_event",
];

describe("mystery-dataset fixture", () => {
  it("loads with no issues and the documented counts", async () => {
    const { world, issues } = await loadDataset(FIXTURE);
    expect(issues).toEqual([]);
    expect(world.characters).toHaveLength(6);
    expect(world.landmarks).toHaveLength(4);
    expect(world.locations).toHaveLength(2);
    expect(world.factions).toHaveLength(2);
    expect(world.objects).toHaveLength(4);
    expect(world.events).toHaveLength(4);
  });

  it("covers every required relationship type", async () => {
    const { world } = await loadDataset(FIXTURE);
    const types = new Set(world.relationships.map((r) => r.type));
    for (const type of REQUIRED_TYPES) {
      expect(types, `missing relationship type ${type}`).toContain(type);
    }
  });

  it("has exactly one character with the most relationships", async () => {
    const { world } = await loadDataset(FIXTURE);
    const counts = world.characters.map((c) => ({
      slug: c.slug,
      count: world.relationships.filter((r) => r.fromSlug === c.slug || r.toSlug === c.slug)
        .length,
    }));
    const max = Math.max(...counts.map((c) => c.count));
    const leaders = counts.filter((c) => c.count === max);
    expect(leaders.map((c) => c.slug)).toEqual(["wren-ostle-character"]);
  });
});
