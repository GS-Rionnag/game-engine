import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
const fakeClaude = path.join(repoRoot, "packages/engine/test/fixtures/fake-claude.mjs");

/** The one secret of the run: it must reach the fake CLI's env and nothing else. */
const SENTINEL = "sk-E2E-SENTINEL-123";
const SECRET_NAME = "ANTHROPIC_API_KEY";
const BOT = { name: "E2E Bot", id: "e2e-bot" };
const FIRST_RUN = { name: "Claude Work", id: "claude-work" };

interface TapEntry {
  channel: string;
  body: string;
}
interface DumpLine {
  argv: string[];
  env: Record<string, string>;
}

/**
 * Every launch of this spec gets its own userData and discovery home under the OS temp dir, so the
 * developer's profile is never read or written. The four tests share one app (they build on each
 * other: add → sign in → secret → remove), launched hidden: the window never shows or takes focus.
 */
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
const tempDirs: string[] = [];
let userData = "";
let dumpFile = "";
let triggerFile = "";
/** What the app printed or logged, collected from the start: none of it may hold the secret. */
const consoleLines: string[] = [];
const mainOutput: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function worldsDir(): string {
  const dir = process.env.CE_E2E_WORLDS_DIR;
  if (!dir) throw new Error("CE_E2E_WORLDS_DIR is not set; global-setup.ts creates it");
  return dir;
}

async function expectHidden(): Promise<void> {
  const state = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    return { visible: w.isVisible(), focused: w.isFocused() };
  });
  expect(state).toEqual({ visible: false, focused: false });
}

/**
 * Records, in main, what every IPC handler returns and every event main sends to the renderer, so
 * the test can prove the secret appears in none of them. Electron keeps the `handle` registry in
 * `ipcMain._invokeHandlers`; the test asserts the tap saw traffic, so a changed internal fails loudly.
 */
async function tapIpc(): Promise<void> {
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const log: { channel: string; body: string }[] = [];
    (globalThis as { __ceTap?: typeof log }).__ceTap = log;
    const show = (value: unknown): string => {
      try {
        return JSON.stringify(value) ?? "";
      } catch {
        return String(value);
      }
    };
    type Handler = (...args: unknown[]) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, Handler> })
      ._invokeHandlers;
    if (!handlers) throw new Error("ipcMain._invokeHandlers is gone; update the IPC tap");
    for (const [channel, handler] of [...handlers]) {
      handlers.set(channel, async (...args: unknown[]) => {
        try {
          const result = await handler(...args);
          log.push({ channel, body: show(result) });
          return result;
        } catch (error) {
          log.push({ channel, body: `error: ${String(error)}` });
          throw error;
        }
      });
    }
    for (const win of BrowserWindow.getAllWindows()) {
      const send = win.webContents.send.bind(win.webContents);
      win.webContents.send = (channel: string, ...args: unknown[]) => {
        log.push({ channel: `event:${channel}`, body: show(args) });
        send(channel, ...args);
      };
    }
  });
}

/**
 * Records, in main, every `show` and `focus` of every window (the ones that exist now and any made
 * later), so each test can prove the window stayed hidden and unfocused for its whole run.
 */
async function watchWindowEvents(): Promise<void> {
  await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    const events = { shown: [] as string[], focused: [] as string[] };
    (globalThis as { __ceWindowEvents?: typeof events }).__ceWindowEvents = events;
    const watch = (win: Electron.BrowserWindow): void => {
      win.on("show", () => events.shown.push(`window ${win.id}`));
      win.on("focus", () => events.focused.push(`window ${win.id}`));
    };
    for (const win of BrowserWindow.getAllWindows()) watch(win);
    electronApp.on("browser-window-created", (_event, win) => watch(win));
  });
}

function readWindowEvents(): Promise<{ shown: string[]; focused: string[] }> {
  return app.evaluate(
    () =>
      (globalThis as { __ceWindowEvents?: { shown: string[]; focused: string[] } })
        .__ceWindowEvents ?? { shown: ["watcher missing"], focused: ["watcher missing"] },
  );
}

function readTap(): Promise<TapEntry[]> {
  return app.evaluate(() => (globalThis as { __ceTap?: TapEntry[] }).__ceTap ?? []);
}

function readDump(): DumpLine[] {
  if (!existsSync(dumpFile)) return [];
  return readFileSync(dumpFile, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as DumpLine);
}

/** Every file under `dir` (unreadable ones, held open by Chromium, are skipped). */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else out.push(full);
  }
  return out;
}

const sameDir = (a: string | undefined, b: string): boolean =>
  a !== undefined && path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();

const card = (id: string) => page.getByTestId(`account-card-${id}`);
const managedDir = (id: string): string => path.join(userData, "accounts", id, "claude");

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const home = tempDir("ce-e2e-home-");
  // A signed-in Claude folder in the discovery home: first-run seeding turns it into the first account.
  const work = path.join(home, ".claude_work");
  mkdirSync(work);
  writeFileSync(path.join(work, "settings.json"), "{}");
  writeFileSync(path.join(work, ".fake-signed-in"), "");

  userData = tempDir("ce-e2e-userdata-");
  const files = tempDir("ce-e2e-fake-");
  dumpFile = path.join(files, "auth-calls.jsonl");
  triggerFile = path.join(files, "login-done");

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
      CE_USER_DATA_DIR: userData,
      CE_DISCOVERY_HOME: home,
      CE_CLAUDE_PATH: fakeClaude,
      // The fake appends {argv, env} for every `auth` call (login, status, logout) here.
      FAKE_CLAUDE_AUTH_DUMP_FILE: dumpFile,
      // `auth login` finishes once this file exists: the test creates it when the panel is up.
      FAKE_CLAUDE_AUTH_TRIGGER: triggerFile,
    } as Record<string, string>,
  });
  const child = app.process();
  child.stdout?.on("data", (chunk: Buffer) => mainOutput.push(String(chunk)));
  child.stderr?.on("data", (chunk: Buffer) => mainOutput.push(String(chunk)));
  page = await app.firstWindow();
  page.on("console", (message) => consoleLines.push(message.text()));
  page.on("pageerror", (error) => consoleLines.push(String(error)));
  await watchWindowEvents();
  await expectHidden();
  await tapIpc();
});

test.afterEach(async () => {
  // The app runs hidden: no window was shown or focused at any point of the test.
  expect(await readWindowEvents()).toEqual({ shown: [], focused: [] });
  // The window is `focusable: false`, so `focus` may never fire: the real state must agree too.
  await expectHidden();
});

test.afterAll(async () => {
  // Closing Electron can take a while when the machine is busy: give the hook its own headroom.
  test.setTimeout(60_000);
  await app?.close();
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A file still held by a dying process is not a test failure.
    }
  }
});

test("Ctrl+, opens Settings → Accounts with the first-run account; a new one starts signed out", async () => {
  test.setTimeout(90_000);
  // A hidden window has no OS focus: put keyboard focus on a shell control, as a click would.
  await page.getByTestId("nav-world").focus();
  await page.keyboard.press("Control+,");
  await expect(page.getByTestId("settings-button")).toHaveAttribute("aria-expanded", "true");
  await page.getByTestId("settings-section-accounts").click();
  // First-run seeding finishes before the first list answers.
  await expect(page.getByTestId("accounts-section")).toHaveAttribute("data-phase", "ready", {
    timeout: 45_000,
  });

  const first = card(FIRST_RUN.id);
  await expect(first).toBeVisible();
  await expect(first.getByRole("heading", { name: FIRST_RUN.name })).toBeVisible();
  await expect(first.getByTestId("account-default-badge")).toBeVisible();
  await expect(first.getByTestId("account-status")).toHaveText("Signed in");

  // Add an account whose folder the app makes.
  await page.getByTestId("accounts-add").click();
  const form = page.getByTestId("account-form");
  await form.getByTestId("account-form-name").fill(BOT.name);
  await form.locator("label", { hasText: "Made by the app" }).click();
  await form.getByTestId("account-form-save").click();
  await expect(form).toHaveCount(0);

  const bot = card(BOT.id);
  await expect(bot).toBeVisible();
  await expect(bot.getByTestId("account-status")).toHaveText("Signed out");
  await expect(bot.getByTestId("account-default-badge")).toHaveCount(0);
  await expect(first.getByTestId("account-default-badge")).toBeVisible();
  expect(existsSync(managedDir(BOT.id))).toBe(true);
});

test("signing in through the card flips it to Signed in; Set as default moves the badge", async () => {
  test.setTimeout(90_000);
  const bot = card(BOT.id);
  await bot.getByRole("button", { name: `Sign in to ${BOT.name}` }).click();
  await expect(bot.getByTestId("account-sign-in")).toBeVisible();
  // The fake CLI waits for this file, as the real one waits for the browser.
  writeFileSync(triggerFile, "");
  await expect(bot.getByTestId("account-status")).toHaveText("Signed in", { timeout: 30_000 });

  // The login ran in the account's own folder.
  const login = readDump().find((call) => call.argv[0] === "login");
  expect(login?.argv).toEqual(["login", "--claudeai"]);
  expect(sameDir(login?.env.CLAUDE_CONFIG_DIR, managedDir(BOT.id))).toBe(true);

  await bot.getByRole("button", { name: "Set as default" }).click();
  await expect(bot.getByTestId("account-default-badge")).toBeVisible();
  await expect(card(FIRST_RUN.id).getByTestId("account-default-badge")).toHaveCount(0);
  await expect(page.getByTestId("account-default-badge")).toHaveCount(1);
});

test("a secret env var reaches the fake CLI and appears nowhere else", async () => {
  test.setTimeout(90_000);
  const bot = card(BOT.id);
  await bot.getByRole("button", { name: `Edit ${BOT.name}` }).click();
  const form = page.getByTestId("account-form");
  await expect(form).toHaveAttribute("data-mode", "edit");
  await form.getByRole("button", { name: "Add variable" }).click();
  await form.getByLabel("Variable 1 name", { exact: true }).fill(SECRET_NAME);
  await form.getByLabel("Variable 1 is secret", { exact: true }).check();
  await form.getByLabel("Variable 1 secret value", { exact: true }).fill(SENTINEL);
  await form.getByTestId("account-form-save").click();
  await expect(form).toHaveCount(0);

  // Saved: reopening shows the value as "••• saved", never the value, and it can't be read back.
  await bot.getByRole("button", { name: `Edit ${BOT.name}` }).click();
  const reopened = page.getByTestId("account-form");
  const saved = reopened.getByTestId("env-secret-saved");
  await expect(saved).toBeVisible();
  await expect(saved).toHaveText(/••• saved/);
  await expect(reopened.getByLabel("Variable 1 secret value", { exact: true })).toHaveCount(0);
  await reopened.getByTestId("account-form-cancel").click();
  await expect(reopened).toHaveCount(0);

  // Refresh the account's status: a CLI call that must carry the secret in its env.
  const seen = readDump().length;
  await bot.getByRole("button", { name: `Refresh ${BOT.name}` }).click();
  await expect
    .poll(
      () =>
        readDump()
          .slice(seen)
          .filter((call) => call.argv.join(" ") === "status --json")
          .map((call) => call.env[SECRET_NAME]),
      { timeout: 30_000 },
    )
    .toContain(SENTINEL);
  // Still the account's own folder alongside the secret.
  const refresh = readDump()
    .slice(seen)
    .find((call) => call.argv.join(" ") === "status --json");
  expect(sameDir(refresh?.env.CLAUDE_CONFIG_DIR, managedDir(BOT.id))).toBe(true);
  await expect(bot.getByTestId("account-status")).toHaveText("Signed in");

  // The other account's CLI calls never saw it.
  const strangers = readDump().filter(
    (call) => !sameDir(call.env.CLAUDE_CONFIG_DIR, managedDir(BOT.id)),
  );
  expect(strangers.length).toBeGreaterThan(0);
  for (const call of strangers) expect(call.env[SECRET_NAME]).toBeUndefined();

  // --- the secret appears nowhere it must not ---
  // IPC responses and events: the tap saw real traffic, including the saved-secret marker.
  const tap = await readTap();
  expect(tap.length).toBeGreaterThan(5);
  expect(tap.some((entry) => /status/i.test(entry.channel))).toBe(true);
  expect(tap.some((entry) => entry.body.includes('"hasSecret":true'))).toBe(true);
  expect(tap.filter((entry) => entry.body.includes(SENTINEL))).toEqual([]);
  // The same responses as the renderer gets them.
  const fromRenderer = await page.evaluate(async (id) => {
    const accounts = (
      window as unknown as {
        ce: {
          accounts: {
            list(): Promise<unknown>;
            status(id: string): Promise<unknown>;
          };
        };
      }
    ).ce.accounts;
    return JSON.stringify([await accounts.list(), await accounts.status(id)]);
  }, BOT.id);
  expect(fromRenderer).not.toContain(SENTINEL);
  expect(fromRenderer).toContain('"hasSecret":true');
  // The renderer's DOM and console.
  expect(await page.content()).not.toContain(SENTINEL);
  expect(await page.evaluate(() => document.body.textContent)).not.toContain(SENTINEL);
  expect(consoleLines.join("\n")).not.toContain(SENTINEL);
  // The app's own stdout and stderr.
  expect(mainOutput.join("")).not.toContain(SENTINEL);
  // On disk: settings.json lists the secret by name only, and no file anywhere in userData (the
  // encrypted secrets included) holds the value in the clear.
  const settingsText = readFileSync(path.join(userData, "settings.json"), "utf8");
  expect(settingsText).not.toContain(SENTINEL);
  expect(settingsText).toContain(SECRET_NAME);
  expect(readdirSync(path.join(userData, "secrets"))).toEqual([`${BOT.id}.${SECRET_NAME}.bin`]);
  // Files Chromium holds open can't be read and are skipped, but never the app's own data:
  // settings.json and everything under secrets/ must be read, or the scan proves nothing.
  const skipped: string[] = [];
  for (const file of filesUnder(userData)) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(file);
    } catch (error) {
      const relative = path.relative(userData, file);
      expect(
        relative === "settings.json" || relative.split(path.sep)[0] === "secrets",
        `${relative} could not be read: ${String(error)}`,
      ).toBe(false);
      // Only Chromium's LevelDB/Extension State lock files may be skipped; anything else is named.
      expect(path.basename(file), `${relative} could not be read: ${String(error)}`).toBe("LOCK");
      skipped.push(relative);
      continue;
    }
    expect(bytes.includes(Buffer.from(SENTINEL)), `${file} holds the secret`).toBe(false);
    expect(bytes.includes(Buffer.from(SENTINEL, "utf16le")), `${file} holds the secret`).toBe(
      false,
    );
  }
  console.log(
    `leak scan skipped ${skipped.length} unreadable file(s): ${skipped.join(", ") || "none"}`,
  );
});

test("removing the account with its folder deletes the folder, its secret and the default", async () => {
  test.setTimeout(90_000);
  const bot = card(BOT.id);
  expect(existsSync(managedDir(BOT.id))).toBe(true);
  await bot.getByRole("button", { name: `Remove ${BOT.name}` }).click();
  const confirm = bot.getByTestId("account-remove-confirm");
  await expect(confirm).toBeVisible();
  await confirm.getByLabel("Also delete its folder").check();
  await confirm.getByRole("button", { name: "Remove and delete folder" }).click();
  await expect(bot).toHaveCount(0);

  await expect.poll(() => existsSync(path.join(userData, "accounts", BOT.id))).toBe(false);
  // The main-process delete can land a moment after the card goes away.
  await expect
    .poll(
      () => {
        const secrets = path.join(userData, "secrets");
        return existsSync(secrets) ? readdirSync(secrets) : [];
      },
      { timeout: 10_000 },
    )
    .toEqual([]);
  // The default falls back to the other account.
  await expect(card(FIRST_RUN.id).getByTestId("account-default-badge")).toBeVisible();
  await expect(page.getByTestId("account-default-badge")).toHaveCount(1);
  expect(readFileSync(path.join(userData, "settings.json"), "utf8")).not.toContain(BOT.id);
  await expectHidden();
});
