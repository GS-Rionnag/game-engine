/**
 * Z-L1b: the second live build (L1 run 2, synthetic world) got a brief approved, a design, every module built and a
 * clean test build — then the Director waited four turns ("Proof and canon haven't run yet, and the engine orders
 * those itself, so I'm waiting."), nothing ever started the tester, the Inspector or the critics, and the forced
 * fourth turn failed the build.
 *
 * The contract (R/Q plan D33): the engine orders the testers, the Inspector and the critics; the Director doesn't.
 * The engine's checks only ever started on a refused finish, though, so a Director that waited as told stalled.
 *
 * Replay: the synthetic studio build up to the clean build (the fallback playbook plays the Director there, as the
 * live Director did: designer, then the module), then a Director that only ever does what L1's did after the clean
 * build — wait, with L1's own words — and finishes only when the ledger's `## Next` says so.
 */
import type { DirectorTurn } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { type BotRunRequest, fallbackTurn, type Workbench } from "../../src/burrow";
import {
  createStudioBuild,
  drive,
  STUDIO_CONFIG,
  STUDIO_PROMPT,
  type StudioBuild,
  studioKeys,
} from "../fixtures/studio-runner";

/** L1 run 2's post-build Director turns, as journaled (seq 489–495). */
const L1_WAIT: DirectorTurn = {
  assessment: {
    satisfied: false,
    progressing: true,
    looping: false,
    note: "All modules are built and the build is clean. Proof and canon haven't run yet, and the engine orders those itself, so I'm waiting.",
  },
};

const CHECK_ROLES = new Set(["tester", "inspector", "critic"]);

/** The quick panel's outcome on the order's dist, as the critic runner reports it (the fake bots' other reports stand). */
function criticPanel(req: BotRunRequest): unknown {
  if (req.order.botType !== "critic") return undefined;
  const key = live?.engine.workbench()?.build?.test?.dist?.key;
  return { panel: "quick", key, personas: ["newcomer"], findings: [] };
}
/** The build under test (the critic report reads its live dist). */
let live: StudioBuild | undefined;

/** L1's Director: the playbook up to the modules; never orders a check; finishes only when the ledger says so. */
function l1Director(wb: Workbench, summary: { ledger: string }): DirectorTurn {
  const turn = fallbackTurn(wb, studioKeys(wb));
  const ordersCheck = (turn.orders ?? []).some((o) => {
    const type = wb.bots[o.to]?.type ?? turn.spawn?.find((s) => o.to.startsWith(s.type))?.type;
    return type !== undefined && CHECK_ROLES.has(type);
  });
  if (turn.finish || ordersCheck) {
    return summary.ledger.includes("NEXT REQUIRED STEP (you): finish") && turn.finish
      ? turn
      : L1_WAIT;
  }
  return turn;
}

describe("L1 run 2 replay (Z-L1b): the engine starts its checks after the clean build", () => {
  it("tester, proof, fuzz, canon, Inspector and critics run without the Director ordering them; the build finishes", async () => {
    const b = await createStudioBuild({ director: l1Director, report: criticPanel });
    live = b;
    b.engine.start(STUDIO_PROMPT, { ...STUDIO_CONFIG, critics: "quick" });
    const done = await drive(b, () => b.engine.workbench()?.status !== "running", {
      maxMs: 240_000,
    });
    expect(done).toBe(true);
    const wb = b.engine.workbench();
    if (!wb) throw new Error("no workbench");
    const failed = b.events.find((e) => e.type === "build.failed");
    expect(failed).toBeUndefined();
    expect(wb.status).toBe("finished");

    // Every check order was the engine's own, none the Director's.
    const checks = Object.values(wb.orders).filter((o) => CHECK_ROLES.has(o.botType));
    expect(checks.map((o) => o.botType)).toEqual(
      expect.arrayContaining(["tester", "inspector", "critic"]),
    );
    expect(checks.every((o) => o.origin === "engine")).toBe(true);
    // The pipeline ran in order on the clean build.
    expect(b.checks).toEqual(expect.arrayContaining(["build test", "fuzz", "strings", "canon"]));
    expect(b.checks.some((c) => c.startsWith("proof "))).toBe(true);
    expect(wb.proof?.passed).toBe(true);
    expect(wb.gates.inspector?.passed).toBe(true);
    expect(wb.gates.critics?.passed).toBe(true);
    // No forced turn: waiting while the engine's checks ran was no stall.
    expect(wb.turns.some((t) => t.forced)).toBe(false);
  });

  it("waiting with nothing running and nothing pending is still a stall", async () => {
    // A Director that never finishes even when told: once the checks are done it waits on nothing.
    const b = await createStudioBuild({
      report: criticPanel,
      director: (wb, s) => {
        const t = l1Director(wb, s);
        return t.finish ? L1_WAIT : t;
      },
    });
    live = b;
    b.engine.start(STUDIO_PROMPT, { ...STUDIO_CONFIG, critics: "quick" });
    const done = await drive(b, () => b.engine.workbench()?.status !== "running", {
      maxMs: 240_000,
    });
    expect(done).toBe(true);
    const wb = b.engine.workbench();
    expect(wb?.status).toBe("failed");
    expect(wb?.turns.at(-1)?.forced).toBe(true);
    // It got that far: every gate passed before the stall forced the final turn.
    expect(wb?.gates.critics?.passed).toBe(true);
  });
});
