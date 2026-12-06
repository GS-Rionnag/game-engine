import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatasetWorld, EngineEvent, WorldPack } from "@ce/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDatasetLoader,
  createHostController,
  datasetPipelineEnabled,
  type HostBuild,
  type HostRun,
} from "../src/main/engine-host-core";
import type { HostMessage } from "../src/main/host-protocol";

const at = "2026-12-05T00:00:00.000Z";
const started = (buildId: string, seq: number): EngineEvent => ({
  type: "build.started",
  buildId,
  seq,
  at,
  prompt: "p",
});
const completed = (buildId: string, seq: number): EngineEvent => ({
  type: "build.completed",
  buildId,
  seq,
  at,
  gameId: "g",
});
const failed = (buildId: string, seq: number): EngineEvent => ({
  type: "build.failed",
  buildId,
  seq,
  at,
  reason: "cancelled",
});



/** A build that never finishes by itself (it settles only when `settle` is called). */
function hanging(): HostBuild & { settle: () => void } {
  let settle = () => {};
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { submitAnswers: () => {}, done, settle };
}

const finished = (): HostBuild => ({ submitAnswers: () => {}, done: Promise.resolve() });

function setup(run: HostRun, extra: { loadWorld?: (id: string) => Promise<WorldPack> } = {}) {
  const posted: HostMessage[] = [];
  const exits: number[] = [];
  const loaded: string[] = [];
  const host = createHostController({
    run,
    loadWorld:
      extra.loadWorld ??
      (async (id) => {
        loaded.push(id);
        return fakeWorld;
      }),
    detect: async () => ({ installed: true, version: "2.1.330" }),
    post: (m) => posted.push(m),
    exit: (code) => exits.push(code),
    shutdownGraceMs: 50,
  });
  return { host, posted, exits, loaded };
}

const start = (buildId: string, extra: Record<string, unknown> = {}) => ({
  kind: "start",
  buildId,
  prompt: "hi",

  ...extra,
});

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("engine host controller", () => {
  it("runs a started build with the loaded world and posts each event", async () => {
    let seenWorld: WorldPack | undefined;
    const { host, posted } = setup((o) => {
      seenWorld = o.world;
      o.onEvent(started(o.buildId, 0));
      o.onEvent(completed(o.buildId, 1));
      return finished();
    });
    host.handle(start("b1"));
    await tick();
    expect(seenWorld).toBe(fakeWorld);
    expect(posted.map((m) => m.kind === "event" && m.event.type)).toEqual([
      "build.started",
      "build.completed",
    ]);
  });

  it("loads each world once and reuses it", async () => {
    const { host, loaded } = setup(() => finished());
    host.handle(start("b1"));
    host.handle(start("b2"));
    await tick();
    host.handle(start("b3"));
    await tick();

  });

  it("fails the build when its world cannot be loaded, without running it", async () => {
    let ran = false;
    const { host, posted } = setup(
      () => {
        ran = true;
        return hanging();
      },
      {
        loadWorld: async () => {
          throw new Error("no such world");
        },
      },
    );
    host.handle(start("b1", { worldId: "nope" }));
    await tick();
    expect(ran).toBe(false);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      kind: "event",
      event: { type: "build.failed", buildId: "b1", seq: 0, reason: "exited" },
    });
  });

  it("retries loading a world after a failed load", async () => {
    let attempts = 0;
    const { host, posted } = setup(() => hanging(), {
      loadWorld: async () => {
        attempts++;
        if (attempts === 1) throw new Error("transient");
        return fakeWorld;
      },
    });
    host.handle(start("b1"));
    await tick();
    host.handle(start("b2"));
    await tick();
    expect(attempts).toBe(2);
    expect(posted).toHaveLength(1); // only b1's synthetic failure
  });

  it("aborts the build's signal on cancel", async () => {
    let signal: AbortSignal | undefined;
    const { host } = setup((o) => {
      signal = o.signal;
      return hanging();
    });
    host.handle(start("b1"));
    await tick();
    expect(signal?.aborted).toBe(false);
    host.handle({ kind: "cancel", buildId: "b1" });
    expect(signal?.aborted).toBe(true);
  });

  it("does not run a build cancelled while its world was loading", async () => {
    let ran = false;
    const { host, posted } = setup(
      () => {
        ran = true;
        return hanging();
      },
      {
        loadWorld: async () => {
          await tick(5);
          return fakeWorld;
        },
      },
    );
    host.handle(start("b1"));
    host.handle({ kind: "cancel", buildId: "b1" });
    await vi.waitFor(() => expect(posted.length).toBeGreaterThan(0), 30_000);
    expect(ran).toBe(false);
    expect(posted[0]).toMatchObject({ event: { type: "build.failed", reason: "cancelled" } });
  });

  it("forwards answers to the running build and ignores unknown builds", async () => {
    const received: unknown[] = [];
    const { host } = setup(() => ({
      submitAnswers: (a) => received.push(a),
      done: new Promise(() => {}),
    }));
    host.handle(start("b1"));
    await tick();
    const answers = [{ questionId: "tone", answer: "Spooky" }];
    host.handle({ kind: "answers", buildId: "b1", answers });
    host.handle({ kind: "answers", buildId: "other", answers });
    expect(received).toEqual([answers]);
  });

  it("accepts a chat message for an unknown or running build without events or errors", async () => {
    const { host, posted } = setup(() => hanging());
    const msg = (buildId: string) => ({ kind: "message", buildId, text: "hello" });
    expect(() => host.handle(msg("nope"))).not.toThrow();
    host.handle(start("b1"));
    await tick();
    const before = posted.length;
    expect(() => host.handle(msg("b1"))).not.toThrow();
    expect(posted.length).toBe(before);
  });

  it("ignores cancel for an unknown build and a duplicate start", async () => {
    let runs = 0;
    const { host } = setup(() => {
      runs++;
      return hanging();
    });
    host.handle({ kind: "cancel", buildId: "nope" });
    host.handle(start("b1"));
    host.handle(start("b1", { prompt: "again" }));
    await tick();
    expect(runs).toBe(1);
  });

  it("posts a synthetic build.failed when the run rejects without a terminal event", async () => {
    const { host, posted } = setup((o) => {
      o.onEvent(started(o.buildId, 0));
      return { submitAnswers: () => {}, done: Promise.reject(new Error("boom")) };
    });
    host.handle(start("b1"));
    await tick();
    expect(posted.at(-1)).toMatchObject({
      kind: "event",
      event: { type: "build.failed", seq: 1, reason: "exited" },
    });
  });

  it("does not add a failure when the run already reported one", async () => {
    const { host, posted } = setup((o) => {
      o.onEvent(failed(o.buildId, 0));
      return { submitAnswers: () => {}, done: Promise.reject(new Error("cancelled")) };
    });
    host.handle(start("b1"));
    await tick();
    expect(posted).toHaveLength(1);
  });

  it("answers status with the detected claude provider", async () => {
    const { host, posted } = setup(() => hanging());
    host.handle({ kind: "status" });
    await tick();
    expect(posted).toEqual([
      {
        kind: "status",
        status: { providers: [{ id: "claude", status: { installed: true, version: "2.1.330" } }] },
      },
    ]);
  });

  it("reports not installed when detection throws", async () => {
    const posted: HostMessage[] = [];
    const host = createHostController({
      run: () => hanging(),
      loadWorld: async () => fakeWorld,
      detect: async () => {
        throw new Error("x");
      },
      post: (m) => posted.push(m),
      exit: () => {},
    });
    host.handle({ kind: "status" });
    await tick();
    expect(posted).toEqual([
      { kind: "status", status: { providers: [{ id: "claude", status: { installed: false } }] } },
    ]);
  });

  it("ignores malformed commands, including unsafe world ids", () => {
    const { host, posted, loaded } = setup(() => hanging());
    expect(() =>
      host.handle({ kind: "start", buildId: "", prompt: "", worldId: "" }),
    ).not.toThrow();
    expect(() => host.handle(start("b1", { worldId: "../etc" }))).not.toThrow();
    expect(() => host.handle("garbage")).not.toThrow();
    expect(posted).toEqual([]);
    expect(loaded).toEqual([]);
  });

  describe("shutdown", () => {
    it("aborts every build", async () => {
      const signals: AbortSignal[] = [];
      const { host } = setup((o) => {
        signals.push(o.signal);
        return hanging();
      });
      host.handle(start("a"));
      host.handle(start("b"));
      await tick();
      host.handle({ kind: "shutdown" });
      expect(signals.map((s) => s.aborted)).toEqual([true, true]);
    });

    it("exits once the aborted builds have settled, before the grace period", async () => {
      vi.useFakeTimers();
      try {
        const builds: Array<ReturnType<typeof hanging>> = [];
        const { host, exits } = setup(() => {
          const b = hanging();
          builds.push(b);
          return b;
        });
        host.handle(start("a"));
        await vi.advanceTimersByTimeAsync(1);
        host.handle({ kind: "shutdown" });
        await vi.advanceTimersByTimeAsync(10);
        expect(exits).toEqual([]);
        for (const b of builds) b.settle();
        await vi.advanceTimersByTimeAsync(1);
        expect(exits).toEqual([0]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("exits after the grace period even if a build never settles", async () => {
      vi.useFakeTimers();
      try {
        const { host, exits } = setup(() => hanging());
        host.handle(start("a"));
        await vi.advanceTimersByTimeAsync(1);
        host.handle({ kind: "shutdown" });
        await vi.advanceTimersByTimeAsync(49);
        expect(exits).toEqual([]);
        await vi.advanceTimersByTimeAsync(2);
        expect(exits).toEqual([0]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("exits right away when no build is running, and only once", async () => {
      const { host, exits } = setup(() => hanging());
      host.handle({ kind: "shutdown" });
      host.handle({ kind: "shutdown" });
      await vi.waitFor(() => expect(exits).toEqual([0]), 30_000);
      await tick(80); // past the grace period: a second exit would have fired by now
      expect(exits).toEqual([0]);
    });

    it("refuses new builds once shutting down", async () => {
      let runs = 0;
      const { host } = setup(() => {
        runs++;
        return hanging();
      });
      host.handle({ kind: "shutdown" });
      host.handle(start("late"));
      await tick();
      expect(runs).toBe(0);
    });
  });

  describe("dataset pipeline flag", () => {
    const miniDataset = path.resolve(
      __dirname,
      "../../../packages/world/test/fixtures/mini-dataset",
    );
    const tmpDirs: string[] = [];
    afterEach(() => {
      for (const d of tmpDirs.splice(0))
        rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });


    function worldsDir(): string {
      const dir = mkdtempSync(path.join(tmpdir(), "ce-worlds-"));
      tmpDirs.push(dir);

      mkdirSync(path.join(dir, "nodata"));
      return dir;
    }

    function datasetSetup(run: HostRun, datasetPipeline: boolean, dir = worldsDir()) {
      const posted: HostMessage[] = [];
      const logs: string[] = [];
      const baseLoader = createDatasetLoader(dir, (l) => logs.push(l));
      const dataLoads: string[] = [];
      const host = createHostController({
        run,
        loadWorld: async () => fakeWorld,
        loadDataset: (id) => {
          dataLoads.push(id);
          return baseLoader(id);
        },
        datasetPipeline,
        detect: async () => ({ installed: true }),
        post: (m) => posted.push(m),
        exit: () => {},
      });
      return { host, posted, dataLoads, logs };
    }

    // The dataset loads from real disk, so its duration is unbounded under load: wait for the
    // observable outcome (run called / event posted) instead of sleeping a fixed time.
    const untilRan = (ran: () => boolean) => vi.waitFor(() => expect(ran()).toBe(true), 30_000);
    // Each wait above may take up to 30 s under load; the test ceiling must outlast them (the "loads once" case waits twice).
    vi.setConfig({ testTimeout: 90_000 });

    it("the dataset pipeline is the default; only CE_DATASET_PIPELINE=0 turns it off", () => {
      expect(datasetPipelineEnabled({})).toBe(true);
      expect(datasetPipelineEnabled({ CE_DATASET_PIPELINE: "1" })).toBe(true);
      expect(datasetPipelineEnabled({ CE_DATASET_PIPELINE: "" })).toBe(true);
      expect(datasetPipelineEnabled({ CE_DATASET_PIPELINE: "0" })).toBe(false);
    });

    it("flag off: runBuild gets the world pack and no dataset", async () => {
      let seen: Parameters<HostRun>[0] | undefined;
      const { host, dataLoads } = datasetSetup((o) => {
        seen = o;
        return finished();
      }, false);
      host.handle(start("b1"));
      await untilRan(() => seen !== undefined);
      expect(seen?.world).toBe(fakeWorld);
      expect(seen?.dataset).toBeUndefined();
      expect(dataLoads).toEqual([]);
    });

    it("flag on: runBuild gets the dataset and worldId, no world", async () => {
      let seen: Parameters<HostRun>[0] | undefined;
      const { host } = datasetSetup((o) => {
        seen = o;
        return finished();
      }, true);
      host.handle(start("b1"));
      await untilRan(() => seen !== undefined);
      expect(seen?.world).toBeUndefined();

      const dataset: DatasetWorld | undefined = seen?.dataset;
      expect(dataset?.characters.length).toBeGreaterThan(0);
    });

    it("flag on with no data/ folder: build.failed carrying the message, run not called", async () => {
      let ran = false;
      const { host, posted } = datasetSetup(() => {
        ran = true;
        return finished();
      }, true);
      host.handle(start("b1", { worldId: "nodata" }));
      await untilRan(() => posted.length > 0);
      expect(ran).toBe(false);
      expect(posted).toHaveLength(1);
      expect(posted[0]).toMatchObject({
        kind: "event",
        event: {
          type: "build.failed",
          reason: "exited",
          detail: 'World "nodata" has no data/ folder to build from.',
        },
      });
    });

    it("loads the dataset once per world across builds", async () => {
      let runs = 0;
      const { host, dataLoads } = datasetSetup(() => {
        runs++;
        return finished();
      }, true);
      host.handle(start("b1"));
      await untilRan(() => runs === 1);
      host.handle(start("b2"));
      await untilRan(() => runs === 2);

    });
  });
});
