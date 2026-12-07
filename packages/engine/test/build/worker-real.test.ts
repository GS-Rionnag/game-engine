import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { BUILD_INTERNAL_MESSAGE } from "../../src/build/build-check";
import { esbuildPin } from "../../src/build/esbuild-service";
import {
  type BuildWorkerClient,
  createBuildWorkerClient,
  nodeWorkers,
} from "../../src/build/worker-client";
import {
  canvasKit,
  devEsbuildBinary,
  fixtureManifest,
  game,
  project,
  STARTER_CONTROLS,
  starterFiles,
} from "./helpers";

/**
 * Real `worker_threads` workers (the TS entry through tsx's loader; the app ships the bundled worker). This file
 * starts no esbuild of its own, so every esbuild child of this process belongs to a worker under test.
 */

const ENTRY = new URL("../../src/build/worker.ts", import.meta.url);
const spawn = nodeWorkers(ENTRY, { execArgv: ["--import", "tsx"] });
const pin = () => esbuildPin(fixtureManifest(), devEsbuildBinary());

/** esbuild processes whose parent is this process. */
function esbuildChildren(): number[] {
  if (process.platform === "win32") {
    const out = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid} AND Name='esbuild.exe'" | ForEach-Object { $_.ProcessId }`,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    return out
      .split(/\s+/)
      .filter((s) => /^\d+$/.test(s))
      .map(Number);
  }
  try {
    const out = execFileSync("ps", ["-o", "pid=,comm=", "--ppid", String(process.pid)], {
      encoding: "utf8",
    });
    return out
      .split("\n")
      .filter((l) => /esbuild/.test(l))
      .map((l) => Number.parseInt(l, 10));
  } catch {
    return [];
  }
}

const starter = async () =>
  project(await starterFiles(), { game: game({ controls: STARTER_CONTROLS }) });

let clients: BuildWorkerClient[] = [];
const make = (o: { restartHeapBytes?: number; maxOldGenerationSizeMb?: number } = {}) => {
  const c = createBuildWorkerClient({ spawn, pin: pin(), kit: canvasKit, ...o });
  clients.push(c);
  return c;
};
afterEach(async () => {
  await Promise.all(clients.map((c) => c.close()));
  clients = [];
});

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("build worker (real worker_threads)", () => {
  it("builds the Canvas template; restarts past the heap cap with a fresh worker", async () => {
    const c = make({ restartHeapBytes: 1 }); // every job reports more than 1 byte of heap
    const v = await starter();
    const a = await c.build(v, { mode: "test", purpose: "gate" });
    expect(a.result.diagnostics).toEqual([]);
    expect(a.dist?.files.get("game.js")?.length).toBeGreaterThan(1000);
    expect(c.stats()).toMatchObject({ starts: 1, running: false });
    const b = await c.build(v, { mode: "play", purpose: "gate" });
    expect(b.result.ok).toBe(true);
    expect(c.stats().starts).toBe(2);
  }, 120_000);

  it("out of memory: one retry on a new worker, then the fixed internal failure", async () => {
    const c = make({ maxOldGenerationSizeMb: 8 });
    const r = await c.build(await starter(), { mode: "test", purpose: "gate" });
    expect(r.result.ok).toBe(false);
    expect(r.result.diagnostics.map((d) => d.message)).toEqual([BUILD_INTERNAL_MESSAGE]);
    expect(c.stats().starts).toBe(2);
  }, 120_000);

  it("a killed esbuild service: the next build runs on a new worker that re-hashed the binary", async () => {
    const c = make();
    const v = await starter();
    expect((await c.build(v, { mode: "test", purpose: "gate" })).result.ok).toBe(true);
    const children = esbuildChildren();
    expect(children.length).toBeGreaterThan(0);
    for (const pid of children) process.kill(pid); // only the esbuild this test's worker started
    await settle(500);
    expect(esbuildChildren()).toEqual([]);
    // esbuild answers "The service is no longer running" → poisoned → a fresh worker (whose first build hashes the
    // binary before importing esbuild) and one retry.
    const again = await c.build(v, { mode: "play", purpose: "gate" });
    expect(again.result.diagnostics).toEqual([]);
    expect(again.result.ok).toBe(true);
    expect(c.stats().starts).toBe(2);
    expect(esbuildChildren().length).toBeGreaterThan(0);
  }, 120_000);

  it("terminating a worker mid-build leaves no esbuild child behind", async () => {
    const c = make();
    const v = await starter();
    expect((await c.build(v, { mode: "test", purpose: "gate" })).result.ok).toBe(true);
    expect(esbuildChildren().length).toBeGreaterThan(0); // the worker's long-lived esbuild service
    // A heavier second build (a large new module to type-check and bundle), stopped while it runs.
    const big = Array.from(
      { length: 4000 },
      (_, i) => `export function f${i}(a: number): number { return a * ${i}; }`,
    );
    const NL = String.fromCharCode(10);
    const heavy = project(await starterFiles({ "src/game/big.ts": big.join(NL) + NL }), {
      game: game({ controls: STARTER_CONTROLS }),
    });
    const ac = new AbortController();
    const p = c.build(heavy, { mode: "play", purpose: "gate", signal: ac.signal });
    await settle(150);
    ac.abort(new Error("stop"));
    await expect(p).rejects.toThrow("stop");
    await settle(2000);
    expect(esbuildChildren()).toEqual([]);
  }, 120_000);
});
