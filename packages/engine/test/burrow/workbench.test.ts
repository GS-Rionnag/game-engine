import { describe, expect, it } from "vitest";
import {
  applyPatch,
  emptyWorkbench,
  isStaleAtCompletion,
  LOCK_FIELD,
  MERGE_RULES,
  type OrderRecord,
  type Patch,
  type SlotEntry,
  sliceFor,
  staleDependents,
  type Workbench,
} from "../../src/burrow";
import { makeConfig, makeOrder, makeWb } from "./helpers";

/** Recursively freezes `x` so any mutation by the code under test throws. */
function deepFreeze<T>(x: T): T {
  if (x !== null && typeof x === "object" && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x as Record<string, unknown>)) deepFreeze(v);
  }
  return x;
}

function entry(value: Record<string, unknown>, version: number, extra: Partial<SlotEntry> = {}) {
  const fieldVersions: Record<string, number> = {};
  for (const k of Object.keys(value)) fieldVersions[k] = version;
  return { value, version, fieldVersions, by: "o-0", ...extra } satisfies SlotEntry;
}

function ok(r: ReturnType<typeof applyPatch>) {
  if (!r.ok) throw new Error(`expected ok, got conflict: ${r.conflict.reason}`);
  return r;
}

function conflict(r: ReturnType<typeof applyPatch>) {
  if (r.ok) throw new Error("expected a conflict");
  return r.conflict;
}

const archivist = (o: Partial<OrderRecord> = {}) =>
  makeOrder({ state: "running", readVersions: {}, ...o });
const planner = (o: Partial<OrderRecord> = {}) =>
  makeOrder({
    id: "o-plan",
    botType: "planner",
    slot: "case",
    reads: ["lore"],
    state: "running",
    ...o,
  });

describe("MERGE_RULES", () => {
  it("covers every slot kind and follows the documented table", () => {
    expect(Object.keys(MERGE_RULES).sort()).toEqual(
      ["art", "blueprint", "board", "case", "dialogue", "lore", "report", "tuning"].sort(),
    );
    expect(MERGE_RULES.lore.cards).toBe("append");
    expect(MERGE_RULES.case).toMatchObject({
      culprit: "owned",
      motive: "owned",
      means: "owned",
      opportunity: "owned",
      whoIsWhere: "owned",
      clues: "append",
      redHerrings: "append",
      cast: "append",
    });
    expect(MERGE_RULES.board).toMatchObject({ rooms: "append", layout: "owned" });
    expect(MERGE_RULES.dialogue).toMatchObject({ nodes: "append", voice: "owned" });
    for (const k of ["art", "blueprint", "tuning", "report"] as const) {
      expect(Object.values(MERGE_RULES[k]).every((r) => r === "owned")).toBe(true);
    }
    expect(LOCK_FIELD).toBe("locked");
    for (const rules of Object.values(MERGE_RULES))
      expect(Object.keys(rules)).not.toContain(LOCK_FIELD);
  });
});

describe("emptyWorkbench", () => {
  it("starts at version 0 with the request and nothing else", () => {
    const config = makeConfig({ crew: "small" });
    const wb = emptyWorkbench("b-1", "a heist", config);
    expect(wb).toEqual(
      makeWb({ buildId: "b-1", request: { prompt: "a heist", answers: [] }, config }),
    );
  });
});

describe("applyPatch: append fields", () => {
  it("creates the slot, merges later appends and dedupes by id (keep first, report the rest)", () => {
    const wb0 = deepFreeze(makeWb());
    const r1 = ok(
      applyPatch(wb0, archivist(), {
        slot: "lore",
        ops: [{ op: "append", field: "cards", items: [{ id: "c1" }, { id: "c2" }] }],
      }),
    );
    expect(r1.ignored).toEqual([]);
    const lore1 = r1.wb.slots.lore as SlotEntry;
    expect(lore1.value.cards).toEqual([{ id: "c1" }, { id: "c2" }]);
    expect(lore1).toMatchObject({ version: 1, fieldVersions: { cards: 1 }, by: "o-1" });

    const wb1 = deepFreeze(r1.wb);
    const r2 = ok(
      applyPatch(wb1, archivist({ id: "o-2" }), {
        slot: "lore",
        ops: [
          {
            op: "append",
            field: "cards",
            items: [
              { id: "c2", text: "late" } as { id: string },
              { id: "c3" },
              { id: "c3", text: "dup" } as { id: string },
            ],
          },
        ],
      }),
    );
    expect((r2.wb.slots.lore as SlotEntry).value.cards).toEqual([
      { id: "c1" },
      { id: "c2" },
      { id: "c3" },
    ]);
    expect(r2.ignored).toEqual([
      { field: "cards", id: "c2", reason: "duplicate" },
      { field: "cards", id: "c3", reason: "duplicate" },
    ]);
    expect(r2.wb.version).toBe(2);
    expect((r2.wb.slots.lore as SlotEntry).by).toBe("o-2");
  });

  it("merges appends even when the field changed after the order read it (no conflict)", () => {
    const wb = deepFreeze(
      makeWb({ version: 5, slots: { lore: entry({ cards: [{ id: "a" }] }, 5) } }),
    );
    const r = ok(
      applyPatch(wb, archivist({ readVersions: { lore: 1 } }), {
        slot: "lore",
        ops: [{ op: "append", field: "cards", items: [{ id: "b" }] }],
      }),
    );
    expect((r.wb.slots.lore as SlotEntry).value.cards).toEqual([{ id: "a" }, { id: "b" }]);
  });

  it("removes by ids and reports unknown ids as ignored", () => {
    const wb = deepFreeze(
      makeWb({ version: 1, slots: { lore: entry({ cards: [{ id: "a" }, { id: "b" }] }, 1) } }),
    );
    const r = ok(
      applyPatch(wb, archivist({ readVersions: { lore: 1 } }), {
        slot: "lore",
        ops: [{ op: "remove", field: "cards", ids: ["a", "zz"] }],
      }),
    );
    expect((r.wb.slots.lore as SlotEntry).value.cards).toEqual([{ id: "b" }]);
    expect(r.ignored).toEqual([{ field: "cards", id: "zz", reason: "missing" }]);
  });
});

describe("applyPatch: owned fields and atomicity", () => {
  const caseWb = () =>
    deepFreeze(
      makeWb({
        version: 3,
        slots: {
          case: {
            value: { culprit: "char.a", motive: "greed", clues: [{ id: "k1" }] },
            version: 3,
            fieldVersions: { culprit: 3, motive: 1, clues: 1 },
            by: "o-0",
          },
        },
      }),
    );

  it("an owned set conflicts when the field was written after the order read the slot; nothing applies", () => {
    const wb = caseWb();
    const before = structuredClone(wb);
    const c = conflict(
      applyPatch(wb, planner({ readVersions: { case: 2, lore: 0 } }), {
        slot: "case",
        ops: [
          { op: "append", field: "clues", items: [{ id: "k2" }] },
          { op: "set", field: "culprit", value: "char.b" },
        ],
      }),
    );
    expect(c.field).toBe("culprit");
    expect(c.reason).toMatch(/culprit/);
    expect(wb).toEqual(before);
  });

  it("an owned set applies when the field is no newer than the order's read (other fields may be)", () => {
    const wb = caseWb();
    const r = ok(
      applyPatch(wb, planner({ readVersions: { case: 2 } }), {
        slot: "case",
        ops: [{ op: "set", field: "motive", value: "revenge" }],
      }),
    );
    const c = r.wb.slots.case as SlotEntry;
    expect(c.value).toEqual({ culprit: "char.a", motive: "revenge", clues: [{ id: "k1" }] });
    expect(c.fieldVersions).toEqual({ culprit: 3, motive: 4, clues: 1 });
    expect(c.version).toBe(4);
  });

  it("an owned set with no readVersions counts as having read version 0", () => {
    const wb = caseWb();
    conflict(
      applyPatch(wb, planner(), {
        slot: "case",
        ops: [{ op: "set", field: "motive", value: "x" }],
      }),
    );
  });

  it("rejects unknown fields, wrong ops for a field's rule and malformed items", () => {
    const wb = caseWb();
    const o = planner({ readVersions: { case: 3 } });
    expect(
      conflict(
        applyPatch(wb, o, { slot: "case", ops: [{ op: "set", field: "weather", value: 1 }] }),
      ).reason,
    ).toMatch(/unknown field/);
    expect(
      conflict(applyPatch(wb, o, { slot: "case", ops: [{ op: "set", field: "clues", value: [] }] }))
        .reason,
    ).toMatch(/append/);
    expect(
      conflict(
        applyPatch(wb, o, { slot: "case", ops: [{ op: "append", field: "culprit", items: [] }] }),
      ).reason,
    ).toMatch(/owned/);
    expect(
      conflict(
        applyPatch(wb, o, {
          slot: "case",
          ops: [{ op: "append", field: "clues", items: [{ id: 7 } as unknown as { id: string }] }],
        }),
      ).reason,
    ).toMatch(/id/);
  });

  it("rejects an empty patch", () => {
    expect(conflict(applyPatch(caseWb(), planner(), { slot: "case", ops: [] })).reason).toMatch(
      /empty/,
    );
  });
});

describe("applyPatch: slot checks", () => {
  it("rejects a patch whose slot is not the order's write slot", () => {
    const wb = deepFreeze(makeWb());
    expect(
      conflict(
        applyPatch(wb, archivist(), {
          slot: "case",
          ops: [{ op: "set", field: "motive", value: "x" }],
        }),
      ).reason,
    ).toMatch(/slot/);
    expect(
      conflict(
        applyPatch(wb, archivist({ slot: null }), {
          slot: "lore",
          ops: [{ op: "append", field: "cards", items: [{ id: "a" }] }],
        }),
      ).reason,
    ).toMatch(/slot/);
  });

  it("a locked slot rejects a write without an unlock op, and an unlock op from a non-engine order", () => {
    const wb = deepFreeze(
      makeWb({ version: 2, slots: { case: entry({ motive: "greed" }, 2, { locked: true }) } }),
    );
    const before = structuredClone(wb);
    const o = planner({ readVersions: { case: 2 } });
    expect(
      conflict(
        applyPatch(wb, o, { slot: "case", ops: [{ op: "set", field: "motive", value: "x" }] }),
      ).reason,
    ).toMatch(/locked/);
    expect(
      conflict(
        applyPatch(wb, o, {
          slot: "case",
          ops: [
            { op: "set", field: "locked", value: false },
            { op: "set", field: "motive", value: "x" },
          ],
        }),
      ).reason,
    ).toMatch(/engine/);
    expect(wb).toEqual(before);
  });

  it("only the engine may lock, and a lock value must be boolean", () => {
    const wb = deepFreeze(makeWb({ version: 1, slots: { case: entry({ motive: "m" }, 1) } }));
    const lock: Patch = { slot: "case", ops: [{ op: "set", field: "locked", value: true }] };
    conflict(applyPatch(wb, planner({ readVersions: { case: 1 } }), lock));
    const r = ok(applyPatch(wb, planner({ origin: "engine", readVersions: { case: 1 } }), lock));
    expect(r.wb.slots.case?.locked).toBe(true);
    expect(
      conflict(
        applyPatch(wb, planner({ origin: "engine" }), {
          slot: "case",
          ops: [{ op: "set", field: "locked", value: "yes" }],
        }),
      ).reason,
    ).toMatch(/boolean/);
  });
});

describe("applyPatch: versions", () => {
  it("bumps version exactly once per content patch, stamps fields, counts the write", () => {
    const wb = deepFreeze(makeWb({ version: 7, appliedWrites: 4 }));
    const r = ok(
      applyPatch(
        wb,
        makeOrder({ id: "o-b", botType: "planner", slot: "board", state: "running" }),
        {
          slot: "board",
          ops: [
            { op: "append", field: "rooms", items: [{ id: "hall" }] },
            { op: "append", field: "rooms", items: [{ id: "attic" }] },
            { op: "set", field: "layout", value: { w: 3, h: 2 } },
          ],
        },
      ),
    );
    expect(r.wb.version).toBe(8);
    expect(r.wb.appliedWrites).toBe(5);
    expect(r.wb.slots.board).toEqual({
      value: { rooms: [{ id: "hall" }, { id: "attic" }], layout: { w: 3, h: 2 } },
      version: 8,
      fieldVersions: { rooms: 8, layout: 8 },
      by: "o-b",
    });
  });

  it("a report patch does not bump version but still counts as an applied write", () => {
    const wb = deepFreeze(makeWb({ version: 7, appliedWrites: 4 }));
    const r = ok(
      applyPatch(
        wb,
        makeOrder({ id: "o-i", botType: "inspector", slot: "report", state: "running" }),
        { slot: "report", ops: [{ op: "set", field: "verdict", value: "pass" }] },
      ),
    );
    expect(r.wb.version).toBe(7);
    expect(r.wb.appliedWrites).toBe(5);
    expect(r.wb.slots.report).toMatchObject({ version: 7, fieldVersions: { verdict: 7 } });
  });
});

describe("stale detection", () => {
  const base = (): Workbench =>
    makeWb({
      version: 2,
      slots: {
        lore: entry({ cards: [{ id: "a" }] }, 1),
        case: entry({ motive: "greed" }, 2, { locked: true }),
      },
      orders: {
        "o-s": makeOrder({
          id: "o-s",
          botType: "scribe",
          slot: "dialogue/ann",
          reads: ["lore", "case"],
          state: "running",
          readVersions: { lore: 1, case: 2 },
        }),
        "o-done": makeOrder({
          id: "o-done",
          botType: "scribe",
          slot: "dialogue/bob",
          reads: ["case"],
          state: "completed",
          readVersions: { case: 2 },
        }),
        "o-q": makeOrder({
          id: "o-q",
          botType: "scribe",
          slot: "dialogue/cat",
          reads: ["case"],
          state: "queued",
          createdSeq: 5,
        }),
        "o-wait": makeOrder({
          id: "o-wait",
          botType: "artist",
          slot: "art/x",
          reads: ["case"],
          state: "input-required",
          createdSeq: 3,
          readVersions: { case: 1 },
        }),
      },
    });

  it("an order that read v1 of a slot now at v2 is stale; one that read v2 is not", () => {
    const wb = deepFreeze(base());
    expect(isStaleAtCompletion(wb, wb.orders["o-wait"] as OrderRecord)).toBe(true);
    expect(isStaleAtCompletion(wb, wb.orders["o-s"] as OrderRecord)).toBe(false);
    expect(staleDependents(wb, "case")).toEqual(["o-wait"]);
    expect(staleDependents(wb, "lore")).toEqual([]);
  });

  it("the engine unlocking the case bumps the version and makes dependent live orders stale", () => {
    const wb = deepFreeze(base());
    const r = ok(
      applyPatch(wb, planner({ id: "o-eng", origin: "engine", readVersions: { case: 2 } }), {
        slot: "case",
        ops: [
          { op: "set", field: "locked", value: false },
          { op: "set", field: "motive", value: "revenge" },
        ],
      }),
    );
    const c = r.wb.slots.case as SlotEntry;
    expect(c.locked).toBeFalsy();
    expect(c.value.motive).toBe("revenge");
    expect(c.version).toBe(3);
    expect(r.wb.version).toBe(3);
    // live readers of the old case: running, input-required. Completed and never-started orders are not.
    expect(staleDependents(r.wb, "case")).toEqual(["o-s", "o-wait"]);
    expect(isStaleAtCompletion(r.wb, r.wb.orders["o-s"] as OrderRecord)).toBe(true);
  });
});

describe("sliceFor", () => {
  it("holds the version, the order's read slots and its own slot, and its refs", () => {
    const wb = deepFreeze(
      makeWb({
        version: 4,
        slots: {
          lore: entry({ cards: [{ id: "a" }] }, 1),
          case: entry({ motive: "greed" }, 2),
          board: entry({ rooms: [] }, 3),
          "dialogue/ann": entry({ nodes: [{ id: "n1" }] }, 4),
        },
      }),
    );
    const o = makeOrder({
      id: "o-s",
      botType: "scribe",
      slot: "dialogue/ann",
      reads: ["lore", "case", "art/missing"],
      spec: { id: "o-s", to: "scribe-1", task: "t", refs: ["char.ann"] },
    });
    const s = sliceFor(wb, o);
    expect(s).toEqual({
      version: 4,
      slots: {
        lore: { cards: [{ id: "a" }] },
        case: { motive: "greed" },
        "dialogue/ann": { nodes: [{ id: "n1" }] },
      },
      refs: ["char.ann"],
    });
    expect(sliceFor(wb, makeOrder({ slot: null })).refs).toEqual([]);
  });
});
