import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "@playwright/test";

/**
 * Z (R/Q plan F40): one whole studio build in the hidden app, through the real host and fake CLI v2 in studio mode
 * (`packages/engine/test/studio/bots-full`): the prompt → the rounds (answered on the round card) → the brief
 * (approved on the sheet) → design → the coder's module → a clean gate build → the tester's win, proven by a replay
 * in a fresh window plus a no-input control run → fuzz → canon and the Inspector → the `quick` critic panel →
 * `build.finish`, with the finished game live on the board. The Director's own runs crash on purpose, so the
 * engine's fallback playbook drives it. Throughout: no window is ever shown or focused (watched from the first
 * window on); the spend is reported; the critic panel played the proved dist; no engine crash; after quit no process
 * the app started during the build is left.
 */

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(desktopDir, "../..");
const fakeClaude = path.join(repoRoot, "packages/engine/test/fixtures/fake-claude.mjs");
const bots = path.join(repoRoot, "packages/engine/test/studio/bots-full");
/** Preloaded into main so the window watch sees the very first window (see the file). */
const windowWatchHook = path.join(desktopDir, "e2e", "window-watch.cjs");

let app: ElectronApplication | undefined;
const tempDirs: string[] = [];
test.afterEach(async () => {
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

/** One live process: its parent and its OS start time (pid + start names it even after pid reuse). */
interface Proc {
  pid: number;
  ppid: number;
  start: number;
}

const execFileAsync = promisify(execFile);

/** Every live process with its parent and OS start time (POSIX: whole-second start times are enough here). */
async function processTable(): Promise<Proc[]> {
  if (process.platform === "win32") {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId," +
          "@{n='Start';e={[DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds()}} | ConvertTo-Json -Compress",
      ],
      { encoding: "utf8", windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
    );
    return (
      JSON.parse(stdout) as { ProcessId: number; ParentProcessId: number; Start: number }[]
    ).map((p) => ({ pid: p.ProcessId, ppid: p.ParentProcessId, start: p.Start }));
  }
  const { stdout } = await execFileAsync("ps", ["-A", "-o", "pid=,ppid=,lstart="], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  });
  return stdout
    .trim()
    .split("\n")
    .map((line) => {
      const [pid = "", ppid = "", ...start] = line.trim().split(/\s+/);
      return { pid: Number(pid), ppid: Number(ppid), start: Date.parse(start.join(" ")) };
    });
}

const procKey = (p: Proc): string => `${p.pid}@${p.start}`;

/** Every live descendant of `root` (its process tree, root excluded). */
function descendantsIn(table: readonly Proc[], root: number): Proc[] {
  const ids = new Set<number>([root]);
  const out: Proc[] = [];
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of table) {
      if (!ids.has(p.pid) && ids.has(p.ppid)) {
        ids.add(p.pid);
        out.push(p);
        grew = true;
      }
    }
  }
  return out;
}

/**
 * Polls the app's process tree while the build runs (every short-lived CLI run, build worker, esbuild and pool
 * renderer it catches), keyed by pid + start time. `stop()` ends the polling and gives every process seen.
 */
function watchProcesses(root: number): { stop(): Promise<Map<string, Proc>> } {
  const seen = new Map<string, Proc>();
  let running = true;
  const loop = (async () => {
    while (running) {
      try {
        for (const p of descendantsIn(await processTable(), root)) seen.set(procKey(p), p);
      } catch {
        // A slow or failed snapshot under load: the next one catches up.
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  })();
  return {
    async stop() {
      running = false;
      await loop;
      for (const p of descendantsIn(await processTable(), root)) seen.set(procKey(p), p);
      return seen;
    },
  };
}

type WindowWatch = { shown: string[]; focused: string[]; windows: number };

/** The window record so far, and whether any window is visible or focused right now. */
async function windowState(a: ElectronApplication) {
  return a.evaluate(({ BrowserWindow }) => {
    const g = globalThis as unknown as { __ceWindowWatch?: WindowWatch };
    const now = BrowserWindow.getAllWindows();
    return {
      log: g.__ceWindowWatch,
      visibleNow: now.filter((w) => w.isVisible()).length,
      focusedNow: now.filter((w) => w.isFocused()).length,
    };
  });
}

type SeenEvent = { type: string } & Record<string, unknown>;

test("a studio build runs from the prompt to build.finish and the finished game plays on the board", async () => {
  test.setTimeout(480_000);
  const home = tempDir("ce-e2e-home-");
  const account = path.join(home, ".claude_work");
  mkdirSync(account);
  writeFileSync(path.join(account, "settings.json"), "{}");
  writeFileSync(path.join(account, ".fake-signed-in"), "");
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "CLAUDE_CONFIG_DIR"),
  );
  const gamesDir = tempDir("ce-e2e-games-");
  const worldsDir = process.env.CE_E2E_WORLDS_DIR;
  if (!worldsDir) throw new Error("CE_E2E_WORLDS_DIR is not set; global-setup.ts creates it");
  app = await electron.launch({
    // Preloaded like Playwright's own loader (it drops NODE_OPTIONS): the window watch is on before any window.
    args: ["-r", windowWatchHook, desktopDir],
    cwd: desktopDir,
    env: {
      ...inherited,
      CE_WORLDS_DIR: worldsDir,
      CE_HIDDEN: "1",
      CE_WINDOW_SIZE: "1280x800",
      CE_USER_DATA_DIR: tempDir("ce-e2e-userdata-"),
      CE_DISCOVERY_HOME: home,
      CE_CLAUDE_PATH: fakeClaude,
      FAKE_CLAUDE_STUDIO: "1",
      FAKE_CLAUDE_BOT_DIR: bots,
      FAKE_CLAUDE_BOT_FAULTS: JSON.stringify([{ bot: "director", kind: "crash" }]),
      FAKE_CLAUDE_BOT_STATE: tempDir("ce-e2e-botstate-"),
      CE_GAMES_DIR: gamesDir,
    } as Record<string, string>,
  });
  const electronApp = app;
  const mainPid = electronApp.process().pid;
  if (mainPid === undefined) throw new Error("no main process pid");
  const procs = watchProcesses(mainPid);
  const page: Page = await electronApp.firstWindow();

  // Every engine event the renderer receives, from before the build starts.
  await page.evaluate(() => {
    const w = window as unknown as {
      __events: unknown[];
      ce: { onEvent(cb: (e: unknown) => void): () => void };
    };
    w.__events = [];
    w.ce.onEvent((e) => w.__events.push(e));
  });
  const events = (): Promise<SeenEvent[]> =>
    page.evaluate(() => (window as unknown as { __events: SeenEvent[] }).__events);

  // The start screen: the first-run account is signed in; Build is on once there is a prompt.
  await page.getByTestId("studio-prompt").fill("A lantern carried home across the old bridge");
  await expect(page.getByTestId("account-picker")).toHaveAccessibleName(/Signed in/, {
    timeout: 45_000,
  });
  await page.getByTestId("studio-start-build").click();
  await expect(page.getByTestId("burrow")).toBeVisible({ timeout: 60_000 });

  // The rounds (Canvas for the engine), then the brief.
  const brief = page.getByTestId("brief-sheet");
  const card = page.getByTestId("round-card");
  let rounds = 0;
  for (; rounds < 6; rounds++) {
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
        await q.getByTestId("round-text").fill("A quiet walk home; carry the lantern to the goal.");
      } else if ((await q.getByTestId("round-you-decide").count()) > 0) {
        await q.getByTestId("round-you-decide").click();
      } else {
        await q.getByTestId("round-option").first().click();
      }
      await expect(q).toHaveAttribute("data-answered", "true");
    }
    await card.getByTestId("round-send").click();
    await expect(card.and(page.locator(`[data-round="${n}"]`))).toHaveCount(0, { timeout: 30_000 });
  }
  expect(rounds).toBeGreaterThanOrEqual(1);
  await expect(brief).toBeVisible();
  await brief.getByTestId("brief-approve").click();

  // The spend is on the meter while the crew works (each fake run costs $0.01).
  await expect
    .poll(
      async () => {
        const spent = page.getByTestId("cost-spent");
        if ((await spent.count()) === 0) return 0;
        return Number(((await spent.first().textContent()) ?? "").replace(/[^0-9.]/g, "")) || 0;
      },
      { timeout: 120_000 },
    )
    .toBeGreaterThan(0);

  // The whole loop, to the finish: the header offers Play.
  await expect(page.getByTestId("play-now")).toBeVisible({ timeout: 360_000 });

  // The finished game, live on the board: a sandboxed frame on ce-game:, the game's canvas in it.
  const frame = page.getByTestId("board-game-frame");
  await expect(frame).toBeVisible({ timeout: 60_000 });
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  const src = (await frame.getAttribute("src")) ?? "";
  expect(src).toMatch(/^ce-game:\/\/game\/quillbarrow\/[a-z0-9-]+\/[0-9a-f]{64}\/index\.html$/);
  await expect
    .poll(
      async () => {
        const game = page.frames().find((f) => f.url() === src);
        return game ? game.evaluate(() => document.querySelectorAll("canvas").length) : 0;
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);

  // What the engine reported on the way.
  const seen = await events();
  const of = (type: string) => seen.filter((e) => e.type === type);
  const botTypes = new Map<string, string>();
  for (const e of of("bot.spawned")) botTypes.set(String(e.botId), String(e.botType));
  const orderBots = new Map<string, string>();
  for (const e of of("order.queued")) {
    orderBots.set(String(e.orderId), botTypes.get(String(e.botId)) ?? "?");
  }
  const completedBy = new Set(of("order.completed").map((e) => orderBots.get(String(e.orderId))));
  for (const role of ["designer", "coder", "tester", "inspector", "critic"]) {
    expect(completedBy, `a ${role} order completed`).toContain(role);
  }
  // A clean gate test build and the board's play build.
  type Built = { result: { mode: string; ok?: boolean } };
  const builds = of("build.result") as unknown as Built[];
  expect(builds.some((b) => b.result.mode === "test" && b.result.ok === true)).toBe(true);
  expect(builds.some((b) => b.result.mode === "play")).toBe(true);
  // The proof: the tester's route replayed in a fresh window with every checkpoint matched, and the no-input
  // control run did not win.
  type Proof = {
    result: {
      key: string;
      passed: boolean;
      verdict: string;
      replay?: { won: boolean; checkpointsMatched: number; checkpointsTotal: number };
      control?: { won: boolean };
      guards: { engineSeed: boolean; foreignActions: number; wonAtFrame0: boolean };
    };
  };
  const proof = (of("proof.result") as unknown as Proof[]).find((p) => p.result.passed)?.result;
  expect(proof, "a passed proof").toBeDefined();
  expect(proof?.verdict).toBe("won");
  expect(proof?.replay?.won).toBe(true);
  expect(proof?.replay?.checkpointsMatched).toBe(proof?.replay?.checkpointsTotal);
  expect(proof?.control?.won).toBe(false);
  expect(proof?.guards).toMatchObject({ engineSeed: true, foreignActions: 0, wonAtFrame0: false });
  // The fuzz: random play crashed nothing, got stuck nowhere and never won.
  type Fuzz = { result: { passed: boolean; runs: number; wins: unknown[] } };
  const fuzz = (of("fuzz.result") as unknown as Fuzz[]).at(-1)?.result;
  expect(fuzz).toMatchObject({ passed: true, wins: [] });
  expect(fuzz?.runs).toBeGreaterThanOrEqual(1);
  // The quick critic panel played the proved dist: its `critics.result` (journaled) is at the proof's dist key.
  const gameId = /^ce-game:[/][/]game[/]quillbarrow[/]([a-z0-9-]+)[/]/.exec(src)?.[1] ?? "";
  const journal = readFileSync(path.join(gamesDir, "quillbarrow", gameId, "journal.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map(
      (l) =>
        JSON.parse(l) as {
          a?: {
            t: string;
            key?: string;
            panel?: string;
            order?: { botType: string; origin: string };
          };
        },
    );
  // The engine started its own checks after the clean build (Z-L1b, D33): every tester, Inspector and critic order
  // is engine-origin, never the (fallback) Director's.
  const checkOrders = journal.flatMap((r) =>
    r.a?.t === "order.create" &&
    ["tester", "inspector", "critic"].includes(r.a.order?.botType ?? "")
      ? [r.a.order]
      : [],
  );
  expect(new Set(checkOrders.map((o) => o?.botType))).toEqual(
    new Set(["tester", "inspector", "critic"]),
  );
  expect(checkOrders.every((o) => o?.origin === "engine")).toBe(true);
  const panels = journal.flatMap((r) => (r.a?.t === "critics.result" ? [r.a] : []));
  expect(panels.length).toBeGreaterThanOrEqual(1);
  expect(panels.at(-1)).toMatchObject({ key: proof?.key, panel: "quick" });
  // Finished, not failed, and the engine never crashed; the spend was reported per role on the way.
  expect(of("build.completed")).toHaveLength(1);
  expect(of("build.failed")).toHaveLength(0);
  expect(seen.some((e) => e.reason === "engine-crashed")).toBe(false);
  const spend = of("usage.updated").filter((e) => typeof e.costUsd === "number");
  expect(spend.reduce((sum, e) => sum + Number(e.costUsd), 0)).toBeGreaterThan(0);
  expect(new Set(spend.map((e) => e.role))).toContain("coder");

  // Hidden all along: no window was ever shown or focused (watched from the first one), and none is now.
  const windows = await windowState(electronApp);
  expect(windows.log, "the window watch was preloaded").toBeDefined();
  expect(windows.log?.windows ?? 0).toBeGreaterThanOrEqual(2); // the main window plus the play pool
  expect(windows.log?.shown).toEqual([]);
  expect(windows.log?.focused).toEqual([]);
  expect(windows).toMatchObject({ visibleNow: 0, focusedNow: 0 });

  // Quit: every process the app started during the build (host, build worker, esbuild, pool renderers, the CLI
  // runs the polling caught) is gone afterwards, matched by pid and start time.
  const started = await procs.stop();
  expect(started.size).toBeGreaterThan(0);
  const mainProc = (await processTable()).find((p) => p.pid === mainPid);
  if (mainProc) started.set(procKey(mainProc), mainProc);
  await electronApp.close();
  app = undefined;
  await expect
    .poll(
      async () => {
        const live = new Set((await processTable()).map(procKey));
        return [...started.keys()].filter((k) => live.has(k));
      },
      { timeout: 30_000, intervals: [500, 1000, 2000] },
    )
    .toEqual([]);
});
