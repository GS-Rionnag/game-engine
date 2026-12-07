import v8 from "node:v8";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { type BuildMode, EngineId, type Sha256, type StringsReport } from "@ce/contracts";
import type { KitManifest } from "@ce/game-kit";
import type { FileRecord } from "../burrow/types";
import {
  type BuildCheckOutput,
  type BuildPurpose,
  localBuildTools,
  runBuild,
  viewKey,
} from "./build-check";
import {
  createEsbuildLoader,
  type EsbuildLoader,
  type EsbuildPin,
  EsbuildPoisonedError,
  type EsbuildService,
} from "./esbuild-service";
import { buildFileMap } from "./file-map";
import { projectKey } from "./keys";
import { KitCorruptError, type KitSource } from "./kit";
import { extractStrings } from "./strings";
import { createTypechecker, type Typechecker } from "./typecheck";

/**
 * The build worker (Phase W+T §1.34, WO12.T14): one `worker_threads` worker inside the engine host runs esbuild, the
 * type-check (an LRU of 2 builder programs), the lint and `strings.extract`, so tsc's seconds never block the engine
 * loop or the MCP server. The client (`worker-client.ts`) owns its life: a fresh worker per start, a minimal env,
 * `resourceLimits`, restarts and the one retry.
 *
 * - **Binary pin:** the first job verifies `ESBUILD_BINARY_PATH` against the pin **before** this worker's one
 *   `import("esbuild")` (`esbuild-service.ts`); a new worker re-verifies, since its module graph is fresh.
 * - **Kit bytes:** the host's verified `KitSource` arrives as a snapshot of bytes (`kitSnapshot`), never re-read from
 *   disk here; the d.ts closure was verified by the host before it was sent.
 * - **Replies:** a value, or `poisoned` (the esbuild service died: replace this worker), `kit-corrupt`, or
 *   `internal`. After every job the reply carries `v8.getHeapStatistics().used_heap_size`, the worker's own heap
 *   (`process.memoryUsage()` would measure the whole host), so the client can restart between jobs past its cap.
 * - The worker calls `esbuild.stop()` only at shutdown (`{ t: "stop" }`).
 */

/** The verified kit, as bytes a worker can receive (structured clone). */
export interface KitSnapshot {
  manifest: KitManifest;
  bridge: Uint8Array;
  files: Record<string, Uint8Array>;
  ce: Record<string, Record<string, Uint8Array>>;
  templates: Record<string, Record<string, Uint8Array>>;
  types: Record<string, string>;
}

/** Everything a worker needs from a host-side `KitSource`. Rejects with `KitCorruptError` when the types are damaged. */
export async function kitSnapshot(kit: KitSource): Promise<KitSnapshot> {
  const ce: KitSnapshot["ce"] = {};
  const templates: KitSnapshot["templates"] = {};
  for (const e of EngineId.options) {
    ce[e] = Object.fromEntries(kit.ceFiles(e));
    templates[e] = Object.fromEntries(kit.templateFiles(e));
  }
  const files: Record<string, Uint8Array> = {};
  for (const f of kit.manifest.files) files[f.name] = kit.kitFile(f.name);
  return {
    manifest: kit.manifest,
    bridge: kit.bridge,
    files,
    ce,
    templates,
    types: Object.fromEntries(await kit.types()),
  };
}

/** A `KitSource` over a snapshot (inside the worker). */
export function kitFromSnapshot(s: KitSnapshot): KitSource {
  const types = new Map(Object.entries(s.types));
  return {
    manifest: s.manifest,
    bridge: s.bridge,
    kitFile(name) {
      const b = s.files[name];
      if (!b) throw new Error(`${name} is not a file of this kit`);
      return b;
    },
    ceFiles: (e) => new Map(Object.entries(s.ce[e] ?? {})),
    templateFiles: (e) => new Map(Object.entries(s.templates[e] ?? {})),
    types: async () => types,
  };
}

/** A project view: the records plus the bytes of every blob a build may read. */
export interface ViewPayload {
  files: FileRecord[];
  blobs: Record<Sha256, Uint8Array>;
}

export type WorkerJob =
  | ({ kind: "build"; mode: BuildMode; purpose: BuildPurpose } & ViewPayload)
  | ({ kind: "strings" } & ViewPayload);

export type JobValue = BuildCheckOutput | StringsReport;

export type WorkerFailure = "poisoned" | "kit-corrupt" | "internal";

export type WorkerReply =
  | { id: number; ok: true; value: JobValue; heapUsed: number }
  | { id: number; ok: false; error: WorkerFailure; message: string; heapUsed: number };

export type WorkerRequest = { t: "job"; id: number; job: WorkerJob } | { t: "stop" };

/** What `new Worker(…, { workerData })` carries. */
export interface WorkerInit {
  ceBuildWorker: 1;
  pin: EsbuildPin;
  kit: KitSnapshot;
}

export interface WorkerDeps {
  loader: EsbuildLoader;
  heapUsed(): number;
  typechecker?: Typechecker;
}

const realDeps = (): WorkerDeps => ({
  loader: createEsbuildLoader(),
  heapUsed: () => v8.getHeapStatistics().used_heap_size,
});

function readerOf(blobs: Record<Sha256, Uint8Array>) {
  return async (h: Sha256): Promise<Uint8Array> => {
    const b = blobs[h];
    if (!b) throw new Error(`blob ${h.slice(0, 12)}… was not sent to the build worker`);
    return b;
  };
}

/** The worker's job handler, in-process testable: one esbuild service and one type-checker for its life. */
export function createWorkerHandler(
  init: Pick<WorkerInit, "pin" | "kit">,
  deps: WorkerDeps = realDeps(),
): { handle(job: WorkerJob, id: number): Promise<WorkerReply>; stop(): Promise<void> } {
  const kit = kitFromSnapshot(init.kit);
  const typechecker = deps.typechecker ?? createTypechecker();
  let svc: EsbuildService | undefined;

  async function value(job: WorkerJob): Promise<JobValue> {
    const read = readerOf(job.blobs);
    if (job.kind === "strings") {
      const fm = await buildFileMap({ files: job.files, read, kit });
      const key = fm.game ? projectKey(job.files, fm.game, kit.manifest) : viewKey(job.files);
      return extractStrings(fm.map, key);
    }
    svc ??= await deps.loader.start(init.pin); // hashes the binary before the first import
    return runBuild(
      { files: job.files, read, kit: async () => kit, mode: job.mode, purpose: job.purpose },
      localBuildTools(svc, typechecker),
    );
  }

  return {
    async handle(job, id) {
      try {
        const v = await value(job);
        return { id, ok: true, value: v, heapUsed: deps.heapUsed() };
      } catch (e) {
        const error: WorkerFailure =
          e instanceof EsbuildPoisonedError || svc?.poisoned
            ? "poisoned"
            : e instanceof KitCorruptError
              ? "kit-corrupt"
              : "internal";
        const message = e instanceof Error ? e.message.slice(0, 300) : "unknown error";
        return { id, ok: false, error, message, heapUsed: deps.heapUsed() };
      }
    },
    async stop() {
      await svc?.stop();
    },
  };
}

/** The worker entry: serves jobs one at a time until stopped. */
function serve(): void {
  const port = parentPort;
  const init = workerData as WorkerInit | undefined;
  if (isMainThread || !port || init?.ceBuildWorker !== 1) return;
  const handler = createWorkerHandler(init);
  let chain = Promise.resolve();
  port.on("message", (m: WorkerRequest) => {
    chain = chain.then(async () => {
      if (m.t === "stop") {
        await handler.stop().catch(() => {});
        port.close();
        return;
      }
      port.postMessage(await handler.handle(m.job, m.id));
    });
  });
}

serve();
