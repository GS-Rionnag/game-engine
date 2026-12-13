import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CriticReport,
  Critique,
  CrossExamination,
  EvidenceRef,
  Finding,
  FindingRecord,
  SEVERITY_RANK,
  VoteBallot,
} from "../src/critics";

const finding = {
  severity: "major",
  category: "difficulty",
  claim: "The key clue appears only after the door that needs it.",
  evidence: [
    { kind: "frame", frame: 40 },
    { kind: "shot", shotId: "shot-2", region: { x: 0, y: 10, w: 100, h: 50 } },
    { kind: "file", path: "src/text/rooms.ts", line: 9 },
    { kind: "slug", slug: "tamsin-reed" },
  ],
  repro: ["s-1", "press-e", "s-4"],
  fixHint: "Move the clue before the door.",
  quip: "Psychic players only, apparently.",
};

describe("critic contracts", () => {
  it("round-trips CriticReport", () => {
    const r = { findings: [finding] };
    expect(CriticReport.parse(r)).toEqual(r);
  });

  it("round-trips the other schemas", () => {
    const v = { votes: [{ findingId: "f-1", severity: "minor", reason: "Tolerable." }] };
    expect(VoteBallot.parse(v)).toEqual(v);
    const c = {
      positions: [
        {
          findingId: "f-1",
          stance: "disagree",
          newEvidence: [{ kind: "frame", frame: 12 }],
          note: "Clue is visible here.",
        },
      ],
    };
    expect(CrossExamination.parse(c)).toEqual(c);
    const k = {
      items: [
        {
          findingId: "f-1",
          priority: 2.5,
          severity: "major",
          summary: "Reorder the clue.",
          route: "designer",
          personas: ["speedrunner"],
        },
      ],
      dissent: ["Art critic disagreed."],
    };
    expect(Critique.parse(k)).toEqual(k);
    const rec = {
      ...finding,
      id: "f-12",
      persona: "lore-pedant",
      status: "verified",
      confirmations: 2,
    };
    expect(FindingRecord.parse(rec)).toEqual(rec);
  });

  it("rejects empty evidence and an over-long quip", () => {
    expect(Finding.safeParse({ ...finding, evidence: [] }).success).toBe(false);
    expect(Finding.safeParse({ ...finding, quip: "x".repeat(141) }).success).toBe(false);
  });

  it("rejects an unknown evidence kind", () => {
    expect(EvidenceRef.safeParse({ kind: "vibe", id: "x" }).success).toBe(false);
  });

  it("rejects route director and six items", () => {
    const item = {
      findingId: "f-1",
      priority: 1,
      severity: "nit",
      summary: "s",
      route: "coder",
      personas: ["speedrunner"],
    };
    expect(Critique.safeParse({ items: [{ ...item, route: "director" }] }).success).toBe(false);
    expect(Critique.safeParse({ items: Array(5).fill(item) }).success).toBe(true);
    expect(Critique.safeParse({ items: Array(6).fill(item) }).success).toBe(false);
  });

  it("converts LLM-facing schemas to JSON schema", () => {
    for (const s of [CriticReport, VoteBallot, CrossExamination]) {
      expect(() => z.toJSONSchema(s)).not.toThrow();
    }
  });

  it("orders severity ranks", () => {
    expect(SEVERITY_RANK.blocker).toBe(3);
    expect(SEVERITY_RANK.blocker).toBeGreaterThan(SEVERITY_RANK.major);
    expect(SEVERITY_RANK.major).toBeGreaterThan(SEVERITY_RANK.minor);
    expect(SEVERITY_RANK.minor).toBeGreaterThan(SEVERITY_RANK.nit);
    expect(SEVERITY_RANK.nit).toBe(0);
  });
});

// ── studio categories and evidence (the mystery values went at D3) ──

describe("studio critic categories and evidence", () => {
  it("takes the studio finding categories and refuses the mystery ones", () => {
    for (const c of ["feel", "controls", "readability", "sound", "bug", "performance"]) {
      expect(Finding.safeParse({ ...finding, category: c }).success).toBe(true);
    }
    for (const c of ["difficulty", "lore", "visuals", "accessibility", "other"]) {
      expect(Finding.safeParse({ ...finding, category: c }).success).toBe(true);
    }
    for (const c of ["vibes", "dialogue", "clues", "layout", "structure"]) {
      expect(Finding.safeParse({ ...finding, category: c }).success).toBe(false);
    }
  });

  it("refuses the mystery evidence kinds", () => {
    expect(EvidenceRef.safeParse({ kind: "step", stepId: "s-1" }).success).toBe(false);
    expect(EvidenceRef.safeParse({ kind: "line", lineId: "l-1" }).success).toBe(false);
  });

  it("accepts every new evidence kind", () => {
    const refs = [
      { kind: "frame", frame: 120 },
      { kind: "region", shotId: "shot-1", frame: 4, region: { x: 1, y: 2, w: 3, h: 4 } },
      { kind: "state-diff", fromFrame: 10, toFrame: 12, paths: ["player.x", "score"] },
      { kind: "route", routeId: "r-1" },
      { kind: "route", routeId: "r-2", toFrame: 300 },
      { kind: "file", path: "src/player.ts" },
      { kind: "file", path: "src/player.ts", line: 42 },
      { kind: "text", frame: 7, text: "Press E to talk" },
    ];
    for (const r of refs) expect(EvidenceRef.parse(r)).toEqual(r);
    expect(Finding.safeParse({ ...finding, evidence: refs.slice(0, 6) }).success).toBe(true);
  });

  it("bounds the new evidence kinds", () => {
    const bad = [
      { kind: "frame", frame: -1 },
      { kind: "frame", frame: 1.5 },
      { kind: "region", shotId: "s", frame: 1 },
      { kind: "state-diff", fromFrame: 1, toFrame: 2, paths: [] },
      { kind: "state-diff", fromFrame: 1, toFrame: 2, paths: Array(11).fill("a") },
      { kind: "state-diff", fromFrame: 1, toFrame: 2, paths: ["x".repeat(121)] },
      { kind: "route", routeId: "route-1" },
      { kind: "file", path: "../etc/passwd" },
      { kind: "file", path: "src/a.ts", line: 0 },
      { kind: "text", frame: 1, text: "x".repeat(201) },
      { kind: "frame", frame: 1, extra: true },
    ];
    for (const r of bad) expect(EvidenceRef.safeParse(r).success).toBe(false);
  });

  it("still converts the LLM-facing schemas to JSON schema without $ref", () => {
    for (const s of [CriticReport, CrossExamination]) {
      expect(JSON.stringify(z.toJSONSchema(s))).not.toContain("$ref");
    }
  });
});
