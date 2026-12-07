/**
 * A synthetic studio build on the real clock with a real journal, PID ledger, blob store and file memo in `dir`
 * (tests only; never a real CLI). Run as a script it starts a build there and runs it to the end:
 *
 *   node --import tsx test/fixtures/burrow-runner.ts <dir>
 *
 * `kill9.test.ts` kills that process mid-build and resumes from the same `dir` in-process with
 * `createScriptedBuild`, so both sides share the Director, the content, the blobs and the pins.
 *
 * Everything but the edges is the studio runner's (`studio-runner.ts`): the studio fallback Director at the current
 * keys, the fake build checks, the executor that stages files through a real `FsPort` and the customer who answers
 * every round and approves every brief (polled here, on the real clock). `childExecutor` additionally spawns one
 * harmless sleeping node process per run, logs it to `spawns.jsonl` and hands it to `onSpawn` at once (the engine
 * records it in the PID ledger), so a killed runner leaves real orphans behind.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadDataset } from "@ce/world";
import {
  type BotRunRequest,
  type BurrowConfig,
  type BurrowEngine,
  type BurrowJournal,
  type Clock,
  createBurrowEngine,
  createChecksRunner,
  createFileMemo,
  fallbackTurn,
  JournalWriter,
  PidLedger,
  type Workbench,
} from "../../src/burrow";
import { indexDataset } from "../../src/checks";
import { openBlobStore } from "../../src/project/blob-store";
import { killPidTree } from "../../src/providers/claude/adapter";
import {
  customerStep,
  fakeBuildChecks,
  STUDIO_CARDS,
  STUDIO_CONFIG,
  STUDIO_PROMPT,
  type StudioExecutor,
  studioExecutor,
  studioKeys,
} from "./studio-runner";

const MINI_DATASET = fileURLToPath(
  new URL("../../../world/test/fixtures/mini-dataset", import.meta.url),
);

export const JOURNAL_FILE = "journal.jsonl";
export const LEDGER_FILE = "runs.jsonl";
export const SPAWN_LOG_FILE = "spawns.jsonl";
const BLOBS_DIR = "blobs";
export const PINS: BurrowConfig["pins"] = STUDIO_CONFIG.pins;

// ── Runs ────────────────────────────────────────────────────────────────────────────────────────

const abortError = (): Error =>
  Object.assign(new Error("the run was aborted"), { name: "AbortError" });

/** Resolves after `ms`, or rejects with an `AbortError` when `signal` aborts first. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(t);
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** One line per sleeper `childExecutor` spawned (`{pid, spawnedAt, orderId}`), written synchronously at spawn. */
export interface SpawnRecord {
  pid: number;
  spawnedAt: number;
  orderId: string;
}

/** The spawn log in `dir` (empty when there is none yet). */
export function readSpawnLog(dir: string): SpawnRecord[] {
  let text = "";
  try {
    text = readFileSync(join(dir, SPAWN_LOG_FILE), "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as SpawnRecord);
}

/**
 * A harmless child: a node process that sleeps, then exits on its own (a safety net). Detached on every
 * platform: POSIX gives it its own process group (like provider runs); on Windows it keeps it out of
 * libuv's kill-on-close job object, which would otherwise take it down with a killed runner and leave
 * the PID-ledger sweep no orphan to prove itself on.
 */
function sleeper(): ChildProcess {
  return spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], {
    stdio: "ignore",
    windowsHide: true,
    detached: true,
  });
}

const spawned = (c: ChildProcess): Promise<void> =>
  new Promise((resolve, reject) => {
    c.once("spawn", () => resolve());
    c.once("error", reject);
  });

/** How a run is held after it staged its files: `quick` waits; `child` also spawns and logs a sleeper. */
type Hold = (req: BotRunRequest) => Promise<void>;

/** Waits `holdMs` (an abort rejects). */
export const quickHold =
  (holdMs: number): Hold =>
  (req) =>
    wait(holdMs, req.signal);

/**
 * Spawns a sleeping child, holds it for `holdMs`, then kills it. In the same tick as the spawn (before any await), the
 * child is appended to `spawnLog` and handed to `onSpawn` with the wall-clock spawn time, as the Claude adapter does,
 * so the engine records it in the PID ledger at once. An abort kills the child too.
 */
export const childHold =
  (holdMs: number, spawnLog: string): Hold =>
  async (req) => {
    const child = sleeper();
    if (child.pid === undefined) {
      await spawned(child); // rejects with the spawn error
      throw new Error("burrow-runner: the sleeper has no pid");
    }
    const pid = child.pid;
    const spawnedAt = Date.now();
    const line: SpawnRecord = { pid, spawnedAt, orderId: req.order.id };
    appendFileSync(spawnLog, `${JSON.stringify(line)}\n`);
    req.onSpawn(pid, spawnedAt);
    try {
      await spawned(child);
      req.onActivity();
      await wait(holdMs, req.signal);
    } finally {
      await killPidTree(pid);
    }
  };

// ── The build ───────────────────────────────────────────────────────────────────────────────────

const realClock: Clock = {
  now: () => Date.now(),
  setTimer(ms, fn) {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

export interface ScriptedBuild {
  engine: BurrowEngine;
  executor: StudioExecutor;
  /** Stops the customer's poll (call once the build ended). */
  stop(): void;
}

/**
 * A studio engine over `dir`'s blobs and memo and the given journal and ledger, with the fallback Director, and a
 * customer who answers and approves every 50 ms.
 */
export async function createScriptedBuild(opts: {
  dir: string;
  journal: BurrowJournal;
  pidLedger: PidLedger;
  hold: Hold;
}): Promise<ScriptedBuild> {
  const mini = (await loadDataset(MINI_DATASET)).world;
  const clock = realClock;
  let engine: BurrowEngine | undefined;
  const wbOf = (): Workbench | undefined => engine?.workbench();
  const executor = studioExecutor({
    blobs: openBlobStore(join(opts.dir, BLOBS_DIR)),
    wbOf,
    afterStaging: opts.hold,
  });
  const build = fakeBuildChecks(wbOf, []);
  const live: BurrowEngine = createBurrowEngine({
    executor,
    director: async () => {
      const wb = wbOf();
      if (!wb) throw new Error("burrow-runner: the Director ran before the build");
      return fallbackTurn(wb, studioKeys(wb));
    },
    journal: opts.journal,
    clock,
    resources: { snapshot: () => ({ at: clock.now(), freeMemMb: 16_000, cpus: 8 }) },
    memo: createFileMemo(join(opts.dir, "memo")),
    pidLedger: opts.pidLedger,
    checks: createChecksRunner({ clock, build }),
    dataset: { index: indexDataset(mini), worldSummary: "The mini world: a bridge, a lantern." },
    studio: { keys: build.keys, cards: () => STUDIO_CARDS },
    onEvent: () => {},
    config: { newBuildId: () => "b-kill9", debounceMs: 20 },
  });
  engine = live;
  const poll = setInterval(() => customerStep(live), 50);
  return { engine: live, executor, stop: () => clearInterval(poll) };
}

/** How long the killed process holds every order after the design: past any kill the test makes. */
const UNTIL_KILLED_MS = 110_000;

/**
 * The killed process's hold. The designer's order completes after 4 s; every later order keeps its sleeper until the
 * runner is killed. The test kills once it has seen every running order's sleeper in the ledger; a fixed hold let an
 * order finish (and kill its own sleeper) between that snapshot and the kill when the machine was slow, so the
 * "orphan" was already gone and the order was no longer interrupted (the kill9 flake under load).
 */
const killedHold =
  (spawnLog: string): Hold =>
  (req) =>
    childHold(req.order.botType === "designer" ? 4000 : UNTIL_KILLED_MS, spawnLog)(req);

async function main(dir: string): Promise<void> {
  const journal = await JournalWriter.open(join(dir, JOURNAL_FILE));
  const b = await createScriptedBuild({
    dir,
    journal,
    pidLedger: new PidLedger(join(dir, LEDGER_FILE)),
    hold: killedHold(join(dir, SPAWN_LOG_FILE)),
  });
  b.engine.start(STUDIO_PROMPT, STUDIO_CONFIG);
  const result = await b.engine.done;
  b.stop();
  await journal.close();
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2];
  if (!dir) {
    process.stderr.write("usage: burrow-runner.ts <dir>\n");
    process.exit(2);
  }
  main(dir).catch((e: unknown) => {
    process.stderr.write(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    process.exit(1);
  });
}
