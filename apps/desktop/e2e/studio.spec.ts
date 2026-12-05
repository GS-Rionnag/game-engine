import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "@playwright/test";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(desktopDir, "../..");
const fixtures = path.resolve(repoRoot, "packages/engine/test/fixtures");
const fakeClaude = path.join(fixtures, "fake-claude.mjs");
const stageFixtures = path.join(fixtures, "stages");

const STAGES = ["director", "lorekeeper", "designer", "writer", "builder", "checks"] as const;

let app: ElectronApplication | undefined;
let tmp: string;

test.beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "ce-e2e-"));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(tmp, { recursive: true, force: true });
});

/** Launches the app against the real worlds/ packs, a temp games dir and the per-stage fake CLI. */
async function launch(env: Record<string, string>): Promise<{ page: Page; gamesDir: string }> {
  const gamesDir = path.join(tmp, "games");
  app = await electron.launch({
    args: [desktopDir],
    cwd: desktopDir,
    env: {
      ...process.env,
      CE_WORLDS_DIR: path.join(repoRoot, "worlds"),
      CE_GAMES_DIR: gamesDir,
      ...env,
    } as Record<string, string>,
  });
  return { page: await app.firstWindow(), gamesDir };
}

const happy = { CE_CLAUDE_PATH: fakeClaude, FAKE_CLAUDE_FIXTURE_DIR: stageFixtures };

async function startBuild(page: Page, prompt: string) {
  await expect(page.getByTestId("status")).toContainText("2.1.330");
  await page.getByTestId("prompt").fill(prompt);
  await page.getByTestId("build").click();
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("shows the detected Claude Code version", async () => {
  const { page } = await launch(happy);
  await expect(page.getByTestId("status")).toContainText("2.1.330");
});

test("prompt, questions, submit: all six stages finish and the game is playable and saved", async () => {
  test.setTimeout(90_000);
  const { page, gamesDir } = await launch(happy);


  const questions = page.getByTestId("director-questions");
  await expect(questions).toBeVisible({ timeout: 15_000 });
  expect(await questions.locator("fieldset").count()).toBeGreaterThanOrEqual(3);
  await page.getByTestId("submit-answers").click();

  for (const id of STAGES) {
    await expect(page.getByTestId(`stage-${id}`)).toHaveAttribute("data-status", "done", {
      timeout: 60_000,
    });
  }
  await expect(page.getByTestId("play-title")).toHaveText(GAME_TITLE, { timeout: 30_000 });
  await expect(page.getByTestId("player-wrapper")).toHaveAttribute("data-state", "loaded", {
    timeout: 15_000,
  });
  await expect(page.getByTestId("player-frame")).toBeVisible();

  // A saved game folder with a blueprint exists under <games>/<world>/<gameId>/.

  const saved = readdirSync(worldDir);
  expect(saved).toHaveLength(1);
  const blueprintFile = path.join(worldDir, saved[0] as string, "blueprint.json");
  expect(existsSync(blueprintFile)).toBe(true);
  expect(JSON.parse(readFileSync(blueprintFile, "utf8")).meta.title).toBe(GAME_TITLE);
});

test("cancel during a slow stage reports Cancelled and leaves no claude processes or saved game", async () => {
  test.setTimeout(60_000);
  const pidFile = path.join(tmp, "pids.txt");
  const { page, gamesDir } = await launch({
    ...happy,
    FAKE_CLAUDE_SLEEP_MS: "30000",
    FAKE_CLAUDE_SLEEP_STAGE: "lorekeeper",
    FAKE_CLAUDE_PID_FILE: pidFile,
  });

  await expect(page.getByTestId("director-questions")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("submit-answers").click();
  await expect(page.getByTestId("stage-lorekeeper")).toHaveAttribute("data-status", "running", {
    timeout: 15_000,
  });
  // Wait until the slow CLI process has really started before cancelling.
  await expect
    .poll(() => (existsSync(pidFile) ? readFileSync(pidFile, "utf8").trim().split("\n").length : 0))
    .toBeGreaterThanOrEqual(2);

  await page.getByTestId("cancel").click();
  await expect(page.getByTestId("error")).toContainText(/cancelled/i, { timeout: 15_000 });

  const pids = readFileSync(pidFile, "utf8").trim().split("\n").map(Number);
  await expect.poll(() => pids.filter(isAlive), { timeout: 15_000 }).toEqual([]);

});

test("missing Claude Code disables Build", async () => {
  const { page } = await launch({ CE_CLAUDE_PATH: path.join(fixtures, "does-not-exist.mjs") });
  await expect(page.getByTestId("status")).toContainText("not found");
  await page.getByTestId("prompt").fill("anything");
  await expect(page.getByTestId("build")).toBeDisabled();
});
