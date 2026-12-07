/**
 * WO12.B10 — a synthetic studio build end to end through the wired engine (Phase N §4): questions → host answers →
 * brief → host approval → designer → coder module → test build → tester proof → fuzz, strings, canon → Inspector →
 * finish; and a kill in the middle of the coder's run, resumed from the journal.
 */
import { foldKey } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { type BurrowAction, fold, type JournalRecord } from "../../src/burrow";
import { MAX_REPORT_RETRIES } from "../../src/burrow/engine-loop";
import { MemoryBlobs } from "../fixtures/memory-fs-port";
import {
  CODER_FILES,
  createStudioBuild,
  drive,
  heldUntilAborted,
  memoryMemo,
  STUDIO_CONFIG,
  STUDIO_DESIGN,
  STUDIO_PROMPT,
  type StudioBuild,
} from "../fixtures/studio-runner";
import { makeBot, makeOrder } from "./helpers";

const actionsOf = (records: readonly JournalRecord[]): { a: BurrowAction; origin?: string }[] =>
  records.flatMap((r) => ("a" in r ? [{ a: r.a, ...(r.origin ? { origin: r.origin } : {}) }] : []));

/** The index of the first event of `type` matching `pred`; -1 when none. */
const at = (b: StudioBuild, type: string, pred: (e: never) => boolean = () => true): number =>
  b.events.findIndex((e) => e.type === type && pred(e as never));

const finished = (b: StudioBuild) => (): boolean => b.engine.workbench()?.status !== "running";

describe("a synthetic studio build, end to end (B10)", () => {
  it("runs questions → brief → design → code → build → proof → canon → Inspector → finish", async () => {
    const b = await createStudioBuild();
    b.engine.start(STUDIO_PROMPT, STUDIO_CONFIG);
    expect(await drive(b, finished(b))).toBe(true);
    const result = await b.engine.done;
    const wb = b.engine.workbench();
    if (!wb) throw new Error("no workbench");

    expect(result.status).toBe("finished");
    expect(wb.status).toBe("finished");

    // The customer answered every round and approved the brief, through host commands.
    expect(b.moves.length).toBeGreaterThanOrEqual(2);
    expect(b.moves.every((m) => m.ok)).toBe(true);
    const acts = actionsOf(b.records);
    const hostOnly = acts.filter(
      (x) => (x.a.t === "answers" && "round" in x.a) || x.a.t === "brief.approve",
    );
    expect(hostOnly.length).toBe(b.moves.length);
    expect(hostOnly.every((x) => x.origin === "host")).toBe(true);
    expect(acts.filter((x) => x.origin === "host").length).toBe(b.moves.length);

    // The phases happen in order.
    const order = [
      at(b, "questions.asked"),
      at(b, "questions.answered"),
      at(b, "brief.proposed"),
      at(b, "brief.approved"),
      at(b, "design.updated"),
      at(b, "file.written", (e: { path: string }) => e.path === "src/game/main.ts"),
      at(b, "build.result", (e: { result: { ok: boolean } }) => e.result.ok),
      at(b, "proof.result", (e: { result: { passed: boolean; testerOrder?: string } }) =>
        Boolean(e.result.passed && e.result.testerOrder),
      ),
      at(b, "fuzz.result"),
      at(b, "strings.checked"),
      at(b, "build.completed"),
    ];
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    expect(b.checks).toEqual(expect.arrayContaining(["build test", "fuzz", "strings", "canon"]));
    expect(b.checks.some((c) => c.startsWith("proof "))).toBe(true);

    // The brief came before any maker order; every order completed.
    const firstMaker = acts.findIndex(
      (x) => x.a.t === "order.create" && x.a.order.botType !== "archivist",
    );
    const proposed = acts.findIndex((x) => x.a.t === "brief.propose");
    expect(proposed).toBeGreaterThanOrEqual(0);
    expect(firstMaker).toBeGreaterThan(proposed);
    const types = Object.values(wb.orders).map((o) => o.botType);
    expect(types).toEqual(expect.arrayContaining(["designer", "coder", "tester", "inspector"]));
    expect(Object.values(wb.orders).every((o) => o.state === "completed")).toBe(true);

    // Files: design.md by the designer, the module by the coder; all gates at their keys.
    const coder = Object.values(wb.orders).find((o) => o.botType === "coder");
    for (const path of Object.keys(CODER_FILES)) {
      expect(wb.files?.[foldKey(path)]?.by).toBe(coder?.id);
    }
    expect(wb.files?.["design.md"]).toBeDefined();
    expect(wb.design?.modules.map((m) => m.id)).toEqual(["game-core"]);
    expect(wb.build?.test?.ok).toBe(true);
    expect(wb.proof?.passed).toBe(true);
    expect(wb.gates.inspector?.passed).toBe(true);
    // Each tester completion journaled a proof.
    const testers = Object.values(wb.orders).filter((o) => o.botType === "tester");
    for (const t of testers) {
      expect(acts.some((x) => x.a.t === "proof.result" && x.a.result.testerOrder === t.id)).toBe(
        true,
      );
    }

    // Replay equals the live state (origins included).
    expect(fold(b.records)).toEqual(wb);
  }, 30_000);

  it("a kill mid-run applies nothing; the resumed build re-runs the coder and finishes", async () => {
    const blobs = new MemoryBlobs();
    const memo = memoryMemo();
    let reached: (() => void) | undefined;
    const atCoder = new Promise<void>((r) => {
      reached = r;
    });
    const a = await createStudioBuild({
      blobs,
      memo,
      afterStaging: async (req) => {
        if (req.order.botType !== "coder") return;
        reached?.();
        await heldUntilAborted(req.signal);
      },
    });
    a.engine.start(STUDIO_PROMPT, STUDIO_CONFIG);
    let staged = false;
    void atCoder.then(() => {
      staged = true;
    });
    expect(await drive(a, () => staged)).toBe(true);

    // The "kill": the journal as it stands; the engine is never heard from again.
    const snapshot = a.records.map((r) => structuredClone(r));
    const coderId = Object.values(a.engine.workbench()?.orders ?? {}).find(
      (o) => o.botType === "coder",
    )?.id;
    expect(coderId).toBeDefined();
    a.engine.cancel();
    await a.engine.done;
    // The coder staged its files (blobs written) but nothing was committed.
    expect(blobs.blobs.size).toBeGreaterThan(0);
    expect(
      actionsOf(snapshot).some((x) => x.a.t === "order.complete" && x.a.orderId === coderId),
    ).toBe(false);

    const b = await createStudioBuild({ blobs, memo, records: [...snapshot] });
    const plan = b.engine.resume(b.records.slice());
    expect(plan.requeue).toContain(coderId);
    const resumed = b.engine.workbench();
    for (const path of Object.keys(CODER_FILES)) {
      expect(resumed?.files?.[foldKey(path)]).toBeUndefined();
    }
    expect(resumed?.orders[coderId as string]?.state).toBe("queued");

    expect(await drive(b, finished(b))).toBe(true);
    const result = await b.engine.done;
    const wb = b.engine.workbench();
    expect(result.status).toBe("finished");
    expect(b.executor.calls).toContain(coderId);
    for (const path of Object.keys(CODER_FILES)) {
      expect(wb?.files?.[foldKey(path)]?.by).toBe(coderId);
    }
    expect(fold(b.records)).toEqual(wb);
  }, 30_000);
});

describe("studio run outcomes (B10)", () => {
  const ordersOf = (b: StudioBuild, type: string) =>
    Object.values(b.engine.workbench()?.orders ?? {}).filter((o) => o.botType === type);

  it("a schema-invalid report retries once (kind schema) and the retry's valid report commits", async () => {
    const b = await createStudioBuild({
      report: (req) =>
        req.order.botType === "coder" && req.order.attempt <= MAX_REPORT_RETRIES
          ? { summary: 7 }
          : undefined,
    });
    b.engine.start(STUDIO_PROMPT, STUDIO_CONFIG);
    expect(await drive(b, finished(b))).toBe(true);
    const coder = ordersOf(b, "coder")[0];
    const acts = actionsOf(b.records).map((x) => x.a);
    expect(acts).toContainEqual({
      t: "order.retry",
      orderId: coder?.id,
      kind: "schema",
      delayMs: 0,
    });
    expect(coder?.state).toBe("completed");
    expect(coder?.attempt).toBe(MAX_REPORT_RETRIES + 1);
    expect((await b.engine.done).status).toBe("finished");
  }, 30_000);

  it("a follow-up the reducer would refuse (design physics off the engine) is never half-applied", async () => {
    const b = await createStudioBuild({
      report: (req) =>
        req.order.botType === "designer"
          ? { summary: "Bad physics.", meta: { ...STUDIO_DESIGN, physics: "rapier3d" } }
          : undefined,
    });
    b.engine.start(STUDIO_PROMPT, STUDIO_CONFIG);
    const failed = () => ordersOf(b, "designer").some((o) => o.state === "failed");
    expect(await drive(b, failed)).toBe(true);
    const designer = ordersOf(b, "designer").find((o) => o.state === "failed");
    const acts = actionsOf(b.records).map((x) => x.a);
    expect(acts.filter((a) => a.t === "order.retry" && a.orderId === designer?.id)).toHaveLength(1);
    expect(designer?.reason).toMatch(/could not be recorded: design\.set/);
    expect(acts.some((a) => a.t === "order.complete" && a.orderId === designer?.id)).toBe(false);
    expect(acts.some((a) => a.t === "design.set")).toBe(false);
    expect(b.engine.workbench()?.files?.["design.md"]).toBeUndefined();
    b.engine.cancel();
    await b.engine.done;
  }, 30_000);

  it("an order checkWrites refuses at admission fails exactly once", async () => {
    const records: JournalRecord[] = [
      {
        seq: 1,
        at: 0,
        a: { t: "build.start", buildId: "b-refused", prompt: "x", config: STUDIO_CONFIG },
      },
      { seq: 2, at: 0, a: { t: "bot.spawn", bot: makeBot({ type: "archivist" }) } },
      {
        seq: 3,
        at: 0,
        // An Archivist writes nothing itself: a write glob can never be admitted.
        a: {
          t: "order.create",
          order: makeOrder({
            id: "o-bad",
            slot: null,
            spec: { id: "o-bad", to: "archivist-1", task: "write code", writes: ["src/x.ts"] },
          }),
        },
      },
    ];
    const b = await createStudioBuild({ records: [...records] });
    b.engine.resume(b.records.slice());
    await drive(b, () => false, { maxMs: 3_000, customer: false });
    const ends = actionsOf(b.records).filter(
      (x) => x.a.t === "order.end" && x.a.orderId === "o-bad",
    );
    expect(ends).toHaveLength(1);
    expect(ends[0]?.a).toMatchObject({ to: "failed", reason: expect.stringMatching(/refused/) });
    expect(
      actionsOf(b.records).some((x) => x.a.t === "order.admit" && x.a.orderId === "o-bad"),
    ).toBe(false);
    b.engine.cancel();
    await b.engine.done;
  }, 30_000);
});

describe("studio by default, and the customer's budget commands (C4, B10)", () => {
  it("a config without `studio` starts a studio build; a budget pause continues only on host commands", async () => {
    const { studio: _s, ...unflagged } = STUDIO_CONFIG;
    const b = await createStudioBuild();
    b.engine.start(STUDIO_PROMPT, { ...unflagged, softCapUsd: 0.02, hardCapUsd: 0.05 });
    expect(b.engine.workbench()?.config.studio).toBe(true);

    const paused = () => b.engine.workbench()?.crew.paused?.reason === "budget";
    expect(await drive(b, paused)).toBe(true);
    expect(b.engine.raiseBudget({ hardCapUsd: 100 })).toBe(true);
    b.engine.resumeCrew();
    expect(await drive(b, finished(b))).toBe(true);
    expect((await b.engine.done).status).toBe("finished");

    const acts = actionsOf(b.records);
    const raise = acts.find((x) => x.a.t === "budget.raise");
    const resume = acts.find((x) => x.a.t === "crew.resume");
    expect(raise?.origin).toBe("host");
    expect(resume?.origin).toBe("host");
    expect(fold(b.records)).toEqual(b.engine.workbench());
  }, 30_000);
});
