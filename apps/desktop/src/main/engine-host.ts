// Entry of the Electron utilityProcess that runs the engine (built as its own bundle).
import { ClaudeProvider, readCodexUsage } from "@ce/engine";
import { createDatasetLoader, createHostController } from "./engine-host-core";
import { providerOptionsFor } from "./host-provider";

const port = process.parentPort;
if (!port) throw new Error("engine-host must run as an Electron utilityProcess");

// Main resolves the worlds directory and hands it over; the host never guesses paths.
const worldsDir = process.env.CE_WORLDS_DIR;
if (!worldsDir) throw new Error("engine-host needs CE_WORLDS_DIR");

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
  exit: (code) => process.exit(code),
});

port.on("message", (event) => host.handle(event.data));
