import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ROUND_SIZE } from "../src/brief";
import {
  AskStudio,
  BotName,
  BotType,
  CREW_CAPS,
  CrewSize,
  DirectorTurn,
  MakerBotType,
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
      designer: 1,
      coder: 4,
      sound: 2,
      builder: 1,
      tester: 3,
    });
    expect(TERMINAL_ORDER_STATES).toContain("completed");
    expect(TERMINAL_ORDER_STATES).not.toContain("running");
  });
});

// ── A1a: studio roles, orders and the studio Director turn (additive) ────────────

const OLD_TYPES = [
  "director",
  "archivist",
  "planner",
  "scribe",
  "artist",
  "tinker",
  "tuner",
  "inspector",
  "critic",
];
const NEW_TYPES = ["designer", "coder", "sound", "builder", "tester"];

describe("BotType (old ∪ studio)", () => {
  it("is exactly the old values plus the studio roles", () => {
    expect([...BotType.options].sort()).toEqual([...OLD_TYPES, ...NEW_TYPES].sort());
    expect(BotType.safeParse("wizard").success).toBe(false);
  });

  it("keeps the director out of MakerBotType", () => {
    expect(MakerBotType.safeParse("director").success).toBe(false);
    for (const t of [...OLD_TYPES, ...NEW_TYPES].filter((x) => x !== "director")) {
      expect(MakerBotType.safeParse(t).success).toBe(true);
    }
  });

  it("caps every type", () => {
    for (const t of BotType.options) expect(PER_TYPE_RUNNING_CAPS[t]).toBeGreaterThan(0);
  });
});

describe("OrderSpec writes/module", () => {
  const o = { id: "a", to: "coder-1", task: "do" };
  it("accepts globs and a module id", () => {
    const x = { ...o, writes: ["src/player.ts", "src/enemies/**"], module: "player" };
    expect(OrderSpec.parse(x)).toEqual(x);
  });
  it("rejects bad globs, too many globs and bad module ids", () => {
    expect(OrderSpec.safeParse({ ...o, writes: ["../x"] }).success).toBe(false);
    expect(OrderSpec.safeParse({ ...o, writes: ["src/*.ts"] }).success).toBe(false);
    expect(OrderSpec.safeParse({ ...o, writes: Array(21).fill("src/**") }).success).toBe(false);
    expect(OrderSpec.safeParse({ ...o, module: "Player" }).success).toBe(false);
  });
});

const free = (id: string, topic = "other") => ({
  id,
  text: `Question ${id}?`,
  topic,
  kind: "free",
  options: [],
  multi: null,
  allowText: true,
  allowYouDecide: true,
});

describe("DirectorTurn.ask", () => {
  const base = { assessment: fullTurn.assessment };
  const parse = (ask: unknown) => DirectorTurn.safeParse({ ...base, ask });

  it("still accepts the legacy questions list (1..5)", () => {
    const q = fullTurn.ask.questions[0];
    expect(parse({ questions: [q] }).success).toBe(true);
    expect(parse({ questions: Array(5).fill(q) }).success).toBe(true);
    expect(parse({ questions: Array(6).fill(q) }).success).toBe(false);
    expect(parse({ questions: [] }).success).toBe(false);
  });

  it("accepts a studio round: free questions plus engine cards", () => {
    const ask = { studio: { questions: [free("kind", "game-kind")], cards: ["engine", "length"] } };
    expect(parse(ask).success).toBe(true);
    expect(DirectorTurn.parse({ ...base, ask })).toEqual({ ...base, ask });
  });

  it("accepts a cards-only round and a questions-only round", () => {
    expect(parse({ studio: { questions: [], cards: ["engine"] } }).success).toBe(true);
    expect(parse({ studio: { questions: [free("a")], cards: [] } }).success).toBe(true);
  });

  it("needs exactly one of questions and studio", () => {
    const studio = { questions: [], cards: ["engine"] };
    expect(parse({}).success).toBe(false);
    expect(parse({ questions: fullTurn.ask.questions, studio }).success).toBe(false);
  });

  it("bounds a studio round by ROUND_SIZE", () => {
    expect(parse({ studio: { questions: [], cards: [] } }).success).toBe(false);
    const five = ["a", "b", "c", "d", "e"].map((id) => free(id));
    const four = ["engine", "art-source", "sound-source", "controls"];
    expect(five.length + four.length).toBeGreaterThan(ROUND_SIZE.max);
    expect(parse({ studio: { questions: five, cards: four } }).success).toBe(false);
    expect(parse({ studio: { questions: five, cards: four.slice(1) } }).success).toBe(true);
    expect(parse({ studio: { questions: [...five, free("f")], cards: [] } }).success).toBe(false);
  });

  it("refuses enum cards written as questions, repeated cards and repeated ids", () => {
    const card = { ...free("eng", "engine"), kind: "enum" };
    expect(parse({ studio: { questions: [card], cards: [] } }).success).toBe(false);
    expect(parse({ studio: { questions: [], cards: ["engine", "engine"] } }).success).toBe(false);
    expect(parse({ studio: { questions: [free("a"), free("a")], cards: [] } }).success).toBe(false);
    expect(parse({ studio: { questions: [], cards: ["other"] } }).success).toBe(false);
  });

  it("never throws on hostile input", () => {
    for (const ask of [
      null,
      { questions: null, studio: null },
      { studio: { questions: "x", cards: 5 } },
      { studio: { questions: [null, 1, { id: 2 }], cards: [{}, null] } },
      { studio: { questions: Array(50).fill(null), cards: Array(50).fill("engine") } },
      { studio: {}, extra: 1 },
    ]) {
      expect(() => AskStudio.safeParse(ask)).not.toThrow();
      expect(parse(ask).success).toBe(false);
    }
  });
});

describe("DirectorTurn.brief", () => {
  const brief: unknown = JSON.parse(
    readFileSync(new URL("../fixtures/brief.json", import.meta.url), "utf8"),
  );
  const base = { assessment: fullTurn.assessment };

  it("carries an optional brief proposal", () => {
    expect(DirectorTurn.parse({ ...base, brief })).toEqual({ ...base, brief });
    expect(DirectorTurn.safeParse({ ...base, brief: { title: "x" } }).success).toBe(false);
  });

  it("still converts to JSON Schema without $ref", () => {
    expect(JSON.stringify(z.toJSONSchema(DirectorTurn))).not.toContain("$ref");
  });
});
