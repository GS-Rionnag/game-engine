import { DatasetWorld } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import characters from "../../../packages/engine/test/fixtures/mystery-dataset/data/characters.json";
import events from "../../../packages/engine/test/fixtures/mystery-dataset/data/events.json";
import factions from "../../../packages/engine/test/fixtures/mystery-dataset/data/factions.json";
import landmarks from "../../../packages/engine/test/fixtures/mystery-dataset/data/landmarks.json";
import locations from "../../../packages/engine/test/fixtures/mystery-dataset/data/locations.json";
import narrative from "../../../packages/engine/test/fixtures/mystery-dataset/data/narrative.json";
import objects from "../../../packages/engine/test/fixtures/mystery-dataset/data/objects.json";
import relationships from "../../../packages/engine/test/fixtures/mystery-dataset/data/relationships.json";
import world from "../../../packages/engine/test/fixtures/mystery-dataset/data/world.json";
import {
  buildDrawer,
  type DrawerCard,
  enqueueOpen,
  filterGroups,
  gistOf,
  highlightFor,
  paceFor,
  pointAtX,
  type QueuedOpen,
  scrollTargetFor,
  threadCurve,
} from "../src/renderer/burrow/drawer/drawer-model";
import { threadPath } from "../src/renderer/lib/live-build/threads";

// The synthetic mystery world only; never the bundled worlds/quillbarrow/data.
const WORLD = DatasetWorld.parse({
  world,
  narrative,
  factions,
  locations,
  landmarks,
  characters,
  objects,
  events,
  relationships,
});
const model = buildDrawer(WORLD);
const card = (slug: string): DrawerCard => {
  const c = model.bySlug.get(slug);
  if (!c) throw new Error(`no card ${slug}`);
  return c;
};

describe("buildDrawer", () => {
  it("groups by kind in the world view's order, names alphabetical within a group", () => {
    expect(model.groups.map((g) => g.title)).toEqual([
      "Characters",
      "Places",
      "Objects",
      "Events",
      "Factions",
      "World",
      "Narrative",
    ]);
    const chars = model.groups[0]?.cards.map((c) => c.name);
    expect(chars).toEqual([
      "Ansel Vell",
      "Dorrit Marsh",
      "Ilse Crane",
      "Nell Brack",
      "Tobin Sallow",
      "Wren Ostle",
    ]);
    // Locations and landmarks share "Places".
    expect(model.groups[1]?.cards.map((c) => c.type)).toEqual(
      expect.arrayContaining(["location", "landmark"]),
    );
    expect(model.bySlug.size).toBe(24);
  });

  it("derives the gist from the type's overview text, first sentence", () => {
    const wren = card("wren-ostle-character");
    expect(wren.gist).toBe(
      "A quick-footed apprentice who knows every canal shortcut and is determined to clear the guild's name when the Tidekey vanishes.",
    );
    expect(wren.gistKey).toBe("characterOverview.characterDescription");
    expect(card("tidekey-object").gist).toBe(
      "A silver key shaped like a wave; it has vanished from the Vell vault and is the heart of the mystery.",
    );
  });

  it("lists key fields per type with labels, resolving slug references to names", () => {
    const wren = card("wren-ostle-character");
    expect(wren.fields.map((f) => f.label)).toEqual(["Role", "Age", "Look", "Manner", "Origin"]);
    expect(wren.typeLabel).toBe("Character");
    const tower = card("drowned-clock-tower-landmark");
    expect(tower.fields).toEqual([
      { key: "landmarkOverview.locationParent", label: "Within", value: "Canal District" },
    ]);
  });

  it("counts relationships at either end", () => {
    const expected = relationships.filter(
      (r) => r.fromSlug === "wren-ostle-character" || r.toSlug === "wren-ostle-character",
    ).length;
    expect(card("wren-ostle-character").relations).toBe(expected);
    expect(expected).toBeGreaterThan(0);
  });
});

describe("gistOf", () => {
  it("cuts a long sentence on a word with an ellipsis, ≤ 160 chars", () => {
    const g = gistOf(`${"word ".repeat(60)}end.`);
    expect(g.length).toBeLessThanOrEqual(160);
    expect(g.endsWith("…")).toBe(true);
    expect(gistOf("One. Two.")).toBe("One.");
  });
});

describe("filterGroups", () => {
  it("matches every word of the query against names, case and accent blind", () => {
    const out = filterGroups(model.groups, "VELL");
    const names = out.flatMap((g) => g.cards.map((c) => c.name));
    expect(names).toEqual(["Ansel Vell", "Vell House", "Vell Trading House"]);
    expect(filterGroups(model.groups, "vell house").flatMap((g) => g.cards.length)).toEqual([1, 1]);
    expect(filterGroups(model.groups, "  ")).toHaveLength(model.groups.length);
    expect(filterGroups(model.groups, "zzz")).toEqual([]);
  });

  it("keeps the card being read visible whatever the query", () => {
    const out = filterGroups(model.groups, "vell", "tidekey-object");
    expect(out.flatMap((g) => g.cards.map((c) => c.slug))).toContain("tidekey-object");
  });
});

describe("highlightFor", () => {
  const wren = card("wren-ostle-character");
  it.each([
    ["visualIdentity.signatureLook", "field:visualIdentity.signatureLook"],
    ["signatureLook", "field:visualIdentity.signatureLook"],
    ["signature_look", "field:visualIdentity.signatureLook"],
    ["Look", "field:visualIdentity.signatureLook"],
    ["visualIdentity", "field:visualIdentity.signatureLook"],
    ["age", "field:characterOverview.age"],
    ["characterDescription", "gist"],
    ["summary", "gist"],
    ["characterOverview", "gist"],
    ["relationships", "relations"],
    ["name", "name"],
    ["entities", "name"],
    [undefined, "name"],
  ])("%s → %s", (field, key) => {
    expect(highlightFor(wren, field)).toBe(key);
  });
});

describe("enqueueOpen", () => {
  const req = (seq: number, slug: string, field?: string) => ({
    seq,
    slug,
    field,
    botId: "archivist-1",
  });
  const slugs = (q: QueuedOpen[]) => q.map((x) => `${x.slug}:${x.seqs.join(",")}`);

  it("queues in order", () => {
    let q: QueuedOpen[] = [];
    q = enqueueOpen(q, req(1, "a"), false);
    q = enqueueOpen(q, req(2, "b"), true);
    q = enqueueOpen(q, req(3, "c"), true);
    expect(slugs(q)).toEqual(["a:1", "b:2", "c:3"]);
  });

  it("coalesces a repeat of a waiting slug in place, newest field winning", () => {
    let q: QueuedOpen[] = [];
    q = enqueueOpen(q, req(1, "a"), false);
    q = enqueueOpen(q, req(2, "b", "age"), true);
    q = enqueueOpen(q, req(3, "c"), true);
    q = enqueueOpen(q, req(4, "b", "look"), true);
    expect(slugs(q)).toEqual(["a:1", "b:2,4", "c:3"]);
    expect(q[1]?.field).toBe("look");
  });

  it("folds an exact repeat of the playing item into it, but replays a new field after it", () => {
    let q: QueuedOpen[] = [];
    q = enqueueOpen(q, req(1, "a", "age"), false);
    q = enqueueOpen(q, req(2, "a", "age"), true);
    expect(slugs(q)).toEqual(["a:1,2"]);
    q = enqueueOpen(q, req(3, "a", "look"), true);
    expect(slugs(q)).toEqual(["a:1,2", "a:3"]);
  });

  it("does not mutate its input", () => {
    const q: QueuedOpen[] = [{ ...req(1, "a"), seqs: [1] }];
    enqueueOpen(q, req(2, "a"), true);
    expect(q[0]?.seqs).toEqual([1]);
  });

  it("speeds up with a backlog", () => {
    expect(paceFor(0)).toBe(1);
    expect(paceFor(1)).toBeGreaterThan(1);
    expect(paceFor(5)).toBeGreaterThan(paceFor(1));
  });
});

describe("threadCurve", () => {
  it("is the M7 thread curve (threadPath) that the ghost rides", () => {
    const from = { x: 140, y: 300 };
    const to = { x: 720, y: 180 };
    const c = threadCurve(from, to);
    const d = threadPath({ x: from.x, y: from.y, leadX: null, edge: null }, to);
    const nums = d.match(/-?\d+(\.\d+)?/g)?.map(Number);
    expect(nums).toEqual([from.x, from.y, c.c1.x, c.c1.y, c.c2.x, c.c2.y, to.x, to.y]);
    expect(c.length).toBeGreaterThan(Math.hypot(580, 120) - 1);
  });

  it("finds where the curve crosses the drawer's edge (the thread's pin)", () => {
    const c = threadCurve({ x: 140, y: 300 }, { x: 720, y: 180 });
    const p = pointAtX(c, 330);
    expect(p.x).toBeCloseTo(330, 1);
    expect(p.y).toBeLessThan(300);
    expect(p.y).toBeGreaterThan(180);
  });
});

describe("scrollTargetFor", () => {
  const view = { scrollTop: 0, clientHeight: 400, scrollHeight: 2000 };
  it("leaves a card that is already in view", () => {
    expect(scrollTargetFor({ top: 100, height: 150 }, view)).toBeNull();
  });
  it("centres a card that is out of view, clamped to the scroll range", () => {
    expect(scrollTargetFor({ top: 900, height: 160 }, view)).toBe(780);
    expect(scrollTargetFor({ top: 1900, height: 90 }, view)).toBe(1600);
    expect(scrollTargetFor({ top: 10, height: 100 }, { ...view, scrollTop: 600 })).toBe(0);
  });
  it("aligns a card taller than the view to its top", () => {
    expect(scrollTargetFor({ top: 900, height: 500 }, view)).toBe(888);
  });
});
