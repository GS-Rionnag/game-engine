import { BuildResult, type DirectorTurn, type FindingRecord, ProofResult } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type DatasetIndex,
  evaluateFinish,
  FUZZ_PERSONA,
  type GateKeys,
  ledgerKeys,
  openFuzzFindings,
  reduce,
  studioMissingChecks,
  validateTurn,
  type Workbench,
} from "../../src/burrow";
import { studioOrderProblem } from "../../src/burrow/validate";
import { makeBot, makeConfig, makeWb } from "./helpers";
import {
  approved,
  C,
  D,
  FAILED_RECHECK,
  fuzzOf,
  green,
  I,
  KEYS,
  k,
  P,
  PROOF,
  TEST,
} from "./studio-fixtures";

const gatesOf = (wb: Workbench, keys: GateKeys = KEYS) => {
  const v = evaluateFinish(wb, keys);
  return v.ok ? [] : v.missing.map((m) => m.gate);
};

describe("evaluateFinish: every record at its current key", () => {
  it("passes when all gates hold", () => {
    expect(evaluateFinish(green(), KEYS)).toEqual({ ok: true });
  });

  it("without keys a studio finish never passes", () => {
    expect(evaluateFinish(green())).toMatchObject({ ok: false });
  });

  it.each([
    ["project", "build"],
    ["dist", "proof"],
    ["canon", "canon"],
    ["inspector", "inspector"],
  ] as const)("a moved %s key fails the %s gate", (key, gate) => {
    expect(gatesOf(green(), { ...KEYS, [key]: k("9") })).toContain(gate);
  });

  it("unrelated writes move no key: the workbench version is not read", () => {
    expect(evaluateFinish(green({ version: 99 }), KEYS)).toEqual({ ok: true });
  });

  it("reports gates in order: brief → build → proof → fuzz → canon → inspector → critics", () => {
    const wb = makeWb({ config: makeConfig({ critics: "quick" }) });
    expect(gatesOf(wb)).toEqual([
      "brief",
      "build",
      "proof",
      "fuzz",
      "canon",
      "inspector",
      "critics",
    ]);
  });

  it("a pending brief revision blocks the finish", () => {
    const pending = { ...approved, version: 2, status: "proposed" as const };
    expect(
      gatesOf(green({ brief: { records: [approved, pending], approved: 1, nextVersion: 3 } })),
    ).toEqual(["brief"]);
  });

  it("canon needs the captured text: clean canon on extracted strings alone does not pass", () => {
    const noCapture = green({
      strings: { key: P, extracted: { key: P, strings: [], truncated: false } },
    });
    expect(gatesOf(noCapture)).toEqual(["canon"]);
    const { capturedText: _c, ...bare } = PROOF;
    expect(gatesOf(green({ proof: { ...bare } }))).toContain("canon");
  });

  it("a failed fuzz (crash) fails the fuzz gate; a fuzz on an older dist too", () => {
    const crash = fuzzOf({ crashes: [{ seed: 1, frame: 2, message: "boom" }], passed: false });
    expect(gatesOf(green({ fuzz: crash }))).toEqual(["fuzz"]);
    expect(gatesOf(green({ fuzz: fuzzOf({ key: k("8") }) }))).toEqual(["fuzz"]);
  });

  it("critics: the panel must have played the current dist and no verified blocker be open", () => {
    const on = { config: makeConfig({ critics: "quick" as const }) };
    expect(gatesOf(green(on))).toEqual(["critics"]);
    const played = { gate: "critics" as const, atVersion: 0, passed: true, key: D };
    expect(gatesOf(green({ ...on, gates: { ...green().gates, critics: played } }))).toEqual([]);
    const old = { ...played, key: k("8") };
    expect(gatesOf(green({ ...on, gates: { ...green().gates, critics: old } }))).toEqual([
      "critics",
    ]);
  });
});

describe("evaluateFinish: critics, canon and the Inspector (ported from the mystery gate tests)", () => {
  const blocker = (over: Partial<FindingRecord> = {}): FindingRecord => ({
    id: "f-1",
    persona: "speedrunner",
    status: "verified",
    confirmations: 2,
    severity: "blocker",
    category: "difficulty",
    claim: "Too easy.",
    evidence: [{ kind: "frame", frame: 12 }],
    fixHint: "Harder.",
    quip: "Yawn.",
    ...over,
  });
  /** The panel on (quick) and played at the current dist. */
  const panelOn = (over: Partial<Workbench> = {}): Workbench => {
    const base = green();
    return green({
      config: { ...base.config, critics: "quick" },
      gates: { ...base.gates, critics: { gate: "critics", atVersion: 0, passed: true, key: D } },
      ...over,
    });
  };
  const missesOf = (wb: Workbench, gate: string): string[] => {
    const v = evaluateFinish(wb, KEYS);
    return v.ok ? [] : v.missing.filter((m) => m.gate === gate).map((m) => m.reason);
  };

  it("a lore blocker stays blocked even when waived", () => {
    const wb = panelOn({
      findings: [blocker({ category: "lore" })],
      waivers: [{ findingId: "f-1", reason: "fine" }],
    });
    expect(missesOf(wb, "critics")).toEqual([expect.stringMatching(/about lore.*can't be waived/)]);
  });

  it("a waived non-lore blocker passes", () => {
    const wb = panelOn({ findings: [blocker()], waivers: [{ findingId: "f-1", reason: "kids" }] });
    expect(evaluateFinish(wb, KEYS)).toEqual({ ok: true });
    expect(missesOf(panelOn({ findings: [blocker()] }), "critics")).toEqual([
      expect.stringMatching(/f-1 \(difficulty\) is neither fixed nor waived/),
    ]);
  });

  it("a candidate blocker (unverified-infra, Q2) blocks and is re-checked: the engine's failure is not a pass", () => {
    const wb = panelOn({ findings: [blocker({ status: "candidate" })] });
    expect(evaluateFinish(wb, KEYS)).toMatchObject({
      ok: false,
      missing: [{ gate: "critics", reason: expect.stringContaining("could not be verified") }],
    });
  });

  it("only verified (or unverified-infra) blockers block: unconfirmed findings and lesser severities don't", () => {
    for (const f of [
      blocker({ status: "unconfirmed" }),
      blocker({ severity: "major" }),
      blocker({ severity: "minor" }),
    ]) {
      expect(evaluateFinish(panelOn({ findings: [f] }), KEYS)).toEqual({ ok: true });
    }
  });

  it("a dropped (fixed) blocker no longer blocks", () => {
    const fixed = blocker({ status: "dropped", droppedReason: "fixed at v3" });
    expect(evaluateFinish(panelOn({ findings: [fixed] }), KEYS)).toEqual({ ok: true });
  });

  it("panel Off skips the critic gate: no play needed, blockers don't block it", () => {
    const off = green({ findings: [blocker()] });
    expect(off.config.critics).toBe("off");
    expect(missesOf(off, "critics")).toEqual([]);
    expect(evaluateFinish(off, KEYS)).toEqual({ ok: true });
  });

  const issue = (n: number, severity: "error" | "warning") => ({
    issueId: `i-${n}`,
    severity,
    code: "unknown-slug",
    message: `issue ${n}`,
    path: "claims[0]",
    slugs: [],
  });
  const canonWith = (errors: number, warnings: number): Workbench => {
    const base = green();
    const c = base.canon as NonNullable<Workbench["canon"]>;
    return green({
      canon: {
        ...c,
        report: {
          errors: Array.from({ length: errors }, (_, i) => issue(i + 1, "error")),
          warnings: Array.from({ length: warnings }, (_, i) => issue(i + 10, "warning")),
        },
      } as Workbench["canon"],
    });
  };

  it("canon warnings alone don't block", () => {
    expect(evaluateFinish(canonWith(0, 3), KEYS)).toEqual({ ok: true });
  });

  it("canon errors block and name their issue ids", () => {
    expect(missesOf(canonWith(2, 1), "canon")).toEqual([
      expect.stringMatching(
        /canon found 2 errors \(i-1 unknown-slug @ claims\[0\]: issue 1; i-2 unknown-slug @ claims\[0\]: issue 2\); canon errors can't be waived/,
      ),
    ]);
  });

  it("a failing Inspector blocks, and a waiver doesn't stand in for it", () => {
    const failed = { gate: "inspector" as const, atVersion: 0, passed: false, key: I };
    const wb = green({
      gates: { inspector: failed },
      waivers: [{ findingId: "i-1", reason: "x" }],
    });
    expect(missesOf(wb, "inspector")).toEqual(["the Inspector did not pass the game's text"]);
    expect(missesOf(green({ gates: {} }), "inspector")).toEqual([
      "the Inspector has not ruled yet",
    ]);
  });

  it("is deterministic and never mutates the workbench", () => {
    const wb = panelOn({ findings: [blocker()] });
    const before = structuredClone(wb);
    expect(evaluateFinish(wb, KEYS)).toEqual(evaluateFinish(structuredClone(wb), KEYS));
    expect(studioMissingChecks(wb, KEYS)).toEqual(studioMissingChecks(structuredClone(wb), KEYS));
    expect(wb).toEqual(before);
  });
});

describe("fuzz wins become a fuzz finding (reducer + gates)", () => {
  const win = fuzzOf({
    wins: [
      { seed: 7, frame: 30 },
      { seed: 9, frame: 44 },
    ],
  });

  it("a random win adds one verified blocker: persona fuzz, category bug, frame evidence", () => {
    const { wb } = reduce(green({ fuzz: undefined }), { t: "fuzz.result", result: win });
    expect(wb.fuzz).toEqual(win);
    expect(wb.findings).toHaveLength(1);
    const f = wb.findings[0] as FindingRecord;
    expect(f).toMatchObject({
      id: "f-1",
      persona: FUZZ_PERSONA,
      category: "bug",
      severity: "blocker",
      status: "verified",
      evidence: [
        { kind: "frame", frame: 30 },
        { kind: "frame", frame: 44 },
      ],
    });
    expect(f.claim).toMatch(/seed 7 at frame 30/);
    expect(openFuzzFindings(wb)).toEqual([f]);
    expect(gatesOf(wb)).toEqual(["fuzz"]);
  });

  it("blocks finish even with the critic panel Off, until waived", () => {
    const { wb } = reduce(green({ fuzz: undefined }), { t: "fuzz.result", result: win });
    expect(evaluateFinish(wb, KEYS)).toMatchObject({
      ok: false,
      missing: [{ gate: "fuzz", reason: expect.stringContaining("f-1") }],
    });
    const waived = { ...wb, waivers: [{ findingId: "f-1", reason: "intended: any input wins" }] };
    expect(evaluateFinish(waived, KEYS)).toEqual({ ok: true });
  });

  it("one finding per win check: a second winning fuzz adds none; only a re-run of its own seeds without a win drops it", () => {
    const one = reduce(green({ fuzz: undefined }), { t: "fuzz.result", result: win }).wb;
    const two = reduce(one, { t: "fuzz.result", result: { ...win, key: k("6") } }).wb;
    expect(two.findings).toHaveLength(1);
    // Other seeds that happened not to win clear nothing.
    const lucky = reduce(two, { t: "fuzz.result", result: fuzzOf() }).wb;
    expect(lucky.findings[0]?.status).toBe("verified");
    // Its seeds re-ran, one still wins: still open.
    const still = reduce(lucky, {
      t: "fuzz.result",
      result: fuzzOf({ wins: [{ seed: 9, frame: 44 }] }),
      replayed: [7, 9],
    }).wb;
    expect(still.findings).toHaveLength(1);
    expect(still.findings[0]?.status).toBe("verified");
    // Only some of its seeds re-ran: still open.
    const part = reduce(still, { t: "fuzz.result", result: fuzzOf(), replayed: [7] }).wb;
    expect(part.findings[0]?.status).toBe("verified");
    const fixed = reduce(part, { t: "fuzz.result", result: fuzzOf(), replayed: [7, 9] }).wb;
    expect(fixed.findings[0]).toMatchObject({ status: "dropped", droppedReason: /fixed/ });
    expect(openFuzzFindings(fixed)).toEqual([]);
    expect(evaluateFinish(fixed, KEYS)).toEqual({ ok: true });
    // A later win opens a new finding with the next id.
    const again = reduce(fixed, { t: "fuzz.result", result: win }).wb;
    expect(again.findings.map((f) => [f.id, f.status])).toEqual([
      ["f-1", "dropped"],
      ["f-2", "verified"],
    ]);
  });

  it("a build with no approved brief and no keys never finishes", () => {
    expect(evaluateFinish(makeWb())).toMatchObject({ ok: false });
  });
});

describe("the last passed route survives a failed re-check", () => {
  it("proof.result keeps passedProof when a later re-check fails", () => {
    const wb = reduce(green({ proof: undefined, passedProof: undefined }), {
      t: "proof.result",
      result: PROOF,
    }).wb;
    expect(wb.passedProof).toEqual(PROOF);
    const after = reduce(wb, { t: "proof.result", result: FAILED_RECHECK }).wb;
    expect(after.proof).toEqual(FAILED_RECHECK);
    expect(after.passedProof).toEqual(PROOF);
  });
});

describe("studioMissingChecks: re-check before a tester, then down the gate order", () => {
  const checks = (wb: Workbench, keys: GateKeys = KEYS) =>
    studioMissingChecks(wb, keys).map(
      (c) => `${c.check}/${c.via}${c.recheckOf ? `:${c.recheckOf}` : ""}`,
    );

  it("nothing to do when every gate holds, or before the brief is approved, or without a project key", () => {
    expect(checks(green())).toEqual([]);
    expect(checks(green({ brief: undefined }))).toEqual([]);
    expect(checks(green(), { ...KEYS, project: undefined })).toEqual([]);
  });

  it("a stale or missing test build runs the build", () => {
    expect(checks(green({ build: undefined }))).toEqual(["build/run"]);
    expect(checks(green(), { ...KEYS, project: k("9") })).toEqual(["build/run"]);
  });

  it("a failing build waits for the Director (the Builder)", () => {
    const failing = BuildResult.parse({
      ...TEST,
      ok: false,
      dist: undefined,
      counts: { errors: 1, warnings: 0 },
      diagnostics: [{ source: "tsc", severity: "error", file: "src/a.ts", message: "bad" }],
    });
    expect(checks(green({ build: { test: failing } }))).toEqual([]);
  });

  it("a new dist re-checks the last passed route before ordering any tester", () => {
    const moved = { ...KEYS, dist: k("7") };
    expect(checks(green(), moved)).toEqual(["proof/run:r-1"]);
    expect(studioMissingChecks(green(), moved)[0]?.recheckOf).toBe("r-1");
  });

  it("only a failed re-check orders a tester, and the last passed route is still the one re-checked later", () => {
    const failedHere = { ...KEYS, dist: k("5") };
    expect(checks(green({ proof: FAILED_RECHECK }), failedHere)).toEqual(["proof/order"]);
    // Yet another dist: the kept route is re-checked again first.
    expect(checks(green({ proof: FAILED_RECHECK }), { ...KEYS, dist: k("6") })).toEqual([
      "proof/run:r-1",
    ]);
  });

  it("with no passed route yet, a tester is ordered; a tester's own failed proof waits for the Director", () => {
    expect(checks(green({ proof: undefined, passedProof: undefined }))).toEqual(["proof/order"]);
    const lost = ProofResult.parse({ ...PROOF, verdict: "stuck", passed: false });
    expect(checks(green({ proof: lost, passedProof: undefined }))).toEqual([]);
  });

  it("then fuzz, strings (with the captured text), canon, the Inspector and the critics", () => {
    expect(checks(green({ fuzz: undefined }))).toEqual(["fuzz/run"]);
    expect(checks(green({ strings: undefined }))).toEqual(["strings/run"]);
    const otherText = {
      key: P,
      extracted: { key: P, strings: [], truncated: false },
      capturedHash: k("8"),
    };
    expect(checks(green({ strings: otherText }))).toEqual(["strings/run"]);
    expect(checks(green({ canon: undefined }))).toEqual(["canon/run"]);
    expect(checks(green({ gates: {} }))).toEqual(["inspector/order"]);
    const on = makeConfig({ critics: "quick" });
    expect(checks(green({ config: on }))).toEqual(["critics/order"]);
  });

  it("canon errors and a failed Inspector wait for new text", () => {
    const issue = {
      issueId: "x",
      severity: "error" as const,
      code: "out-of-world" as const,
      message: "m",
      slugs: [],
      path: "p",
    };
    expect(
      checks(green({ canon: { atVersion: 0, key: C, report: { errors: [issue], warnings: [] } } })),
    ).toEqual([]);
    const failed = {
      inspector: { gate: "inspector" as const, atVersion: 0, passed: false, key: I },
    };
    expect(checks(green({ config: makeConfig({ critics: "quick" }), gates: failed }))).toEqual([]);
  });

  it("open critic blockers on an older dist re-check their personas", () => {
    const blocker: FindingRecord = {
      id: "f-3",
      persona: "speedrunner",
      status: "verified",
      confirmations: 2,
      severity: "blocker",
      category: "controls",
      claim: "Jump does nothing.",
      evidence: [{ kind: "frame", frame: 3 }],
      fixHint: "Bind jump.",
      quip: "",
    };
    const wb = green({
      config: makeConfig({ critics: "quick" }),
      findings: [blocker],
      gates: {
        ...green().gates,
        critics: { gate: "critics", atVersion: 0, passed: false, key: k("8") },
      },
    });
    expect(studioMissingChecks(wb, KEYS)).toEqual([
      expect.objectContaining({ check: "critics", via: "order", personas: ["speedrunner"] }),
    ]);
  });

  it("ledgerKeys maps the gate keys onto the ledger's names", () => {
    expect(ledgerKeys(KEYS)).toEqual({ build: P, proof: D, canon: C, inspector: I });
    expect(ledgerKeys({ dist: D })).toEqual({ proof: D });
  });
});

describe("validate judges readiness at the keys (§8 B4 review)", () => {
  const crew = Object.fromEntries(
    (["tester", "critic", "inspector"] as const).map((type) => {
      const b = makeBot({ type, name: `The ${type}` });
      return [b.id, b];
    }),
  );
  const idx: DatasetIndex = { bySlug: new Map() };
  const turn = (to: string): DirectorTurn => ({
    assessment: { satisfied: false, progressing: true, looping: false, note: "n" },
    orders: [{ id: `o-${to}`, to, task: "go" }],
  });

  it("a stale test.ok doesn't make the tester ready", () => {
    const wb = green({ bots: crew });
    expect(studioOrderProblem("tester", {}, wb, KEYS)).toBeNull();
    expect(studioOrderProblem("tester", {}, wb, { ...KEYS, project: k("9") })).toMatchObject({
      code: "no-clean-build",
      message: expect.stringMatching(/older files/),
    });
    expect(studioOrderProblem("tester", {}, wb)).toBeNull(); // no keys: the record's own links only
  });

  it("a proof of an older dist doesn't make a critic or the Inspector ready", () => {
    const wb = green({ bots: crew });
    const moved = { ...KEYS, dist: k("9") };
    expect(studioOrderProblem("critic", {}, wb, KEYS)).toBeNull();
    expect(studioOrderProblem("critic", {}, wb, moved)).toMatchObject({ code: "no-passed-proof" });
    expect(studioOrderProblem("inspector", {}, wb, KEYS)).toBeNull();
    expect(studioOrderProblem("inspector", {}, wb, moved)).toMatchObject({
      code: "no-captured-text",
    });
  });

  it("validateTurn passes the keys down", () => {
    const wb = green({ bots: crew });
    const now = validateTurn(turn("tester-1"), wb, idx, 0, KEYS);
    expect(now.rejections).toEqual([]);
    const stale = validateTurn(turn("tester-1"), wb, idx, 0, { ...KEYS, project: k("9") });
    expect(stale.rejections[0]?.reason).toMatch(/older files/);
  });
});
