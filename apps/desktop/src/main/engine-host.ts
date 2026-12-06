// Entry of the Electron utilityProcess that runs the engine (built as its own bundle).
import { ClaudeProvider, runBuild } from "@ce/engine";
import { createDatasetLoader, createHostController } from "./engine-host-core";
import { providerOptionsFor } from "./host-provider";

const port = process.parentPort;
if (!port) throw new Error("engine-host must run as an Electron utilityProcess");

// Main resolves the worlds directory and hands it over; the host never guesses paths.
const worldsDir = process.env.CE_WORLDS_DIR;
if (!worldsDir) throw new Error("engine-host needs CE_WORLDS_DIR");

// Main resolves where finished games are saved (userData/games); same hand-over as the worlds.
const gamesDir = process.env.CE_GAMES_DIR;
if (!gamesDir) throw new Error("engine-host needs CE_GAMES_DIR");

const host = createHostController({
  run: ({ account, ...options }) =>
    runBuild({ ...options, provider: new ClaudeProvider(providerOptionsFor(account)), gamesDir }),
  // The id was validated as a safe slug (host-protocol WorldId) before it reaches this point.
  // Builds read `<worldsDir>/<worldId>/data/`; a world without it fails the build with a message.
  loadDataset: createDatasetLoader(worldsDir),
  providerFor: (account) => new ClaudeProvider(providerOptionsFor(account)),
  post: (message) => port.postMessage(message),
  exit: (code) => process.exit(code),
});

port.on("message", (event) => host.handle(event.data));
