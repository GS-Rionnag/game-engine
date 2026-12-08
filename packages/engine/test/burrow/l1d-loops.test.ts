/**
 * Z-L1d: L1 run 4 burned $11.37 in a loop. The Inspector failed the text once (an "unconfirmed" claim), the Director
 * never saw why, nine scribe rewrites followed and no Inspector re-ran (its key ignored the text). One coder order was
 * charged $7.73 against a $3 limit (each stale-read rerun got a fresh share). Tests for the loop guard, the per-order
 * budget, the world's relations reaching `world_get`, and a failed order's reason reaching the Director.
 */
import { fileURLToPath } from "node:url";
import type { DatasetWorld } from "@ce/contracts";
import { loadDataset } from "@ce/world";
import { beforeAll, describe, expect, it } from "vitest";
import { reduce, type Workbench } from "../../src/burrow";
import { GATE_LOOP_DISTS, gateLoopRound } from "../../src/burrow/checks-runner";
import { buildDirectorSummary } from "../../src/burrow/ledger";
import { worldLoreCard } from "../../src/studio/world-card";
import { makeOrder, makeWb } from "./helpers";
import { approved } from "./studio-fixtures";

const WORLD = fileURLToPath(new URL("../fixtures/mystery-dataset", import.meta.url));
let world: DatasetWorld;
beforeAll(async () => {
  world = (await loadDataset(WORLD)).world;
});

const sha = (c: string) => c.repeat(64);

/** A workbench whose test build is at `dist`. */
const atDist = (wb: Workbench, dist: string): Workbench => ({
  ...wb,
  build: {
    test: {
      mode: "test",
      key: sha("a"),
      ok: true,
      diagnostics: [],
      counts: { errors: 0, warnings: 0 },
      truncated: false,
      durationMs: 1,
      dist: { key: dist, bytes: 1 },
    },
  },
});

const failInspector = (wb: Workbench): Workbench =>
  reduce(wb, {
    t: "gate.result",
    gate: "inspector",
    atVersion: wb.version,
    passed: false,
    detail: { verdict: "fail", summary: "upheld w-1: invents a sister" },
  }).wb;

describe("the loop guard (Z-L1d)", () => {
  const base = () => makeWb({ brief: { records: [approved], approved: 1, nextVersion: 2 } });

  it(`one gate failing on ${GATE_LOOP_DISTS} builds in a row puts a question to the customer, once`, () => {
    let wb = base();
    for (const [i, d] of ["1", "2"].entries()) {
      wb = failInspector(atDist(wb, sha(d)));
      expect(wb.gateStreak?.dists, `after ${i + 1}`).toHaveLength(i + 1);
      expect(gateLoopRound(wb)).toBeUndefined();
    }
    // The same dist again (a re-run of the gate) doesn't count twice.
    wb = failInspector(wb);
    expect(wb.gateStreak?.dists).toHaveLength(2);
    wb = failInspector(atDist(wb, sha("3")));
    const ask = gateLoopRound(wb);
    expect(ask?.t).toBe("questions.ask");
    const q = ask && ask.t === "questions.ask" ? ask.round.questions[0] : undefined;
    expect(q?.text).toMatch(/The Inspector failed the game's text on 3 builds in a row/);
    expect(q?.text).toContain("invents a sister");
    expect(q?.options.map((o) => o.value)).toEqual(["simplify", "keep-trying", "stop"]);
    // Asked once: the round marks the streak.
    if (!ask) throw new Error("no ask");
    wb = reduce(wb, ask).wb;
    expect(wb.gateStreak?.asked).toBe(true);
    expect(gateLoopRound(wb)).toBeUndefined();
  });

  it("a pass ends the streak; another gate's failure starts a new one", () => {
    let wb = failInspector(atDist(base(), sha("1")));
    wb = failInspector(atDist(wb, sha("2")));
    wb = reduce(atDist(wb, sha("3")), {
      t: "gate.result",
      gate: "inspector",
      atVersion: 1,
      passed: true,
      detail: { verdict: "pass" },
    }).wb;
    expect(wb.gateStreak).toBeUndefined();
    wb = reduce(atDist(wb, sha("4")), {
      t: "canon.result",
      atVersion: 1,
      report: {
        errors: [
          {
            issueId: "i-1",
            code: "contradicts",
            path: "src/text/strings.ts",
            message: "says she is a baker",
          },
        ],
        warnings: [],
      },
    } as never).wb;
    expect(wb.gateStreak).toMatchObject({ gate: "canon", dists: [sha("4")] });
  });
});

describe("the world's relations reach world_get (Z-L1d)", () => {
  it("Wren Ostle's card lists lives_in → canal-district-location; the district's lists it back", () => {
    const wren = worldLoreCard(world, "wren-ostle-character") as {
      related: { relation: string; slug: string }[];
    };
    expect(wren.related).toContainEqual({ relation: "lives_in", slug: "canal-district-location" });
    const canal = worldLoreCard(world, "canal-district-location") as {
      related: { relation: string; slug: string }[];
    };
    expect(canal.related).toContainEqual({
      relation: "lives_in_from",
      slug: "wren-ostle-character",
    });
    expect(worldLoreCard(world, "no-such-slug")).toBeUndefined();
  });
});

describe("a failed order's reason reaches the Director (Z-L1d)", () => {
  it("fix-view-1's empty-without-noop failure is in the next turn's delta, with its reason", () => {
    const o = makeOrder({ id: "fix-view-1", botType: "coder", botId: "coder-1", state: "running" });
    let wb = makeWb({ orders: { [o.id]: o } });
    wb = reduce(wb, {
      t: "order.complete",
      orderId: o.id,
      writes: [],
      costUsd: 0.06,
    }).wb;
    expect(wb.orders["fix-view-1"]?.state).toBe("failed");
    const s = buildDirectorSummary(wb, { sinceSeq: 0, worldSummary: "w" });
    expect(s.delta).toMatch(/ORDER fix-view-1 failed .*empty-without-noop/);
  });
});

describe("re-inspection after a fail (Z-L1d replay)", () => {
  it("Inspector fail → a text fix → a new dist → a NEW Inspector order, and the build finishes", async () => {
    const { createStudioBuild, drive, STUDIO_CONFIG, STUDIO_PROMPT, studioKeys } = await import(
      "../fixtures/studio-runner"
    );
    const { fallbackTurn } = await import("../../src/burrow");
    let inspections = 0;
    let sawReason = false;
    const b = await createStudioBuild({
      // The first ruling fails with an upheld warning (with its reason); every later one passes.
      report: (req) => {
        if (req.order.botType !== "inspector") return undefined;
        inspections += 1;
        return inspections === 1
          ? {
              summary: "The text invents a sister for the lamp keeper.",
              verdict: "fail",
              claims: [],
              rulings: [
                { issueId: "w-1", ruling: "uphold", reason: "invents a sister", route: "scribe" },
              ],
            }
          : { summary: "All warnings dismissed.", verdict: "pass", claims: [], rulings: [] };
      },
      // The fix really changes the game's text (so the next build is a new dist). The fixture's design has one module
      // (the coder's `src/game/**`), so the fix goes to its owner.
      files: (req) =>
        req.order.id === "fix-text-1"
          ? { "src/game/title.ts": 'export const TITLE = "Lantern Run";\n' }
          : undefined,
      // The Director: the playbook, and on the Inspector's fail (it reads the reason) one fix order.
      director: (wb, summary) => {
        const failed = wb.gates.inspector?.passed === false;
        const fixed = Object.values(wb.orders).some((o) => o.id === "fix-text-1");
        if (failed && !fixed) {
          sawReason ||= (summary.ledger + summary.delta).includes("invents a sister");
          return {
            assessment: {
              satisfied: false,
              progressing: true,
              looping: false,
              note: "route the text fix",
            },
            orders: [
              {
                id: "fix-text-1",
                to: "coder-1",
                module: "game-core",
                task: "Drop the lamp keeper's sister from the title text.",
              },
            ],
          };
        }
        return fallbackTurn(wb, studioKeys(wb));
      },
    });
    b.engine.start(STUDIO_PROMPT, STUDIO_CONFIG);
    expect(
      await drive(b, () => b.engine.workbench()?.status !== "running", { maxMs: 240_000 }),
    ).toBe(true);
    const wb = b.engine.workbench();
    const inspectors = Object.values(wb?.orders ?? {}).filter((o) => o.botType === "inspector");
    // The Director saw the Inspector's reason in its summary.
    expect(sawReason).toBe(true);
    expect(inspectors.length).toBeGreaterThanOrEqual(2);
    expect(new Set(inspectors.map((o) => o.id)).size).toBe(inspectors.length);
    expect(inspectors.every((o) => o.origin === "engine")).toBe(true);
    expect(wb?.gates.inspector?.passed).toBe(true);
    expect(wb?.status).toBe("finished");
  });
});
