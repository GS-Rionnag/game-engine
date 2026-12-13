import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bySlug, datasetSummary, loadDataset, ofType, related, search } from "../src";

const FIXTURE = fileURLToPath(new URL("./fixtures/mini-dataset", import.meta.url));
const BUNDLED = fileURLToPath(new URL("../../../worlds/quillbarrow", import.meta.url));

function tempCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), "ce-dataset-"));
  cpSync(FIXTURE, dir, { recursive: true });
  return dir;
}

describe("loadDataset (fixture)", () => {
  it("loads every type and reports the dangling slug", async () => {
    const { world, issues } = await loadDataset(FIXTURE);
    expect(world.characters).toHaveLength(3);
    expect(world.locations).toHaveLength(1);
    expect(world.landmarks).toHaveLength(2);
    expect(world.objects).toHaveLength(2);
    expect(world.events).toHaveLength(2);
    expect(world.factions).toHaveLength(1);
    expect(world.relationships).toHaveLength(12);
    expect(issues).toEqual([
      expect.objectContaining({
        kind: "dangling-relationship",
        toSlug: "ghost-slug-character",
        missing: ["ghost-slug-character"],
      }),
    ]);
  });

  it("passes unknown keys through", async () => {
    const { world } = await loadDataset(FIXTURE);
    expect(
      (world.characters[0]?.data as Record<string, unknown> | undefined)?.mysteryField,
    ).toEqual({
      kept: true,
    });
  });

  it("reports duplicate slugs instead of throwing", async () => {
    const dir = tempCopy();
    try {
      const path = join(dir, "data", "objects.json");
      const dup = { type: "object", name: "Twin", slug: "pip-character", data: {} };
      writeFileSync(path, JSON.stringify([dup]));
      const { issues } = await loadDataset(dir);
      expect(issues).toContainEqual({ kind: "duplicate-slug", slug: "pip-character" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("names the file for a missing file, bad JSON and a bad schema", async () => {
    const dir = tempCopy();
    try {
      rmSync(join(dir, "data", "events.json"));
      await expect(loadDataset(dir)).rejects.toThrow(/events\.json/);
      writeFileSync(join(dir, "data", "events.json"), "{nope");
      await expect(loadDataset(dir)).rejects.toThrow(/events\.json/);
      writeFileSync(
        join(dir, "data", "events.json"),
        JSON.stringify([{ type: "event", name: "x", slug: "Bad Slug", data: {} }]),
      );
      await expect(loadDataset(dir)).rejects.toThrow(/events\.json: 0\.slug/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("dataset queries (fixture)", () => {
  it("bySlug and ofType", async () => {
    const { world } = await loadDataset(FIXTURE);
    expect(bySlug(world, "pip-character")?.name).toBe("Pip");
    expect(bySlug(world, "nope")).toBeUndefined();
    expect(ofType(world, "object").map((e) => e.slug)).toEqual([
      "brass-lantern-object",
      "moss-key-object",
    ]);
  });

  it("related filters by type and direction", async () => {
    const { world } = await loadDataset(FIXTURE);
    const owns = related(world, "pip-character", { types: ["owns"] });
    expect(owns.map((r) => r.entity?.slug)).toEqual(["brass-lantern-object"]);
    expect(related(world, "brass-lantern-object", { direction: "out" })).toEqual([]);
    expect(related(world, "brass-lantern-object", { direction: "in" })).toHaveLength(1);
    expect(related(world, "brass-lantern-object")[0]?.entity?.slug).toBe("pip-character");
    const ghost = related(world, "pip-character").find((r) => r.relationship.type === "knows");
    expect(ghost?.entity).toBeUndefined();
  });

  it("search ranks names above overview text and honours limit", async () => {
    const { world } = await loadDataset(FIXTURE);
    expect(search(world, "pip")[0]?.slug).toBe("pip-character");
    expect(search(world, "bridge").map((e) => e.slug)).toContain("old-bridge-landmark");
    expect(search(world, "bridge", { limit: 1 })).toHaveLength(1);
    expect(search(world, "zzzz")).toEqual([]);
    expect(search(world, "")).toEqual([]);
  });

  it("datasetSummary lists by type and respects maxChars", async () => {
    const { world } = await loadDataset(FIXTURE);
    const full = datasetSummary(world);
    expect(full).toContain("## Characters");
    expect(full).toContain("pip-character: Pip");
    expect(full).toContain("fern-hollow-landmark: Fern Hollow");
    const small = datasetSummary(world, { maxChars: 120 });
    expect(small.length).toBeLessThanOrEqual(120);
  });
});

describe("bundled world (Quillbarrow)", () => {
  it("loads with the documented counts and no issues", async () => {
    const { world, issues } = await loadDataset(BUNDLED);
    expect(world.characters).toHaveLength(12);
    expect(world.landmarks).toHaveLength(8);
    expect(world.locations).toHaveLength(3);
    expect(world.objects).toHaveLength(10);
    expect(world.events).toHaveLength(12);
    expect(world.factions).toHaveLength(4);
    expect(world.relationships).toHaveLength(81);
    expect(issues).toEqual([]);
  });
});
