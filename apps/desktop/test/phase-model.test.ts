import type { BotType, OrderState } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  buildPhases,
  PHASES,
  type PhaseOrder,
  phaseOf,
  railKindOf,
  STUDIO_PHASES,
  studioPhaseOf,
} from "../src/renderer/burrow/controls/phase-model";

const order = (botType: BotType, slot: string | undefined, state: OrderState): PhaseOrder => ({
  botType,
  state,
  ...(slot ? { slot } : {}),
});

describe("phaseOf", () => {
  it("maps slots to phases", () => {
    expect(phaseOf({ botType: "archivist", slot: "lore" })).toBe("lore");
    expect(phaseOf({ botType: "planner", slot: "case" })).toBe("case");

    expect(phaseOf({ botType: "artist", slot: "art/queen" })).toBe("art");
    expect(phaseOf({ botType: "tinker", slot: "board" })).toBe("assemble");
    expect(phaseOf({ botType: "tinker", slot: "blueprint" })).toBe("assemble");
    expect(phaseOf({ botType: "tuner", slot: "tuning" })).toBe("assemble");
  });

  it("splits the report slot by who writes it", () => {
    expect(phaseOf({ botType: "inspector", slot: "report" })).toBe("check");
    expect(phaseOf({ botType: "critic", slot: "report" })).toBe("playtest");
  });

  it("falls back to the bot type when the slot is missing or unknown", () => {
    expect(phaseOf({ botType: "archivist" })).toBe("lore");
    expect(phaseOf({ botType: "planner" })).toBe("case");
    expect(phaseOf({ botType: "scribe" })).toBe("words");
    expect(phaseOf({ botType: "artist" })).toBe("art");
    expect(phaseOf({ botType: "tinker" })).toBe("assemble");
    expect(phaseOf({ botType: "tuner" })).toBe("assemble");
    expect(phaseOf({ botType: "inspector" })).toBe("check");
    expect(phaseOf({ botType: "critic" })).toBe("playtest");
    expect(phaseOf({ botType: "scribe", slot: "mystery" })).toBe("words");
  });

  it("leaves the Director's own orders out of the plan", () => {
    expect(phaseOf({ botType: "director" })).toBeNull();
  });
});

describe("buildPhases", () => {
  it("always returns all seven phases in order, empty and idle with no orders", () => {
    const rail = buildPhases([]);
    expect(rail.phases.map((p) => p.id)).toEqual([...PHASES]);
    expect(rail.phases.map((p) => p.label)).toEqual([
      "Lore",
      "Case",
      "Words",
      "Art",
      "Assemble",
      "Check",
      "Playtest",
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
    }
  });

  it("folds order states into queued, running, done and failed", () => {
    const rail = buildPhases([
      order("scribe", "dialogue/a", "queued"),
      order("scribe", "dialogue/b", "admitted"),
      order("scribe", "dialogue/c", "interrupted"),
      order("scribe", "dialogue/d", "running"),
      order("scribe", "dialogue/e", "input-required"),
      order("scribe", "dialogue/f", "completed"),
      order("scribe", "dialogue/g", "failed"),
      order("scribe", "dialogue/h", "rejected"),
      order("scribe", "dialogue/i", "canceled"),
    ]);
    const words = rail.phases.find((p) => p.id === "words");
    expect(words).toMatchObject({
      queued: 3,
      running: 2,
      done: 1,
      failed: 2,
      total: 8,
      status: "active",
    });
    expect(words?.counts).toBe("1 done · 2 running · 3 queued · 2 failed");
  });

  it("does not count canceled orders anywhere", () => {
    const rail = buildPhases([order("artist", "art/a", "canceled")]);
    expect(rail.phases.every((p) => p.total === 0)).toBe(true);
  });

  it("names the current phase: the earliest with running work, else the earliest with queued work", () => {
    const parallel = buildPhases([
      order("archivist", "lore", "completed"),
      order("planner", "case", "completed"),
      order("scribe", "dialogue/a", "running"),
      order("artist", "art/a", "running"),
      order("tinker", "board", "queued"),
    ]);
    expect(parallel.current).toBe("words");

    const waiting = buildPhases([
      order("archivist", "lore", "completed"),
      order("planner", "case", "queued"),
      order("scribe", "dialogue/a", "queued"),
    ]);
    expect(waiting.current).toBe("case");

    // A running order later in the plan beats an earlier queued one: the crew is there now.
    const ahead = buildPhases([
      order("planner", "case", "queued"),
      order("scribe", "dialogue/a", "running"),
    ]);
    expect(ahead.current).toBe("words");
  });

  it("has no current phase once everything has settled", () => {
    const rail = buildPhases([
      order("archivist", "lore", "completed"),
      order("critic", "report", "failed"),
    ]);
    expect(rail.current).toBeNull();
  });

  it("derives each phase's status", () => {
    const rail = buildPhases([
      order("archivist", "lore", "completed"),
      order("archivist", "lore", "completed"),
      order("planner", "case", "running"),
      order("scribe", "dialogue/a", "queued"),
      order("artist", "art/a", "completed"),
      order("artist", "art/b", "failed"),
      order("inspector", "report", "completed"),
    ]);
    const status = Object.fromEntries(rail.phases.map((p) => [p.id, p.status]));
    expect(status).toEqual({
      lore: "done",
      case: "active",
      words: "waiting",
      art: "failed",
      assemble: "idle",
      check: "done",
      playtest: "idle",
    });
  });

  it("keeps failures visible in a phase that is still running", () => {
    const rail = buildPhases([
      order("artist", "art/a", "failed"),
      order("artist", "art/b", "running"),
    ]);
    const art = rail.phases.find((p) => p.id === "art");
    expect(art).toMatchObject({ status: "active", failed: 1, running: 1 });
  });

  it("ignores the Director's orders", () => {
    const rail = buildPhases([order("director", undefined, "running")]);
    expect(rail.phases.every((p) => p.total === 0)).toBe(true);
    expect(rail.current).toBeNull();
  });
});

describe("the studio phase rail", () => {
  const studio = { studio: true };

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
    const rail = buildPhases([], studio);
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
    expect(rail.phases.every((p) => p.status === "idle" && p.total === 0)).toBe(true);
    // Every phase explains itself in plain words.
    for (const p of rail.phases) expect(p.gloss.length).toBeGreaterThan(8);
  });

  it("maps studio roles to phases", () => {
    const of = (botType: BotType, slot?: string) =>
      studioPhaseOf({ botType, ...(slot ? { slot } : {}) });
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

  it("ignores work slots: only the role and the Director's two plan lines count", () => {
    expect(studioPhaseOf({ botType: "scribe", slot: "dialogue/a" })).toBe("build");
    expect(studioPhaseOf({ botType: "critic", slot: "report" })).toBe("playtest");
  });

  it("tells its story: questions open, brief waiting, build running", () => {
    const rail = buildPhases(
      [
        order("director", "questions", "completed"),
        order("director", "questions", "running"),
        order("director", "brief", "running"),
        order("coder", undefined, "running"),
        order("sound", undefined, "queued"),
      ],
      studio,
    );
    const by = Object.fromEntries(rail.phases.map((p) => [p.id, p]));
    expect(by.questions?.counts).toBe("1 answered · waiting for your answers");
    expect(by.brief?.counts).toBe("waiting for your OK");
    expect(by.build?.counts).toBe("1 running");
    expect(by["art-sound"]?.counts).toBe("1 queued");
    expect(rail.current).toBe("questions");
  });

  it("says an approved brief is approved", () => {
    const rail = buildPhases([order("director", "brief", "completed")], studio);
    expect(rail.phases.find((p) => p.id === "brief")?.counts).toBe("approved");
  });

  it("does not count canceled orders", () => {
    const rail = buildPhases([order("coder", undefined, "canceled")], studio);
    expect(rail.phases.every((p) => p.total === 0)).toBe(true);
  });

  it("the signal: an explicit flag wins; otherwise a studio-only role or a plan line shows it", () => {
    expect(railKindOf([], { studio: true })).toBe("studio");
    expect(railKindOf([order("coder", undefined, "queued")], { studio: false })).toBe("mystery");
    expect(railKindOf([order("coder", undefined, "queued")])).toBe("studio");
    expect(railKindOf([order("designer", undefined, "queued")])).toBe("studio");
    expect(railKindOf([order("director", "questions", "running")])).toBe("studio");
    // Roles both kinds share do not give it away.
    expect(railKindOf([order("scribe", "dialogue/a", "running")])).toBe("mystery");
    expect(
      railKindOf([order("artist", "art/a", "running"), order("critic", "report", "queued")]),
    ).toBe("mystery");
    expect(railKindOf([])).toBe("mystery");
  });

  it("mystery builds keep their rail exactly", () => {
    const orders = [
      order("archivist", "lore", "completed"),
      order("scribe", "dialogue/a", "running"),
      order("critic", "report", "queued"),
    ];
    expect(buildPhases(orders)).toEqual(buildPhases(orders, { studio: false }));
    expect(buildPhases(orders).phases.map((p) => p.id)).toEqual([...PHASES]);
    expect(buildPhases(orders).phases[6]?.label).toBe("Playtest");
  });

  it("auto-detects a studio build from its orders", () => {
    const rail = buildPhases([order("coder", undefined, "running")]);
    expect(rail.phases.map((p) => p.id)).toEqual([...STUDIO_PHASES]);
    expect(rail.current).toBe("build");
  });
});
