// Entry of the Electron utilityProcess that runs the engine (built as its own bundle).
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatasetWorld, EngineEvent, ProjectRef } from "@ce/contracts";
import {
  ClaudeProvider,
  createMakeDriver,
  indexDataset,
  type KitSource,
  listGameFiles,
  loadKit,
  loadStudioKit,
  nodeWorkers,
  type PlayPort,
  type PlayWindow,
  PlayWindowError,
  pinDists,
  readCodexUsage,
  readGameFile,
  runStudio,
  type StudioKit,
  StudioMakeScript,
  type StudioRun,
  scriptConfigDir,
  spendByRole,
} from "@ce/engine";
import {
  cardContextFor,
  createDatasetLoader,
  createHostController,
  openStudioCliOut,
  type StudioHostDeps,
  type StudioRunInput,
  studioCliWorldsDir,
  studioLookup,
} from "./engine-host-core";
import { providerOptionsFor } from "./host-provider";
import { BUILD_WORKER_FILE, createKitHost, kitSelfTest } from "./kit-host";
import { createPlayPortClient } from "./play-bridge";
import { runPoolCheck } from "./pool-check";

// The studio kit's lock and role map, baked by vite.main.config.ts (inside the integrity-checked asar): the skill
// files on disk are verified against them, never trusted on their own.
declare const __CE_STUDIO_LOCK__: unknown;
declare const __CE_STUDIO_ROLES__: unknown;

const port = process.parentPort;
if (!port) throw new Error("engine-host must run as an Electron utilityProcess");

// Main resolves the worlds directory and hands it over; the host never guesses paths.
const worldsEnv = process.env.CE_WORLDS_DIR;
if (!worldsEnv) throw new Error("engine-host needs CE_WORLDS_DIR");
const worldsDir: string = worldsEnv;

// Main resolves the kit and the esbuild binary (host-env.ts); the pins come from main's own bundle, never from disk.
const kitDir = process.env.CE_GAME_KIT_DIR;
const esbuildBinary = process.env.ESBUILD_BINARY_PATH;
const gamesDir = process.env.CE_GAMES_DIR;
const studioKitDir = process.env.CE_STUDIO_KIT_DIR;
const workerEntry = path.join(__dirname, BUILD_WORKER_FILE);
const buildWorker =
  kitDir && esbuildBinary
    ? createKitHost({
        kitDir,
        esbuildBinary,
        manifest: __CE_KIT_PINS__,
        spawn: nodeWorkers(workerEntry),
      })
    : undefined;

// Dev/test only (main strips CE_KIT_SELFTEST from a packaged host): one build through the worker; the report goes
// to the JSON file the variable names.
const selfTestReport = process.env.CE_KIT_SELFTEST;
if (selfTestReport && path.isAbsolute(selfTestReport)) {
  const report = (r: object) =>
    writeFileSync(
      selfTestReport,
      JSON.stringify({ ...r, flavor: __CE_KIT_FLAVOR__, workerEntry }),
      "utf8",
    );
  if (!buildWorker) report({ ok: false, error: "no kit dir or esbuild binary" });
  else {
    kitSelfTest(buildWorker, __CE_KIT_PINS__).then(report, (e: unknown) =>
      report({ ok: false, error: e instanceof Error ? e.message : String(e) }),
    );
  }
}

// ── The play port (Q1 transport, R5 wiring) ──────────────────────────────────────────────────────
// The engine's `PlayPort` over the parentPort: main's render pool answers. Every incoming message goes through the
// client first (play results never reach the host protocol). `pinDists` keeps every dist with an open window, so the
// project's GC never removes one under a window (runStudio's `pinnedDists`).
const playClient = createPlayPortClient({
  post: (m) => port.postMessage(m),
  error: (code, message) => new PlayWindowError(code, message),
});
const playPort: PlayPort = {
  open: (d, o) =>
    playClient.port.open(
      { worldId: d.worldId, gameId: d.gameId, distKey: d.distKey },
      { purpose: o.purpose, ...(o.viewport !== undefined ? { viewport: o.viewport } : {}) },
    ) as Promise<PlayWindow>,
};
const pinned = pinDists(playPort);

// Dev/test only (main strips CE_POOL_CHECK from a packaged host): the in-app pool check (R/Q 43a). The first clean test
// build of a studio build opens one pool window on its dist through the host's PlayPort; the report goes to the JSON
// file the variable names; then the host exits WITHOUT closing the window (main must destroy it on the host's exit).
const poolCheckReport = process.env.CE_POOL_CHECK;
let poolCheckStarted = false;

function poolCheckOn(ref: () => ProjectRef | undefined, e: EngineEvent): void {
  if (!poolCheckReport || !path.isAbsolute(poolCheckReport) || poolCheckStarted) return;
  if (e.type !== "build.result" || e.result.mode !== "test" || !e.result.ok) return;
  const r = ref();
  const distKey = e.result.dist?.key;
  if (r === undefined || distKey === undefined) return;
  poolCheckStarted = true;
  void runPoolCheck({ port: pinned, dist: { ...r, distKey }, report: poolCheckReport }).then(() => {
    // Leave the window open: main destroys the pool when the host exits.
    void closeWorker().finally(() => process.exit(0));
  });
}

// ── Studio builds (R2) ───────────────────────────────────────────────────────────────────────────

/** Cached loads that retry after a failure (a repaired kit is picked up by the next build). */
function cached<T>(load: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | undefined;
  return () => {
    p ??= load();
    p.catch(() => {
      p = undefined;
    });
    return p;
  };
}

class NoKitError extends Error {
  constructor() {
    super("studio builds need the game kit, the games folder and the studio kit");
    this.name = "NoKitError";
  }
}

const gameKit = kitDir
  ? cached((): Promise<KitSource> => loadKit(kitDir, __CE_KIT_PINS__))
  : undefined;
const studioKit = studioKitDir
  ? cached(
      (): Promise<StudioKit> =>
        loadStudioKit(studioKitDir, __CE_STUDIO_LOCK__, __CE_STUDIO_ROLES__),
    )
  : undefined;

/** One studio build through `runStudio`, bound to this host's worker, kits and games folder. */
async function startStudio(i: StudioRunInput): Promise<StudioRun> {
  if (!buildWorker || !gameKit || !studioKit || !gamesDir) throw new NoKitError();
  const world: DatasetWorld = i.dataset;
  const { worldSummary, lookup } = studioLookup(world);
  let ref: ProjectRef | undefined = i.ref;
  const run = await runStudio({
    gamesRoot: gamesDir,
    ...(i.ref !== undefined ? { ref: i.ref } : {}),
    worldId: i.worldId,
    prompt: i.prompt,
    ...(i.remixOf !== undefined ? { remixOf: i.remixOf } : {}),
    provider: new ClaudeProvider(providerOptionsFor(i.account)),
    dataset: { index: indexDataset(world), worldSummary, lookup },
    world,
    worker: buildWorker,
    kit: gameKit,
    manifest: __CE_KIT_PINS__,
    studioKit: await studioKit(),
    cards: () => cardContextFor(world),
    settings: {
      crew: i.settings?.crew ?? "medium",
      criticPanel: i.settings?.criticPanel ?? "quick",
      ...(i.settings?.hardCapUsd !== undefined ? { hardCapUsd: i.settings.hardCapUsd } : {}),
    },
    onEvent: (e) => {
      i.onEvent(e);
      poolCheckOn(() => ref, e);
    },
    // The play port (Q2: proof, fuzz, testers, critics), pinned: every dist with an open window is kept by GC (C12).
    play: pinned,
    pinnedDists: () => (ref !== undefined ? pinned.pinned(ref) : []),
    signal: i.signal,
    ...(i.buildId !== "" ? { newBuildId: () => i.buildId } : {}),
    // Kinds and ids only (runStudio logs no content).
    log: (line) => console.warn(`[studio] ${line}`),
  });
  ref = run.ref;
  return run;
}

const studio: StudioHostDeps | undefined =
  buildWorker && gamesDir
    ? {
        run: startStudio,
        readFile: (ref, p, hash) =>
          readGameFile({
            gamesRoot: gamesDir,
            ref,
            path: p,
            ...(hash !== undefined ? { hash } : {}),
          }),
        listFiles: (ref) => listGameFiles({ gamesRoot: gamesDir, ref }),
      }
    : undefined;

const closeWorker = (): Promise<unknown> =>
  Promise.race([
    buildWorker?.close() ?? Promise.resolve(),
    new Promise((r) => setTimeout(r, 1000)),
  ]);

const loadWorld = createDatasetLoader(worldsDir);

const host = createHostController({
  // The id was validated as a safe slug (host-protocol WorldId) before it reaches this point.
  // Builds read `<worldsDir>/<worldId>/data/`; a world without it fails the build with a message.
  loadDataset: loadWorld,
  providerFor: (account) => new ClaudeProvider(providerOptionsFor(account)),
  readCodexUsage: () => readCodexUsage(),
  post: (message) => port.postMessage(message),
  ...(studio !== undefined ? { studio } : {}),
  // The build worker (and its esbuild child) goes first; a stuck close never holds the exit for long.
  exit: (code) => {
    void closeWorker().finally(() => process.exit(code));
  },
});

port.on("message", (event) => {
  if (playClient.handle(event.data)) return;
  // The studio CLI's build is not one of the controller's: a quit stops it here, so it still writes its summary.
  if (cliQuit !== undefined && isShutdown(event.data)) {
    cliQuit();
    return;
  }
  host.handle(event.data);
});

/** The studio CLI's stop on a quit (Z-L1c), while its build runs. */
let cliQuit: (() => void) | undefined;
const isShutdown = (m: unknown): boolean =>
  typeof m === "object" && m !== null && (m as { kind?: unknown }).kind === "shutdown";

// ── The dev CLI (`npm run studio:make -- <script.json>`, B20) ─────────────────────────────────────
// Main strips CE_STUDIO_CLI from a packaged app. One scripted build, its events as JSONL, then the host exits (main
// quits with it). A budget pause stops the run and prints the spend by role; it never raises the cap.
const studioCli = process.env.CE_STUDIO_CLI;
if (studioCli && path.isAbsolute(studioCli)) void runStudioCli(studioCli);

async function runStudioCli(file: string): Promise<void> {
  let code = 1;
  let summary: object = { ok: false };
  try {
    const script = StudioMakeScript.parse(JSON.parse(readFileSync(file, "utf8")));
    const configDir = scriptConfigDir(script, os.homedir());
    // Worlds come only from the CLI's synthetic folder, never the app's worlds dir (studioCliWorldsDir).
    const cliWorlds = studioCliWorldsDir(process.env, worldsDir);
    const world = await createDatasetLoader(cliWorlds)(script.worldId);
    const controller = new AbortController();
    let quit = false;
    cliQuit = () => {
      quit = true;
      controller.abort();
    };
    let outError: Error | undefined;
    // A write error stops the run (the events log is its record) and is reported in the summary.
    const out = await openStudioCliOut(file, script.out, (e) => {
      outError ??= e;
      controller.abort();
    });
    let run: StudioRun | undefined;
    const driver = createMakeDriver(script, {
      answerRound: (n, a) => run?.answerRound(n, a) ?? false,
      approveBrief: (v, e) => run?.approveBrief(v, e) ?? false,
      workbench: () => run?.workbench(),
      cancel: () => controller.abort(),
    });
    run = await startStudio({
      buildId: "",
      worldId: script.worldId,
      prompt: script.prompt,
      account: { accountId: "studio-cli", env: { CLAUDE_CONFIG_DIR: configDir } },
      dataset: world,
      signal: controller.signal,
      settings: {
        hardCapUsd: script.hardCapUsd,
        ...(script.criticPanel !== undefined ? { criticPanel: script.criticPanel } : {}),
      },
      onEvent: (e) => {
        out.write(`${JSON.stringify(e)}\n`);
        driver.onEvent(e);
      },
    });
    const result = await run.done;
    const wb = run.workbench();
    const stop = driver.stopped();
    summary = {
      ok: result.status === "finished",
      status: result.status,
      ...(result.reason !== undefined ? { reason: result.reason } : {}),
      ref: run.ref,
      spentUsd: wb ? Math.round(wb.costUsd * 100) / 100 : 0,
      spendByRole: wb ? spendByRole(wb) : {},
      ...(stop ? { stopped: stop } : {}),
      // The app was asked to quit mid-build (Z-L1c): the run stopped; it did not finish or fail on its own.
      ...(quit ? { quit: true } : {}),
    };
    if (outError) summary = { ...summary, ok: false, error: `events log: ${outError.message}` };
    else out.write(`${JSON.stringify({ summary })}\n`);
    if (!out.destroyed) await new Promise<void>((r) => out.end(r));
    code = result.status === "finished" && !outError ? 0 : 1;
  } catch (e) {
    summary = { ok: false, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
  }
  cliQuit = undefined;
  console.log(JSON.stringify({ studioMake: summary }));
  void closeWorker().finally(() => process.exit(code));
}
