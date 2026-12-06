import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DatasetEntity, DatasetWorld } from "@ce/contracts";
import { loadDataset } from "@ce/world";
import { beforeAll, describe, expect, it } from "vitest";
import {
  buildExplorer,
  detailSections,
  type Explorer,
  filterEntries,
  humanize,
  relationshipLines,
  worldHeader,
} from "../src/renderer/screens/world-explorer-model";

const fixture = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../packages/world/test/fixtures/mini-dataset",
);

let world: DatasetWorld;
let explorer: Explorer;
beforeAll(async () => {
  world = (await loadDataset(fixture)).world;
  explorer = buildExplorer(world);
});

function entityOf(slug: string): DatasetEntity {
  const entry = explorer.bySlug.get(slug);
  if (!entry) throw new Error(`no ${slug}`);
  return entry.entity;
}

describe("world explorer model", () => {
  it("makes tabs in a fixed order, only for types present", () => {
    expect(explorer.tabs.map((t) => t.label)).toEqual([
      "Characters",
      "Places",
      "Objects",
      "Events",
      "Factions",
    ]);
    const trimmed = buildExplorer({ ...world, objects: [], factions: [] });
    expect(trimmed.tabs.map((t) => t.id)).toEqual(["characters", "places", "events"]);
  });

  it("groups locations and landmarks under Places, sorted by name", () => {
    const places = explorer.tabs.find((t) => t.id === "places")?.entries ?? [];
    expect(places.map((e) => e.name)).toEqual(["Fern Hollow", "Mossglen Valley", "Old Bridge"]);
    expect(places.map((e) => e.kind)).toEqual(["Landmark", "Location", "Landmark"]);
    const chars = explorer.tabs.find((t) => t.id === "characters")?.entries ?? [];
    expect(chars.map((e) => e.name)).toEqual(["Moth Warden", "Old Fern", "Pip"]);
  });

  it("filters by name", () => {
    const chars = explorer.tabs[0]?.entries ?? [];
    expect(filterEntries(chars, " fern ").map((e) => e.name)).toEqual(["Old Fern"]);
    expect(filterEntries(chars, "")).toHaveLength(3);
  });

  it("reads the header from the world entity", () => {
    expect(worldHeader(world)).toEqual({
      title: "Mossglen",
      summary: "A tiny invented valley of moss and lanterns.",
    });
  });

  it("labels detail sections and hides empty fields and sections", () => {
    const sections = detailSections(entityOf("pip-character"));
    expect(sections.map((s) => s.label)).toEqual([
      "Character overview",
      "Personality traits",
      "Mystery field",
    ]);
    const overview = sections[0];
    // name (the title says it) and the empty age are gone; lists stay lists.
    expect(overview?.fields.map((f) => f.label)).toEqual([
      "Character description",
      "Alignment affiliations",
    ]);
    expect(overview?.fields[1]?.items).toEqual(["lantern-guild-faction"]);
    expect(detailSections(entityOf("old-fern-character"))).toEqual([]);
    const lantern = detailSections(entityOf("brass-lantern-object"));
    expect(lantern[0]?.fields.map((f) => f.key)).toEqual(["summary"]);
  });

  it("states relationships in both directions as Name — relation — Name", () => {
    const warden = relationshipLines(world, explorer, "moth-warden-character").map((l) => l.text);
    expect(warden).toContain("Moth Warden — guards — Old Bridge");
    const bridge = relationshipLines(world, explorer, "old-bridge-landmark");
    expect(bridge.map((l) => l.text)).toContain("Moth Warden — guards — Old Bridge");
    expect(bridge.map((l) => l.text)).toContain("Old Bridge — part of — Mossglen Valley");
    const incoming = bridge.find((l) => l.text.startsWith("Moth Warden"));
    expect(incoming?.otherSlug).toBe("moth-warden-character");
    expect(incoming?.description).toBe("Stands watch.");
    const outgoing = relationshipLines(world, explorer, "pip-character").find((l) =>
      l.text.includes("owns"),
    );
    expect(outgoing?.otherSlug).toBe("brass-lantern-object");
  });

  it("keeps a relationship to an unknown slug, not clickable, with no empty description", () => {
    const lines = relationshipLines(
      {
        ...world,
        relationships: [{ fromSlug: "pip-character", toSlug: "ghost-slug", type: "knows" }],
      },
      explorer,
      "pip-character",
    );
    expect(lines).toEqual([
      { text: "Pip — knows — ghost-slug", otherSlug: null, description: null },
    ]);
  });

  it("humanizes camelCase keys", () => {
    expect(humanize("locationAndContext")).toBe("Location and context");
  });
});
