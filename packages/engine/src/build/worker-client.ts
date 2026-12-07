import { Worker } from "node:worker_threads";
import { type BuildMode, foldKey, type Sha256, type StringsReport } from "@ce/contracts";
import type { FileRecord } from "../burrow/types";
import {
  BUILD_INTERNAL_MESSAGE,
  type BuildCheckOutput,
  type BuildPurpose,
  failedBuild,
} from "./build-check";
import type { EsbuildPin } from "./esbuild-service";
import { KIT_CORRUPT_MESSAGE, KitCorruptError, type KitSource } from "./kit";
import {
  createWorkerHandler,
  type JobValue,
  type KitSnapshot,
  kitSnapshot,
  type WorkerDeps,
  type WorkerInit,
  type WorkerJob,
  type WorkerReply,
  type WorkerRequest,
} from "./worker";

/**
 * The build worker's client (Phase W+T §1.34, WO12.T14): the engine host's one door to the worker.
 *
 * - **Lazy, fresh, minimal.** The worker starts on the first job; every start is a new `Worker` (a fresh module
 *   graph, so its first build re-hashes the esbuild binary before importing esbuild) with a minimal `env`
 *   (`SystemRoot`, `SystemDrive`, `TEMP`, `TMP`, `TMPDIR`, `ESBUILD_BINARY_PATH` = the pinned path; esbuild's child
 *   inherits the worker's env) and `resourceLimits: { maxOldGenerationSizeMb: 1536 }`.
 * - **Serial, gate first.** One job at a time; queued engine gate builds run before bots' advisory checks.
 * - **Restarts.** After a job whose reported worker heap (`v8.getHeapStatistics().used_heap_size`) is past 1 GiB the
 *   worker is replaced before the next job. A dead esbuild service (`poisoned`), a worker crash or exit, or
 *   `ERR_WORKER_OUT_OF_MEMORY` → a new worker and **one** retry; a second failure → a failed build with the fixed
 *   internal message. A damaged kit → the fixed kit message, no retry. `build` and `strings` never throw for these.
 * - **No orphans.** Terminating a worker closes the esbuild child's stdin, and esbuild exits on EOF (a real-worker test
 *   asserts no `esbuild.exe` child of the host survives).
 */

const WORKER_LIMITS = {
  maxOldGenerationSizeMb: 1536,
  restartHeapBytes: 1024 * 1024 * 1024,
} as const;

/** The env keys a worker keeps (plus `ESBUILD_BINARY_PATH`, always the pinned path). */
const ENV_KEEP = ["SystemRoot", "SystemDrive", "TEMP", "TMP", "TMPDIR"] as const;

export function minimalEnv(
  pin: EsbuildPin,
  from: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of ENV_KEEP) {
    const v = from[k];
    if (v !== undefined) env[k] = v;
  }
  env.ESBUILD_BINARY_PATH = pin.binaryPath;
  return env;
}

/** The part of a `Worker` the client uses (a real one, or the in-process double). */
export interface WorkerLike {
  postMessage(m: WorkerRequest): void;
  on(event: "message", fn: (r: WorkerReply) => void): unknown;
  on(event: "error", fn: (e: Error) => void): unknown;
  on(event: "exit", fn: (code: number) => void): unknown;
  terminate(): Promise<number>;
}

/** @public */
export interface SpawnOptions {
  env: Record<string, string>;
  resourceLimits: { maxOldGenerationSizeMb: number };
}

export type SpawnWorker = (init: WorkerInit, o: SpawnOptions) => WorkerLike;

/** Real workers from `entry` (the bundled `worker.js` in the app; tests pass the TS source plus a loader). */
export function nodeWorkers(entry: string | URL, o: { execArgv?: string[] } = {}): SpawnWorker {
  return (init, s) =>
    new Worker(entry, {
      workerData: init,
      env: s.env,
      resourceLimits: s.resourceLimits,
      ...(o.execArgv ? { execArgv: o.execArgv } : {}),
      stdout: false,
      stderr: false,
    }) as unknown as WorkerLike;
}

/**
 * The in-process double: the same protocol and handler, run on this thread. `deps(n)` makes the n-th worker's deps
 * (its esbuild loader, heap reading), so tests can make a service die or a heap grow.
 */
export function inProcessWorkers(deps?: (n: number) => WorkerDeps): SpawnWorker {
  let n = 0;
  return (init) => {
    const index = n++;
    const handler = createWorkerHandler(init, deps?.(index));
    const listeners = {
      message: [] as ((r: WorkerReply) => void)[],
      exit: [] as ((c: number) => void)[],
    };
    let dead = false;
    return {
      postMessage(m) {
        if (dead) return;
        if (m.t === "stop") {
          void handler.stop();
          return;
        }
        void handler.handle(m.job, m.id).then((r) => {
          if (!dead) for (const f of listeners.message) f(r);
        });
      },
      on(event: string, fn: never) {
        if (event === "message") listeners.message.push(fn);
        if (event === "exit") listeners.exit.push(fn);
        return undefined;
      },
      async terminate() {
        dead = true;
        for (const f of listeners.exit) f(1);
        return 1;
      },
    } as WorkerLike;
  };
}

/** A project view to build: records plus a verified blob read (the store's `get`). @public */
export interface BuildView {
  files: readonly FileRecord[];
  read(h: Sha256): Promise<Uint8Array>;
}

/** @public */
export type StringsOutcome = { ok: true; report: StringsReport } | { ok: false; message: string };

export interface BuildWorkerClient {
  build(
    view: BuildView,
    o: { mode: BuildMode; purpose: BuildPurpose; signal?: AbortSignal },
  ): Promise<BuildCheckOutput>;
  strings(view: BuildView, o?: { signal?: AbortSignal }): Promise<StringsOutcome>;
  /** Workers started so far, and the live one's thread id when running. */
  stats(): { starts: number; jobs: number; running: boolean };
  close(): Promise<void>;
}

export interface BuildWorkerOptions {
  spawn: SpawnWorker;
  pin: EsbuildPin;
  /** The verified kit (host side); may reject with `KitCorruptError`. */
  kit(): Promise<KitSource>;
  restartHeapBytes?: number;
  maxOldGenerationSizeMb?: number;
  env?: Record<string, string | undefined>;
}

const BUILD_ROOTS: ReadonlySet<string> = new Set(["src", "assets", "sounds"]);
const buildInput = (f: FileRecord): boolean => {
  const k = foldKey(f.path);
  return !f.deleted && (k === "game.json" || BUILD_ROOTS.has(k.split("/")[0] ?? ""));
};

type Crash = { crashed: true; message: string };

interface Pending {
  job: WorkerJob | (() => Promise<WorkerJob>);
  gate: boolean;
  signal: AbortSignal | undefined;
  resolve(v: JobValue | WorkerReply | Crash): void;
}

export function createBuildWorkerClient(o: BuildWorkerOptions): BuildWorkerClient {
  const restartAt = o.restartHeapBytes ?? WORKER_LIMITS.restartHeapBytes;
  const limits = {
    maxOldGenerationSizeMb: o.maxOldGenerationSizeMb ?? WORKER_LIMITS.maxOldGenerationSizeMb,
  };
  let snapshot: Promise<KitSnapshot> | undefined;
  type Live = { w: WorkerLike; onReply?: (r: WorkerReply | Crash) => void };
  let live: Live | undefined;
  let starts = 0;
  let jobs = 0;
  let nextId = 1;
  let busy = false;
  let closed = false;
  const queue: Pending[] = [];

  const kitSnap = (): Promise<KitSnapshot> => {
    snapshot ??= o.kit().then(kitSnapshot);
    // A failed load is retried on the next job (the kit may be repaired).
    snapshot.catch(() => {
      snapshot = undefined;
    });
    return snapshot;
  };

  async function stopWorker(): Promise<void> {
    const cur = live;
    live = undefined;
    if (cur) await cur.w.terminate().catch(() => 0);
  }

  async function worker(): Promise<Live> {
    if (live) return live;
    const kit = await kitSnap();
    const w = o.spawn(
      { ceBuildWorker: 1, pin: o.pin, kit },
      { env: minimalEnv(o.pin, o.env), resourceLimits: limits },
    );
    starts++;
    const entry: Live = { w };
    const crash = (message: string) => {
      if (live === entry) live = undefined;
      entry.onReply?.({ crashed: true, message });
    };
    w.on("message", (r) => entry.onReply?.(r));
    w.on("error", (e) => crash((e as { code?: string }).code ?? "error"));
    w.on("exit", (code) => crash(`exit ${code}`));
    live = entry;
    return entry;
  }

  function send(job: WorkerJob, signal: AbortSignal | undefined): Promise<WorkerReply | Crash> {
    return worker().then(
      (entry) =>
        new Promise<WorkerReply | Crash>((resolve, reject) => {
          const id = nextId++;
          const onAbort = () => {
            entry.onReply = undefined;
            void stopWorker(); // the job is mid-build: only a new worker frees the engine
            reject(signal?.reason ?? new Error("aborted"));
          };
          entry.onReply = (r) => {
            if ("id" in r && r.id !== id) return;
            entry.onReply = undefined;
            signal?.removeEventListener("abort", onAbort);
            resolve(r);
          };
          if (signal?.aborted) return onAbort();
          signal?.addEventListener("abort", onAbort, { once: true });
          entry.w.postMessage({ t: "job", id, job });
        }),
    );
  }

  /** One job with the restart rules; resolves to a value or a fixed failure message. */
  async function run(p: Pending): Promise<{ value: JobValue } | { failure: string }> {
    const job = typeof p.job === "function" ? await p.job() : p.job;
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await send(job, p.signal);
      jobs++;
      if ("crashed" in r) {
        await stopWorker();
        continue;
      }
      if (r.heapUsed > restartAt) await stopWorker();
      if (r.ok) return { value: r.value };
      if (r.error === "kit-corrupt") return { failure: KIT_CORRUPT_MESSAGE };
      if (r.error === "poisoned") {
        await stopWorker();
        continue;
      }
      return { failure: BUILD_INTERNAL_MESSAGE };
    }
    return { failure: BUILD_INTERNAL_MESSAGE };
  }

  function pump(): void {
    if (busy || closed) return;
    const i = queue.findIndex((q) => q.gate);
    const next = queue.splice(Math.max(i, 0), 1)[0]; // the first gate build, else the oldest job
    if (!next) return;
    busy = true;
    run(next)
      .then((r) => next.resolve("value" in r ? r.value : { crashed: true, message: r.failure }))
      .catch((e: unknown) =>
        next.resolve({ crashed: true, message: thrownMessage(e, next.signal) }),
      )
      .finally(() => {
        busy = false;
        pump();
      });
  }

  const ABORTED = "\u0000aborted";
  /**
   * Why a job threw before it got a reply: an abort only when its signal really fired; a damaged kit; anything else
   * (a blob read, a failed spawn) is internal. Never an exception for the caller (B10: `afterOrder` must not throw).
   */
  const thrownMessage = (e: unknown, signal: AbortSignal | undefined): string =>
    signal?.aborted === true
      ? ABORTED
      : e instanceof KitCorruptError
        ? KIT_CORRUPT_MESSAGE
        : BUILD_INTERNAL_MESSAGE;

  function enqueue(
    job: Pending["job"],
    gate: boolean,
    signal: AbortSignal | undefined,
  ): Promise<JobValue | { failure: string }> {
    return new Promise((resolve) => {
      queue.push({
        job,
        gate,
        signal,
        resolve: (v) => resolve("crashed" in v ? { failure: v.message } : (v as JobValue)),
      });
      pump();
    });
  }

  async function payload(view: BuildView) {
    const files = view.files.filter(buildInput).map((f) => ({ ...f }));
    const blobs: Record<Sha256, Uint8Array> = {};
    for (const f of files) blobs[f.hash] ??= await view.read(f.hash);
    return { files, blobs };
  }

  return {
    async build(view, b) {
      const mode = b.purpose === "advisory" ? "test" : b.mode;
      const failed = (message: string) => ({
        result: failedBuild({ files: view.files, mode, purpose: b.purpose }, message),
      });
      if (closed) return failed(BUILD_INTERNAL_MESSAGE);
      const r = await enqueue(
        async () => ({ kind: "build", mode, purpose: b.purpose, ...(await payload(view)) }),
        b.purpose === "gate",
        b.signal,
      );
      if ("failure" in r) {
        if (r.failure === ABORTED) throw b.signal?.reason ?? new Error("aborted");
        return failed(r.failure);
      }
      return r as BuildCheckOutput;
    },
    async strings(view, s = {}) {
      if (closed) return { ok: false, message: BUILD_INTERNAL_MESSAGE };
      const r = await enqueue(
        async () => ({ kind: "strings", ...(await payload(view)) }),
        false,
        s.signal,
      );
      if ("failure" in r) {
        if (r.failure === ABORTED) throw s.signal?.reason ?? new Error("aborted");
        return { ok: false, message: r.failure };
      }
      return { ok: true, report: r as StringsReport };
    },
    stats: () => ({ starts, jobs, running: live !== undefined }),
    async close() {
      closed = true;
      for (const q of queue.splice(0))
        q.resolve({ crashed: true, message: BUILD_INTERNAL_MESSAGE });
      const cur = live;
      if (cur) {
        cur.w.postMessage({ t: "stop" });
        await new Promise((r) => setTimeout(r, 50));
      }
      await stopWorker();
    },
  };
}
