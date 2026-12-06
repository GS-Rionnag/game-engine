import type { MakerBotType, OrderSpec } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  acquire,
  canAcquire,
  deriveSlot,
  hasRole,
  LeaseHeld,
  READ_SLOTS,
  readSlotsOf,
  releaseAll,
  resolveReads,
  type SlotEntry,
  UnknownRoleError,
  WRITE_SLOTS,
  writeSlotsOf,
} from "../../src/burrow";
import { makeWb } from "./helpers";

const spec = (over: Partial<OrderSpec> = {}): OrderSpec => ({
  id: "o-1",
  to: "bot-1",
  task: "do it",
  ...over,
});
const entry = (): SlotEntry => ({ value: {}, version: 1, fieldVersions: {}, by: "engine" });
const wbWith = (...slots: string[]) =>
  makeWb({ slots: Object.fromEntries(slots.map((s) => [s, entry()])) });

describe("WRITE_SLOTS", () => {
  it("has the doc's table", () => {
    expect(WRITE_SLOTS).toEqual({
      archivist: ["lore"],
      planner: ["case", "board"],
      scribe: ["dialogue"],
      artist: ["art"],
      tinker: ["blueprint"],
      tuner: ["tuning"],
      inspector: ["report"],
      critic: null,
    });
  });

  it("never lets a type read its own write kinds through READ_SLOTS", () => {
    for (const [type, kinds] of Object.entries(WRITE_SLOTS)) {
      const reads = readSlotsOf(type as MakerBotType).map((p) => p.replace("/*", ""));
      for (const k of kinds ?? []) expect(reads).not.toContain(k);
    }
  });
});

describe("deriveSlot", () => {
  it("derives fixed single-kind slots", () => {
    const wb = makeWb();
    expect(deriveSlot("archivist", spec(), wb)).toEqual({ slot: "lore" });
    expect(deriveSlot("tinker", spec(), wb)).toEqual({ slot: "blueprint" });
    expect(deriveSlot("tuner", spec(), wb)).toEqual({ slot: "tuning" });
    expect(deriveSlot("inspector", spec(), wb)).toEqual({ slot: "report" });
    expect(deriveSlot("tinker", spec({ slot: "blueprint" }), wb)).toEqual({ slot: "blueprint" });
  });

  it("gives critics no slot", () => {
    expect(deriveSlot("critic", spec(), makeWb())).toEqual({ slot: null });
  });

  it("rejects a mismatched hint", () => {
    const wb = makeWb();
    for (const [type, hint] of [
      ["archivist", "case"],
      ["planner", "lore"],
      ["scribe", "art/moth"],
      ["artist", "dialogue/moth"],
      ["tinker", "tuning"],
      ["inspector", "blueprint"],
      ["critic", "report"],
    ] as const) {
      const r = deriveSlot(type, spec({ slot: hint }), wb);
      expect(r, `${type} ← ${hint}`).toHaveProperty("error");
      expect((r as { error: string }).error).toContain(hint);
    }
  });

  it("lets the planner's hint pick case or board, defaulting to case", () => {
    const wb = makeWb();
    expect(deriveSlot("planner", spec(), wb)).toEqual({ slot: "case" });
    expect(deriveSlot("planner", spec({ slot: "board" }), wb)).toEqual({ slot: "board" });
    expect(deriveSlot("planner", spec({ slot: "case" }), wb)).toEqual({ slot: "case" });
  });

  it("gives a scribe dialogue/<slug> from the hint or its one ref", () => {
    const wb = makeWb();
    expect(deriveSlot("scribe", spec({ slot: "dialogue/moth-warden" }), wb)).toEqual({
      slot: "dialogue/moth-warden",
    });
    expect(deriveSlot("scribe", spec({ refs: ["moth-warden"] }), wb)).toEqual({
      slot: "dialogue/moth-warden",
    });
  });

  it("narrows a scribe's refs to the case file's cast", () => {
    const wb = makeWb({
      slots: {
        case: {
          ...entry(),
          value: { cast: [{ id: "moth-warden" }, { id: "owl" }, { name: "no id" }] },
        },
      },
    });
    expect(deriveSlot("scribe", spec({ refs: ["old-mill", "moth-warden"] }), wb)).toEqual({
      slot: "dialogue/moth-warden",
    });
    expect(deriveSlot("scribe", spec({ refs: ["moth-warden", "owl"] }), wb)).toHaveProperty(
      "error",
    );
  });

  it("errors for a scribe without a cast slug", () => {
    const wb = makeWb();
    expect(deriveSlot("scribe", spec(), wb)).toHaveProperty("error");
    expect(deriveSlot("scribe", spec({ refs: [] }), wb)).toHaveProperty("error");
    expect(deriveSlot("scribe", spec({ refs: ["a", "b"] }), wb)).toHaveProperty("error");
    expect(deriveSlot("scribe", spec({ refs: ["x".repeat(65)] }), wb)).toHaveProperty("error");
  });

  it("gives an artist art/<id> from the hint, its one ref, or the order id", () => {
    const wb = makeWb();
    expect(deriveSlot("artist", spec({ slot: "art/cover" }), wb)).toEqual({ slot: "art/cover" });
    expect(deriveSlot("artist", spec({ refs: ["moth-warden"] }), wb)).toEqual({
      slot: "art/moth-warden",
    });
    expect(deriveSlot("artist", spec({ id: "art-pass", refs: ["a", "b"] }), wb)).toEqual({
      slot: "art/art-pass",
    });
  });
});

describe("READ_SLOTS / resolveReads", () => {
  it("documents a read set for every maker type", () => {
    expect(Object.keys(READ_SLOTS).sort()).toEqual(Object.keys(WRITE_SLOTS).sort());
    expect(readSlotsOf("archivist")).toEqual([]);
  });

  it("resolves exact kinds and patterns against existing slots only", () => {
    const wb = wbWith("lore", "case", "dialogue/owl", "dialogue/moth", "art/cover", "report");
    expect(resolveReads("planner", wb)).toEqual(["lore"]);
    expect(resolveReads("scribe", wb)).toEqual(["lore", "case"]);
    expect(resolveReads("artist", wb)).toEqual(["lore", "case", "dialogue/moth", "dialogue/owl"]);
    expect(resolveReads("tinker", wb)).toEqual([
      "case",
      "dialogue/moth",
      "dialogue/owl",
      "art/cover",
    ]);
    expect(resolveReads("archivist", wb)).toEqual([]);
  });

  it("resolves nothing on an empty workbench", () => {
    for (const t of Object.keys(READ_SLOTS) as MakerBotType[]) {
      expect(resolveReads(t, makeWb())).toEqual([]);
    }
  });

  it("does not match a pattern across kinds", () => {
    const wb = wbWith("art/dialogue", "dialogue/art");
    expect(resolveReads("artist", wb)).toEqual(["dialogue/art"]);
  });
});

describe("leases", () => {
  it("lets one writer hold a slot", () => {
    const l0 = { writers: {} };
    expect(canAcquire(l0, "lore")).toBe(true);
    const l1 = acquire(l0, "lore", "o-1");
    expect(l1.writers).toEqual({ lore: "o-1" });
    expect(l0.writers).toEqual({});
    expect(canAcquire(l1, "lore")).toBe(false);
    expect(canAcquire(l1, "case")).toBe(true);
  });

  it("refuses a second writer on one slot", () => {
    const l = acquire({ writers: {} }, "dialogue/moth", "o-1");
    expect(() => acquire(l, "dialogue/moth", "o-2")).toThrow(LeaseHeld);
    expect(() => acquire(l, "dialogue/moth", "o-2")).toThrow(/dialogue\/moth.*o-1/);
  });

  it("is idempotent for the holder", () => {
    const l = acquire({ writers: {} }, "lore", "o-1");
    expect(acquire(l, "lore", "o-1")).toEqual(l);
  });

  it("treats a null slot as always free and never stored", () => {
    const l = { writers: { lore: "o-1" } };
    expect(canAcquire(l, null)).toBe(true);
    expect(acquire(l, null, "o-2")).toEqual(l);
  });

  it("releases every slot an order held and nothing else", () => {
    let l = acquire({ writers: {} }, "lore", "o-1");
    l = acquire(l, "case", "o-1");
    l = acquire(l, "board", "o-2");
    const r = releaseAll(l, "o-1");
    expect(r.writers).toEqual({ board: "o-2" });
    expect(canAcquire(r, "lore")).toBe(true);
    expect(releaseAll(r, "o-9")).toEqual(r);
  });
});

describe("roles with no table entry yet", () => {
  const coder = "coder" as MakerBotType;

  it("hasRole knows exactly the roles in both tables", () => {
    for (const t of Object.keys(WRITE_SLOTS)) expect(hasRole(t)).toBe(true);
    expect(hasRole("coder")).toBe(false);
    expect(hasRole("toString")).toBe(false);
  });

  it("the accessors give the tables' values for a known role", () => {
    expect(writeSlotsOf("planner")).toEqual(["case", "board"]);
    expect(writeSlotsOf("critic")).toBeNull();
    expect(readSlotsOf("planner")).toEqual(["lore"]);
  });

  it("the accessors refuse an unknown role with a typed error", () => {
    expect(() => writeSlotsOf(coder)).toThrow(UnknownRoleError);
    expect(() => readSlotsOf(coder)).toThrow(/role not available yet: coder/);
    expect(() => writeSlotsOf("toString" as MakerBotType)).toThrow(UnknownRoleError);
  });

  it("deriveSlot and resolveReads refuse it rather than crash on a missing entry", () => {
    expect(() => deriveSlot(coder, spec(), makeWb())).toThrow(UnknownRoleError);
    expect(() => resolveReads(coder, makeWb())).toThrow(UnknownRoleError);
  });
});
