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
