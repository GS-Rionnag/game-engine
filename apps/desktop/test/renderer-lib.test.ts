import type { EngineEvent, StatusResponse } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { describeBuildFailure, describeProviderError } from "../src/renderer/lib/errors";
import { applyEvent, initialPanelState, parseDirectorOutput } from "../src/renderer/lib/event-rows";
import { describeClaudeStatus } from "../src/renderer/lib/status";

const base = { buildId: "b", at: "2026-12-05T00:00:00.000Z" };
let seq = 0;
function ev(partial: Record<string, unknown>): EngineEvent {
  return { ...base, seq: seq++, ...partial } as EngineEvent;
}

const director = {
  gameType: "mystery",

  questions: ["q1", "q2", "q3"].map((id) => ({
    id,
    text: "Tone?",
    options: ["Light", "Dark"],
    default: "Light",
  })),
};

describe("applyEvent", () => {
  it("concatenates thinking deltas of one stage into a single row", () => {
    let s = initialPanelState;
    s = applyEvent(s, ev({ type: "agent.thinking", stage: "director", textDelta: "Hel" }));
    s = applyEvent(s, ev({ type: "agent.thinking", stage: "director", textDelta: "lo" }));
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]).toMatchObject({ kind: "thinking", text: "Hello" });
  });

  it("starts a new thinking row after another event or stage", () => {
    let s = initialPanelState;
    s = applyEvent(s, ev({ type: "agent.thinking", stage: "director", textDelta: "a" }));
    s = applyEvent(s, ev({ type: "stage.started", stage: "lorekeeper" }));
    s = applyEvent(s, ev({ type: "agent.thinking", stage: "lorekeeper", textDelta: "b" }));
    expect(s.rows.map((r) => r.kind)).toEqual(["thinking", "event", "thinking"]);
  });

  it("shows usage as an indicator, not a row", () => {
    const s = applyEvent(
      initialPanelState,
      ev({ type: "usage.updated", status: "allowed", window: "five_hour", utilization: 0.19 }),
    );
    expect(s.usage).toBe("5-hour usage: 19%");
    expect(s.rows).toHaveLength(0);
  });

  it("captures the director output on stage.completed(director)", () => {
    const s = applyEvent(
      initialPanelState,
      ev({ type: "stage.completed", stage: "director", output: director }),
    );

    expect(s.director?.questions).toHaveLength(3);
  });

  it("records errors and finishes on failure", () => {
    let s = applyEvent(
      initialPanelState,
      ev({
        type: "stage.failed",
        stage: "director",
        error: { kind: "not-signed-in", message: "x" },
      }),
    );
    s = applyEvent(s, ev({ type: "build.failed", reason: "not-signed-in" }));
    expect(s.error).toBe("Claude Code is not signed in");
    expect(s.finished).toBe(true);
  });
});

describe("parseDirectorOutput", () => {
  it("rejects malformed output", () => {
    expect(parseDirectorOutput(null)).toBeNull();
    expect(parseDirectorOutput({ title: "t", questions: [{ id: 1 }] })).toBeNull();
  });
});

describe("error messages", () => {
  it("covers the common kinds", () => {
    expect(describeProviderError({ kind: "cancelled", message: "" })).toBe("Cancelled");
    expect(describeProviderError({ kind: "not-installed", message: "" })).toBe(
      "Claude Code not found",
    );
    expect(
      describeProviderError({ kind: "rate-limited", message: "", resetsAt: 1796000000 }),
    ).toMatch(/^Rate limited \u2014 resets at \d\d:\d\d$/);
    expect(describeProviderError({ kind: "rate-limited", message: "" })).toBe("Rate limited");
  });
  it("maps build failure reasons", () => {
    expect(describeBuildFailure("cancelled")).toBe("Cancelled");
    expect(describeBuildFailure("boom")).toBe("Build failed: boom");
  });
});

describe("describeClaudeStatus", () => {
  it("reports version or missing", () => {
    const ok: StatusResponse = {
      providers: [{ id: "claude", status: { installed: true, version: "2.1.330" } }],
    };
    expect(describeClaudeStatus(ok)).toEqual({ label: "Claude Code 2.1.330", available: true });
    expect(describeClaudeStatus({ providers: [] }).available).toBe(false);
  });
});
