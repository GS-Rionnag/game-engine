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

/** Engine stage ids behind the six stage rows (tester + canon make up the checks row). */
const STAGES = ["director", "lorekeeper", "designer", "writer", "builder", "tester", "canon"];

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
  await page.getByLabel("Describe your game").fill(prompt);
  await page.getByRole("button", { name: "Continue" }).click();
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

  // The stage list gives way to the player the moment the build completes, and the fake CLI
  // finishes in well under a second, so the rows cannot be watched turning "done" here (the
  // renderer's stage rows are covered by test/studio-build-flow.test.ts). The saved build log
  // tells which stages ran and finished.
  await expect(page.getByTestId("play-title")).toHaveText(GAME_TITLE, { timeout: 60_000 });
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

  const log = readFileSync(path.join(worldDir, saved[0] as string, "build-log.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; stage?: string });
  const stagesWith = (type: string) => log.filter((e) => e.type === type).map((e) => e.stage);
  expect(new Set(stagesWith("stage.started"))).toEqual(new Set(STAGES));
  expect(new Set(stagesWith("stage.completed"))).toEqual(new Set(STAGES));
  expect(stagesWith("stage.failed")).toEqual([]);
  expect(log.at(-1)?.type).toBe("build.completed");
});

test("relaunching lists the saved game and opens it in the play view", async () => {
  test.setTimeout(90_000);
  const first = await launch(happy);

  await expect(first.page.getByTestId("director-questions")).toBeVisible({ timeout: 15_000 });
  await first.page.getByTestId("submit-answers").click();
  await expect(first.page.getByTestId("play-title")).toHaveText(GAME_TITLE, { timeout: 60_000 });
  await app?.close();
  app = undefined;

  const { page } = await launch(happy);
  const list = page.getByTestId("games-list");
  await expect(list).toContainText(GAME_TITLE, { timeout: 15_000 });
  await list.getByRole("button").first().click();
  await expect(page.getByTestId("play-title")).toHaveText(GAME_TITLE);
  await expect(page.getByTestId("player-frame")).toBeVisible();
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

  // "Stop build" asks inline before it stops (DESIGN.md 8).
  await page.getByTestId("cancel").click();
  await page.getByTestId("cancel-confirm").click();
  await expect(page.getByTestId("error")).toContainText(/cancelled/i, { timeout: 15_000 });

  const pids = readFileSync(pidFile, "utf8").trim().split("\n").map(Number);
  await expect.poll(() => pids.filter(isAlive), { timeout: 15_000 }).toEqual([]);

});

test("missing Claude Code disables Build", async () => {
  const { page } = await launch({ CE_CLAUDE_PATH: path.join(fixtures, "does-not-exist.mjs") });
  await expect(page.getByTestId("status")).toContainText("not found");
  await expect(page.getByLabel("Describe your game")).toBeDisabled();
});

test("world explorer lists the cast and shows a source quote", async () => {
  const { page } = await launch(happy);
  await page.getByTestId("nav-world").click();
  await expect(page.getByTestId("world-explorer")).toBeVisible();
  expect(await page.getByTestId("world-list").locator("li").count()).toBeGreaterThanOrEqual(20);


  const card = page.getByTestId("source-card").first();
  await expect(card).toBeVisible();
  await expect(card).toContainText(/Chapter \d+ — /);
});
