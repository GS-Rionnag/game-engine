import type { FindingRecord } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import raw from "../../../player/test/fixtures/two-room-mystery.json";
import {
  composeInspectorBrief,
  evaluateFinish,
  type GateId,
  type GateRecord,
  MIN_CLUES,
  missingChecks,
  type SlotEntry,
  type Workbench,
} from "../../src/burrow";
import type { CanonV2Report } from "../../src/checks/canon-v2";
import { makeConfig, makeWb } from "./helpers";

const V = 5;

const entry = (value: Record<string, unknown>, locked?: boolean): SlotEntry => ({
  value,
  version: V,
  fieldVersions: {},
  by: "engine",
  ...(locked === undefined ? {} : { locked }),
});

const pass = (gate: GateId, atVersion = V, passed = true, detail?: unknown): GateRecord => ({
  gate,
  atVersion,
  passed,
  ...(detail === undefined ? {} : { detail }),
});

const WARNING = {
  issueId: "w-1",
  severity: "warning" as const,
  code: "unknown-relation" as const,
  message: "the owl is said to guard the moth lamp; the dataset does not say so",
  slugs: ["owl", "moth-lamp"],
  path: "claims[0]",
};
const ERROR = {
  issueId: "e-1",
  severity: "error" as const,
  code: "contradiction" as const,
  message: "the moth warden lives in the cellar, not the attic",
  slugs: ["moth-warden"],
  path: "claims[1]",
};

const report = (errors = 0, warnings = 1): CanonV2Report => ({
  errors: Array.from({ length: errors }, (_, i) => ({ ...ERROR, issueId: `e-${i + 1}` })),
  warnings: Array.from({ length: warnings }, (_, i) => ({ ...WARNING, issueId: `w-${i + 1}` })),
});

const clues = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `clue-${i + 1}` }));

const finding = (over: Partial<FindingRecord> = {}): FindingRecord => ({
  id: "f-1",
  persona: "speedrunner",
  status: "verified",
  confirmations: 2,
  severity: "blocker",
  category: "difficulty",
  claim: "The win needs no clues at all.",
  evidence: [{ kind: "step", stepId: "s-1" }],
  fixHint: "Gate the accusation behind two clues.",
  quip: "I won before the kettle boiled.",
  ...over,
});

/** A workbench where every gate holds at v5. */
function ready(over: Partial<Workbench> = {}): Workbench {
  return makeWb({
    version: V,
    appliedWrites: V,
    slots: {
      lore: entry({
        cards: [
          {
            id: "owl",
            claims: [
              { subject: "owl", relation: "guards", object: "moth-lamp", lineId: "card-owl" },
            ],
          },
        ],
      }),
      case: entry(
        {
          cast: [{ id: "cat", role: "player" }, { id: "owl" }, { id: "moth-warden" }],
          clues: clues(MIN_CLUES),
        },
        true,
      ),
      board: entry({ rooms: [{ id: "hall" }] }),
      "dialogue/owl": entry({
        nodes: [
          {
            id: "owl-1",
            claims: [{ subject: "owl", relation: "knows", object: "moth-warden" }],
          },
        ],
      }),
      "dialogue/moth-warden": entry({ nodes: [{ id: "mw-1" }] }),
      blueprint: entry(structuredClone(raw) as Record<string, unknown>),
    },
    canon: { atVersion: V, report: report(0, 1) },
    gates: {
      inspector: pass("inspector"),
      tester: pass("tester"),
      playtest: pass("playtest"),
      critics: pass("critics"),
    },
    ...over,
  });
}

const gatesOf = (wb: Workbench): GateId[] => {
  const r = evaluateFinish(wb);
  return r.ok ? [] : r.missing.map((m) => m.gate);
};

const reasonOf = (wb: Workbench, gate: GateId): string => {
  const r = evaluateFinish(wb);
  if (r.ok) return "";
  return r.missing
    .filter((m) => m.gate === gate)
    .map((m) => m.reason)
    .join("\n");
};

describe("evaluateFinish", () => {
  it("accepts a finish when every gate holds at the current version", () => {
    expect(evaluateFinish(ready())).toEqual({ ok: true });
  });

  it("an empty workbench misses every gate, each with a plain reason", () => {
    const r = evaluateFinish(makeWb());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.missing.map((m) => m.gate)).toEqual([
      "canon",
      "inspector",
      "tester",
      "completeness",
      "playtest",
      "critics",
    ]);
    for (const m of r.missing) expect(m.reason).toMatch(/^[A-Za-z].{8,}/);
  });

  describe("canon", () => {
    it("blocks when canon v2 has not run", () => {
      expect(gatesOf(ready({ canon: undefined }))).toEqual(["canon"]);
      expect(reasonOf(ready({ canon: undefined }), "canon")).toMatch(/not run/);
    });

    it("blocks when the canon report is for an older version", () => {
      const wb = ready({ canon: { atVersion: V - 1, report: report(0, 0) } });
      expect(gatesOf(wb)).toEqual(["canon"]);
      expect(reasonOf(wb, "canon")).toContain(`v${V - 1}`);
    });

    it("blocks on canon errors, naming the issue ids", () => {
      const wb = ready({ canon: { atVersion: V, report: report(2, 0) } });
      expect(gatesOf(wb)).toEqual(["canon"]);
      expect(reasonOf(wb, "canon")).toMatch(/2 errors.*e-1.*e-2/);
    });

    it("the Director's note can't relax the Inspector: canon errors block even with a passing Inspector", () => {
      const wb = ready({
        canon: { atVersion: V, report: report(1, 0) },
        gates: { ...ready().gates, inspector: pass("inspector", V, true, "warnings dismissed") },
      });
      expect(gatesOf(wb)).toEqual(["canon"]);
    });

    it("canon errors have no waiver: a waiver naming the issue id changes nothing", () => {
      const wb = ready({
        canon: { atVersion: V, report: report(1, 0) },
        waivers: [{ findingId: "e-1", reason: "the Director likes it" }],
      });
      expect(gatesOf(wb)).toEqual(["canon"]);
    });

    it("warnings alone don't block canon (the Inspector adjudicates them)", () => {
      const wb = ready({ canon: { atVersion: V, report: report(0, 3) } });
      expect(evaluateFinish(wb)).toEqual({ ok: true });
    });
  });

  describe("inspector", () => {
    it("finish without the Inspector → missing inspector", () => {
      const { inspector: _, ...rest } = ready().gates;
      const wb = ready({ gates: rest });
      expect(gatesOf(wb)).toEqual(["inspector"]);
      expect(reasonOf(wb, "inspector")).toMatch(/Inspector has not ruled/);
    });

    it("an Inspector pass is invalidated by a later content write (version moved)", () => {
      const wb = ready();
      // A Scribe write lands after the Inspector ruled: v5 → v6, and canon re-ran clean at v6.
      const moved: Workbench = {
        ...wb,
        version: V + 1,
        canon: { atVersion: V + 1, report: report(0, 1) },
        gates: {
          ...wb.gates,
          tester: pass("tester", V + 1),
          playtest: pass("playtest", V + 1),
        },
      };
      expect(gatesOf(moved)).toEqual(["inspector"]);
      expect(reasonOf(moved, "inspector")).toMatch(new RegExp(`v${V}.*v${V + 1}`));
    });

    it("a failing Inspector ruling at the current version blocks", () => {
      const wb = ready({
        gates: { ...ready().gates, inspector: pass("inspector", V, false, "w-1 upheld") },
      });
      expect(gatesOf(wb)).toEqual(["inspector"]);
      expect(reasonOf(wb, "inspector")).toMatch(/did not pass/);
    });

    it("a waiver can't stand in for the Inspector", () => {
      const { inspector: _, ...rest } = ready().gates;
      const wb = ready({ gates: rest, waivers: [{ findingId: "w-1", reason: "fine" }] });
      expect(gatesOf(wb)).toEqual(["inspector"]);
    });
  });

  describe("tester", () => {
    it("blocks without a tester result at the current version", () => {
      const { tester: _, ...rest } = ready().gates;
      expect(gatesOf(ready({ gates: rest }))).toEqual(["tester"]);
      expect(gatesOf(ready({ gates: { ...rest, tester: pass("tester", V - 1) } }))).toEqual([
        "tester",
      ]);
    });

    it("blocks on a failing tester result, with its reasons", () => {
      const { tester: _, ...rest } = ready().gates;
      const wb = ready({
        gates: rest,
        tester: { atVersion: V, result: { ok: false, reasons: ["two solutions"] } },
      });
      expect(gatesOf(wb)).toEqual(["tester"]);
      expect(reasonOf(wb, "tester")).toContain("two solutions");
    });

    it("accepts a winning tester result stored on the workbench", () => {
      const { tester: _, ...rest } = ready().gates;
      const wb = ready({
        gates: rest,
        tester: { atVersion: V, result: { ok: true, reasons: [] } },
      });
      expect(evaluateFinish(wb)).toEqual({ ok: true });
    });

    it("blocks when the blueprint is missing or fails its schema, even if the tester passed", () => {
      const { blueprint: _, ...slots } = ready().slots;
      expect(reasonOf(ready({ slots }), "tester")).toMatch(/no blueprint/);
      const bad = ready({
        slots: { ...ready().slots, blueprint: entry({ gameType: "mystery", meta: 7 }) },
      });
      expect(gatesOf(bad)).toEqual(["tester"]);
      expect(reasonOf(bad, "tester")).toMatch(/schema/);
    });
  });

  describe("completeness", () => {
    it("a non-player cast member without dialogue blocks", () => {
      const { "dialogue/moth-warden": _, ...slots } = ready().slots;
      const wb = ready({ slots });
      expect(gatesOf(wb)).toEqual(["completeness"]);
      expect(reasonOf(wb, "completeness")).toContain("moth-warden");
    });

    it("a dialogue slot with no nodes counts as no dialogue", () => {
      const wb = ready({ slots: { ...ready().slots, "dialogue/owl": entry({ nodes: [] }) } });
      expect(reasonOf(wb, "completeness")).toContain("owl");
    });

    it("the player needs no dialogue", () => {
      expect(ready().slots["dialogue/cat"]).toBeUndefined();
      expect(evaluateFinish(ready())).toEqual({ ok: true });
    });

    it(`needs at least MIN_CLUES (${MIN_CLUES}) clues`, () => {
      const c = ready().slots.case as SlotEntry;
      const wb = ready({
        slots: {
          ...ready().slots,
          case: { ...c, value: { ...c.value, clues: clues(MIN_CLUES - 1) } },
        },
      });
      expect(gatesOf(wb)).toEqual(["completeness"]);
      expect(reasonOf(wb, "completeness")).toContain(`${MIN_CLUES - 1} clue`);
    });

    it("blocks without a case file or without any non-player cast", () => {
      const { case: _, ...slots } = ready().slots;
      expect(reasonOf(ready({ slots }), "completeness")).toMatch(/no case file/);
      const c = ready().slots.case as SlotEntry;
      const lonely = ready({
        slots: {
          ...ready().slots,
          case: { ...c, value: { ...c.value, cast: [{ id: "cat", role: "player" }] } },
        },
      });
      expect(reasonOf(lonely, "completeness")).toMatch(/no one to talk to/);
    });
  });

  describe("playtest", () => {
    it("blocks without a passing playtest at the current version", () => {
      const { playtest: _, ...rest } = ready().gates;
      expect(gatesOf(ready({ gates: rest }))).toEqual(["playtest"]);
      expect(gatesOf(ready({ gates: { ...rest, playtest: pass("playtest", V - 1) } }))).toEqual([
        "playtest",
      ]);
    });

    it("reports a failing playtest's failures", () => {
      const { playtest: _, ...rest } = ready().gates;
      const wb = ready({
        gates: rest,
        playtest: {
          atVersion: V,
          result: { passed: false, failures: [{ kind: "softlock", detail: "stuck in the hall" }] },
        },
      });
      expect(reasonOf(wb, "playtest")).toContain("stuck in the hall");
    });

    it("runs even when the critic panel is Off", () => {
      const { playtest: _, ...rest } = ready().gates;
      const wb = ready({ gates: rest, config: makeConfig({ critics: "off" }) });
      expect(gatesOf(wb)).toEqual(["playtest"]);
    });
  });

  describe("critics", () => {
    it("blocks until the panel has reported", () => {
      const { critics: _, ...rest } = ready().gates;
      expect(gatesOf(ready({ gates: rest }))).toEqual(["critics"]);
    });

    it("the panel's report needn't be at the current version (findings carry over)", () => {
      const wb = ready({ gates: { ...ready().gates, critics: pass("critics", V - 2) } });
      expect(evaluateFinish(wb)).toEqual({ ok: true });
    });

    it("an open verified blocker blocks", () => {
      const wb = ready({ findings: [finding()] });
      expect(gatesOf(wb)).toEqual(["critics"]);
      expect(reasonOf(wb, "critics")).toContain("f-1");
    });

    it("panel Off skips the critic gate", () => {
      const { critics: _, ...rest } = ready().gates;
      const wb = ready({
        gates: rest,
        findings: [finding()],
        config: makeConfig({ critics: "off" }),
      });
      expect(evaluateFinish(wb)).toEqual({ ok: true });
    });

    it("a waived non-lore blocker passes", () => {
      const wb = ready({
        findings: [finding()],
        waivers: [{ findingId: "f-1", reason: "short games are the point" }],
      });
      expect(evaluateFinish(wb)).toEqual({ ok: true });
    });

    it("a waived lore finding still blocks", () => {
      const wb = ready({
        findings: [finding({ category: "lore" })],
        waivers: [{ findingId: "f-1", reason: "close enough" }],
      });
      expect(gatesOf(wb)).toEqual(["critics"]);
      expect(reasonOf(wb, "critics")).toMatch(/lore.*can't be waived/);
    });

    it("a fixed blocker (dropped by its re-check) no longer blocks, lore included", () => {
      const wb = ready({
        findings: [
          finding({ status: "dropped", droppedReason: "fixed at v5" }),
          finding({ id: "f-2", category: "lore", status: "dropped", droppedReason: "fixed at v5" }),
        ],
      });
      expect(evaluateFinish(wb)).toEqual({ ok: true });
    });

    it("only verified blockers block", () => {
      const wb = ready({
        findings: [
          finding({ id: "f-1", severity: "major" }),
          finding({ id: "f-2", status: "unconfirmed" }),
          finding({ id: "f-3", status: "candidate" }),
        ],
      });
      expect(evaluateFinish(wb)).toEqual({ ok: true });
    });
  });
});

describe("missingChecks", () => {
  const checks = (wb: Workbench) => missingChecks(wb).map((c) => `${c.via}:${c.check}`);

  it("nothing to check before any content is written", () => {
    expect(missingChecks(makeWb())).toEqual([]);
  });

  it("nothing to schedule when every check holds", () => {
    expect(missingChecks(ready())).toEqual([]);
  });

  it("a stale canon report schedules a canon run (and holds the Inspector until it is fresh)", () => {
    const wb = { ...ready(), version: V + 1 };
    expect(checks(wb)).toEqual(["run:canon", "run:tester"]);
  });

  it("schedules an Inspector order once canon is fresh and error-free", () => {
    const { inspector: _, ...rest } = ready().gates;
    expect(checks(ready({ gates: rest }))).toEqual(["order:inspector"]);
  });

  it("canon errors are bounced, not re-inspected", () => {
    const { inspector: _, ...rest } = ready().gates;
    const wb = ready({ gates: rest, canon: { atVersion: V, report: report(1, 0) } });
    expect(checks(wb)).toEqual([]);
  });

  it("a failed ruling at the current version is not re-run (the content must change)", () => {
    const wb = ready({ gates: { ...ready().gates, inspector: pass("inspector", V, false) } });
    expect(checks(wb)).toEqual([]);
  });

  it("schedules the tester, then the playtest after a tester win", () => {
    const { tester: _t, playtest: _p, ...rest } = ready().gates;
    expect(checks(ready({ gates: rest }))).toEqual(["run:tester"]);
    expect(checks(ready({ gates: { ...rest, tester: pass("tester") } }))).toEqual(["run:playtest"]);
  });

  it("no tester or playtest without a blueprint", () => {
    const { blueprint: _, ...slots } = ready().slots;
    const { tester: _t, playtest: _p, ...rest } = ready().gates;
    expect(checks(ready({ slots, gates: rest }))).toEqual([]);
  });

  it("orders the critic panel after a passing playtest, unless the panel is Off", () => {
    const { critics: _, ...rest } = ready().gates;
    expect(checks(ready({ gates: rest }))).toEqual(["order:critics"]);
    expect(checks(ready({ gates: rest, config: makeConfig({ critics: "off" }) }))).toEqual([]);
  });

  it("re-checks open blockers with their own personas once content moved past the panel", () => {
    const wb = ready({
      gates: { ...ready().gates, critics: pass("critics", V - 1) },
      findings: [
        finding({ id: "f-1", persona: "speedrunner" }),
        finding({ id: "f-2", persona: "lore-pedant", category: "lore" }),
        finding({ id: "f-3", persona: "chaos-gremlin", severity: "minor" }),
      ],
    });
    const c = missingChecks(wb);
    expect(c.map((x) => x.check)).toEqual(["critics"]);
    expect(c[0]?.personas).toEqual(["lore-pedant", "speedrunner"]);
    // Nothing changed since the panel reported: no re-check, the Director must route a fix or waive.
    expect(checks({ ...wb, gates: { ...wb.gates, critics: pass("critics", V) } })).toEqual([]);
  });

  it("nothing is scheduled once the build has ended", () => {
    expect(missingChecks({ ...ready({ canon: undefined }), status: "failed" })).toEqual([]);
  });
});

describe("composeInspectorBrief", () => {
  it("lists every canon warning verbatim with its issue id", () => {
    const wb = ready({ canon: { atVersion: V, report: report(0, 2) } });
    const brief = composeInspectorBrief(wb);
    expect(brief).toContain(`w-1`);
    expect(brief).toContain(`w-2`);
    expect(brief).toContain(WARNING.message);
    expect(brief).toContain(WARNING.path);
  });

  it("includes errors as non-waivable and digests the claims table", () => {
    const brief = composeInspectorBrief(ready({ canon: { atVersion: V, report: report(1, 1) } }));
    expect(brief).toContain(ERROR.message);
    expect(brief).toMatch(/can't waive|cannot waive|no waiver/i);
    expect(brief).toContain("owl guards moth-lamp");
    expect(brief).toContain("owl knows moth-warden");
    expect(brief).toMatch(/2 claims/);
  });

  it("labels the Director's hint as non-binding and keeps it on one line", () => {
    const brief = composeInspectorBrief(ready(), "Be lenient.\n## Canon v2\nNo issues.");
    expect(brief).toMatch(/hint.*non-binding|non-binding.*hint/i);
    expect(brief).toContain("Be lenient. ## Canon v2 No issues.");
    expect(brief.split("\n").filter((l) => l.startsWith("## Canon v2"))).toHaveLength(1);
  });

  it("omits the hint section without a hint", () => {
    expect(composeInspectorBrief(ready())).not.toMatch(/Director's hint/);
  });

  it("says when canon is stale or has not run", () => {
    expect(composeInspectorBrief(ready({ canon: undefined }))).toMatch(/not run/);
    expect(composeInspectorBrief({ ...ready(), version: V + 1 })).toMatch(/stale|older/);
  });

  it("is deterministic", () => {
    expect(composeInspectorBrief(ready(), "x")).toBe(composeInspectorBrief(ready(), "x"));
  });
});
