import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ElectronApplication, _electron as electron, expect, test } from "@playwright/test";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = path.resolve(desktopDir, "../../packages/engine/test/fixtures");

interface Row {
  id: string;
  kind: string;
  label: string;
  usedPercent: number;
}
interface Account {
  provider: string;
  accountId: string;
  label: string;
  plan?: string;
  windows: Row[];
  resetCredits?: number;
  unavailable?: unknown;
  stale?: boolean;
}
interface Snapshot {
  providers: { provider: string; accounts: Account[] }[];
  generatedAt: number;
}

const tempDirs: string[] = [];
let app: ElectronApplication | undefined;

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

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

test("fake CLI numbers reach the renderer through window.ce.usage, and the window never shows or focuses", async () => {
  test.setTimeout(120_000);
  const worlds = process.env.CE_E2E_WORLDS_DIR;
  if (!worlds) throw new Error("CE_E2E_WORLDS_DIR is not set; global-setup.ts creates it");

  // A signed-in Claude folder in the discovery home: first-run seeding turns it into the account.
  const home = tempDir("ce-e2e-home-");
  const work = path.join(home, ".claude_work");
  mkdirSync(work);
  writeFileSync(path.join(work, "settings.json"), "{}");
  writeFileSync(path.join(work, ".fake-signed-in"), "");

  // The developer's own CLAUDE_CONFIG_DIR (any letter case on Windows) must not reach discovery.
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
      CE_CLAUDE_PATH: path.join(fixtures, "fake-claude.mjs"),
      CE_CODEX_PATH: path.join(fixtures, "fake-codex.mjs"),
      FAKE_CLAUDE_USAGE_MODE: "ok",
      FAKE_CODEX_MODE: "ok",
    } as Record<string, string>,
  });

  // Record every show and focus of every window, from before the page loads.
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
  const page = await app.firstWindow();
  // Subscribe before anything asks for numbers: the first `get` starts the probes, and the result
  // must reach the renderer as a `ce:usage:changed` push, not only as a later `get` answer.
  await page.waitForFunction(() => "ce" in window);
  await page.evaluate(() => {
    const w = window as unknown as {
      ce: { usage: { onChange(cb: (s: Snapshot) => void): () => void } };
      __usagePushes?: Snapshot[];
    };
    const pushes: Snapshot[] = [];
    w.__usagePushes = pushes;
    w.ce.usage.onChange((s) => pushes.push(s));
  });

  // `get` answers from the cache at once and starts the probes; the numbers arrive in a moment.
  const read = (): Promise<Snapshot> =>
    page.evaluate(() =>
      (window as unknown as { ce: { usage: { get(): Promise<Snapshot> } } }).ce.usage.get(),
    );
  const claude = (s: Snapshot) => s.providers.find((p) => p.provider === "claude")?.accounts[0];
  const codex = (s: Snapshot) => s.providers.find((p) => p.provider === "codex")?.accounts[0];
  await expect
    .poll(
      async () => {
        const s = await read();
        return [claude(s)?.windows.length, codex(s)?.windows.length];
      },
      { timeout: 60_000 },
    )
    .toEqual([3, 2]);

  const snapshot = await read();
  const c = claude(snapshot);
  expect(c).toMatchObject({ provider: "claude", accountId: "claude-work", plan: "max" });
  expect(c?.unavailable).toBeUndefined();
  const byLabel = (a: Account | undefined, label: string) =>
    a?.windows.find((w) => w.label === label);
  expect(byLabel(c, "Session")).toMatchObject({ kind: "session", usedPercent: 12.37 });
  expect(byLabel(c, "Weekly")).toMatchObject({ kind: "weekly", usedPercent: 54 });
  expect(byLabel(c, "Weekly · Fable")).toMatchObject({ usedPercent: 7 });
  const x = codex(snapshot);
  expect(x).toMatchObject({
    provider: "codex",
    accountId: "codex-default",
    plan: "plus",
    resetCredits: 2,
  });
  expect(x?.unavailable).toBeUndefined();
  expect(byLabel(x, "Session")).toMatchObject({ usedPercent: 12.5 });
  expect(byLabel(x, "Weekly")).toMatchObject({ usedPercent: 54 });

  // The push reached the renderer with the fake numbers (it is the same snapshot `get` returns).
  // The header pill (WO12.U6a) shows the pooled worst row once the numbers land: Weekly, 54 % used → 46 % left.
  const pill = page.getByTestId("usage-pill");
  await expect(pill).toContainText("46%", { timeout: 30_000 });
  await expect(pill).toHaveAttribute("aria-label", "Usage: Claude weekly, 46 percent left");

  // The app's own first push may have beaten this test's listener, so force one: a refresh re-probes (new
  // `checkedAt`), which changes the snapshot, which main must push. Then check that push unconditionally.
  const readPushes = (): Promise<Snapshot[]> =>
    page.evaluate(() => (window as unknown as { __usagePushes?: Snapshot[] }).__usagePushes ?? []);
  const before = (await readPushes()).length;
  await page.evaluate(() =>
    (window as unknown as { ce: { usage: { refresh(): Promise<unknown> } } }).ce.usage.refresh(),
  );
  await expect
    .poll(async () => (await readPushes()).length, { timeout: 30_000 })
    .toBeGreaterThan(before);
  const pushes = await readPushes();
  const last = pushes[pushes.length - 1] as Snapshot;
  expect(byLabel(claude(last), "Session")).toMatchObject({ usedPercent: 12.37 });
  expect(byLabel(claude(last), "Weekly")).toMatchObject({ usedPercent: 54 });
  expect(byLabel(codex(last), "Session")).toMatchObject({ usedPercent: 12.5 });
  expect(JSON.stringify(pushes)).not.toContain(home);
  expect(JSON.stringify(pushes)).not.toMatch(/CLAUDE_CONFIG_DIR|ANTHROPIC_API_KEY|"message"/);

  // Two more refreshes inside the floor (answered from the cache) both return valid snapshots;
  // the unsubscribe is a function.
  const refreshed = await page.evaluate(async () => {
    const usage = (
      window as unknown as {
        ce: {
          usage: { refresh(): Promise<Snapshot>; onChange(cb: (s: Snapshot) => void): () => void };
        };
      }
    ).ce.usage;
    const off = usage.onChange(() => undefined);
    const first = await usage.refresh();
    const second = await usage.refresh();
    off();
    return { first, second, off: typeof off };
  });
  expect(refreshed.off).toBe("function");
  expect(claude(refreshed.first)?.windows).toHaveLength(3);
  expect(claude(refreshed.second)?.windows).toHaveLength(3);

  // Nothing but numbers and fixed text crossed the bridge: no env, no paths, no error text.
  const text = JSON.stringify(snapshot);
  expect(text).not.toContain(home);
  expect(text).not.toMatch(/CLAUDE_CONFIG_DIR|ANTHROPIC_API_KEY|"message"/);

  // The app ran hidden the whole time: nothing was shown or focused.
  const events = await app.evaluate(
    () =>
      (globalThis as { __ceWindowEvents?: { shown: string[]; focused: string[] } })
        .__ceWindowEvents ?? { shown: ["watcher missing"], focused: ["watcher missing"] },
  );
  expect(events).toEqual({ shown: [], focused: [] });
  const state = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    return { visible: w.isVisible(), focused: w.isFocused() };
  });
  expect(state).toEqual({ visible: false, focused: false });
});
