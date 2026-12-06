import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AssetSource, EngineEvent, StageId } from "../src/events";
import { ArtSource, SoundSource } from "../src/project";
import { ProviderError, ProviderErrorShape, ProviderEvent, ProviderStatus } from "../src/provider";

const base = { buildId: "b1", at: "2026-12-05T10:00:00.000Z" };

const samples = [
  { type: "build.started", prompt: "a game" },
  {
    type: "asset.created",
    path: "assets/hero.png",
    kind: "image",
    source: "ai-image",
    by: "o-3",
    hash: "a".repeat(64),
    bytes: 2048,
  },

  { type: "test.result", ok: true, details: "all good" },
  {
    type: "usage.updated",
    status: "allowed",
    window: "five_hour",
    utilization: 0.4,
    resetsAt: 1780000000,
  },
  { type: "usage.updated", status: "allowed" },
  { type: "build.completed", gameId: "g1" },
  { type: "build.completed", gameId: "g1", title: "Moon Hop", pitch: "Hop across the moon." },
  { type: "build.failed", reason: "cancelled" },
  { type: "build.failed", reason: "engine-crashed" },
  {
    type: "build.awaiting-answers",
    questions: ["q1", "q2", "q3"].map((id) => ({
      id,
      text: "Tone?",
      options: ["dark", "light"],
      default: "dark",
    })),
  },
].map((s, i) => ({ ...base, seq: i, ...s }));

const extras = [
  {
    type: "blueprint.patched",
    stage: "builder",
    path: "/rooms/0",
    value: {},
    op: "add",
    element: { kind: "room", id: "r1", placeId: "place.garden", tile: { x: 1, y: 2 } },
    provenance: { kind: "canon", facts: ["place.garden"] },
  },
  { type: "test.result", ok: false, details: "d", check: "reachable" },
].map((s, i) => ({ ...base, seq: 100 + i, ...s }));

describe("EngineEvent additions", () => {
  it.each(extras)("round-trips extended $type", (sample) => {
    expect(EngineEvent.parse(sample)).toEqual(sample);
  });
  it("rejects invalid additions", () => {
    const b = { ...base, seq: 1 };
    const bad = [
      { type: "blueprint.patched", stage: "writer", path: "/a", value: 1, op: "mutate" },
      {
        type: "blueprint.patched",
        stage: "writer",
        path: "/a",
        value: 1,
        element: { kind: "wall", id: "x" },
      },
      { type: "test.result", ok: true, details: "d", check: 3 },
    ];
    for (const e of bad) expect(EngineEvent.safeParse({ ...b, ...e }).success, e.type).toBe(false);
  });
});

describe("build.awaiting-answers", () => {
  const q = (id: string, def: string) => ({
    id,
    text: "Tone?",
    options: ["dark", "light"],
    default: def,
  });
  const ev = (defaults: string[]) => ({
    ...base,
    seq: 1,
    type: "build.awaiting-answers",
    questions: defaults.map((d, i) => q(`q${i}`, d)),
  });
  it("accepts questions whose default is one of the options", () => {
    expect(EngineEvent.safeParse(ev(["dark", "light", "dark"])).success).toBe(true);
  });
  it("rejects a default that is not among the options", () => {
    expect(EngineEvent.safeParse(ev(["dark", "grim", "dark"])).success).toBe(false);
  });
});

describe("EngineEvent", () => {
  it.each(samples)("round-trips $type", (sample) => {
    expect(EngineEvent.parse(sample)).toEqual(sample);
  });
  it("covers every variant", () => {
    const types = new Set(samples.map((s) => s.type));
    expect(types.size).toBe(8);
  });
  it("accepts optional detail and resetsAt on build.failed", () => {
    const e = { buildId: "b", seq: 1, at: "2026-12-05T00:00:00.000Z", type: "build.failed" };
    expect(
      EngineEvent.safeParse({ ...e, reason: "rate-limited", detail: "d", resetsAt: 1 }).success,
    ).toBe(true);
    expect(EngineEvent.safeParse({ ...e, reason: "rate-limited", resetsAt: "x" }).success).toBe(
      false,
    );
  });

  it("rejects a free-form build.failed reason", () => {
    expect(
      EngineEvent.safeParse({ ...base, seq: 0, type: "build.failed", reason: "boom" }).success,
    ).toBe(false);
  });
  it("rejects unknown type", () => {
    expect(EngineEvent.safeParse({ ...base, seq: 0, type: "nope" }).success).toBe(false);
  });
  it("rejects missing buildId", () => {
    expect(
      EngineEvent.safeParse({ at: base.at, seq: 0, type: "build.started", prompt: "x" }).success,
    ).toBe(false);
  });
  it("rejects an event without seq", () => {
    expect(EngineEvent.safeParse({ ...base, type: "build.started", prompt: "x" }).success).toBe(
      false,
    );
  });
  it("rejects negative or fractional seq", () => {
    expect(
      EngineEvent.safeParse({ ...base, seq: -1, type: "build.started", prompt: "x" }).success,
    ).toBe(false);
    expect(
      EngineEvent.safeParse({ ...base, seq: 1.5, type: "build.started", prompt: "x" }).success,
    ).toBe(false);
  });
  it("rejects non-ISO at", () => {
    expect(
      EngineEvent.safeParse({
        ...base,
        seq: 0,
        at: "yesterday",
        type: "build.started",
        prompt: "x",
      }).success,
    ).toBe(false);
  });
  it("rejects unknown stage", () => {
    expect(StageId.safeParse("janitor").success).toBe(false);
  });
});

describe("provider", () => {
  it("ProviderError.toShape parses as ProviderErrorShape", () => {
    const e = new ProviderError("rate-limited", "x");
    expect(e).toBeInstanceOf(Error);
    expect(e.kind).toBe("rate-limited");
    expect(ProviderErrorShape.parse(e.toShape())).toEqual({ kind: "rate-limited", message: "x" });
    const d = new ProviderError("exited", "y", "stderr");
    expect(ProviderErrorShape.parse(d.toShape()).detail).toBe("stderr");
  });
  it("timeout error with resetsAt round-trips through toShape", () => {
    const e = new ProviderError("timeout", "x", undefined, 1);
    expect(ProviderErrorShape.parse(e.toShape())).toEqual({
      kind: "timeout",
      message: "x",
      resetsAt: 1,
    });
  });
  it("parses ProviderEvent and ProviderStatus", () => {
    expect(ProviderEvent.parse({ type: "text-delta", text: "a" })).toBeTruthy();
    expect(ProviderEvent.parse({ type: "tool", name: "x" })).toBeTruthy();
    expect(
      ProviderEvent.parse({
        type: "rate-limit",
        status: "allowed",
        window: "five_hour",
        utilization: 0.2,
        resetsAt: 5,
      }),
    ).toBeTruthy();
    expect(ProviderEvent.safeParse({ type: "zzz" }).success).toBe(false);
    expect(ProviderStatus.parse({ installed: false })).toEqual({ installed: false });
  });
});

describe("EngineEvent world refs accept dataset slugs", () => {
  const b = { ...base, seq: 1 };
  const withId = (id: string) => [
    {
      type: "blueprint.patched",
      stage: "builder",
      path: "/rooms/0",
      value: {},
      element: { kind: "room", id: "r1", placeId: id },
    },
  ];

    for (const e of withId(id)) {
      const r = EngineEvent.safeParse({ ...b, ...e });
      expect(r.success, e.type).toBe(true);
    }
  });
  it.each(["Bad Id", "", "../x", "char_x", "rule!x"])("rejects garbage id %j", (id) => {
    for (const e of withId(id)) {
      expect(EngineEvent.safeParse({ ...b, ...e }).success, e.type).toBe(false);
    }
  });
});

describe("Burrow events", () => {
  const finding = {
    id: "f-1",
    persona: "skeptic",
    status: "candidate",
    confirmations: 0,
    severity: "major",
    category: "other",
    claim: "Door is stuck",
    evidence: [{ kind: "step", stepId: "s1" }],
    fixHint: "Fix it",
    quip: "Ugh.",
  };
  const burrow = [
    {
      type: "bot.spawned",
      botId: "scribe-1",
      botType: "director",
      name: "Dir",
      lead: true,
      variant: 7,
    },
    { type: "bot.retired", botId: "scribe-1", reason: "done" },
    { type: "message.sent", from: "engine", to: "customer", kind: "say", text: "hi" },
    {
      type: "message.sent",
      from: "scribe-1",
      to: "scribe-2",
      kind: "task",
      text: "x",
      orderId: "o-1",
      threadId: "t-1",
    },
    { type: "director.said", text: "ok" },
    { type: "customer.message", text: "hello", botId: "scribe-1" },
    { type: "order.queued", orderId: "o-1", botId: "scribe-1", slot: "lore", waitReason: "quota" },
    { type: "order.admitted", orderId: "o-1" },
    { type: "order.started", orderId: "o-1", attempt: 1 },
    { type: "order.progress", orderId: "o-1", fieldPath: "/a", textDelta: "t" },
    { type: "order.completed", orderId: "o-1", version: 0, noop: "same" },
    { type: "order.failed", orderId: "o-1", reason: "r" },
    { type: "order.rejected", orderId: "o-1", reason: "r" },
    { type: "order.canceled", orderId: "o-1" },
    { type: "order.interrupted", orderId: "o-1" },
    { type: "order.stale", orderId: "o-1", version: 2 },
    { type: "order.stalled", orderId: "o-1", attempt: 1 },
    { type: "order.retrying", orderId: "o-1", kind: "watchdog", delayMs: 0 },
    { type: "workbench.versioned", version: 3, slot: "dialogue/intro" },

    {
      type: "lore.check",
      version: 1,
      passed: false,
      errors: 1,
      warnings: 0,
      issues: [{ issueId: "i1", severity: "error", code: "X", message: "m" }],
    },
    { type: "playtest.result", version: 1, result: { passed: true, failures: [] } },
    { type: "critic.finding", finding },
    { type: "critic.vote", findingId: "f-1", persona: "skeptic", severity: "minor" },
    { type: "critique.summary", critique: { items: [] } },
    { type: "crew.paused", reason: "quota", resumesAt: 1780000000000 },
    { type: "crew.resumed" },
    {
      type: "metrics.updated",
      criticalPathLen: 3,
      parallelEfficiency: 0.5,
      queueWaitMs: 10,
      coordinationShare: 0.1,
    },
    { type: "cost.forecast", forecastUsd: 1.2, capUsd: 5, orders: 4, warning: false },
  ].map((s, i) => ({ ...base, seq: 200 + i, ...s }));

  it.each(burrow)("round-trips $type", (sample) => {
    expect(EngineEvent.parse(sample)).toEqual(sample);
  });
  it("rejects invalid Burrow events", () => {
    const b = { ...base, seq: 1 };
    const bad = [
      { type: "bot.spawned", botId: "Bad Id", botType: "scribe", name: "n", variant: 0 },
      { type: "bot.spawned", botId: "a", botType: "scribe", name: "n", variant: 8 },
      { type: "message.sent", from: "engine", to: "Not A Bot", kind: "say", text: "x" },
      { type: "message.sent", from: "engine", to: "customer", kind: "shout", text: "x" },
      { type: "director.said", text: "x".repeat(601) },
      { type: "order.started", orderId: "o", attempt: 0 },
      { type: "order.retrying", orderId: "o", kind: "nope", delayMs: 1 },
      {
        type: "metrics.updated",
        criticalPathLen: 1,
        parallelEfficiency: 2,
        queueWaitMs: 0,
        coordinationShare: 0,
      },
      { type: "crew.paused", reason: "boredom" },
      { type: "usage.updated", status: "ok", cacheReadTokens: -1 },
    ];
    for (const e of bad) expect(EngineEvent.safeParse({ ...b, ...e }).success, e.type).toBe(false);
  });
  it("has unique event type names", () => {
    const types = EngineEvent.options.map((o) => o.shape.type.value);
    expect(new Set(types).size).toBe(types.length);
    // asset.created is in both lists; the studio adds 14 events (§3).
    expect(types.length).toBe(8 + burrow.length - 1 + STUDIO_TYPES.length);
  });
  it("usage.updated parses with and without cache fields", () => {
    const b = { ...base, seq: 1, type: "usage.updated", status: "allowed" };
    expect(EngineEvent.safeParse(b).success).toBe(true);
    expect(
      EngineEvent.safeParse({ ...b, cacheReadTokens: 10, cacheCreationTokens: 0 }).success,
    ).toBe(true);
  });
  it("order.completed carries the validated output per field path, bounded", () => {
    const b = { ...base, seq: 1, type: "order.completed", orderId: "o-1", version: 2 };

    expect(EngineEvent.parse({ ...b, output })).toEqual({ ...b, output });
    expect(EngineEvent.safeParse(b).success).toBe(true);
    expect(EngineEvent.safeParse({ ...b, output: { "/a": "x".repeat(8000) } }).success).toBe(true);
    expect(EngineEvent.safeParse({ ...b, output: { "/a": "x".repeat(8001) } }).success).toBe(false);
    const many = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`/f${i}`, "t"]));
    expect(EngineEvent.safeParse({ ...b, output: many(200) }).success).toBe(true);
    expect(EngineEvent.safeParse({ ...b, output: many(201) }).success).toBe(false);
    expect(EngineEvent.safeParse({ ...b, output: { "/a": 1 } }).success).toBe(false);
  });
  it("bot.spawned carries an optional critic persona", () => {
    const b = {
      ...base,
      seq: 1,
      type: "bot.spawned",
      botId: "critic-1",
      botType: "critic",
      name: "n",
      variant: 1,
    };
    expect(EngineEvent.parse({ ...b, persona: "speedrunner" })).toEqual({
      ...b,
      persona: "speedrunner",
    });
    expect(EngineEvent.safeParse(b).success).toBe(true);
    expect(EngineEvent.safeParse({ ...b, persona: "Not A Persona" }).success).toBe(false);
  });
  it("usage.updated parses costUsd and stage, and rejects a negative cost", () => {
    const b = { ...base, seq: 1, type: "usage.updated", status: "ok" };
    expect(EngineEvent.safeParse({ ...b, costUsd: 0.12, stage: "writer" }).success).toBe(true);
    expect(EngineEvent.safeParse({ ...b, costUsd: -1 }).success).toBe(false);
    expect(EngineEvent.safeParse({ ...b, stage: "nope" }).success).toBe(false);
  });
});

/* ---------- studio events (Phase N §3) ---------- */

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));
}

const SHA = "a".repeat(64);
const BUILD = fixture("build-result.json") as object;
const GAME = fixture("game.phaser.json") as object;
const PROOF = fixture("proof-passed.json") as object;
const BRIEF = fixture("brief.json");
const ROUND = (fixture("rounds.json") as { rounds: { questions: object[]; answers: object[] }[] })
  .rounds[1] as { questions: object[]; answers: object[] };
const FUZZ = { key: SHA, runs: 8, frames: 3600, crashes: [], stuck: [], wins: [], passed: true };
const RECORD = { version: 2, brief: BRIEF, status: "proposed", by: "director", at: base.at };
const DIFF = { from: 1, to: 2, changes: [{ field: "title", before: "Old", after: "New" }] };

/** Twenty exact paths: the most an order spec may name. */
function many20(): string[] {
  return Array.from({ length: 20 }, (_, i) => `src/f${i}.ts`);
}

const STUDIO_TYPES = [
  "file.written",
  "file.deleted",
  "file.opened",
  "order.rerun",
  "build.result",
  "questions.asked",
  "questions.answered",
  "brief.proposed",
  "brief.approved",
  "design.updated",
  "game.updated",
  "proof.result",
  "fuzz.result",
  "strings.checked",
];

const studio: Record<string, unknown>[] = [
  {
    type: "file.written",
    path: "src/game/player.ts",
    by: "o-1",
    botId: "coder-1",
    bytes: 1200,
    hash: SHA,
    version: 4,
    created: true,
  },
  {
    type: "file.written",
    path: "game.json",
    by: "engine",
    bytes: 10,
    hash: SHA,
    version: 1,
    created: false,
  },
  { type: "file.deleted", path: "src/game/old.ts", by: "o-2", botId: "coder-1", version: 5 },
  { type: "file.deleted", path: "assets/uploads/a.png", by: "customer", version: 6 },
  { type: "file.opened", botId: "coder-1", path: "design.md" },
  { type: "order.rerun", orderId: "o-1", stalePaths: ["src/game/player.ts", "design.md"] },
  { type: "build.result", result: BUILD },
  { type: "questions.asked", round: 2, questions: ROUND.questions },
  { type: "questions.answered", round: 2, answers: ROUND.answers },
  { type: "brief.proposed", record: { ...RECORD, version: 1 } },
  { type: "brief.proposed", record: RECORD, diff: DIFF },
  { type: "brief.approved", version: 2, editedFields: [] },
  { type: "brief.approved", version: 3, editedFields: ["title", "tone"] },
  {
    type: "design.updated",
    modules: [
      { id: "player", owner: "coder", paths: ["src/game/**"] },
      { id: "sprites", owner: "artist", paths: ["assets/sprites/**", "assets/hero.png"] },
    ],
  },
  { type: "game.updated", game: GAME },
  { type: "proof.result", result: PROOF },
  { type: "fuzz.result", result: FUZZ },
  { type: "strings.checked", key: SHA, extracted: 12, captured: 9 },
  // changed during the migration
  {
    type: "asset.created",
    path: "sounds/jump.wav",
    kind: "sfx",
    source: "procedural",
    by: "o-4",
    hash: SHA,
    bytes: 512,
  },
  {
    type: "asset.created",
    path: "src/assets/tiles.json",
    kind: "sheet",
    source: "code",
    by: "o-5",
    hash: SHA,
    bytes: 90,
  },
  { type: "crew.paused", reason: "budget" },
  {
    type: "order.queued",
    orderId: "o-7",
    botId: "coder-1",
    writes: ["src/game/**", "src/game/player.ts"],
    module: "player",
  },
  { type: "order.queued", orderId: "o-8", botId: "coder-1", writes: many20() },
  { type: "workbench.versioned", version: 4, paths: ["src/game/player.ts", "design.md"] },
  {
    type: "build.awaiting-answers",
    questions: [{ id: "tone", text: "Tone?", options: ["dark", "light"], default: "dark" }],
  },
].map((s, i) => ({ ...base, seq: 400 + i, ...s }));

describe("studio events", () => {
  it.each(studio)("round-trips $type", (sample) => {
    expect(EngineEvent.parse(sample)).toEqual(sample);
  });

  it("covers every studio event", () => {
    expect(new Set(studio.map((s) => s.type))).toEqual(
      new Set([
        ...STUDIO_TYPES,
        "asset.created",
        "crew.paused",
        "order.queued",
        "workbench.versioned",
        "build.awaiting-answers",
      ]),
    );
    const types = EngineEvent.options.map((o) => o.shape.type.value as string);
    for (const t of STUDIO_TYPES) expect(types).toContain(t);
  });

  const b = { ...base, seq: 1 };
  const valid = (type: string): Record<string, unknown> => {
    const s = studio.find((x) => x.type === type);
    if (!s) throw new Error(type);
    return s;
  };
  const q = (id: string) => ({ id, text: "Tone?", options: ["a", "b"], default: "a" });
  const many = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
  const fileWritten = valid("file.written");
  const asked = valid("questions.asked");
  const answered = valid("questions.answered");
  const q0 = ROUND.questions[0];
  const a0 = ROUND.answers[0];
  const coder = (i: number, id = `m${i}`) => ({ id, owner: "coder", paths: [`src/m${i}/**`] });

  it.each([
    ["file.written: a path outside the project roots", { ...fileWritten, path: "notes/x.ts" }],
    ["file.written: a dot-dot path", { ...fileWritten, path: "src/../x.ts" }],
    ["file.written: too many bytes", { ...fileWritten, bytes: 8 * 1024 * 1024 + 1 }],
    ["file.written: a short hash", { ...fileWritten, hash: "abc" }],
    ["file.written: no created flag", { ...fileWritten, created: undefined }],
    ["file.written: an unknown author", { ...fileWritten, by: "Somebody Else" }],
    ["file.written: an extra field", { ...fileWritten, extra: 1 }],
    ["file.deleted: a negative version", { ...valid("file.deleted"), version: -1 }],
    ["file.opened: a bad bot id", { ...valid("file.opened"), botId: "Not A Bot" }],
    [
      "order.rerun: 21 stale paths",
      { ...valid("order.rerun"), stalePaths: many(21, (i) => `src/f${i}.ts`) },
    ],
    ["order.rerun: a glob as a stale path", { ...valid("order.rerun"), stalePaths: ["src/**"] }],
    [
      "build.result: ok with errors",
      { type: "build.result", result: { ...BUILD, counts: { errors: 1, warnings: 1 } } },
    ],
    ["questions.asked: no questions", { ...asked, questions: [] }],
    ["questions.asked: nine questions", { ...asked, questions: many(9, () => q0) }],
    ["questions.asked: ids repeat", { ...asked, questions: [q0, q0] }],
    ["questions.asked: round 0", { ...asked, round: 0 }],
    ["questions.answered: an answer twice", { ...answered, answers: [a0, a0] }],
    ["questions.answered: no answers", { ...answered, answers: [] }],
    [
      "questions.answered: nine answers",
      {
        ...answered,
        answers: many(9, (i) => ({ questionId: `q${i}`, answer: { kind: "you-decide" } })),
      },
    ],
    [
      "brief.proposed: an approved record",
      { type: "brief.proposed", record: { ...RECORD, status: "approved" } },
    ],
    [
      "brief.proposed: a diff to another version",
      { type: "brief.proposed", record: RECORD, diff: { ...DIFF, to: 3 } },
    ],
    [
      "brief.proposed: a diff from the same version",
      { type: "brief.proposed", record: RECORD, diff: { ...DIFF, from: 2 } },
    ],
    ["brief.approved: version 0", { type: "brief.approved", version: 0, editedFields: [] }],
    [
      "brief.approved: fields repeat",
      { type: "brief.approved", version: 2, editedFields: ["title", "title"] },
    ],
    [
      "brief.approved: an unknown field",
      { type: "brief.approved", version: 2, editedFields: ["mood"] },
    ],
    ["brief.approved: no field list", { type: "brief.approved", version: 2 }],
    ["design.updated: 41 modules", { type: "design.updated", modules: many(41, (i) => coder(i)) }],
    ["design.updated: no modules", { type: "design.updated", modules: [] }],
    [
      "design.updated: ids repeat",
      { type: "design.updated", modules: many(2, (i) => coder(i, "m")) },
    ],
    [
      "design.updated: a director module",
      { type: "design.updated", modules: [{ id: "m", owner: "director", paths: ["src/**"] }] },
    ],
    [
      "design.updated: no paths",
      { type: "design.updated", modules: [{ id: "m", owner: "coder", paths: [] }] },
    ],
    ["game.updated: a bad game", { type: "game.updated", game: { ...GAME, schema: 2 } }],
    [
      "proof.result: passed disagrees",
      { type: "proof.result", result: { ...PROOF, passed: false } },
    ],
    [
      "fuzz.result: passed with a crash",
      {
        type: "fuzz.result",
        result: { ...FUZZ, crashes: [{ seed: 1, frame: 2, message: "boom" }] },
      },
    ],
    [
      "strings.checked: a negative count",
      { type: "strings.checked", key: SHA, extracted: -1, captured: 0 },
    ],
    [
      "strings.checked: too many strings",
      { type: "strings.checked", key: SHA, extracted: 5001, captured: 0 },
    ],
    [
      "asset.created: the old shape",
      { type: "asset.created", assetId: "a1", path: "assets/a1.png", kind: "portrait" },
    ],
    [
      "asset.created: a sound from an image source",
      { ...valid("asset.created"), source: "ai-image" },
    ],
    [
      "asset.created: an image from a sound source",
      { ...valid("asset.created"), kind: "image", source: "ai-audio" },
    ],
    ["asset.created: sound source none", { ...valid("asset.created"), source: "none" }],
    ["crew.paused: an unknown reason", { type: "crew.paused", reason: "boredom" }],
    ["order.queued: a single-star glob", { ...valid("order.queued"), writes: ["src/*"] }],
    ["order.queued: a bad module id", { ...valid("order.queued"), module: "Player" }],
    [
      "order.queued: 21 writes",
      { ...valid("order.queued"), writes: many(21, (i) => `src/f${i}.ts`) },
    ],
    ["order.queued: an empty write list", { ...valid("order.queued"), writes: [] }],
    [
      "workbench.versioned: 21 paths",
      { type: "workbench.versioned", version: 1, paths: many(21, (i) => `src/f${i}.ts`) },
    ],
    ["build.awaiting-answers: no questions", { type: "build.awaiting-answers", questions: [] }],
    [
      "build.awaiting-answers: six questions",
      { type: "build.awaiting-answers", questions: many(6, (i) => q(`q${i}`)) },
    ],
  ])("rejects %s", (_name, e) => {
    expect(EngineEvent.safeParse({ ...e, ...b }).success).toBe(false);
  });

  it("builds asset sources from ArtSource and SoundSource, so a new source needs no edit here", () => {
    const sounds = SoundSource.options.filter((x) => x !== "none");
    expect(new Set(AssetSource.options)).toEqual(new Set([...ArtSource.options, ...sounds]));
    const asset = (kind: string, source: string) =>
      EngineEvent.safeParse({ ...valid("asset.created"), ...b, kind, source }).success;
    for (const source of sounds) {
      for (const kind of ["sfx", "music"])
        expect(asset(kind, source), `${kind} ${source}`).toBe(true);
    }
    for (const source of ArtSource.options) {
      for (const kind of ["image", "sheet", "model", "font"]) {
        expect(asset(kind, source), `${kind} ${source}`).toBe(true);
      }
    }
    // A source only one side has fits only that side's kinds.
    for (const source of AssetSource.options) {
      expect(asset("sfx", source)).toBe((sounds as string[]).includes(source));
      expect(asset("image", source)).toBe((ArtSource.options as string[]).includes(source));
    }
    expect(asset("sfx", "none")).toBe(false);
  });

  it("allows up to ROUND_SIZE.max questions and answers in a round", () => {
    const eight = many(8, (i) => ({ ...q0, id: `q${i}`, kind: "free", topic: "other" }));
    const qs = eight.map((x) => ({
      id: x.id,
      text: "What should happen?",
      topic: "other",
      kind: "free",
      options: [],
      multi: null,
      allowText: true,
      allowYouDecide: true,
    }));
    expect(
      EngineEvent.safeParse({ ...b, type: "questions.asked", round: 1, questions: qs }).success,
    ).toBe(true);
    const answers = qs.map((x) => ({ questionId: x.id, answer: { kind: "you-decide" } }));
    expect(
      EngineEvent.safeParse({ ...b, type: "questions.answered", round: 1, answers }).success,
    ).toBe(true);
  });

  const HOSTILE: unknown[] = [
    null,
    undefined,
    0,
    -1,
    Number.NaN,
    "",
    "../../etc/passwd",
    [],
    [null],
    [{}],
    {},
    JSON.parse('{"__proto__": {"polluted": true}}'),
    { to: "x", from: {}, changes: null, status: 3, version: "2" },
    [{ id: 1, owner: null, paths: [1, null] }],
    [{ questionId: null }, { questionId: null }],
    "x".repeat(100_000),
  ];
  const ZERO_OK = new Set([
    "file.written.bytes",
    "file.written.version",
    "file.deleted.version",
    "strings.checked.extracted",
    "strings.checked.captured",
    "asset.created.bytes",
  ]);
  const OPTIONAL = new Set([
    "file.written.botId",
    "brief.proposed.diff",
    "order.queued.writes",
    "order.queued.module",
    "workbench.versioned.paths",
  ]);
  const FIELDS: Record<string, string[]> = {
    "file.written": ["path", "by", "hash", "bytes", "version", "created", "botId"],
    "file.deleted": ["path", "by", "version"],
    "file.opened": ["botId", "path"],
    "order.rerun": ["orderId", "stalePaths"],
    "build.result": ["result"],
    "questions.asked": ["round", "questions"],
    "questions.answered": ["round", "answers"],
    "brief.proposed": ["record", "diff"],
    "brief.approved": ["version", "editedFields"],
    "design.updated": ["modules"],
    "game.updated": ["game"],
    "proof.result": ["result"],
    "fuzz.result": ["result"],
    "strings.checked": ["key", "extracted", "captured"],
    "asset.created": ["path", "kind", "source", "by", "hash", "bytes"],
    "order.queued": ["writes", "module"],
    "workbench.versioned": ["paths"],
  };

  it("never throws on hostile input, and refuses it", () => {
    for (const [type, fields] of Object.entries(FIELDS)) {
      const good = valid(type);
      for (const field of fields) {
        for (const bad of HOSTILE) {
          const input = { ...good, [field]: bad };
          let ok: boolean | undefined;
          expect(() => {
            ok = EngineEvent.safeParse(input).success;
          }, `${type}.${field}`).not.toThrow();
          // Every hostile value is refused, except leaving an optional field out, an empty list where the
          // contract allows one, and zero for a count or version.
          const empty = Array.isArray(bad) && bad.length === 0;
          const allowed =
            (bad === undefined && OPTIONAL.has(`${type}.${field}`)) ||
            (empty && ["paths", "editedFields"].includes(field)) ||
            (bad === 0 && ZERO_OK.has(`${type}.${field}`));
          expect(ok, `${type}.${field} = ${JSON.stringify(bad)?.slice(0, 30)}`).toBe(allowed);
        }
      }
      expect(() => EngineEvent.safeParse({ ...b, type })).not.toThrow();
    }
  });
});
