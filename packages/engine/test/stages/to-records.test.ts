/**
 * WO12.B5: `toRecords` turns a studio role's run into B0's actions. Pure, never mutates, never throws on a hostile
 * report; a caller mistake (a role without a studio report) throws.
 */
import type { BotType, OrderId } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import type { BurrowAction, FileWrite, ReadEntry } from "../../src/burrow/types";
import { REPORT_ROLES } from "../../src/stages/bots/role-schemas";
import {
  MAX_ORDER_READS,
  MAX_ORDER_WRITES,
  type RoleRun,
  STALE_STOP_NOOP,
  staleStopReport,
  ToRecordsCallerError,
  toRecords,
} from "../../src/stages/bots/to-records";
import { examples, head, meta } from "./role-examples";

const orderId = "o-1" as OrderId;
const hash = "a".repeat(64);
const file = (path: string): FileWrite => ({ path, hash, bytes: 10 }) as FileWrite;
const reads: ReadEntry[] = [{ kind: "file", path: "src/main.ts", version: 3 } as ReadEntry];

const run = (role: BotType, report: unknown, extra: Partial<RoleRun> = {}): RoleRun => ({
  // A caller may still hand over a role without a studio report (the ToRecordsCallerError tests).
  role: role as RoleRun["role"],
  orderId,
  report,
  costUsd: 0.25,
  ...extra,
});

const actions = (r: ReturnType<typeof toRecords>): BurrowAction[] => {
  if (r.kind !== "records")
    throw new Error(`expected records, got ${r.kind}: ${JSON.stringify(r)}`);
  return r.actions;
};
const types = (a: BurrowAction[]) => a.map((x) => x.t);

describe("toRecords", () => {
  it("maps a coder, scribe or builder run to one order.complete with its files, reads and report", () => {
    for (const role of ["coder", "scribe", "builder"] as const) {
      const writes = [file("src/game/a.ts")];
      const a = actions(toRecords(run(role, examples[role], { writes, reads, memoKey: "m1" })));
      expect(a).toEqual([
        {
          t: "order.complete",
          orderId,
          writes,
          reads,
          report: { summary: "Done.", asks: ["Is the timer visible?"] },
          costUsd: 0.25,
          memoKey: "m1",
        },
      ]);
    }
  });

  it("leaves out writes, reads and memoKey when the run has none", () => {
    const [a] = actions(toRecords(run("coder", { summary: "Nothing staged." })));
    expect(a).toEqual({
      t: "order.complete",
      orderId,
      report: { summary: "Nothing staged." },
      costUsd: 0.25,
    });
    expect(Object.keys(a as object)).not.toContain("writes");
  });

  it("maps a designer run to order.complete then design.set, with the meta only in design.set", () => {
    const a = actions(
      toRecords(run("designer", examples.designer, { writes: [file("design.md")] })),
    );
    expect(types(a)).toEqual(["order.complete", "design.set"]);
    const [done, set] = a;
    expect(done).toMatchObject({ t: "order.complete", report: { summary: "Done." } });
    expect((done as { report: object }).report).not.toHaveProperty("meta");
    expect(set).toEqual({ t: "design.set", design: meta, orderId });
  });

  it("maps a tester run to order.complete then tester.report with the validated report", () => {
    const a = actions(toRecords(run("tester", examples.tester, { reads })));
    expect(types(a)).toEqual(["order.complete", "tester.report"]);
    expect(a[1]).toEqual({ t: "tester.report", orderId, report: examples.tester });
    expect(a[0]).toMatchObject({ t: "order.complete", report: examples.tester, reads });
  });

  it("keeps an archivist's cards in the report for the engine to render", () => {
    const [a] = actions(toRecords(run("archivist", examples.archivist)));
    expect(a).toMatchObject({ t: "order.complete", report: { cards: examples.archivist.cards } });
  });

  it("keeps the inspector's verdict, claims and rulings in the report", () => {
    const [a] = actions(toRecords(run("inspector", examples.inspector)));
    expect(a).toMatchObject({
      t: "order.complete",
      report: {
        verdict: "fail",
        claims: examples.inspector.claims,
        rulings: examples.inspector.rulings,
      },
    });
  });

  describe("noop and decline", () => {
    it("records a noop without writes or reads, even when the run staged some", () => {
      const a = actions(
        toRecords(
          run("coder", { ...head, noop: "Already done." }, { writes: [file("src/a.ts")], reads }),
        ),
      );
      expect(a).toEqual([
        {
          t: "order.complete",
          orderId,
          noop: "Already done.",
          report: { summary: "Done.", asks: ["Is the timer visible?"] },
          costUsd: 0.25,
        },
      ]);
    });
    it("keeps the memo key on a noop (R1 A9, as the mystery path did)", () => {
      const [a] = actions(toRecords(run("coder", { ...head, noop: "Done." }, { memoKey: "m2" })));
      expect(a).toMatchObject({ t: "order.complete", noop: "Done.", memoKey: "m2" });
    });
    it("records a stale stop as a commit of its writes and reads (so the reducer reruns it), with no report", () => {
      for (const role of ["coder", "designer", "tester", "archivist"] as const) {
        const a = actions(
          toRecords(run(role, staleStopReport(), { writes: [file("src/a.ts")], reads })),
        );
        expect(a, role).toEqual([
          {
            t: "order.complete",
            orderId,
            writes: [file("src/a.ts")],
            reads,
            noop: STALE_STOP_NOOP,
            costUsd: 0.25,
          },
        ]);
      }
      // a model's look-alike report is just a report
      const fake = toRecords(run("designer", { summary: STALE_STOP_NOOP }, { reads }));
      expect(fake.kind).toBe("invalid");
    });
    it("needs no work fields for a noop (a designer's meta, an artist's assets)", () => {
      for (const role of ["designer", "artist", "sound", "archivist", "inspector"] as const) {
        const a = actions(toRecords(run(role, { summary: "Same as before.", noop: "No change." })));
        expect(types(a), role).toEqual(["order.complete"]);
      }
    });
    it("declines with no actions, and decline wins over noop", () => {
      expect(toRecords(run("coder", { ...head, decline: "Not mine." }))).toEqual({
        kind: "declined",
        reason: "Not mine.",
      });
      expect(toRecords(run("coder", { ...head, noop: "x", decline: "No." }))).toEqual({
        kind: "declined",
        reason: "No.",
      });
      expect(toRecords(run("designer", { summary: "s", decline: "No brief." }))).toEqual({
        kind: "declined",
        reason: "No brief.",
      });
    });
  });

  describe("artist and sound assets", () => {
    it("accepts assets the run wrote", () => {
      const a = actions(
        toRecords(run("artist", examples.artist, { writes: [file("assets/sprites/player.svg")] })),
      );
      expect(types(a)).toEqual(["order.complete"]);
      const b = actions(
        toRecords(run("sound", examples.sound, { writes: [file("sounds/jump.json")] })),
      );
      expect(types(b)).toEqual(["order.complete"]);
    });
    it("matches the written path by its folded key", () => {
      const r = toRecords(
        run("artist", examples.artist, { writes: [file("Assets/Sprites/Player.svg")] }),
      );
      expect(r.kind).toBe("records");
    });
    it("refuses an asset the run did not write, or only deleted", () => {
      const none = toRecords(run("artist", examples.artist));
      expect(none).toMatchObject({ kind: "invalid" });
      expect((none as { reason: string }).reason).toContain("assets/sprites/player.svg");
      const gone = toRecords(
        run("artist", examples.artist, {
          writes: [{ path: "assets/sprites/player.svg", deleted: true } as FileWrite],
        }),
      );
      expect(gone.kind).toBe("invalid");
    });
    it("lets an uploads asset stand: it is the customer's own file", () => {
      const art = {
        ...head,
        assets: [
          { path: "assets/uploads/hero.png", kind: "image", source: "uploads", alt: "Hero." },
        ],
      };
      expect(toRecords(run("artist", art)).kind).toBe("records");
    });
    it("refuses an unwritten uploads asset outside the uploads folders (B10)", () => {
      const art = {
        ...head,
        assets: [
          { path: "assets/sprites/hero.png", kind: "image", source: "uploads", alt: "Hero." },
        ],
      };
      const r = toRecords(run("artist", art));
      expect(r.kind).toBe("invalid");
      expect((r as { reason: string }).reason).toContain("assets/sprites/hero.png");
    });
  });

  describe("invalid model output", () => {
    it("is invalid, with the first problems, when the report fails its schema", () => {
      const r = toRecords(run("coder", { summary: 7, extra: 1 }));
      expect(r.kind).toBe("invalid");
      expect((r as { reason: string }).reason).toMatch(/summary/);
    });
    it("is invalid when a tester report has no evidence", () => {
      expect(toRecords(run("tester", { ...examples.tester, evidence: [] })).kind).toBe("invalid");
    });
    it("is invalid past 200 writes or 2000 reads", () => {
      const many = Array.from({ length: MAX_ORDER_WRITES + 1 }, (_, i) => file(`src/f${i}.ts`));
      expect(toRecords(run("coder", head, { writes: many })).kind).toBe("invalid");
      expect(toRecords(run("coder", head, { writes: many.slice(1) })).kind).toBe("records");
      const reads = Array.from(
        { length: MAX_ORDER_READS + 1 },
        (_, i) => ({ kind: "file", path: `src/f${i}.ts`, version: 0 }) as ReadEntry,
      );
      expect(toRecords(run("coder", head, { reads })).kind).toBe("invalid");
      expect(toRecords(run("tester", examples.tester, { reads })).kind).toBe("invalid");
    });
    it("never throws on a hostile report", () => {
      const hostile: unknown[] = [
        null,
        undefined,
        "x",
        42,
        [],
        { summary: {} },
        JSON.parse('{"__proto__": {"x": 1}, "summary": "s"}'),
        new Proxy(
          {},
          {
            get: () => {
              throw new Error("boom");
            },
            ownKeys: () => {
              throw new Error("boom");
            },
          },
        ),
        { ...head, assets: [null, { path: 5 }] },
      ];
      for (const role of REPORT_ROLES) {
        for (const h of hostile) {
          expect(() => toRecords(run(role, h)), role).not.toThrow();
          expect(["invalid", "records", "declined"]).toContain(toRecords(run(role, h)).kind);
        }
      }
    });
  });

  describe("caller mistakes", () => {
    it.each<BotType>(["director", "critic", "planner" as BotType])("%s throws", (role) => {
      expect(() => toRecords(run(role, head))).toThrow(ToRecordsCallerError);
    });
  });

  it("is pure: it does not mutate its input, and its output is plain JSON", () => {
    const writes = [file("assets/sprites/player.svg")];
    const input = run("artist", examples.artist, { writes, reads });
    const before = JSON.stringify(input);
    const a = actions(toRecords(input));
    expect(JSON.stringify(input)).toBe(before);
    expect(JSON.parse(JSON.stringify(a))).toEqual(a);
    expect((a[0] as { writes: unknown }).writes).not.toBe(writes);
  });
});
