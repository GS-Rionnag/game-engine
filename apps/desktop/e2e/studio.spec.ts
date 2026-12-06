import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

let app: ElectronApplication | undefined;
/** Per-test temp dirs (userData, the discovery home), removed once the app has closed. */
const tempDirs: string[] = [];
test.afterEach(async () => {
  // Closing Electron can take a while when the machine is busy: give the hook its own headroom.
  test.setTimeout(test.info().timeout + 30_000);
  await app?.close();
  app = undefined;
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A file still held by a dying process is not a test failure.
    }
  }
});

function worldsDir(): string {
  const dir = process.env.CE_E2E_WORLDS_DIR;
  if (!dir) throw new Error("CE_E2E_WORLDS_DIR is not set; global-setup.ts creates it");
  return dir;
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * Launches the app against the synthetic worlds dir and the fake CLI. Every launch gets its own
 * userData and its own discovery home, so a test never reads or writes the developer's profile;
 * `prepareHome` fills that home before the app starts (first-run discovery runs at once).
 */
async function launch(
  env: Record<string, string>,
  prepareHome?: (home: string) => void,
): Promise<{ page: Page }> {
  const home = tempDir("ce-e2e-home-");
  prepareHome?.(home);
  // The developer's own CLAUDE_CONFIG_DIR (any letter case on Windows) must not reach discovery.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "CLAUDE_CONFIG_DIR"),
  );
  app = await electron.launch({
    args: [desktopDir],
    cwd: desktopDir,
    env: {
      ...inherited,
      CE_WORLDS_DIR: worldsDir(),
      CE_HIDDEN: "1",
      CE_WINDOW_SIZE: "1280x800",
      CE_USER_DATA_DIR: tempDir("ce-e2e-userdata-"),
      CE_DISCOVERY_HOME: home,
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
  return { page };
}

const happy = { CE_CLAUDE_PATH: fakeClaude };

test("shows the detected Claude Code version", async () => {
  const { page } = await launch(happy);
  await expect(page.getByTestId("status")).toContainText("2.1.330");
});

test("missing Claude Code is reported as not found", async () => {
  const { page } = await launch({ CE_CLAUDE_PATH: path.join(fixtures, "does-not-exist.mjs") });
  await expect(page.getByTestId("status")).toContainText("not found");
});

test("Ctrl+, opens Settings from the app shell", async () => {
  const { page } = await launch(happy);
  const settings = page.getByTestId("settings-button");
  await expect(settings).toHaveAttribute("aria-expanded", "false");
  // A hidden window has no OS focus: put keyboard focus on a shell control, as a click would.
  await page.getByTestId("nav-world").focus();
  await page.keyboard.press("Control+,");
  await expect(settings).toHaveAttribute("aria-expanded", "true");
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

test("first run lists a signed-in Claude config folder from the home as the default account", async () => {
  const { page } = await launch(happy, (home) => {
    const dir = path.join(home, ".claude_work");
    mkdirSync(dir);
    writeFileSync(path.join(dir, "settings.json"), "{}");
    // The fake CLI reads "signed in" from this marker in CLAUDE_CONFIG_DIR.
    writeFileSync(path.join(dir, ".fake-signed-in"), "");
  });
  type Listing = {
    accounts: { configDir?: string; displayName: string }[];
    defaultAccountId?: string;
  };
  const list = (): Promise<Listing> =>
    page.evaluate(() =>
      (window as unknown as { ce: { accounts: { list(): Promise<Listing> } } }).ce.accounts.list(),
    );
  // First-run seeding runs after startup without blocking the window, so wait for it.
  await expect.poll(async () => (await list()).accounts.length, { timeout: 30_000 }).toBe(1);
  const { accounts, defaultAccountId } = await list();
  const [only] = accounts;
  expect(only?.displayName).toBe("Claude Work");
  expect(path.basename(only?.configDir ?? "")).toBe(".claude_work");
  expect(defaultAccountId).toBe("claude-work");
});
