import { BuildResult } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { BUILD_INTERNAL_MESSAGE, failedBuild } from "../../src/build/build-check";
import { createEsbuildLoader, type EsbuildApi, esbuildPin } from "../../src/build/esbuild-service";
import { KIT_CORRUPT_MESSAGE, KitCorruptError } from "../../src/build/kit";
import type { WorkerJob, WorkerReply } from "../../src/build/worker";
import {
  createBuildWorkerClient,
  inProcessWorkers,
  minimalEnv,
  type SpawnWorker,
  type WorkerLike,
} from "../../src/build/worker-client";
import {
  canvasKit,
  devEsbuildBinary,
  fixtureKit,
  fixtureManifest,
  game,
  project,
  STARTER_CONTROLS,
  sha,
  starterFiles,
} from "./helpers";

const pin = () => esbuildPin(fixtureManifest(), devEsbuildBinary());
const view = () => project({});
const marker = (text: string) => ({
  result: failedBuild({ files: [], mode: "test", purpose: "gate" }, text),
});

type Script = (n: number, job: WorkerJob, id: number) => WorkerReply | "crash" | "oom" | "hang";

/** A scripted worker: each job's reply (or crash) comes from `script(workerIndex, job, id)`. */
function scripted(script: Script) {
  const seen: { n: number; kind: string; purpose?: string }[] = [];
  const terminated: number[] = [];
  let n = 0;
  const spawn: SpawnWorker = () => {
    const index = n++;
    const on: Record<string, ((x: never) => void)[]> = { message: [], error: [], exit: [] };
    const emit = (ev: string, x: unknown) => {
      for (const f of on[ev] ?? []) f(x as never);
    };
    return {
      postMessage(m) {
        if (m.t !== "job") return;
        seen.push({
          n: index,
          kind: m.job.kind,
          ...(m.job.kind === "build" ? { purpose: m.job.purpose } : {}),
        });
        setTimeout(() => {
          const r = script(index, m.job, m.id);
          if (r === "hang") return;
          if (r === "crash") emit("exit", 1);
          else if (r === "oom") {
            emit("error", Object.assign(new Error("oom"), { code: "ERR_WORKER_OUT_OF_MEMORY" }));
            emit("exit", 1);
          } else emit("message", r);
        }, 1);
      },
      on(ev: string, f: never) {
        on[ev]?.push(f);
        return undefined;
      },
      async terminate() {
        terminated.push(index);
        return 1;
      },
    } as WorkerLike;
  };
  return { spawn, seen, terminated, starts: () => n };
}

const ok = (id: number, text: string, heapUsed = 0): WorkerReply => ({
  id,
  ok: true,
  value: marker(text),
  heapUsed,
});

const client = (spawn: SpawnWorker, extra: { restartHeapBytes?: number } = {}) =>
  createBuildWorkerClient({ spawn, pin: pin(), kit: fixtureKit, ...extra });

const message = (r: { result: BuildResult }) => r.result.diagnostics[0]?.message;

describe("build worker client (scripted workers)", () => {
  it("starts lazily, once, and keeps the worker between jobs under the heap cap", async () => {
    const w = scripted((_n, _j, id) => ok(id, `job ${id}`, 10));
    const c = client(w.spawn);
    expect(c.stats()).toEqual({ starts: 0, jobs: 0, running: false });
    expect(message(await c.build(view(), { mode: "test", purpose: "gate" }))).toBe("job 1");
    expect(message(await c.build(view(), { mode: "test", purpose: "gate" }))).toBe("job 2");
    expect(c.stats()).toEqual({ starts: 1, jobs: 2, running: true });
    await c.close();
  });

  it("restarts between jobs once the reported heap passes the cap", async () => {
    const w = scripted((_n, _j, id) => ok(id, `job ${id}`, id === 1 ? 2_000 : 10));
    const c = client(w.spawn, { restartHeapBytes: 1_000 });
    await c.build(view(), { mode: "test", purpose: "gate" });
    expect(w.terminated).toEqual([0]);
    await c.build(view(), { mode: "test", purpose: "gate" });
    expect(w.seen.map((s) => s.n)).toEqual([0, 1]);
    await c.close();
  });

  it.each([
    ["a crash", "crash"],
    ["out of memory", "oom"],
  ] as const)(
    "%s: a new worker and one retry, then the fixed internal failure",
    async (_n, how) => {
      const once = scripted((n, _j, id) => (n === 0 ? how : ok(id, "second worker")));
      const c1 = client(once.spawn);
      expect(message(await c1.build(view(), { mode: "test", purpose: "gate" }))).toBe(
        "second worker",
      );
      expect(once.starts()).toBe(2);

      const always = scripted(() => how);
      const c2 = client(always.spawn);
      const r = await c2.build(view(), { mode: "play", purpose: "gate" });
      expect(r.result).toMatchObject({ ok: false, mode: "play" });
      expect(message(r)).toBe(BUILD_INTERNAL_MESSAGE);
      expect(BuildResult.safeParse(r.result).success).toBe(true);
      expect(always.starts()).toBe(2); // exactly one retry
      await c1.close();
      await c2.close();
    },
  );

  it("a poisoned esbuild service is retried on a new worker; kit-corrupt and internal are not", async () => {
    const p = scripted((n, _j, id) =>
      n === 0
        ? { id, ok: false, error: "poisoned", message: "The service was stopped", heapUsed: 0 }
        : ok(id, "fresh worker"),
    );
    const c = client(p.spawn);
    expect(message(await c.build(view(), { mode: "test", purpose: "gate" }))).toBe("fresh worker");
    expect(p.terminated).toEqual([0]);

    const k = scripted((_n, _j, id) => ({
      id,
      ok: false,
      error: "kit-corrupt",
      message: "types/x: hash mismatch",
      heapUsed: 0,
    }));
    const ck = client(k.spawn);
    expect(message(await ck.build(view(), { mode: "test", purpose: "gate" }))).toBe(
      KIT_CORRUPT_MESSAGE,
    );
    expect(k.starts()).toBe(1);

    const i = scripted((_n, _j, id) => ({
      id,
      ok: false,
      error: "internal",
      message: "C:/secret/path",
      heapUsed: 0,
    }));
    const ci = client(i.spawn);
    const r = await ci.build(view(), { mode: "test", purpose: "gate" });
    expect(message(r)).toBe(BUILD_INTERNAL_MESSAGE);
    expect(i.starts()).toBe(1);
    await Promise.all([c.close(), ck.close(), ci.close()]);
  });

  it("a damaged kit never starts a worker", async () => {
    const w = scripted((_n, _j, id) => ok(id, "never"));
    const c = createBuildWorkerClient({
      spawn: w.spawn,
      pin: pin(),
      kit: () => Promise.reject(new KitCorruptError(["ce-bridge.js: hash mismatch"])),
    });
    const r = await c.build(view(), { mode: "test", purpose: "gate" });
    expect(message(r)).toBe(KIT_CORRUPT_MESSAGE);
    expect(w.starts()).toBe(0);
  });

  it("runs one job at a time, engine gate builds ahead of queued advisory checks", async () => {
    const w = scripted((_n, j, id) =>
      ok(id, j.kind === "build" ? `${j.purpose} ${id}` : `strings ${id}`),
    );
    const c = client(w.spawn);
    const a1 = c.build(view(), { mode: "test", purpose: "advisory" });
    const a2 = c.build(view(), { mode: "test", purpose: "advisory" });
    const s = c.strings(view());
    const g = c.build(view(), { mode: "play", purpose: "gate" });
    await Promise.all([a1, a2, s, g]);
    expect(w.seen.map((x) => x.purpose ?? x.kind)).toEqual([
      "advisory",
      "gate",
      "advisory",
      "strings",
    ]);
  });

  it("an aborted job terminates the busy worker and rejects; the next job gets a new one", async () => {
    const w = scripted((n, _j, id) => (n === 0 ? "hang" : ok(id, "after abort")));
    const c = client(w.spawn);
    const ac = new AbortController();
    const p = c.build(view(), { mode: "test", purpose: "advisory", signal: ac.signal });
    setTimeout(() => ac.abort(new Error("timeout")), 10);
    await expect(p).rejects.toThrow("timeout");
    expect(w.terminated).toEqual([0]);
    expect(message(await c.build(view(), { mode: "test", purpose: "gate" }))).toBe("after abort");
  });

  it("sends only build inputs, with their bytes", async () => {
    let sent: WorkerJob | undefined;
    const w = scripted((_n, j, id) => {
      sent = j;
      return ok(id, "x");
    });
    const c = client(w.spawn);
    const p = project({ "design.md": "# notes\n", "lore/a.md": "lore\n" });
    await c.build(p, { mode: "test", purpose: "gate" });
    expect(sent?.files.map((f) => f.path).sort()).toEqual([
      "game.json",
      "src/ce/world-data.ts",
      "src/game/rules.ts",
      "src/main.ts",
    ]);
    for (const f of sent?.files ?? [])
      expect(sha(sent?.blobs[f.hash] ?? new Uint8Array())).toBe(f.hash);
  });

  it("keeps only the minimal env, with the pinned binary path", () => {
    const env = minimalEnv(pin(), {
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\t",
      PATH: "C:\\bin",
      ANTHROPIC_API_KEY: "secret",
      ESBUILD_BINARY_PATH: "C:\\evil\\esbuild.exe",
      NODE_OPTIONS: "--require evil",
    });
    expect(env).toEqual({
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\t",
      ESBUILD_BINARY_PATH: devEsbuildBinary(),
    });
  });
});

describe("build worker (in-process double, real handler)", () => {
  it("builds the Canvas template; a dead esbuild service means a new worker that re-hashes the binary", async () => {
    const hashed: number[] = [];
    const dead: EsbuildApi = {
      version: "0.28.2",
      build: () => Promise.reject(new Error("The service was stopped")),
      stop: async () => {},
    } as unknown as EsbuildApi;
    const real = createEsbuildLoader();
    const spawn = inProcessWorkers((n) => ({
      heapUsed: () => 0,
      loader:
        n === 0
          ? createEsbuildLoader({
              hashFile: async (p) => {
                hashed.push(n);
                return (await import("node:crypto"))
                  .createHash("sha256")
                  .update((await import("node:fs")).readFileSync(p))
                  .digest("hex");
              },
              importEsbuild: async () => dead,
              env: {},
            })
          : {
              start: (pinned) => {
                hashed.push(n);
                return real.start(pinned);
              },
            },
    }));
    const c = createBuildWorkerClient({ spawn, pin: pin(), kit: canvasKit });
    const files = project(await starterFiles(), { game: game({ controls: STARTER_CONTROLS }) });
    const r = await c.build(files, { mode: "test", purpose: "gate" });
    expect(r.result.diagnostics).toEqual([]);
    expect(r.result.ok).toBe(true);
    expect(r.dist?.files.get("game.js")?.length).toBeGreaterThan(1000);
    expect(hashed).toEqual([0, 1]); // the second worker verified the binary again before building
    expect(c.stats().starts).toBe(2);

    const s = await c.strings(files);
    expect(s.ok && s.report.strings.map((x) => x.text)).toContain("Goal reached!");
    await c.close();
  }, 60_000);
});

describe("build worker client never throws without an abort (B10)", () => {
  it("a blob read failure is a failed build with the internal message, not an exception", async () => {
    const w = scripted((_n, _j, id) => ok(id, "never"));
    const c = client(w.spawn);
    const broken = {
      ...view(),
      read: () => Promise.reject(new Error("EIO: C:/games/x/blobs/ab/cd")),
    };
    const r = await c.build(broken, { mode: "test", purpose: "gate" });
    expect(r.result.ok).toBe(false);
    expect(message(r)).toBe(BUILD_INTERNAL_MESSAGE);
    expect(BuildResult.safeParse(r.result).success).toBe(true);
    expect(await c.strings(broken)).toEqual({ ok: false, message: BUILD_INTERNAL_MESSAGE });
    // A signal that never fired doesn't turn the failure into an abort either.
    const quiet = new AbortController();
    const q = await c.build(broken, { mode: "test", purpose: "advisory", signal: quiet.signal });
    expect(message(q)).toBe(BUILD_INTERNAL_MESSAGE);
    expect(w.starts()).toBe(0);
    await c.close();
  });

  it("a worker that fails to spawn, or a kit that fails to load, is a failed build", async () => {
    const c = client(() => {
      throw new Error("ERR_WORKER_INIT_FAILED");
    });
    const r = await c.build(view(), { mode: "play", purpose: "gate" });
    expect(r.result).toMatchObject({ ok: false, mode: "play" });
    expect(message(r)).toBe(BUILD_INTERNAL_MESSAGE);

    const w = scripted((_n, _j, id) => ok(id, "never"));
    const k = createBuildWorkerClient({
      spawn: w.spawn,
      pin: pin(),
      kit: () => Promise.reject(new Error("ENOENT kit dir")),
    });
    expect(message(await k.build(view(), { mode: "test", purpose: "gate" }))).toBe(
      BUILD_INTERNAL_MESSAGE,
    );
    expect(w.starts()).toBe(0);
  });
});
