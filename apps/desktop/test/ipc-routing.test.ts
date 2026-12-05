import type { EngineEvent } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  BuildTracker,
  parseCancelRequest,
  parseHostMessage,
  parseStartRequest,
  parseSubmitAnswersRequest,
} from "../src/main/ipc-routing";

const at = "2026-12-05T00:00:00.000Z";
const started = (buildId: string, seq = 0): EngineEvent => ({
  type: "build.started",
  buildId,
  seq,
  at,
  prompt: "p",
});

describe("parseStartRequest", () => {
  it("returns the prompt and world of a valid payload", () => {

      prompt: "a detective game",

    });
  });

  it.each([
    ["null", null],
    ["a bare string", "hi"],
    ["an empty prompt", { prompt: "" }],
    ["a non-string prompt", { prompt: 5 }],

    ["a missing world", { prompt: "hi" }],
    ["a path-traversing world", { prompt: "hi", worldId: "../secrets" }],
    ["a world with a separator", { prompt: "hi", worldId: "a/b" }],
    ["an absolute world path", { prompt: "hi", worldId: "C:Windows" }],
  ])("rejects %s", (_name, payload) => {
    expect(() => parseStartRequest(payload)).toThrow();
  });
});

describe("parseSubmitAnswersRequest", () => {
  const valid = { buildId: "b1", answers: [{ questionId: "tone", answer: "Spooky" }] };

  it("returns a valid payload", () => {
    expect(parseSubmitAnswersRequest(valid)).toEqual(valid);
  });

  it("accepts an empty answer list (take the defaults)", () => {
    expect(parseSubmitAnswersRequest({ buildId: "b1", answers: [] })).toEqual({
      buildId: "b1",
      answers: [],
    });
  });

  it.each([
    ["null", null],
    ["a missing buildId", { answers: [] }],
    ["an oversized buildId", { buildId: "x".repeat(65), answers: [] }],
    ["answers that are not an array", { buildId: "b1", answers: "x" }],
    ["an answer without a questionId", { buildId: "b1", answers: [{ answer: "x" }] }],
    [
      "an oversized answer",
      { buildId: "b1", answers: [{ questionId: "q", answer: "x".repeat(501) }] },
    ],
    [
      "too many answers",
      {
        buildId: "b1",
        answers: Array.from({ length: 21 }, () => ({ questionId: "q", answer: "a" })),
      },
    ],
  ])("rejects %s", (_name, payload) => {
    expect(() => parseSubmitAnswersRequest(payload)).toThrow();
  });
});

describe("parseCancelRequest", () => {
  it("returns the buildId of a valid payload", () => {
    expect(parseCancelRequest({ buildId: "abc" })).toBe("abc");
  });

  it.each([null, {}, { buildId: "" }, { buildId: 3 }, { buildId: "x".repeat(65) }])(
    "rejects %j",
    (payload) => {
      expect(() => parseCancelRequest(payload)).toThrow();
    },
  );
});

describe("parseHostMessage", () => {
  it("accepts a valid event message", () => {
    const msg = parseHostMessage({ kind: "event", event: started("b1") });
    expect(msg?.kind).toBe("event");
  });

  it("accepts a valid status message", () => {
    const status = {
      providers: [{ id: "claude", status: { installed: true, version: "2.1.330" } }],
    };
    expect(parseHostMessage({ kind: "status", status })).toEqual({ kind: "status", status });
  });

  it.each([
    ["an unknown kind", { kind: "nope" }],
    ["a non-object", "event"],
    ["an event with an unknown type", { kind: "event", event: { ...started("b"), type: "evil" } }],
    ["an event missing buildId", { kind: "event", event: { type: "build.completed" } }],
    ["a malformed status", { kind: "status", status: { providers: "x" } }],
  ])("returns null for %s", (_name, raw) => {
    expect(parseHostMessage(raw)).toBeNull();
  });
});

describe("BuildTracker", () => {
  it("accepts events of known builds only", () => {
    const t = new BuildTracker();
    t.begin("b1");
    expect(t.accept(started("b1"))).toBe(true);
    expect(t.accept(started("other"))).toBe(false);
  });

  it("drops events after a terminal event and forgets the build", () => {
    const t = new BuildTracker();
    t.begin("b1");
    expect(t.accept({ type: "build.completed", buildId: "b1", seq: 1, at, gameId: "g" })).toBe(
      true,
    );
    expect(t.has("b1")).toBe(false);
    expect(t.accept(started("b1", 2))).toBe(false);
  });

  it("synthesizes build.failed for in-flight builds with the next seq", () => {
    const t = new BuildTracker();
    t.begin("b1");
    t.begin("b2");
    t.accept(started("b1", 0));
    t.accept({ type: "stage.started", buildId: "b1", seq: 1, at, stage: "director" });
    const failed = t.failInFlight("engine-crashed", () => at);
    expect(failed).toEqual([
      { type: "build.failed", buildId: "b1", seq: 2, at, reason: "engine-crashed" },
      { type: "build.failed", buildId: "b2", seq: 0, at, reason: "engine-crashed" },
    ]);
    expect(t.has("b1")).toBe(false);
    expect(t.failInFlight("engine-crashed", () => at)).toEqual([]);
  });
});
