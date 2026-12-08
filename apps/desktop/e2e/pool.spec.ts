import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/**
 * The in-app pool check (R/Q plan 43a), hidden. A studio build seeds the Canvas starter through the real host (fake
 * CLI v2; the Director's runs crash on purpose so the engine's playbook asks and proposes). With `CE_POOL_CHECK` set,
 * the host opens one pool window on the first clean test dist through its own `PlayPort` (main's render pool over the
 * parentPort) and drives it: ready, reset, step(60), state, render, one capture with the marker. Then this spec checks
 * every window stays invisible and unfocused, a navigation or popup from the game is denied, and no window is left
 * once the host exits (main destroys the pool on the host's exit); a game frame that tries to navigate never gets there.
 */

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fakeClaude = path.resolve(desktopDir, "../../packages/engine/test/fixtures/fake-claude.mjs");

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

interface Report {
  phase: "holding" | "failed";
  ok: boolean;
  steps: string[];
  ready?: unknown;
  frameAfterStep?: number;
  stateKind?: string;
  png?: { bytes: number; width: number; height: number; markerOk: boolean };
  errors: string[];
  error?: string;
}

type Win = { id: number; visible: boolean; focused: boolean; main: boolean };
const windows = (a: ElectronApplication): Promise<Win[]> =>
  a.evaluate(({ BrowserWindow }) => {
    const all = BrowserWindow.getAllWindows();
    const main = all.find(
      (w) =>
        w.webContents.getURL().startsWith("ce-app:") || w.webContents.getURL().startsWith("http"),
    );
    return all.map((w) => ({
      id: w.id,
      visible: w.isVisible(),
      focused: w.isFocused(),
      main: w === main,
    }));
  });

/** Answers every round on the round card (Canvas for the engine) and approves the brief. */
async function answerAndApprove(page: Page): Promise<void> {
  const brief = page.getByTestId("brief-sheet");
  const card = page.getByTestId("round-card");
  for (let round = 0; round < 6; round++) {
    await expect(card.or(brief).first()).toBeVisible({ timeout: 90_000 });
    if (await brief.isVisible()) break;
    const n = await card.getAttribute("data-round");
    const questions = card.getByTestId("round-question");
    for (let i = 0; i < (await questions.count()); i++) {
      const q = questions.nth(i);
      if ((await q.getAttribute("data-answered")) === "true") continue;
      if ((await q.getAttribute("data-topic")) === "engine") {
        await q.locator('[data-testid=round-option][data-value="canvas"]').click();
      } else if ((await q.getByTestId("round-text").count()) > 0) {
        await q.getByTestId("round-text").fill("Quiet and moonlit; reach home to win.");
      } else if ((await q.getByTestId("round-you-decide").count()) > 0) {
        await q.getByTestId("round-you-decide").click();
      } else {
        await q.getByTestId("round-option").first().click();
      }
    }
    await card.getByTestId("round-send").click();
    await expect(card.and(page.locator(`[data-round="${n}"]`))).toHaveCount(0, { timeout: 30_000 });
  }
  await brief.getByTestId("brief-approve").click();
}

test("the host's PlayPort drives a hidden pool window on the seeded starter; nothing shows, nothing is left", async () => {
  test.setTimeout(300_000);
  const worlds = process.env.CE_E2E_WORLDS_DIR;
  if (!worlds) throw new Error("CE_E2E_WORLDS_DIR is not set; global-setup.ts creates it");
  const home = tempDir("ce-e2e-home-");
  const dir = path.join(home, ".claude_work");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "settings.json"), "{}");
  writeFileSync(path.join(dir, ".fake-signed-in"), "");
  const report = path.join(tempDir("ce-e2e-pool-"), "pool.json");
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "CLAUDE_CONFIG_DIR"),
  );
  app = await electron.launch({
    args: [desktopDir],
    cwd: desktopDir,
    env: {
      ...inherited,
      CE_WORLDS_DIR: worlds,
      CE_HIDDEN: "1",
      CE_WINDOW_SIZE: "1280x800",
      CE_USER_DATA_DIR: tempDir("ce-e2e-userdata-"),
      CE_DISCOVERY_HOME: home,
      CE_CLAUDE_PATH: fakeClaude,
      CE_GAMES_DIR: tempDir("ce-e2e-games-"),
      CE_POOL_CHECK: report,
      FAKE_CLAUDE_STUDIO: "1",
      // R2's integration bots (the engine test that reaches a clean Canvas build and its play build), not the demo set.
      FAKE_CLAUDE_BOT_DIR: path.resolve(desktopDir, "../../packages/engine/test/studio/bots"),
      FAKE_CLAUDE_BOT_FAULTS: JSON.stringify([{ bot: "director", kind: "crash" }]),
      FAKE_CLAUDE_BOT_STATE: tempDir("ce-e2e-botstate-"),
    } as Record<string, string>,
  });
  const page = await app.firstWindow();
  const before = await windows(app);
  expect(before).toEqual([expect.objectContaining({ visible: false, focused: false })]);

  await page.getByTestId("studio-prompt").fill("A short chase home before the lamps go out");
  await expect(page.getByTestId("studio-start-build")).toBeEnabled({ timeout: 45_000 });
  await page.getByTestId("studio-start-build").click();
  await answerAndApprove(page);

  // The host drove its pool window and holds it open.
  let r: Report | undefined;
  await expect
    .poll(
      () => {
        try {
          r = existsSync(report) ? (JSON.parse(readFileSync(report, "utf8")) as Report) : undefined;
        } catch {
          r = undefined; // mid-write
        }
        return r?.phase;
      },
      { timeout: 180_000, intervals: [250] },
    )
    .toBeDefined();
  expect(r?.error).toBeUndefined();
  expect(r).toMatchObject({ phase: "holding", ok: true });
  expect(r?.steps).toEqual(["open", "ready", "reset", "step", "state", "render", "look"]);
  expect(r?.frameAfterStep).toBeGreaterThanOrEqual(60);
  expect(r?.stateKind).toBe("object");
  expect(r?.png?.bytes).toBeGreaterThan(100);
  expect(r?.png?.width).toBeGreaterThan(0);
  expect(r?.png?.width).toBeLessThanOrEqual(640);
  expect(r?.png?.markerOk).toBe(true);

  // The engine starts its own checks on the clean build (Z-L1b): a tester, the fuzz and the critics open pool windows
  // of their own and close them. Wait until only the pool check's held window is left, for 5 s in a row.
  const shells = () =>
    app?.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().filter((w) =>
          w.webContents.getURL().startsWith("ce-game://shell/"),
        ).length,
    );
  let calm = 0;
  await expect
    .poll(
      async () => {
        calm = (await shells()) === 1 ? calm + 1 : 0;
        return calm;
      },
      { timeout: 150_000, intervals: [1000] },
    )
    .toBeGreaterThanOrEqual(5);

  // Every window, the pool's included, is invisible and unfocused; the main window's focus is unchanged.
  const during = await windows(app);
  expect(during.length).toBeGreaterThanOrEqual(2);
  expect(during.every((w) => !w.visible && !w.focused)).toBe(true);

  // The game tries to open a popup: denied (the window stays, on its game page; no new window).
  const popup = await app.evaluate(async ({ BrowserWindow }) => {
    const pool = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().startsWith("ce-game://shell/"),
    );
    const frame = pool?.webContents.mainFrame.frames[0];
    if (!pool || !frame) return { found: false, before: "", after: "", count: 0 };
    const before = frame.url;
    await frame
      .executeJavaScript('try { window.open("https://example.com/", "_blank"); } catch {} 1')
      .catch(() => 0);
    await new Promise((res) => setTimeout(res, 1000));
    return {
      found: true,
      before,
      after: pool.isDestroyed() ? "" : (pool.webContents.mainFrame.frames[0]?.url ?? ""),
      count: BrowserWindow.getAllWindows().length,
    };
  });
  expect(popup.found).toBe(true);
  expect(popup.after).toBe(popup.before);
  expect(popup.after.startsWith("ce-game://game/")).toBe(true);
  expect(popup.count).toBe(during.length);

  // Release the check: the host exits without closing its window, and main destroys the pool on that exit.
  writeFileSync(`${report}.release`, "");
  await expect
    .poll(async () => (await windows(app as ElectronApplication)).length, { timeout: 30_000 })
    .toBe(1);
  const after = await windows(app);
  expect(after).toEqual([expect.objectContaining({ visible: false, focused: false, main: true })]);

  // A game frame that tries to navigate (the board's, in the main window) never gets a request out, and the app's
  // page stays put. (Chromium may leave its own error page in the frame, which reports the blocked URL as its own.)
  await expect(page.getByTestId("board-game-frame")).toBeVisible({ timeout: 120_000 });
  const nav = await app.evaluate(async ({ BrowserWindow, session }) => {
    const main = BrowserWindow.getAllWindows()[0];
    const frame = main?.webContents.mainFrame.frames.find((f) =>
      f.url.startsWith("ce-game://game/"),
    );
    if (!main || !frame) return { found: false, requests: [] as string[], page: "", count: 0 };
    const requests: string[] = [];
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ["*://ce-escape.test/*"] },
      (d, cb) => {
        requests.push(d.url);
        cb({ cancel: true });
      },
    );
    const appUrl = main.webContents.getURL();
    await frame
      .executeJavaScript(
        'try { window.top.location.href = "https://ce-escape.test/top"; } catch {} try { location.href = "https://ce-escape.test/self"; } catch {} 1',
      )
      .catch(() => 0);
    await new Promise((res) => setTimeout(res, 1500));
    return {
      found: true,
      requests,
      page: main.webContents.getURL() === appUrl ? "same" : main.webContents.getURL(),
      count: BrowserWindow.getAllWindows().length,
    };
  });
  expect(nav).toMatchObject({ found: true, page: "same", count: 1, requests: [] });
});
