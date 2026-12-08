/**
 * Z-L1e: the engine drives its checks on every state change that can unblock them — a build result, any order end
 * (a refusal at admission included), a check's own result — and once more before any Director turn; and it never
 * forces a final turn while work runs. Unit tests over a stub checks runner that records each `drive` call.
 */
import { fileURLToPath } from "node:url";
import type { DatasetWorld, DirectorTurn } from "@ce/contracts";
import { loadDataset } from "@ce/world";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type BurrowAction,
  type BurrowEngine,
  createBurrowEngine,
  type Workbench,
} from "../../src/burrow";
import { indexDataset } from "../../src/checks";
import { STUDIO_CARDS } from "../fixtures/studio-runner";
import { FakeClock, makeConfig, makeOrder } from "./helpers";

const FIXTURE = fileURLToPath(
  new URL("../../../world/test/fixtures/mini-dataset", import.meta.url),
);
let mini: DatasetWorld;
beforeAll(async () => {
  mini = (await loadDataset(FIXTURE)).world;
});

const WAIT: DirectorTurn = {
  assessment: { satisfied: false, progressing: true, looping: false, note: "waiting" },
};

function harness(o: { drive?: (wb: Workbench) => BurrowAction[] } = {}) {
  const clock = new FakeClock(0);
  const log: string[] = [];
  let engine: BurrowEngine | undefined;
  engine = createBurrowEngine({
    executor: { run: async () => ({ kind: "done", costUsd: 0, noop: "nothing" }) },
    director: async () => {
      log.push(`director@${engine?.workbench()?.seq}`);
      return WAIT;
    },
    journal: { append: async () => {} },
    clock,
    resources: { snapshot: () => ({ at: clock.now(), freeMemMb: 16_000, cpus: 8 }) },
    memo: { get: async () => undefined, put: async () => {} },
    pidLedger: { record: async () => {}, remove: async () => {} },
    checks: {
      afterOrder: async () => [],
      onFinishRefused: async () => [],
      drive: async (wb) => {
        log.push(`drive@${wb.seq}`);
        return o.drive?.(wb) ?? [];
      },
    },
    dataset: { index: indexDataset(mini), worldSummary: "w" },
    studio: { keys: async () => ({}), cards: () => STUDIO_CARDS },
    onEvent: () => {},
    config: { newBuildId: () => "b-drive", debounceMs: 10 },
  });
  engine.start("a lantern", makeConfig({ critics: "off" }));
  const e = engine;
  return {
    engine: e,
    log,
    run: async (ms: number) => {
      for (let t = 0; t < ms; t += 50) {
        clock.advance(50);
        for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r));
      }
    },
  };
}

const clean = (wb: Workbench): BurrowAction => ({
  t: "build.result",
  result: {
    mode: "play",
    key: "a".repeat(64),
    ok: true,
    diagnostics: [],
    counts: { errors: 0, warnings: 0 },
    truncated: false,
    durationMs: 1,
    dist: { key: "b".repeat(64), bytes: 1 },
  },
  ...(wb ? {} : {}),
});

describe("drive triggers (Z-L1e)", () => {
  it("a build result (a play build here, off the order loop) drives the checks", async () => {
    const h = harness();
    await h.run(200);
    const before = h.log.filter((l) => l.startsWith("drive")).length;
    await h.engine.engineWrite((wb) => [clean(wb)]);
    await h.run(100);
    expect(h.log.filter((l) => l.startsWith("drive")).length).toBeGreaterThan(before);
    h.engine.cancel();
    await h.engine.done;
  });

  it("an order refused at admission (an order.end that no run settles) drives the checks", async () => {
    const h = harness();
    await h.run(200);
    const before = h.log.filter((l) => l.startsWith("drive")).length;
    // An order and its refusal, as the pump journals a refused admission (no run, so no settle).
    await h.engine.engineWrite(() => [
      {
        t: "bot.spawn",
        bot: {
          id: "archivist-1",
          type: "archivist",
          name: "Ash",
          lead: false,
          variant: 0,
          alive: true,
          ordersIssued: 0,
        },
      },
      {
        t: "order.create",
        order: makeOrder({
          id: "o-ref",
          botType: "archivist",
          botId: "archivist-1",
          state: "queued",
        }),
      },
    ]);
    await h.run(100);
    const n = h.engine.workbench()?.seq ?? 0;
    await h.engine.engineWrite(() => [
      {
        t: "order.end",
        orderId: "o-ref",
        to: "failed",
        reason: "refused at admission: no-failing-build",
      },
    ]);
    expect(h.engine.workbench()?.orders["o-ref"]?.state).toBe("failed");
    await h.run(100);
    expect(h.log.filter((l) => l.startsWith("drive")).length).toBeGreaterThan(before);
    // A drive saw the state right after the refusal.
    expect(h.log.some((l) => l.startsWith("drive@") && Number(l.split("@")[1]) > n)).toBe(true);
    h.engine.cancel();
    await h.engine.done;
  });

  it("before a Director turn the engine tries its checks once at that state; a started check spends no turn", async () => {
    let started = false;
    const h = harness({
      // The first drive starts "a check" (a message stands in for its order); later ones find nothing.
      drive: () => {
        if (started) return [];
        started = true;
        return [
          {
            t: "message",
            msg: { from: "engine", to: "director", kind: "result", text: "check started" },
          },
        ];
      },
    });
    await h.run(3_000);
    const firstDirector = h.log.findIndex((l) => l.startsWith("director"));
    expect(firstDirector).toBeGreaterThan(0);
    // A drive ran before the first Director turn, at that very state.
    const seq = h.log[firstDirector]?.split("@")[1];
    expect(h.log.slice(0, firstDirector)).toContain(`drive@${seq}`);
    h.engine.cancel();
    await h.engine.done;
  });
});
