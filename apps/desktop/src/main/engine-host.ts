// Entry of the Electron utilityProcess that runs the engine (built as its own bundle).
import path from "node:path";
import { ClaudeProvider, runBuild } from "@ce/engine";
import { loadWorldPack } from "@ce/world";
import { createDatasetLoader, createHostController } from "./engine-host-core";

const port = process.parentPort;
if (!port) throw new Error("engine-host must run as an Electron utilityProcess");

// Main resolves the worlds directory and hands it over; the host never guesses paths.
const worldsDir = process.env.CE_WORLDS_DIR;
if (!worldsDir) throw new Error("engine-host needs CE_WORLDS_DIR");

// Main resolves where finished games are saved (userData/games); same hand-over as the worlds.
const gamesDir = process.env.CE_GAMES_DIR;
if (!gamesDir) throw new Error("engine-host needs CE_GAMES_DIR");

// Dataset pipeline switch (WO11.A3j): builds read `<world>/data/` instead of the legacy world pack.
// Like CE_CLAUDE_PATH it is an inherited env var and is not gated by app.isPackaged (main forwards
// process.env unchanged); it goes away when a later order flips the default.
const datasetPipeline = process.env.CE_DATASET_PIPELINE === "1";

const provider = new ClaudeProvider();
const host = createHostController({
  run: (options) => runBuild({ ...options, provider, gamesDir }),
  // The id was validated as a safe slug (host-protocol WorldId) before it reaches this point.
  loadWorld: (worldId) => loadWorldPack(path.join(worldsDir, worldId)),
  loadDataset: createDatasetLoader(worldsDir),
  datasetPipeline,
  detect: () => provider.detect(),
  post: (message) => port.postMessage(message),
  exit: (code) => process.exit(code),
});

port.on("message", (event) => host.handle(event.data));
