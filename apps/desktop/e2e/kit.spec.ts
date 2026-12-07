import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ElectronApplication, _electron as electron, expect, test } from "@playwright/test";

/**
 * The packaged layout's build path (Phase W+T WT): the app.asar that `electron-forge package` produced (global-setup,
 * fixture kit), run by the repo's Electron so Playwright can drive it (the packaged executable's fuses refuse
 * debugger switches). Main, the engine host and the build worker all load from INSIDE the asar; the kit and the
 * esbuild binary come from the package's own resources/ (outside it). The host's kit self-test builds one game
 * through the worker and writes its report to the file `CE_KIT_SELFTEST` names.
 */
const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const resources = path.join(
  desktopDir,
  "out",
  `Character Engine-${process.platform}-${process.arch}`,
  "resources",
);
const asar = path.join(resources, "app.asar");
const esbuild = path.join(
  resources,
  "esbuild-bin",
  process.platform === "win32" ? "esbuild.exe" : "esbuild",
);

let app: ElectronApplication | undefined;
const temp: string[] = [];
test.afterEach(async () => {
  test.setTimeout(test.info().timeout + 30_000);
  await app?.close();
  app = undefined;
  for (const dir of temp.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A file still held by a dying process is not a test failure.
    }
  }
});

const tempDir = (prefix: string) => {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  temp.push(d);
  return d;
};

test("the build worker loads from inside the packaged asar and builds with the shipped kit", async () => {
  test.setTimeout(120_000);
  expect(existsSync(asar), asar).toBe(true);
  expect(existsSync(path.join(resources, "game-kit", "manifest.json"))).toBe(true);
  expect(existsSync(esbuild)).toBe(true);
  const worlds = process.env.CE_E2E_WORLDS_DIR;
  if (!worlds) throw new Error("CE_E2E_WORLDS_DIR is not set; global-setup.ts creates it");
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "CLAUDE_CONFIG_DIR"),
  );
  const reportFile = path.join(tempDir("ce-e2e-selftest-"), "report.json");
  app = await electron.launch({
    args: [asar],
    cwd: desktopDir,
    env: {
      ...inherited,
      CE_WORLDS_DIR: worlds,
      CE_HIDDEN: "1",
      CE_USER_DATA_DIR: tempDir("ce-e2e-userdata-"),
      CE_DISCOVERY_HOME: tempDir("ce-e2e-home-"),
      CE_GAMES_DIR: tempDir("ce-e2e-games-"),
      CE_GAME_KIT_DIR: path.join(resources, "game-kit"),
      ESBUILD_BINARY_PATH: esbuild,
      CE_KIT_SELFTEST: reportFile,
    } as Record<string, string>,
  });
  let line = "";
  await expect
    .poll(
      () => {
        line = existsSync(reportFile) ? readFileSync(reportFile, "utf8") : "";
        try {
          JSON.parse(line);
          return true;
        } catch {
          return false; // not written yet, or mid-write
        }
      },
      { timeout: 90_000, intervals: [250] },
    )
    .toBe(true);
  const report = JSON.parse(line) as {
    ok: boolean;
    flavor: string;
    workerEntry: string;
    scripts: string[];
    diagnostics: string[];
    workerStarts: number;
    error?: string;
  };
  console.log(`kit self-test: ${line}`);
  expect(report.error).toBeUndefined();
  expect(report.flavor).toBe("fixture");
  expect(report.workerEntry.replaceAll("\\", "/")).toContain(
    "/app.asar/.vite/build/build-worker.cjs",
  );
  expect(report.workerStarts).toBe(1);
  expect(report.diagnostics).toEqual([]);
  expect(report.ok).toBe(true);
  expect(report.scripts).toEqual(["ce-bridge.js", "game.js"]);
  // Hidden mode: the window is never visible or focused.
  const state = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    return { visible: w?.isVisible() ?? false, focused: w?.isFocused() ?? false };
  });
  expect(state).toEqual({ visible: false, focused: false });
});
