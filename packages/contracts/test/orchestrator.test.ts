import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  BotName,
  CREW_CAPS,
  CrewSize,
  DirectorTurn,
  MuteSpec,
  OrderSpec,
  PER_TYPE_RUNNING_CAPS,
  Slot,
  TERMINAL_ORDER_STATES,
  WaitReason,
} from "../src/orchestrator";

describe("WaitReason", () => {
  it("accepts crew alongside the existing reasons and rejects others", () => {
    for (const r of ["dependency", "scope", "quota", "memory", "renderer", "crew"]) {
      expect(WaitReason.safeParse(r).success).toBe(true);
    }
    expect(WaitReason.safeParse("cpu").success).toBe(false);
  });
});

const fullTurn = {
  assessment: { satisfied: false, progressing: true, looping: false, note: "Lore is thin." },
  say: "Starting the lore pass.",
  ask: {
    questions: [{ id: "tone", text: "Which tone?", options: ["dark", "light"], default: "dark" }],
  },
  spawn: [
    { type: "scribe", name: "Quill", lead: true },
    { type: "artist", name: "Hue" },
  ],
  retire: ["scribe-1"],
  orders: [
    {
      id: "write-pip",
      to: "scribe-2",
      task: "Write Pip's dialogue.",
      slot: "dialogue/pip-character",
      refs: ["pip-character"],
      dependsOn: ["lore-pass"],
      priority: 3,
      styleNote: "Terse, dry.",
    },
  ],
  cancel: ["old-order"],
  mute: [{ thread: "write-pip" }, { pair: ["scribe-1", "artist-1"] }],
  lookup: [{ slug: "pip-character" }, { query: "who owns the key" }],
  waive: [{ findingId: "f-1", reason: "Out of scope." }],
  finish: { title: "The Key", pitch: "A small mystery." },
};

describe("DirectorTurn", () => {
  it("round-trips a full turn", () => {
    expect(DirectorTurn.parse(fullTurn)).toEqual(fullTurn);
  });

  it("has assessment as the first JSON-schema property", () => {
    const json = z.toJSONSchema(DirectorTurn) as { properties: Record<string, unknown> };
    expect(Object.keys(json.properties)[0]).toBe("assessment");
  });

  it("converts to JSON Schema without $ref", () => {
    const json = z.toJSONSchema(DirectorTurn);
    expect(JSON.stringify(json)).not.toContain("$ref");
  });

  it("rejects spawning a director", () => {
    expect(
      DirectorTurn.safeParse({ ...fullTurn, spawn: [{ type: "director", name: "Boss" }] }).success,
    ).toBe(false);
  });

  it("enforces bounds", () => {
    const order = fullTurn.orders[0];
    const orders = Array.from({ length: 13 }, (_, i) => ({ ...order, id: `o-${i}` }));
    expect(DirectorTurn.safeParse({ ...fullTurn, orders }).success).toBe(false);
    expect(BotName.safeParse("x".repeat(33)).success).toBe(false);
    expect(BotName.safeParse("x".repeat(32)).success).toBe(true);
  });

  it("requires exactly one of slug/query per lookup", () => {
    const t = (lookup: unknown) => DirectorTurn.safeParse({ ...fullTurn, lookup }).success;
    expect(t([{ slug: "a", query: "b" }])).toBe(false);
    expect(t([{}])).toBe(false);
    expect(t([{ slug: "a" }])).toBe(true);
  });

  it("rejects unknown keys", () => {
    expect(DirectorTurn.safeParse({ ...fullTurn, extra: 1 }).success).toBe(false);
  });
});

describe("MuteSpec", () => {
  it("needs exactly one target", () => {
    expect(MuteSpec.safeParse({}).success).toBe(false);
    expect(MuteSpec.safeParse({ thread: "t1", bot: "scribe-1" }).success).toBe(false);
    expect(MuteSpec.safeParse({ bot: "scribe-1" }).success).toBe(true);
  });
});

describe("Slot", () => {
  it("accepts and rejects", () => {
    for (const ok of ["dialogue/pip-character", "case", "art/x1"]) {
      expect(Slot.safeParse(ok).success).toBe(true);
    }
    for (const bad of ["dialogue/", "Case", "cast", "case/x"]) {
      expect(Slot.safeParse(bad).success).toBe(false);
    }
  });
});

describe("OrderSpec", () => {
  it("is strict", () => {
    const o = { id: "a", to: "scribe-1", task: "do" };
    expect(OrderSpec.safeParse(o).success).toBe(true);
    expect(OrderSpec.safeParse({ ...o, nope: 1 }).success).toBe(false);
  });
});

describe("crew constants", () => {
  it("has the documented caps", () => {
    expect(CREW_CAPS).toEqual({
      small: { alive: 6, running: 2 },
      medium: { alive: 12, running: 4 },
      large: { alive: 20, running: 8 },
    });
    expect(CrewSize.options).toEqual(["small", "medium", "large"]);
    expect(PER_TYPE_RUNNING_CAPS).toEqual({
      director: 1,
      inspector: 1,
      scribe: 3,
      critic: 3,
      archivist: 2,
      planner: 2,
      artist: 2,
      tinker: 2,
      tuner: 2,
    });
    expect(TERMINAL_ORDER_STATES).toContain("completed");
    expect(TERMINAL_ORDER_STATES).not.toContain("running");
  });
});
