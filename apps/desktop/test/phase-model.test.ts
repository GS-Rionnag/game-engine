import type { BotType, OrderState } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  buildPhases,
  type PhaseOrder,
  STUDIO_PHASES,
  studioPhaseOf,
} from "../src/renderer/burrow/controls/phase-model";

const order = (
  botType: BotType,
  plan: PhaseOrder["plan"] | undefined,
  state: OrderState,
): PhaseOrder => ({
  botType,
  state,
  ...(plan ? { plan } : {}),
});

describe("the phase rail", () => {
  it("is the seven studio phases, in order, and never changes shape", () => {
    expect([...STUDIO_PHASES]).toEqual([
      "questions",
      "brief",
      "design",
      "build",
      "art-sound",
      "check",
      "playtest",
    ]);
    const rail = buildPhases([]);
    expect(rail.phases.map((p) => p.id)).toEqual([...STUDIO_PHASES]);
    expect(rail.phases.map((p) => p.label)).toEqual([
      "Questions",
      "Brief",
      "Design",
      "Build",
      "Art & Sound",
      "Check",
      "Play-test",
    ]);
    expect(rail.current).toBeNull();
    for (const p of rail.phases) {
      expect(p).toMatchObject({
        queued: 0,
        running: 0,
        done: 0,
        failed: 0,
        total: 0,
        status: "idle",
      });
      expect(p.counts).toBe("nothing planned yet");
      // Every phase explains itself in plain words.
      expect(p.gloss.length).toBeGreaterThan(8);
    }
  });

  it("maps roles to phases", () => {
    const of = (botType: BotType, plan?: PhaseOrder["plan"]) =>
      studioPhaseOf({ botType, ...(plan ? { plan } : {}) });
    expect(of("archivist")).toBe("design");
    expect(of("designer")).toBe("design");
    expect(of("coder")).toBe("build");
    expect(of("builder")).toBe("build");
    expect(of("scribe")).toBe("build");
    expect(of("artist")).toBe("art-sound");
    expect(of("sound")).toBe("art-sound");
    expect(of("inspector")).toBe("check");
    expect(of("tester")).toBe("check");
    expect(of("critic")).toBe("playtest");
    expect(of("director")).toBeNull();
    expect(of("director", "questions")).toBe("questions");
    expect(of("director", "brief")).toBe("brief");
  });

  it("counts a role it doesn't know (an older journal) nowhere", () => {
    for (const botType of ["planner", "tinker", "tuner"] as string[] as BotType[])
      expect(studioPhaseOf({ botType })).toBeNull();
    const rail = buildPhases([order("planner" as BotType, undefined, "running")]);
    expect(rail.phases.every((p) => p.total === 0)).toBe(true);
    expect(rail.current).toBeNull();
  });

  it("folds order states into queued, running, done and failed", () => {
    const rail = buildPhases([
      order("coder", undefined, "queued"),
      order("coder", undefined, "admitted"),
      order("coder", undefined, "interrupted"),
      order("coder", undefined, "running"),
      order("coder", undefined, "input-required"),
      order("coder", undefined, "completed"),
      order("coder", undefined, "failed"),
      order("coder", undefined, "rejected"),
      order("coder", undefined, "canceled"),
    ]);
    const build = rail.phases.find((p) => p.id === "build");
    expect(build).toMatchObject({
      queued: 3,
      running: 2,
      done: 1,
      failed: 2,
      total: 8,
      status: "active",
    });
    expect(build?.counts).toBe("1 done · 2 running · 3 queued · 2 failed");
  });

  it("does not count canceled orders anywhere", () => {
    const rail = buildPhases([order("coder", undefined, "canceled")]);
    expect(rail.phases.every((p) => p.total === 0)).toBe(true);
  });

  it("names the current phase: the earliest with running work, else the earliest with queued work", () => {
    const parallel = buildPhases([
      order("designer", undefined, "completed"),
      order("coder", undefined, "running"),
      order("artist", undefined, "running"),
      order("tester", undefined, "queued"),
    ]);
    expect(parallel.current).toBe("build");

    const waiting = buildPhases([
      order("designer", undefined, "completed"),
      order("coder", undefined, "queued"),
      order("artist", undefined, "queued"),
    ]);
    expect(waiting.current).toBe("build");

    // A running order later in the plan beats an earlier queued one: the crew is there now.
    const ahead = buildPhases([
      order("designer", undefined, "queued"),
      order("artist", undefined, "running"),
    ]);
    expect(ahead.current).toBe("art-sound");
  });

  it("has no current phase once everything has settled", () => {
    const rail = buildPhases([
      order("designer", undefined, "completed"),
      order("critic", undefined, "failed"),
    ]);
    expect(rail.current).toBeNull();
  });

  it("derives each phase's status", () => {
    const rail = buildPhases([
      order("designer", undefined, "completed"),
      order("archivist", undefined, "completed"),
      order("coder", undefined, "running"),
      order("sound", undefined, "queued"),
      order("artist", undefined, "completed"),
      order("artist", undefined, "failed"),
      order("tester", undefined, "completed"),
    ]);
    const status = Object.fromEntries(rail.phases.map((p) => [p.id, p.status]));
    expect(status).toEqual({
      questions: "idle",
      brief: "idle",
      design: "done",
      build: "active",
      "art-sound": "waiting",
      check: "done",
      playtest: "idle",
    });
  });

  it("keeps failures visible in a phase that is still running", () => {
    const rail = buildPhases([
      order("coder", undefined, "failed"),
      order("coder", undefined, "running"),
    ]);
    expect(rail.phases.find((p) => p.id === "build")).toMatchObject({
      status: "active",
      failed: 1,
      running: 1,
    });
  });

  it("ignores the Director's own orders, except its two plan lines", () => {
    const rail = buildPhases([order("director", undefined, "running")]);
    expect(rail.phases.every((p) => p.total === 0)).toBe(true);
    expect(rail.current).toBeNull();
  });

  it("tells its story: questions open, brief waiting, build running", () => {
    const rail = buildPhases([
      order("director", "questions", "completed"),
      order("director", "questions", "running"),
      order("director", "brief", "running"),
      order("coder", undefined, "running"),
      order("sound", undefined, "queued"),
    ]);
    const by = Object.fromEntries(rail.phases.map((p) => [p.id, p]));
    expect(by.questions?.counts).toBe("1 answered · waiting for your answers");
    expect(by.brief?.counts).toBe("waiting for your OK");
    expect(by.build?.counts).toBe("1 running");
    expect(by["art-sound"]?.counts).toBe("1 queued");
    expect(rail.current).toBe("questions");
  });

  it("says an approved brief is approved", () => {
    const rail = buildPhases([order("director", "brief", "completed")]);
    expect(rail.phases.find((p) => p.id === "brief")?.counts).toBe("approved");
  });
});
