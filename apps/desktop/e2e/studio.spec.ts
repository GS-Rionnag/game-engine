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
// The dataset-pipeline stage fixtures, recorded from a real build over the synthetic canal-town world
// (packages/engine/test/fixtures/mystery-dataset). Global setup copies that dataset into a temp worlds dir.
const stageFixtures = path.join(fixtures, "stages-dataset");
const GAME_TITLE = "The Tidekey Goes Dark";
const PROMPT = "a detective game where someone stole the town's heirloom key";
// The studio's one world id; the synthetic dataset is laid out under it (see global-setup.ts).

const CULPRIT_NAME = "Dorrit Marsh";
/** Engine stage ids behind the six stage rows (tester + canon make up the checks row). */
const STAGES = ["director", "lorekeeper", "designer", "writer", "builder", "tester", "canon"];

let app: ElectronApplication | undefined;
let tmp: string;

test.beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "ce-e2e-"));
});

test.afterEach(async () => {
  // Closing Electron can take a while when the machine is busy: give the hook its own headroom.
  test.setTimeout(test.info().timeout + 30_000);
  await app?.close();
  app = undefined;
  rmSync(tmp, { recursive: true, force: true });
});

function worldsDir(): string {
  const dir = process.env.CE_E2E_WORLDS_DIR;
  if (!dir) throw new Error("CE_E2E_WORLDS_DIR is not set; global-setup.ts creates it");
  return dir;
}

/** Launches the app against the synthetic worlds dir, a temp games dir and the per-stage fake CLI. */
async function launch(env: Record<string, string>): Promise<{ page: Page; gamesDir: string }> {
  const gamesDir = path.join(tmp, "games");
  app = await electron.launch({
    args: [desktopDir],
    cwd: desktopDir,
    env: {
      ...process.env,
      CE_WORLDS_DIR: worldsDir(),
      CE_GAMES_DIR: gamesDir,
      CE_HIDDEN: "1",
      CE_WINDOW_SIZE: "1280x800",
      ...env,
    } as Record<string, string>,
  });
  const page = await app.firstWindow();
  // Hidden mode: the window must never be visible or focused at the OS level.
  const state = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    return { visible: w.isVisible(), focused: w.isFocused() };
  });
  expect(state).toEqual({ visible: false, focused: false });
  return { page, gamesDir };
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
  await startBuild(page, PROMPT);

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
  const worldDir = path.join(gamesDir, WORLD_ID);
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
  await startBuild(first.page, PROMPT);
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
  await startBuild(page, PROMPT);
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
  // The failure puts focus on the way out, and from there the prompt takes it back.
  await expect(page.getByRole("button", { name: "Try again" })).toBeFocused();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByLabel("Describe your game")).toBeFocused();

  const pids = readFileSync(pidFile, "utf8").trim().split("\n").map(Number);
  await expect.poll(() => pids.filter(isAlive), { timeout: 15_000 }).toEqual([]);
  expect(existsSync(path.join(gamesDir, WORLD_ID))).toBe(false);
});

test("missing Claude Code disables Build", async () => {
  const { page } = await launch({ CE_CLAUDE_PATH: path.join(fixtures, "does-not-exist.mjs") });
  await expect(page.getByTestId("status")).toContainText("not found");
  await expect(page.getByLabel("Describe your game")).toBeDisabled();
});

// The synthetic canal-town dataset: structure, plus one known character to prove it is the world on screen.
test("world explorer shows tabs, entries, an overview and clickable relationships", async () => {
  const { page } = await launch(happy);
  await page.getByTestId("nav-world").click();
  await expect(page.getByTestId("world-explorer")).toBeVisible();

  const tabs = page.getByRole("tab");
  await expect(tabs.first()).toBeVisible();
  const tabCount = await tabs.count();
  expect(tabCount).toBeGreaterThanOrEqual(1);
  for (let i = 0; i < tabCount; i++) {
    await tabs.nth(i).click();
    await expect(tabs.nth(i)).toHaveAttribute("aria-selected", "true");
    expect(await page.getByTestId("world-entry").count()).toBeGreaterThanOrEqual(1);
  }

  await page.getByTestId("world-tab-characters").click();
  await expect(page.getByTestId("world-entry").filter({ hasText: "Wren Ostle" })).toHaveCount(1);
  await page.getByTestId("world-entry").first().click();
  const detail = page.getByTestId("entity-detail");
  await expect(detail).toBeVisible();
  await expect(
    detail.locator('[data-testid^="detail-section-"][data-testid$="Overview"]').first(),
  ).toBeVisible();
  await expect(detail.getByTestId("detail-relationships")).toBeVisible();
  const rows = detail.getByTestId("relationship-row");
  expect(await rows.count()).toBeGreaterThanOrEqual(1);

  const before = await detail.getAttribute("data-entity-id");
  await detail.locator('button[data-testid="relationship-row"]').first().click();
  await expect(page.getByTestId("entity-detail")).not.toHaveAttribute(
    "data-entity-id",
    before ?? "",
  );
});

// ---- Play view ---------------------------------------------------------------------------------

/** Builds the fake-CLI game and waits until the player has loaded. */
async function buildPlayable(page: Page): Promise<void> {
  await startBuild(page, PROMPT);
  const questions = page.getByTestId("director-questions");
  await expect(questions).toBeVisible({ timeout: 15_000 });
  // Arriving at the questions puts keyboard focus on the first one.
  await expect(questions.locator("input[type=radio]:checked").first()).toBeFocused();
  await page.getByTestId("submit-answers").click();
  await expect(page.getByTestId("play-title")).toHaveText(GAME_TITLE, { timeout: 60_000 });
  await expect(page.getByTestId("player-wrapper")).toHaveAttribute("data-state", "loaded", {
    timeout: 15_000,
  });
  // A build watched to the end waits on "Play" over the finished board; the reveal then hands over.
  const play = page.getByRole("button", { name: /^Play( the game)?$/ });
  await expect(play).toBeVisible({ timeout: 15_000 });
  await play.click();
  await expect(play).toHaveCount(0, { timeout: 15_000 });
}

type GameWindow = {
  __GAME__?: { state(): { clues: string[]; outcome: string; mode: string } };
};

function gameFrame(page: Page) {
  const frame = page.frames().find((f) => f.url().startsWith("ce-player://"));
  if (!frame) throw new Error("player frame not found");
  return frame;
}

async function resizeWindow(width: number, height: number) {
  // A hidden (off-screen, unfocusable) window over-reports its frame, so setContentSize lands a
  // few px large. Measure the result and correct for the difference.
  await app?.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) return;
      win.setContentSize(w, h);
      const [cw, ch] = win.getContentSize();
      if (cw !== w || ch !== h) win.setContentSize(w - (cw - w), h - (ch - h));
    },
    [width, height] as [number, number],
  );
}

/** Puts keyboard focus inside the game, as a click on it would. */
async function focusGame(page: Page) {
  await page.getByTestId("player-frame").focus();
  await gameFrame(page).locator("#game").focus();
}

/** Walks the open dialogue to its end: Enter on a lone "next" row, else the last numbered choice. */
async function closeDialogue(page: Page) {
  const frame = gameFrame(page);
  for (let i = 0; i < 12; i++) {
    const rows = frame.locator("[data-row]:visible");
    const n = await rows.count();
    if (n === 0) break;
    // The dialogue may have closed since the count: a missing row just means there is nothing left to press.
    const kind = await rows
      .first()
      .getAttribute("data-row", { timeout: 2_000 })
      .catch(() => null);
    if (kind === null) continue;
    await page.keyboard.press(kind === "next" ? "Enter" : String(n));
  }
  await expect(frame.locator("[data-row]:visible")).toHaveCount(0);
}

const keys = async (page: Page, ...names: string[]) => {
  for (const name of names) await page.keyboard.press(name);
};

test("play view fits the window at 1280x800 and 1100x700, and arrow keys never scroll the page", async () => {
  test.setTimeout(90_000);
  const { page } = await launch(happy);
  await buildPlayable(page);
  for (const [w, h] of [
    [1280, 800],
    [1100, 700],
  ] as const) {
    await resizeWindow(w, h);
    await expect.poll(() => page.evaluate(() => window.innerHeight), { timeout: 5_000 }).toBe(h);
    await page.waitForTimeout(250);
    const box = await page.evaluate(() => {
      const f = document.querySelector('[data-testid="player-frame"]')?.getBoundingClientRect();
      return {
        scrollHeight: document.documentElement.scrollHeight,
        innerHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        bottom: f?.bottom ?? 0,
        height: f?.height ?? 0,
      };
    });
    expect(box.scrollHeight, `${w}x${h} page scrolls vertically`).toBeLessThanOrEqual(
      box.innerHeight,
    );
    expect(box.scrollWidth).toBeLessThanOrEqual(box.innerWidth);
    expect(box.bottom).toBeLessThanOrEqual(box.innerHeight);
    // The game is not a thumbnail: it takes most of the window.
    expect(box.height).toBeGreaterThan(box.innerHeight * 0.7);
  }

  await focusGame(page);
  await keys(page, "ArrowDown", "ArrowDown", "ArrowRight", "ArrowLeft", "Space", "PageDown");
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test("Ctrl+, pressed inside the game opens Settings", async () => {
  test.setTimeout(90_000);
  const { page } = await launch(happy);
  await buildPlayable(page);
  await focusGame(page);
  const settings = page.getByTestId("settings-button");
  await expect(settings).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Control+,");
  await expect(settings).toHaveAttribute("aria-expanded", "true");
});

test("a dialogue shows the cited entity and focuses its first choice; a clue toasts once; a wrong accusation names no culprit", async () => {
  test.setTimeout(120_000);
  const { page, gamesDir } = await launch(happy);
  await buildPlayable(page);
  await resizeWindow(1280, 800);
  if (process.env.CE_SHOTS_TAG === "dark") {
    await page.getByTestId("settings-button").click();
    await page.getByTestId("theme-dark").check({ force: true });
    await page.keyboard.press("Escape");
  }
  const frame = gameFrame(page);
  await focusGame(page);

  // The housekeeper (Dorrit Marsh) stands four tiles right of Wren, the player.
  await keys(page, "ArrowRight", "ArrowRight", "ArrowRight", "ArrowRight", "Space");
  const row = frame.locator("[data-row]:visible").first();
  await expect(row).toBeVisible();
  await expect(row).toBeFocused();
  // Asking about the spare keys gets a line that cites the dataset: the card shows the entity's
  // gist as a quote and its "Name · Type" label, not just a slug.
  await keys(page, "1");
  const dialogue = frame.locator('[role="dialog"]').first();
  await expect(dialogue).toContainText("Three generations of Vells");
  await expect(dialogue).toContainText(/“.{12,}”/);
  await expect(dialogue).toContainText(`${CULPRIT_NAME} · Character`);
  await expect(dialogue).not.toContainText("Built on this line");
  if (process.env.CE_SHOTS_DIR) {
    await page.waitForTimeout(700);
    await page.screenshot({
      path: path.join(
        process.env.CE_SHOTS_DIR,
        `fix-play-dialogue-${process.env.CE_SHOTS_TAG ?? "light"}.png`,
      ),
    });
  }

  // Close the dialogue: focus returns to the game, so the arrow keys move the player again.
  await closeDialogue(page);
  await expect(frame.locator("#game")).toBeFocused();

  // Take a clue from Ilse Crane, the witness (from beside Dorrit: left two, down three, face right
  // to Ilse), by asking about the vault and thanking her. One toast, in the game.
  await keys(page, "ArrowLeft", "ArrowLeft", "ArrowDown", "ArrowDown", "ArrowDown");
  await keys(page, "ArrowRight", "ArrowRight", "Space");
  await keys(page, "1", "1");
  const gameToast = frame.getByText(/Added to notebook/);
  await expect(gameToast).toHaveCount(1);
  const clueText = (await gameToast.locator("xpath=..").locator("em").textContent()) ?? "";
  expect(clueText.length).toBeGreaterThan(10);
  await expect(page.getByText(clueText)).toHaveCount(0);
  await closeDialogue(page);
  await expect(frame.locator("#game")).toBeFocused();

  // Accuse someone who did not do it.
  const worldDir = path.join(gamesDir, WORLD_ID);
  const saved = readdirSync(worldDir)[0] as string;
  const bp = JSON.parse(readFileSync(path.join(worldDir, saved, "blueprint.json"), "utf8")) as {
    cast: { characterId: string; role: string }[];
    mystery: { culprit: string; motive: string };
  };
  const suspects = bp.cast.filter((c) => c.role !== "player");
  const wrong = suspects.findIndex((c) => c.characterId !== bp.mystery.culprit);
  await keys(page, "a", String(wrong + 1), "Enter");
  const ending = frame.locator('[role="dialog"]').last();
  await expect(ending).toContainText("That's not who did it.");
  await expect(ending).not.toContainText(CULPRIT_NAME);
  await expect(ending).not.toContainText(bp.mystery.motive.slice(0, 20));
  if (process.env.CE_SHOTS_DIR) {
    await page.waitForTimeout(700);
    await page.screenshot({
      path: path.join(
        process.env.CE_SHOTS_DIR,
        `fix-play-lose-${process.env.CE_SHOTS_TAG ?? "light"}.png`,
      ),
    });
  }

  // Revealing the answer is an explicit opt-in.
  await ending.getByText("Reveal the answer").click();
  await expect(ending).toContainText(CULPRIT_NAME);
  await expect(ending).toContainText(bp.mystery.motive.slice(0, 20));
  await expect(ending.getByText("Try again")).toBeVisible();
});

test("keep investigating resumes the game with its clues and the accuse panel closed", async () => {
  test.setTimeout(120_000);
  const { page } = await launch(happy);
  await buildPlayable(page);
  const frame = gameFrame(page);
  await focusGame(page);
  const state = () => frame.evaluate(() => (window as unknown as GameWindow).__GAME__?.state());
  // Ilse Crane stands two right and three down: ask about the vault and thank her for the clue.
  await keys(page, "ArrowDown", "ArrowDown", "ArrowDown", "ArrowRight", "ArrowRight", "Space");
  await keys(page, "1", "1");
  await expect.poll(async () => (await state())?.clues.length).toBe(1);
  await closeDialogue(page);
  await keys(page, "a", "1", "Enter");
  await expect.poll(async () => (await state())?.outcome).toBe("lost");
  await keys(page, "Enter");
  await expect.poll(async () => (await state())?.outcome).toBe("playing");
  expect((await state())?.mode).toBe("world");
  expect((await state())?.clues.length).toBe(1);
});
