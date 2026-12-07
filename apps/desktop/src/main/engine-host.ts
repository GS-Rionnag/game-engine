// Entry of the Electron utilityProcess that runs the engine (built as its own bundle).
import { writeFileSync } from "node:fs";
import path from "node:path";
import { ClaudeProvider, nodeWorkers, readCodexUsage } from "@ce/engine";
import { createDatasetLoader, createHostController } from "./engine-host-core";
import { providerOptionsFor } from "./host-provider";
import { BUILD_WORKER_FILE, createKitHost, kitSelfTest } from "./kit-host";

const port = process.parentPort;
if (!port) throw new Error("engine-host must run as an Electron utilityProcess");

// Main resolves the worlds directory and hands it over; the host never guesses paths.
const worldsDir = process.env.CE_WORLDS_DIR;
if (!worldsDir) throw new Error("engine-host needs CE_WORLDS_DIR");

// Main resolves the kit and the esbuild binary (host-env.ts); the pins come from main's own bundle, never from disk.
const kitDir = process.env.CE_GAME_KIT_DIR;
const esbuildBinary = process.env.ESBUILD_BINARY_PATH;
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

const host = createHostController({
  // Building is being rebuilt: a started build fails at once (the controller turns the rejection into build.failed).
  run: () => ({
    submitAnswers: () => undefined,
    done: Promise.reject(new Error("Building is being rebuilt.")),
  }),
  // The id was validated as a safe slug (host-protocol WorldId) before it reaches this point.
  // Builds read `<worldsDir>/<worldId>/data/`; a world without it fails the build with a message.
  loadDataset: createDatasetLoader(worldsDir),
  providerFor: (account) => new ClaudeProvider(providerOptionsFor(account)),
  readCodexUsage: () => readCodexUsage(),
  post: (message) => port.postMessage(message),
  // The build worker (and its esbuild child) goes first; a stuck close never holds the exit for long.
  exit: (code) => {
    const closed = buildWorker?.close() ?? Promise.resolve();
    void Promise.race([closed, new Promise((r) => setTimeout(r, 1000))]).finally(() =>
      process.exit(code),
    );
  },
});

port.on("message", (event) => host.handle(event.data));
