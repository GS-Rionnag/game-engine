import { describe, expect, it } from "vitest";
import { EngineEvent, StageId } from "../src/events";
import { ProviderError, ProviderErrorShape, ProviderEvent, ProviderStatus } from "../src/provider";

const base = { buildId: "b1", at: "2026-12-05T10:00:00.000Z" };

const samples = [
  { type: "build.started", prompt: "a game" },
  { type: "stage.started", stage: "director" },
  { type: "stage.progress", stage: "writer", message: "drafting" },
  { type: "stage.completed", stage: "artist" },
  { type: "stage.completed", stage: "director", output: { questions: ["who?"] } },
  {
    type: "stage.failed",
    stage: "builder",
    error: { kind: "exited", message: "boom", detail: "code 1" },
  },
  { type: "agent.thinking", stage: "designer", textDelta: "hmm" },
  { type: "agent.tool", stage: "tester", name: "Read" },

  {
    type: "asset.created",
    assetId: "a1",
    path: "assets/a1.png",
    kind: "portrait",

    thumbnailPath: "assets/a1.thumb.png",
  },
  { type: "asset.created", assetId: "a2", path: "assets/a2.png", kind: "tile" },

  { type: "test.result", ok: true, details: "all good" },
  {
    type: "canon.issue",
    issueId: "i1",
    path: "/cast/2",
    stage: "writer",
    severity: "warning",
    message: "off",
    factIds: ["place.garden"],
  },
  { type: "canon.resolved", issueId: "i1" },
  { type: "canon.passed" },
  { type: "repair.started", stage: "writer", reason: "canon" },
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
  {
    type: "fact.selected",
    stage: "lorekeeper",

    why: "protagonist",
    source: { chapter: 1, start: 0, end: 40 },
  },
  {
    type: "stage.progress",
    stage: "builder",
    message: "placing",
    focus: { kind: "room", elementId: "r1", factIds: ["place.garden"] },
    done: 1,
    total: 4,
  },
  {
    type: "canon.issue",
    issueId: "i2",
    path: "/cast/0",
    stage: "writer",
    severity: "error",
    message: "x",
    factIds: [],
    elementId: "c1",
  },
  { type: "canon.resolved", issueId: "i2", byStage: "writer" },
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

      { type: "stage.progress", stage: "writer", message: "m", done: -1 },
      { type: "stage.progress", stage: "writer", message: "m", focus: { elementId: "x" } },
      { type: "canon.resolved", issueId: "i", byStage: "nobody" },
      { type: "test.result", ok: true, details: "d", check: 3 },
    ];
    for (const e of bad) expect(EngineEvent.safeParse({ ...b, ...e }).success, e.type).toBe(false);
  });
});

describe("EngineEvent", () => {
  it.each(samples)("round-trips $type", (sample) => {
    expect(EngineEvent.parse(sample)).toEqual(sample);
  });
  it("covers every variant", () => {
    const types = new Set(samples.map((s) => s.type));
    expect(types.size).toBe(19);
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
    expect(EngineEvent.safeParse({ ...base, type: "canon.passed" }).success).toBe(false);
  });
  it("rejects negative or fractional seq", () => {
    expect(EngineEvent.safeParse({ ...base, seq: -1, type: "canon.passed" }).success).toBe(false);
    expect(EngineEvent.safeParse({ ...base, seq: 1.5, type: "canon.passed" }).success).toBe(false);
  });
  it("rejects non-ISO at", () => {
    expect(
      EngineEvent.safeParse({ ...base, seq: 0, at: "yesterday", type: "canon.passed" }).success,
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
    { type: "fact.selected", stage: "lorekeeper", factId: id },
    { type: "asset.created", assetId: "a", path: "p.png", kind: "portrait", factId: id },
    {
      type: "stage.progress",
      stage: "builder",
      message: "m",
      focus: { kind: "room", factIds: [id] },
    },
    {
      type: "blueprint.patched",
      stage: "builder",
      path: "/rooms/0",
      value: {},
      element: { kind: "room", id: "r1", placeId: id },
    },
    {
      type: "canon.issue",
      issueId: "i",
      path: "/a",
      stage: "writer",
      severity: "error",
      message: "m",
      factIds: [id],
    },
  ];

    for (const e of withId(id)) {
      const r = EngineEvent.safeParse({ ...b, ...e });
      expect(r.success, e.type).toBe(true);
    }
  });
  it.each(["Bad Id", "", "../x"])("rejects garbage id %j", (id) => {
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
    expect(types.length).toBe(19 + burrow.length - 1);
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
