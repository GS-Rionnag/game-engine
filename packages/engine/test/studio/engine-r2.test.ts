/**
 * R2's engine changes: the customer's `finding.waive` (host origin only; the one way to waive a fuzz win), the
 * brief-edit event order a live engine emits (G42), the engine-file hooks (`derive`, `beforeFinish`, `engineWrite`)
 * and the saved game id.
 */
import { type BriefRecord, type EngineEvent, type FindingRecord, foldKey } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BurrowAction,
  FUZZ_PERSONA,
  IllegalAction,
  openFuzzFindings,
  reduce,
} from "../../src/burrow";
import { fuzzOf, green } from "../burrow/studio-fixtures";
import { createStudioBuild, drive, STUDIO_DESIGN } from "../fixtures/studio-runner";

const fuzz: FindingRecord = {
  id: "f-1",
  persona: FUZZ_PERSONA,
  status: "verified",
  confirmations: 1,
  severity: "blocker",
  category: "bug",
  claim: "Random play won.",
  evidence: [{ kind: "frame", frame: 3 }],
  fixHint: "Fix the win check.",
  quip: "",
};
const lore: FindingRecord = { ...fuzz, id: "f-2", persona: "loremaster", category: "lore" };
const waive = (findingId: string, reason = "The shortcut is a feature."): BurrowAction => ({
  t: "finding.waive",
  findingId,
  reason,
});

describe("finding.waive (host origin only)", () => {
  const wb = green({ findings: [fuzz, lore] });

  it("records the customer's waiver of a fuzz win, which then stops blocking", () => {
    expect(openFuzzFindings(wb).map((f) => f.id)).toEqual(["f-1"]);
    const out = reduce(wb, waive("f-1"), { origin: "host" });
    expect(out.wb.waivers).toEqual([{ findingId: "f-1", reason: "The shortcut is a feature." }]);
    expect(openFuzzFindings(out.wb)).toEqual([]);
    expect(out.events).toEqual([]);
  });

  it("refuses an engine or bot origin, an unknown, lore, already-waived or reasonless waiver", () => {
    expect(() => reduce(wb, waive("f-1"))).toThrow(/not-host/);
    expect(() => reduce(wb, waive("f-1"), { origin: "engine" })).toThrow(IllegalAction);
    expect(() => reduce(wb, waive("f-9"), { origin: "host" })).toThrow(/unknown/);
    expect(() => reduce(wb, waive("f-2"), { origin: "host" })).toThrow(/lore/);
    expect(() => reduce(wb, waive("f-1", "   "), { origin: "host" })).toThrow(/reason/);
    const once = reduce(wb, waive("f-1"), { origin: "host" }).wb;
    expect(() => reduce(once, waive("f-1"), { origin: "host" })).toThrow(/already/);
  });
});

const CONFIG = {
  crew: "medium",
  critics: "off",
  softCapUsd: 5,
  hardCapUsd: 10,
  pins: { promptHashes: {}, cliVersions: { claude: "fake-cli 1.0.0" } },
} as const;

/** A synthetic studio build, the customer answering rounds (but approving nothing), until a proposal waits. */
async function atProposal() {
  const b = await createStudioBuild();
  b.engine.start("a lantern on the old bridge", { ...CONFIG, pins: { ...CONFIG.pins } });
  const pending = (): BriefRecord | undefined =>
    b.engine.workbench()?.brief?.records.find((r) => r.status === "proposed");
  await drive(b, () => pending() !== undefined, { maxMs: 30_000 });
  return { b, pending };
}

describe("the brief-edit event order (G42)", () => {
  it("approve with edits emits the customer's proposal, then its approval, in one batch with consecutive seqs", async () => {
    const { b, pending } = await atProposal();
    const p = pending();
    expect(p).toBeDefined();
    const before = b.events.length;
    expect(
      b.engine.approveBrief((p as BriefRecord).version, {
        tone: { value: "Bright and brave.", decided: "user" },
      }),
    ).toBe(true);
    const batch = b.events.slice(before);
    const i = batch.findIndex((e) => e.type === "brief.proposed");
    expect(i).toBeGreaterThanOrEqual(0);
    const proposed = batch[i] as Extract<EngineEvent, { type: "brief.proposed" }>;
    const approvedEv = batch[i + 1] as Extract<EngineEvent, { type: "brief.approved" }>;
    expect(proposed.record).toMatchObject({
      by: "customer",
      version: (p as BriefRecord).version + 1,
    });
    expect(proposed.record.brief.tone).toEqual({ value: "Bright and brave.", decided: "user" });
    expect(approvedEv).toMatchObject({
      type: "brief.approved",
      version: proposed.record.version,
      editedFields: ["tone"],
    });
    expect(approvedEv.seq).toBe(proposed.seq + 1);
    // The superseded proposal is never announced again: no later brief.proposed for its version.
    await drive(b, () => false, { maxMs: 500, customer: false });
    expect(
      b.events
        .slice(before)
        .filter(
          (e) => e.type === "brief.proposed" && e.record.version === (p as BriefRecord).version,
        ),
    ).toEqual([]);
  });
});

describe("engine hooks: waiveFinding and engineWrite", () => {
  it("journals the waiver with origin host; engineWrite commits engine-origin actions on the queue", async () => {
    const { b } = await atProposal();
    expect(b.engine.waiveFinding("f-404", "no such finding")).toBe(false);
    const n = await b.engine.engineWrite((wb) =>
      wb.design ? [] : [{ t: "design.set", design: STUDIO_DESIGN }],
    );
    expect(n).toBe(1);
    const rec = b.records.findLast((r) => "a" in r && r.a.t === "design.set");
    expect(rec && "a" in rec ? rec.origin : "missing").toBeUndefined();
    expect(b.engine.workbench()?.files?.[foldKey("design.md")]).toBeUndefined();
    b.engine.cancel();
    await b.engine.done;
    expect(await b.engine.engineWrite(() => [{ t: "crew.resume" }])).toBe(0);
  });
});

describe("a failing engine-file write never crashes the build (R2 fix)", () => {
  it("tells the Director, runs no gate build, and keeps the build running", async () => {
    let fail = true;
    const b = await createStudioBuild({
      derive: async () => {
        if (fail) throw new Error("disk full");
        return [];
      },
    });
    b.engine.start("a lantern on the old bridge", { ...CONFIG, pins: { ...CONFIG.pins } });
    const designed = await drive(b, () => b.engine.workbench()?.design !== undefined, {
      maxMs: 60_000,
    });
    expect(designed).toBe(true);
    await drive(b, () => false, { maxMs: 300, customer: false });
    const wb = b.engine.workbench();
    expect(wb?.status).toBe("running");
    const notes = (wb?.messages ?? []).filter(
      (m) => m.from === "engine" && m.text.startsWith("The engine could not write its own files"),
    );
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.every((m) => m.text.includes("disk full"))).toBe(true);
    // Once the write works again the build goes on to its gate build.
    fail = false;
    expect(
      await drive(b, () => b.engine.workbench()?.build?.test !== undefined, { maxMs: 60_000 }),
    ).toBe(true);
    b.engine.cancel();
    await b.engine.done;
  });
});

describe("fuzz findings are announced (R5-fix: the waiver card needs the real id)", () => {
  const actions: BurrowAction[] = [
    { t: "fuzz.result", result: fuzzOf({ wins: [{ seed: 3, frame: 40 }] }) },
    // Seed 3 re-ran without a win (f-1 is fixed); seed 5 wins now: a new finding, f-2.
    { t: "fuzz.result", result: fuzzOf({ wins: [{ seed: 5, frame: 22 }] }), replayed: [3, 5] },
  ];
  const run = () => {
    let wb = green({ fuzz: undefined });
    const events: EngineEvent[] = [];
    for (const a of actions) {
      const out = reduce(wb, a);
      wb = out.wb;
      events.push(...(out.events as EngineEvent[]));
    }
    return { wb, found: events.filter((e) => e.type === "critic.finding") };
  };

  it("f-1 added, then f-1 dropped and f-2 added: each change is a critic.finding event", () => {
    const { found } = run();
    expect(
      found.map((e) => e.type === "critic.finding" && [e.finding.id, e.finding.status]),
    ).toEqual([
      ["f-1", "verified"],
      ["f-1", "dropped"],
      ["f-2", "verified"],
    ]);
  });

  it("waiving a dropped finding is refused; the open one is waived", () => {
    const { wb } = run();
    expect(() => reduce(wb, waive("f-1"), { origin: "host" })).toThrow(/dropped/);
    expect(reduce(wb, waive("f-2"), { origin: "host" }).wb.waivers).toEqual([
      { findingId: "f-2", reason: "The shortcut is a feature." },
    ]);
  });

  it("a resume (the journal replayed) rebuilds the same findings and announces them again", () => {
    const first = run();
    const again = run();
    expect(again.wb.findings).toEqual(first.wb.findings);
    expect(again.found).toEqual(first.found);
    expect(openFuzzFindings(again.wb).map((f) => f.id)).toEqual(["f-2"]);
  });
});

describe("brief.approve takes only the latest proposal (R5-fix)", () => {
  it("refuses a version that isn't proposed yet, and the superseded one after an edit", async () => {
    const { b, pending } = await atProposal();
    const p = pending() as BriefRecord;
    expect(b.engine.approveBrief(p.version + 1)).toBe(false);
    expect(b.engine.approveBrief(p.version, { tone: { value: "Bright.", decided: "user" } })).toBe(
      true,
    );
    // The edit made a newer version and approved it: the old one is superseded and can't be approved again.
    expect(b.engine.approveBrief(p.version)).toBe(false);
  });
});
