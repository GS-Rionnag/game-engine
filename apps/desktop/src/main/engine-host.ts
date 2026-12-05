// Entry of the Electron utilityProcess that runs the engine (built as its own bundle).
import { ClaudeProvider, runBuild } from "@ce/engine";
import { createHostController } from "./engine-host-core";

const port = process.parentPort;
if (!port) throw new Error("engine-host must run as an Electron utilityProcess");

const provider = new ClaudeProvider();
const host = createHostController({
  run: (options) => runBuild({ ...options, provider }),
  detect: () => provider.detect(),
  post: (message) => port.postMessage(message),
});

port.on("message", (event) => host.handle(event.data));
