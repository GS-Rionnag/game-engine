import type { EngineEvent } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  BuildTracker,
  parseCancelRequest,
  parseHostMessage,
  parseStartRequest,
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
  it("returns the prompt of a valid payload", () => {
    expect(parseStartRequest({ prompt: "a detective game" })).toBe("a detective game");
  });

  it.each([
    ["null", null],
    ["a bare string", "hi"],
    ["an empty prompt", { prompt: "" }],
    ["a non-string prompt", { prompt: 5 }],
    ["an oversized prompt", { prompt: "x".repeat(2001) }],
  ])("rejects %s", (_name, payload) => {
    expect(() => parseStartRequest(payload)).toThrow();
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
