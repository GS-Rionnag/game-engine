/**
 * Q2 (R/Q plan C28, C30; N §8 B0/B10): `critics.result` (findings merged, ids re-assigned, personas' earlier findings
 * superseded, waivers kept, `gates.critics` at the dist key, routed critique), the checks runner's critic hand-off
 * (one panel order; a completed panel → `critics.result`), the tester-progress rule, and the last passed route.
 */
import type { FindingRecord, ProofResult } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BuildChecks,
  type BurrowAction,
  createChecksRunner,
  evaluateFinish,
  reduce,
  type Workbench,
} from "../../src/burrow";
import type { CriticsOutcome } from "../../src/burrow/checks-runner";
import { FINDING_ROUTES, testerOutcome } from "../../src/burrow/gates";
import { FakeClock, makeBot, makeConfig, makeOrder } from "./helpers";
import { D, FAILED_RECHECK, green, KEYS, PROOF } from "./studio-fixtures";

const rec = (over: Partial<FindingRecord> = {}): FindingRecord => ({
  id: "f-1",
  persona: "newcomer",
  status: "verified",
  confirmations: 1,
  severity: "blocker",
  category: "controls",
  claim: "Jump does nothing on the first ledge.",
  evidence: [{ kind: "frame", frame: 40 }],
  fixHint: "Read the jump action.",
  quip: "I pressed it. Twice.",
  ...over,
});

const critics = (findings: FindingRecord[], over: object = {}): BurrowAction => ({
  t: "critics.result",
  key: D,
  panel: "quick",
  findings,
  personas: ["newcomer"],
  ...over,
});

const quick = (over: Partial<Workbench> = {}) =>
  green({ config: makeConfig({ critics: "quick" }), ...over });

describe("critics.result (C30)", () => {
  it("adds the panel's findings with fresh ids, sets gates.critics at the dist key, routes the critique", () => {
    const wb = quick({ findings: [rec({ id: "f-7", persona: "fuzz", status: "dropped" })] });
    const r = reduce(
      wb,
      critics([
        rec({ id: "f-1" }),
        rec({ id: "f-2", severity: "minor", category: "visuals", claim: "The sky is grey." }),
        rec({ id: "f-3", status: "dropped", droppedReason: "no evidence" }),
      ]),
    );
    expect(r.wb.findings.map((f) => [f.id, f.status])).toEqual([
      ["f-7", "dropped"],
      ["f-8", "verified"],
      ["f-9", "verified"],
      ["f-10", "dropped"],
    ]);
    expect(r.wb.gates.critics).toMatchObject({
      gate: "critics",
      key: D,
      passed: false,
      detail: { panel: "quick", personas: ["newcomer"], findings: 3, verified: 2 },
    });
    expect(r.events.filter((e) => e.type === "critic.finding")).toHaveLength(3);
    const summary = r.events.find((e) => e.type === "critique.summary");
    expect(summary).toMatchObject({
      critique: {
        items: [
          { findingId: "f-8", severity: "blocker", route: "coder" },
          { findingId: "f-9", severity: "minor", route: "artist" },
        ],
      },
    });
    // The verified blocker holds the finish.
    const v = evaluateFinish(r.wb, KEYS);
    expect(v.ok).toBe(false);
    expect(JSON.stringify(v)).toContain("verified blocker f-8 (controls)");
  });

  it("a clean panel at the dist key lets the build finish", () => {
    const r = reduce(quick(), critics([rec({ severity: "nit" })]));
    expect(r.wb.gates.critics?.passed).toBe(true);
    expect(evaluateFinish(r.wb, KEYS)).toEqual({ ok: true });
  });

  it("a re-check supersedes the persona's open findings (a blocker it no longer finds is fixed); others stay", () => {
    const wb = quick({
      findings: [
        rec({ id: "f-1" }),
        rec({ id: "f-2", persona: "speedrunner" }),
        rec({ id: "f-3", persona: "fuzz", category: "bug" }),
      ],
    });
    const r = reduce(wb, critics([], { key: "9".repeat(64) }));
    expect(r.wb.findings.map((f) => [f.id, f.status, f.droppedReason])).toEqual([
      ["f-1", "dropped", "re-checked on dist 99999999"],
      ["f-2", "verified", undefined],
      ["f-3", "verified", undefined],
    ]);
  });

  it("a waived finding stays, and the same claim found again is not added twice", () => {
    const wb = quick({
      findings: [rec({ id: "f-1" })],
      waivers: [{ findingId: "f-1", reason: "fine by me" }],
    });
    const r = reduce(
      wb,
      critics([rec({ id: "f-1", claim: "Jump does nothing  on the first ledge." })]),
    );
    expect(r.wb.findings).toHaveLength(1);
    expect(r.wb.findings[0]?.status).toBe("verified");
    expect(r.wb.gates.critics?.passed).toBe(true);
  });

  it("only the engine records it (never a host command)", () => {
    expect(() => reduce(quick(), critics([]), { origin: "host" })).toThrow(/engine records/);
  });

  it("routes every category to the role that fixes it (C30)", () => {
    expect(FINDING_ROUTES).toMatchObject({
      feel: "coder",
      controls: "coder",
      difficulty: "coder",
      bug: "coder",
      performance: "coder",
      visuals: "artist",
      sound: "sound",
      readability: "scribe",
      lore: "scribe",
    });
  });
});

const checks = (over: Partial<BuildChecks> = {}): BuildChecks => ({
  buildCheck: async () => {
    throw new Error("no build here");
  },
  extractStrings: async () => {
    throw new Error("no strings here");
  },
  canon: () => ({ errors: [], warnings: [] }),
  keys: async () => KEYS,
  ...over,
});

describe("the checks runner's critic hand-off", () => {
  it("a completed panel order → critics.result; a report of another shape records nothing", async () => {
    const outcome: CriticsOutcome = {
      panel: "quick",
      key: D,
      personas: ["newcomer"],
      findings: [rec()],
    };
    const done = (report: unknown) =>
      quick({
        orders: {
          "c-1": makeOrder({
            id: "c-1",
            botType: "critic",
            state: "completed",
            report: report as Record<string, unknown>,
          }),
        },
      });
    const runner = createChecksRunner({ clock: new FakeClock(), build: checks() });
    const acts = await runner.afterOrder(done({ ...outcome }), "c-1", []);
    expect(acts).toEqual([
      { t: "critics.result", key: D, panel: "quick", findings: [rec()], personas: ["newcomer"] },
    ]);
    expect(await runner.afterOrder(done({ findings: [rec()] }), "c-1", [])).toEqual([]);
    expect(await runner.afterOrder(done({ summary: "Fine." }), "c-1", [])).toEqual([]);
  });

  it("orders ONE panel order even with several live critics", async () => {
    const wb = quick({
      bots: {
        "critic-1": makeBot({ id: "critic-1", type: "critic" }),
        "critic-2": makeBot({ id: "critic-2", type: "critic" }),
      },
    });
    const runner = createChecksRunner({ clock: new FakeClock(), build: checks() });
    const acts = await runner.onFinishRefused(wb);
    const orders = acts.filter((a) => a.t === "order.create");
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ order: { botType: "critic", botId: "critic-1" } });
  });

  it("the fuzz re-runs the seeds of open fuzz-win findings and says so (only they can clear them)", async () => {
    const seen: (readonly number[] | undefined)[] = [];
    const fuzzWin = rec({
      id: "f-4",
      persona: "fuzz",
      category: "bug",
      repro: ["fuzz seed 7 to frame 30", "fuzz seed 9 to frame 44"],
    });
    const wb = quick({ fuzz: undefined, findings: [fuzzWin] });
    const runner = createChecksRunner({
      clock: new FakeClock(),
      build: checks({
        fuzz: async (replay) => {
          seen.push(replay);
          return {
            key: D,
            runs: 8,
            frames: 3600,
            crashes: [],
            stuck: [],
            wins: [],
            passed: true,
          };
        },
      }),
    });
    const acts = await runner.onFinishRefused(wb, [{ gate: "fuzz", reason: "x" }]);
    expect(seen).toEqual([[7, 9]]);
    const fuzzAct = acts.find((a) => a.t === "fuzz.result");
    expect(fuzzAct).toMatchObject({ replayed: [7, 9] });
    const after = reduce(wb, fuzzAct as BurrowAction).wb;
    expect(after.findings[0]).toMatchObject({ status: "dropped", droppedReason: /no longer win/ });
  });

  it("a tester's completion is proven through testerProof", async () => {
    const wb = quick({
      proof: undefined,
      orders: {
        "t-1": makeOrder({ id: "t-1", botType: "tester", state: "completed", report: {} }),
      },
    });
    const runner = createChecksRunner({
      clock: new FakeClock(),
      build: checks({ testerProof: async () => PROOF }),
    });
    const acts = await runner.afterOrder(wb, "t-1", []);
    expect(acts).toEqual([{ t: "proof.result", result: { ...PROOF, testerOrder: "t-1" } }]);
  });
});

describe("tester progress (N §8 B10) and the last passed route (B0)", () => {
  const tester = (wb: Workbench, id: string): Workbench =>
    reduce(
      reduce(
        reduce(wb, {
          t: "order.create",
          order: makeOrder({ id, botType: "tester", botId: "tester-1" }),
        }).wb,
        { t: "order.admit", orderId: id },
      ).wb,
      { t: "order.start", orderId: id, attempt: 1 },
    ).wb;

  const failed = (testerOrder: string, why: Partial<ProofResult> = {}): BurrowAction => ({
    t: "proof.result",
    result: { ...FAILED_RECHECK, recheckOf: undefined, testerOrder, ...why },
  });

  it("a tester's report is not progress; its proof is, only when the outcome changes", () => {
    let wb = quick({
      bots: { "tester-1": makeBot({ id: "tester-1", type: "tester" }) },
    });
    wb = tester(wb, "t-1");
    const before = wb.appliedWrites;
    wb = reduce(wb, {
      t: "order.complete",
      orderId: "t-1",
      report: { verdict: "stuck", reason: "x", evidence: [], findings: [] },
      costUsd: 0,
    }).wb;
    expect(wb.appliedWrites).toBe(before);
    wb = reduce(wb, failed("t-1")).wb;
    expect(wb.appliedWrites).toBe(before + 1);
    expect(wb.testerOutcome).toBe("won:replay-lost");
    // The same failure again: no progress.
    wb = reduce(wb, failed("t-2")).wb;
    expect(wb.appliedWrites).toBe(before + 1);
    // Another failure: progress.
    wb = reduce(wb, failed("t-3", { control: { won: true }, replay: PROOF.replay })).wb;
    expect(wb.testerOutcome).toBe("won:control-won");
    expect(wb.appliedWrites).toBe(before + 2);
    // A re-check is not a tester's proof.
    wb = reduce(wb, { t: "proof.result", result: FAILED_RECHECK }).wb;
    expect(wb.appliedWrites).toBe(before + 2);
  });

  it("names the first failed condition", () => {
    expect(testerOutcome(PROOF)).toBe("won:passed");
    expect(testerOutcome({ ...PROOF, route: undefined, passed: false })).toBe("won:no-route");
    expect(
      testerOutcome({
        ...PROOF,
        replay: {
          ...(PROOF.replay as NonNullable<ProofResult["replay"]>),
          checkpointsMatched: 0,
          mismatchAt: 0,
        },
        passed: false,
      }),
    ).toBe("won:nondeterministic");
  });

  it("a failed re-check keeps the last passed route (lastPassedRoute)", () => {
    let wb = quick({ proof: undefined, passedProof: undefined });
    wb = reduce(wb, { t: "proof.result", result: { ...PROOF, testerOrder: "t-1" } }).wb;
    expect(wb.passedProof?.route?.id).toBe(PROOF.route?.id);
    wb = reduce(wb, { t: "proof.result", result: FAILED_RECHECK }).wb;
    expect(wb.proof).toEqual(FAILED_RECHECK);
    expect(wb.passedProof?.route?.id).toBe(PROOF.route?.id);
  });
});
