import { execSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The synthetic world the studio hard-codes as its one world (renderer `WORLD_ID`/Studio). */


/**
 * Packages the app with the fixture game kit (which also builds the main/preload/renderer bundles into
 * .vite), and lays out a synthetic worlds dir for the specs: `<tmp>/<world>/data` is a copy of the engine's
 * synthetic canal-town dataset, so the e2e never reads the private `worlds/` data.
 * The path reaches the specs (workers inherit the env) as `CE_E2E_WORLDS_DIR`.
 */
export default function globalSetup(): () => void {
  const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  // The fixture kit (CE_KIT_FLAVOR=fixture): e2e runs in every worktree, the real kit needs a ~300 MB networked
  // install (npm run kit:install), and the fake CLI writes no engine code. The fixture still exercises
  // verify (prePackage) → baked pins → loadKit → the build worker → esbuild (e2e/kit.spec.ts).
  execSync("npx electron-forge package", {
    cwd: desktop,
    stdio: "inherit",
    env: { ...process.env, CE_KIT_FLAVOR: "fixture" },
  });

  const worldsDir = mkdtempSync(path.join(tmpdir(), "ce-e2e-worlds-"));
  const dataset = path.resolve(desktop, "../../packages/engine/test/fixtures/mystery-dataset/data");
  cpSync(dataset, path.join(worldsDir, E2E_WORLD_ID, "data"), { recursive: true });
  process.env.CE_E2E_WORLDS_DIR = worldsDir;
  return () => rmSync(worldsDir, { recursive: true, force: true });
}
