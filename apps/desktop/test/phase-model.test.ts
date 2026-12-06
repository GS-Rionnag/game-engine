import type { BotType, OrderState } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  buildPhases,
  PHASES,
  type PhaseOrder,
  phaseOf,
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
