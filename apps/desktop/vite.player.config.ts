import { readFileSync } from "node:fs";
import path from "node:path";
import { build, defineConfig, type Plugin } from "vite";

const here = import.meta.dirname;
const frameRoot = path.join(here, "src/player-frame");
// Same place Forge puts renderer output; main serves it via ce-player:// in dev and when packaged.
const outDir = path.join(here, ".vite/renderer/player_frame");
const configFile = path.join(here, "vite.player.config.ts");

/** Lib mode emits only the script, so copy the static frame page next to it. */
function emitFrameHtml(): Plugin {
  return {
    name: "ce:player-frame-html",
    apply: "build",
    buildStart() {
      this.addWatchFile(path.join(frameRoot, "index.html"));
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "index.html",
        source: readFileSync(path.join(frameRoot, "index.html"), "utf8"),
      });
    },
  };
}

type WatchEvent = { code: string; error?: unknown };
type Watcher = { on(e: "event", cb: (ev: WatchEvent) => void): unknown; close(): unknown };

/**
 * Dev: Forge starts a Vite dev server for every renderer entry, but the frame must never come from
 * http://localhost — it is served by the ce-player:// handler with its own CSP. So when the dev
 * server starts, build the real bundle (in watch mode) into the same output directory the
 * packaged app uses, and wait for the first build before Forge launches Electron.
 */
function buildOnServe(): Plugin {
  return {
    name: "ce:player-frame-build-on-serve",
    apply: "serve",
    async configureServer(server) {
      const watcher = (await build({
        configFile,
        mode: "development",
        logLevel: "warn",
        build: { watch: {} },
      })) as unknown as Watcher;
      await new Promise<void>((resolve, reject) => {
        watcher.on("event", (ev) => {
          if (ev.code === "END") resolve();
          else if (ev.code === "ERROR") reject(ev.error);
        });
      });
      server.httpServer?.once("close", () => void watcher.close());
    },
  };
}

export default defineConfig(({ mode }) => ({
  root: frameRoot,
  publicDir: false,
  // Forge's (unused) dev server for this entry must not share or rewrite the main window's
  // optimized-deps cache (both would default to apps/desktop/node_modules/.vite).
  cacheDir: path.join(here, "node_modules/.vite-player-frame"),
  optimizeDeps: { noDiscovery: true, include: [] },
  plugins: [emitFrameHtml(), buildOnServe()],
  define: { "process.env.NODE_ENV": JSON.stringify(mode) },
  build: {
    outDir,
    emptyOutDir: true,
    copyPublicDir: false,
    target: "es2022",
    // One classic IIFE (dynamic imports inlined): see the comment in src/player-frame/index.html.
    lib: {
      entry: path.join(frameRoot, "main.ts"),
      formats: ["iife"],
      name: "cePlayerFrame",
      fileName: () => "player.js",
    },
  },
}));
