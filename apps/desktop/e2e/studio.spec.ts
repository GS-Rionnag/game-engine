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
test.afterEach(async () => {
  // Closing Electron can take a while when the machine is busy: give the hook its own headroom.
  test.setTimeout(test.info().timeout + 30_000);
  await app?.close();
  app = undefined;
});

function worldsDir(): string {
  const dir = process.env.CE_E2E_WORLDS_DIR;
  if (!dir) throw new Error("CE_E2E_WORLDS_DIR is not set; global-setup.ts creates it");
  return dir;
}

/** Launches the app against the synthetic worlds dir and the fake CLI. */
async function launch(env: Record<string, string>): Promise<{ page: Page }> {
  app = await electron.launch({
    args: [desktopDir],
    cwd: desktopDir,
    env: {
      ...process.env,
      CE_WORLDS_DIR: worldsDir(),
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
