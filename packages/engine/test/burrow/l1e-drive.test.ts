/**
 * Z-L1e: L1 run 5's tail. The last maker (`build-view-2`) settled while a Builder order (`fix-template-1`, waiting on
 * it) was still queued, so the engine's drive after that settle saw a live maker and started nothing. The clean test
 * build then made the Builder's admission fail ("no-failing-build") — a refusal, not a settle, so no drive ran — and
 * the Director waited four turns for a tester nobody ordered until the forced turn failed the build.
 *
 * Replay: the synthetic studio build with a Director that, like L1's, queues a Builder fix behind the last module
 * order, then only waits (L1's own words) and finishes when the ledger's `## Next` says so.
 */
import type { DirectorTurn } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { fallbackTurn, type Workbench } from "../../src/burrow";
import { makersDone } from "../../src/burrow/checks-runner";
import {
  createStudioBuild,
  drive,
  STUDIO_CONFIG,
  STUDIO_PROMPT,
  studioKeys,
} from "../fixtures/studio-runner";
import { makeOrder, makeWb } from "./helpers";

const WAIT: DirectorTurn = {
  assessment: {
    satisfied: false,
    progressing: true,
    looping: false,
    note: "All modules are built and the build is clean. The engine starts the proof next, so I'm waiting.",
  },
};
const CHECKS = new Set(["tester", "inspector", "critic"]);

function l1Director(wb: Workbench, summary: { ledger: string }): DirectorTurn {
  // As in L1: the test build fails after the module lands; the Director orders a view fix and queues a Builder fix
  // behind it. The view fix makes the build clean, so the Builder is refused at its admission.
  if (wb.build?.test?.ok === false && !wb.orders["fix-template-1"]) {
    return {
      assessment: { ...WAIT.assessment, note: "route the build errors" },
      spawn: [{ type: "builder", name: "Bolt" }],
      orders: [
        { id: "fix-view-1", to: "coder-1", module: "game-core", task: "Fix the view's Sim shape." },
        {
          id: "fix-template-1",
          to: "builder-1",
          task: "Fix the template files once the view lands.",
          dependsOn: ["fix-view-1"],
        },
      ],
    };
  }
  const turn = fallbackTurn(wb, studioKeys(wb));
  if (turn.orders?.some((o) => o.to.startsWith("builder"))) return WAIT;
  const checkOrder = (turn.orders ?? []).some((o) => {
    const type = wb.bots[o.to]?.type ?? turn.spawn?.find((x) => o.to.startsWith(x.type))?.type;
    return type !== undefined && CHECKS.has(type);
  });
  if (turn.finish || checkOrder) {
    return summary.ledger.includes("NEXT REQUIRED STEP (you): finish") && turn.finish ? turn : WAIT;
  }
  return turn;
}

describe("L1 run 5 replay (Z-L1e): a refused Builder after the clean build doesn't strand the checks", () => {
  it("the tester is ordered after the clean build and the build finishes", async () => {
    const b = await createStudioBuild({
      director: l1Director,
      // The first test build fails (the view's errors); the view fix's write makes the next one clean.
      testBuildOk: (n) => n > 1,
      files: (req) =>
        req.order.id === "fix-view-1"
          ? { "src/game/view-fix.ts": "export const fixed = true;\n" }
          : undefined,
    });
    b.engine.start(STUDIO_PROMPT, STUDIO_CONFIG);
    expect(
      await drive(b, () => b.engine.workbench()?.status !== "running", { maxMs: 240_000 }),
    ).toBe(true);
    const wb = b.engine.workbench();
    // The Builder was refused at admission on the clean build, as in L1.
    expect(wb?.orders["fix-template-1"]).toMatchObject({ state: "failed" });
    expect(wb?.orders["fix-template-1"]?.reason).toMatch(/no-failing-build/);
    // …and the engine still started its checks: a tester order (the engine's), then the rest, to the finish.
    const testers = Object.values(wb?.orders ?? {}).filter((o) => o.botType === "tester");
    expect(testers.length).toBeGreaterThanOrEqual(1);
    expect(testers.every((o) => o.origin === "engine")).toBe(true);
    expect(wb?.status).toBe("finished");
    expect(wb?.turns.some((t) => t.forced)).toBe(false);
  });
});

describe("makersDone (Z-L1e)", () => {
  const design = {
    schema: 1,
    coreLoop: "x",
    controls: { actions: [], pointer: false },
    winCheck: { module: "src/game/rules.ts", export: "won", summary: "x" },
    physics: "none",
    modules: [
      { id: "art", owner: "artist", paths: ["src/assets/**"], purpose: "art", dependsOn: [] },
    ],
  } as unknown as Workbench["design"];
  const file = (by: string) => ({
    "src/assets/sprites.ts": {
      path: "src/assets/sprites.ts",
      hash: "a".repeat(64),
      bytes: 1,
      version: 1,
      by,
    },
  });

  it("a module whose first order failed and whose re-order wrote it counts as done", () => {
    const wb = makeWb({
      design,
      orders: {
        "build-art-1": makeOrder({ id: "build-art-1", botType: "artist", state: "failed" }),
        "build-art-2": makeOrder({ id: "build-art-2", botType: "artist", state: "completed" }),
      },
      files: file("build-art-2"),
    });
    expect(makersDone(wb)).toBe(true);
  });

  it("a maker refused or failed while waiting doesn't block; a queued one does", () => {
    const refused = makeWb({
      design,
      orders: {
        "fix-template-1": makeOrder({ id: "fix-template-1", botType: "builder", state: "failed" }),
      },
      files: file("build-art-2"),
    });
    expect(makersDone(refused)).toBe(true);
    const waiting = makeWb({
      design,
      orders: {
        "fix-template-1": makeOrder({ id: "fix-template-1", botType: "builder", state: "queued" }),
      },
      files: file("build-art-2"),
    });
    expect(makersDone(waiting)).toBe(false);
  });
});
