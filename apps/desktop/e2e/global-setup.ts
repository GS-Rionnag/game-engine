import { execFileSync, execSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The synthetic world the studio hard-codes as its one world (renderer `WORLD_ID`/Studio). */
const E2E_WORLD_ID = "quillbarrow";

/**
 * Packages the app with the engine-free Canvas game kit (which also builds the main/preload/renderer bundles into
 * .vite), and lays out a synthetic worlds dir for the specs: `<tmp>/<world>/data` is a copy of the engine's
 * synthetic canal-town dataset, so the e2e never depends on the bundled `worlds/` data.
 * The path reaches the specs (workers inherit the env) as `CE_E2E_WORLDS_DIR`.
 */
export default function globalSetup(): () => void {
  const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const repo = path.resolve(desktop, "../..");
  // The canvas kit (CE_KIT_FLAVOR=canvas, Phase R F39): the real runtime, bridge and Canvas template with no engine
  // packages, built offline from the workspace in about a second (no `npm run kit:install`, no 300 MB engines), so a
  // studio spec can build a real game in every worktree. It is checked against kit-pins.json's `canvasManifest`; after
  // a change to the runtime, the Canvas template or @ce/contracts' sources, re-pin it with
  // `node tools/game-kit/build.mjs --flavor canvas --update`. It still exercises verify (prePackage) → baked pins →
  // loadKit → the build worker → esbuild (e2e/kit.spec.ts). Forge's preMake refuses it, as it refuses the fixture.
  execFileSync(
    process.execPath,
    [path.join(repo, "tools/game-kit/build.mjs"), "--flavor", "canvas"],
    {
      cwd: repo,
      stdio: "inherit",
    },
  );
  execSync("npx electron-forge package", {
    cwd: desktop,
    stdio: "inherit",
    env: { ...process.env, CE_KIT_FLAVOR: "canvas" },
  });

  const worldsDir = mkdtempSync(path.join(tmpdir(), "ce-e2e-worlds-"));
  const dataset = path.resolve(desktop, "../../packages/engine/test/fixtures/mystery-dataset/data");
  cpSync(dataset, path.join(worldsDir, E2E_WORLD_ID, "data"), { recursive: true });
  process.env.CE_E2E_WORLDS_DIR = worldsDir;
  return () => rmSync(worldsDir, { recursive: true, force: true });
}
