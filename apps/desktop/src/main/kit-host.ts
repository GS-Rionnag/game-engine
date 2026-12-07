import { createHash } from "node:crypto";
import {
  type BuildView,
  type BuildWorkerClient,
  createBuildWorkerClient,
  esbuildPin,
  type KitManifest,
  loadKit,
  type SpawnWorker,
} from "@ce/engine";

/**
 * The engine host's game-kit wiring (Phase W+T WT): one lazy build worker over the verified kit.
 *
 * - The worker is its own bundle next to the host's (`.vite/build/build-worker.cjs`, inside the asar when packaged).
 * - The kit is loaded from `CE_GAME_KIT_DIR` and verified against the manifest **baked into main**
 *   (`__CE_KIT_PINS__`); the esbuild binary at `ESBUILD_BINARY_PATH` is hashed against the same manifest's
 *   per-target pin inside the worker, before its one `import("esbuild")`.
 * - Nothing starts until the first job.
 */

/** The worker bundle's file name, next to the engine host's own bundle. */
export const BUILD_WORKER_FILE = "build-worker.cjs";

export interface KitHostOptions {
  kitDir: string;
  esbuildBinary: string;
  manifest: KitManifest;
  spawn: SpawnWorker;
}

export function createKitHost(o: KitHostOptions): BuildWorkerClient {
  return createBuildWorkerClient({
    spawn: o.spawn,
    pin: esbuildPin(o.manifest, o.esbuildBinary),
    kit: () => loadKit(o.kitDir, o.manifest),
  });
}

const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** A minimal Canvas game (its own main, rules and world module): the kit supplies `src/ce/**`. */
function selfTestView(templateVersion: string): BuildView {
  const game = {
    schema: 1,
    gameId: "kit-self-test-20261206-abc123",
    worldId: "synthetic",
    title: "Kit self-test",
    engine: "canvas",
    engineVersion: "template-1",
    physics: "none",
    template: { id: "canvas", version: templateVersion },
    viewport: { width: 640, height: 360 },
    controls: { pointer: false, actions: [{ id: "go", label: "Go", keys: ["Space"] }] },
    testerApi: 1,
    winCheck: { module: "src/game/rules.ts", export: "won", summary: "Ten ticks pass" },
    art: { sources: ["code"] },
    sound: { sources: ["procedural"] },
    briefVersion: 1,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
  };
  const text: Record<string, string> = {
    "game.json": JSON.stringify(game),
    // The shape `renderWorldModule` generates (the real runtime imports its three types), with no entities.
    "src/ce/world-data.ts": [
      "export interface WorldEntity {",
      "  readonly type: string;",
      "  readonly name: string;",
      "  readonly summary: string;",
      "}",
      "export interface WorldRelation {",
      "  readonly from: string;",
      "  readonly type: string;",
      "  readonly to: string;",
      "}",
      "export interface WorldData {",
      "  readonly v: 1;",
      "  readonly entities: { readonly [slug: string]: WorldEntity };",
      "  readonly relations: readonly WorldRelation[];",
      "}",
      "export const WORLD = { v: 1, entities: {}, relations: [] } as const satisfies WorldData;",
      "",
    ].join("\n"),
    "src/game/rules.ts":
      "export function won(sim: { x: number }): boolean {\n  return sim.x >= 10;\n}\n",
    "src/main.ts": [
      'import { defineGame } from "./ce/index";',
      "",
      "defineGame({",
      "  init: () => ({ x: 0 }),",
      "  update(s: { x: number }) {",
      "    s.x += 1;",
      "  },",
      "});",
      "",
    ].join("\n"),
  };
  const blobs = new Map<string, Uint8Array>();
  const files = Object.entries(text).map(([path, t]) => {
    const bytes = new TextEncoder().encode(t);
    const hash = sha256(bytes);
    blobs.set(hash, bytes);
    const by = path === "game.json" || path.startsWith("src/ce/") ? "engine" : "coder-1";
    return { path, hash, bytes: bytes.length, version: 1, by };
  });
  return {
    files,
    read: async (h) => {
      const b = blobs.get(h);
      if (!b) throw new Error("no such blob");
      return b;
    },
  };
}

export interface KitSelfTest {
  ok: boolean;
  scripts: string[];
  diagnostics: string[];
  workerStarts: number;
  ms: number;
}

/**
 * Dev/test only (`CE_KIT_SELFTEST=<report file>`, stripped from a packaged host's env): one gate build through the worker,
 * so the packaged-layout e2e can prove the worker bundle loads from inside the asar and builds with the kit.
 */
export async function kitSelfTest(
  client: BuildWorkerClient,
  manifest: KitManifest,
): Promise<KitSelfTest> {
  const t0 = performance.now();
  const out = await client.build(selfTestView(manifest.templateVersion), {
    mode: "test",
    purpose: "gate",
  });
  return {
    ok: out.result.ok,
    scripts: out.dist?.scripts ?? [],
    diagnostics: out.result.diagnostics
      .slice(0, 10)
      .map((d) => `${d.source} ${d.file ?? "-"}:${d.line ?? 0} ${d.message}`),
    workerStarts: client.stats().starts,
    ms: Math.round(performance.now() - t0),
  };
}
