// The world SDK over a synthetic world (never a real dataset).
import { describe, expect, it } from "vitest";
import { createWorld, type WorldSlug, world } from "../src/runtime/world";
import { WORLD, type WorldData } from "../src/runtime/world-data";

const SYNTHETIC = {
  v: 1,
  entities: {
    "mira-vell": {
      type: "character",
      name: "Mira Vell",
      summary: "A lamplighter who maps the tunnels.",
    },
    "old-pike": {
      type: "character",
      name: "Old Pike",
      summary: "Keeper of the ferry; owes Mira a favour.",
    },
    "the-sump": {
      type: "location",
      name: "The Sump",
      summary: "Flooded lower tunnels lit by glowworms.",
    },
    "brass-key": { type: "object", name: "Brass Key", summary: "Opens the sluice gate." },
  },
  relations: [
    { from: "mira-vell", type: "lives_in", to: "the-sump" },
    { from: "old-pike", type: "lives_in", to: "the-sump" },
    { from: "mira-vell", type: "owns", to: "brass-key" },
    { from: "mira-vell", type: "knows", to: "old-pike" },
    { from: "mira-vell", type: "knows", to: "old-pike" },
  ],
} as const satisfies WorldData;

describe("world SDK", () => {
  const w = createWorld(SYNTHETIC);

  it("lists entities in module order and returns frozen canon views", () => {
    expect(w.slugs()).toEqual(["mira-vell", "old-pike", "the-sump", "brass-key"]);
    const e = w.entity("the-sump");
    expect(e).toEqual({
      slug: "the-sump",
      type: "location",
      name: "The Sump",
      summary: "Flooded lower tunnels lit by glowworms.",
    });
    expect(Object.isFrozen(e)).toBe(true);
    expect(w.name("brass-key")).toBe("Brass Key");
    expect(Object.isFrozen(w)).toBe(true);
  });

  it("follows relations both ways, deduplicated, in module order", () => {
    expect(w.related("mira-vell", "knows")).toEqual(["old-pike"]);
    expect(w.related("mira-vell", "owns")).toEqual(["brass-key"]);
    expect(w.related("mira-vell", "conflicts_with")).toEqual([]);
    expect(w.relatedFrom("the-sump", "lives_in")).toEqual(["mira-vell", "old-pike"]);
    expect(Object.isFrozen(w.related("mira-vell", "knows"))).toBe(true);
  });

  it("types slugs by the module's keys and throws on unknown slugs at run time", () => {
    // @ts-expect-error: an unknown slug is a type error.
    expect(() => w.name("nobody")).toThrow(/not in this game's world/);
    expect(w.has("old-pike")).toBe(true);
    expect(w.has("nobody")).toBe(false);
    const maybe: string = "old-pike";
    if (w.has(maybe)) expect(w.name(maybe)).toBe("Old Pike");
  });

  it("refuses a malformed module", () => {
    expect(() =>
      createWorld({
        v: 1,
        entities: { "Bad Slug": { type: "x", name: "X", summary: "" } },
        relations: [],
      }),
    ).toThrow(/bad slug/);
    expect(() =>
      createWorld({ v: 1, entities: { a: { type: "x", name: "", summary: "" } }, relations: [] }),
    ).toThrow(/no name/);
    expect(() =>
      createWorld({
        v: 1,
        entities: { a: { type: "x", name: "A", summary: "" } },
        relations: [{ from: "a", type: "knows", to: "ghost" }],
      }),
    ).toThrow(/unlisted entity/);
  });

  it("the kit's default module is empty, so ce.world accepts no slug", () => {
    expect(WORLD.entities).toEqual({});
    expect(world.slugs()).toEqual([]);
    const none: WorldSlug[] = [];
    expect(none).toEqual([]);
  });
});
