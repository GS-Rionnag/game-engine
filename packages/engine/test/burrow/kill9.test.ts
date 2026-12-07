/**
 * Crash recovery against a real kill -9 (spec §4.7): a child process runs a scripted build with a real
 * journal and PID ledger; the test kills it mid-build and resumes in-process from the same directory.
 *
 * The runner is killed alone (`SIGKILL`; on Windows Node's `TerminateProcess`), not with
 * `taskkill /T`: a crashed app takes only itself down, and its bot runs live on as orphans. A tree kill
 * would take the runner's sleeping children with it and leave the PID-ledger sweep nothing to prove.
 *
 * The runner logs every sleeper it spawns to a spawn log (synchronously, at spawn), independent of the
 * ledger. The proof is that every pid in that log is dead after the sweep, not only the ones the ledger
 * knew about. `afterEach` kills every logged process still alive, by pid and only while its OS start time
 * still matches the spawn (a reused pid belongs to someone else).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  fold,
  JournalWriter,
  osProcessProbe,
  type PidEntry,
  PidLedger,
  prepareResume,
  readJournal,
  type Workbench,
} from "../../src/burrow";
import {
  createScriptedBuild,
  JOURNAL_FILE,
  LEDGER_FILE,
  PINS,
  quickHold,
  readSpawnLog,
  type SpawnRecord,
} from "../fixtures/burrow-runner";
import { CODER_FILES } from "../fixtures/studio-runner";

const ENGINE_DIR = fileURLToPath(new URL("../..", import.meta.url));
const RUNNER = fileURLToPath(new URL("../fixtures/burrow-runner.ts", import.meta.url));
const probe = osProcessProbe();
/**
 * The ledger's own asymmetric window for a spawn-time match (`SPAWN_BEFORE_MS` / `SPAWN_AFTER_MS` in
 * pid-ledger.ts): the OS start time lies in `[spawnedAt − 2000, spawnedAt + 50]`.
 */
const SPAWN_BEFORE_MS = 2000;
const SPAWN_AFTER_MS = 50;
const startedNearSpawn = (started: number, spawnedAt: number): boolean =>
  started >= spawnedAt - SPAWN_BEFORE_MS && started <= spawnedAt + SPAWN_AFTER_MS;

let runner: ChildProcess | undefined;
let dir: string | undefined;

const exited = (c: ChildProcess): Promise<void> =>
  c.exitCode !== null || c.signalCode !== null
    ? Promise.resolve()
    : new Promise((r) => c.once("exit", () => r()));

/** Still the process the runner spawned: it exists and started within the spawn tolerance. */
async function alive(s: Pick<SpawnRecord, "pid" | "spawnedAt">): Promise<boolean> {
  const started = await probe.startTimeOf(s.pid);
  return started !== undefined && startedNearSpawn(started, s.spawnedAt);
}

/** Still the process a ledger entry names (its OS start time when known, else its spawn time). */
async function sameProcess(e: PidEntry): Promise<boolean> {
  const started = await probe.startTimeOf(e.pid);
  if (started === undefined) return false;
  if (e.startedAt !== undefined) return Math.abs(started - e.startedAt) <= 1000;
  return e.spawnedAt !== undefined && startedNearSpawn(started, e.spawnedAt);
}

afterEach(async () => {
  if (runner && runner.exitCode === null && runner.signalCode === null) runner.kill("SIGKILL");
  if (runner) await exited(runner);
  runner = undefined;
  if (dir) {
    for (const s of readSpawnLog(dir)) if (await alive(s)) await probe.killTree(s.pid);
    await rm(dir, { recursive: true, force: true });
  }
  dir = undefined;
});

/** Polls `check` until it returns a value; fails with `what` (and the runner's stderr) at the deadline. */
async function until<T>(
  what: string,
  check: () => Promise<T | undefined>,
  timeoutMs: number,
  stderr: () => string = () => "",
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}\n${stderr()}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The folded journal, or undefined while it can't be read or folded yet. */
async function journalState(path: string): Promise<Workbench | undefined> {
  try {
    const { records } = await readJournal(path);
    return records.length > 0 ? fold(records) : undefined;
  } catch {
    return undefined;
  }
}

describe("kill -9 mid-build", () => {
  it("resumes from the journal: the build finishes, no file committed twice, orphans swept", async () => {
    const buildDir = await mkdtemp(join(tmpdir(), "ce-kill9-"));
    dir = buildDir;
    const journalPath = join(buildDir, JOURNAL_FILE);
    const ledgerPath = join(buildDir, LEDGER_FILE);
    const ledger = new PidLedger(ledgerPath);

    // ── The first process: a build that gets killed ────────────────────────────────────────────
    let stderr = "";
    runner = spawn(process.execPath, ["--import", "tsx", RUNNER, buildDir], {
      cwd: ENGINE_DIR,
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
    runner.stderr?.on("data", (b: Buffer) => {
      stderr += b.toString();
    });
    const child = runner;

    // Mid-build: the design is done, and EVERY running order's sleeper is spawned and in the ledger
    // (killing after only the first is recorded would prove nothing).
    const running = await until(
      "every running order's sleeper in the ledger, after the designer completed",
      async () => {
        if (child.exitCode !== null) throw new Error(`the runner exited early\n${stderr}`);
        const wb = await journalState(journalPath);
        const orders = Object.values(wb?.orders ?? {});
        if (!orders.some((o) => o.botType === "designer" && o.state === "completed")) {
          return undefined;
        }
        const live = orders.filter((o) => o.state === "running");
        if (live.length === 0) return undefined;
        const spawns = readSpawnLog(buildDir);
        const entries = await ledger.entries();
        const hit: PidEntry[] = [];
        for (const o of live) {
          const s = spawns.find((x) => x.orderId === o.id);
          const e = s && entries.find((x) => x.pid === s.pid && x.orderId === o.id);
          if (!e) return undefined; // not spawned yet, or spawned and not yet recorded
          hit.push(e);
        }
        return { orders: live.map((o) => o.id), entries: hit };
      },
      90_000,
      () => stderr,
    );

    child.kill("SIGKILL");
    await exited(child);
    expect(child.signalCode ?? child.exitCode).not.toBe(0);

    // The killed run's bot processes outlived it.
    const orphans: PidEntry[] = [];
    for (const e of await ledger.entries()) if (await sameProcess(e)) orphans.push(e);
    expect(orphans.map((e) => e.pid)).toEqual(
      expect.arrayContaining(running.entries.map((e) => e.pid)),
    );

    // ── The restarted process: sweep, reconcile, resume ────────────────────────────────────────
    const journal = await JournalWriter.open(journalPath); // repairs a torn tail
    const prep = await prepareResume({ journalPath, pidLedger: ledger, probe, pins: PINS });
    expect(prep.swept.killed).toEqual(expect.arrayContaining(orphans.map((e) => e.pid)));
    expect(prep.requeue).toEqual(expect.arrayContaining(running.orders));
    expect(prep.replayFrom).toBeUndefined();
    const before = prep.wb;

    // Every sleeper the killed runner ever spawned is gone, including any the ledger missed (polled: a
    // killed process can take a moment to leave the process table).
    const spawns = readSpawnLog(buildDir);
    expect(spawns.length).toBeGreaterThanOrEqual(1 + running.orders.length);
    await until(
      "every logged sleeper to be dead",
      async () => {
        for (const s of spawns) if (await alive(s)) return undefined;
        return true;
      },
      30_000,
    );

    const b = await createScriptedBuild({
      dir: buildDir,
      journal,
      pidLedger: ledger,
      hold: quickHold(50),
    });
    const { engine, executor } = b;
    engine.resume(prep.records, PINS);
    const result = await engine.done;
    b.stop();
    await journal.close();

    expect(result).toMatchObject({ status: "finished", gameId: "b-kill9" });

    // The journal is whole and folds to the live state.
    const after = await readJournal(journalPath);
    expect(after.tornTail).toBe(false);
    const wb = engine.workbench() as Workbench;
    expect(fold(after.records)).toEqual(wb);
    expect(wb.status).toBe("finished");

    // Orders completed before the kill were not run again; the interrupted ones were.
    const doneBefore = Object.values(before.orders)
      .filter((o) => o.state === "completed")
      .map((o) => o.id);
    expect(doneBefore.length).toBeGreaterThanOrEqual(1);
    for (const id of doneBefore) expect(executor.calls).not.toContain(id);
    for (const id of running.orders) expect(wb.orders[id]?.state).toBe("completed");

    // Exactly one accepted commit per bot-written file: no file was written twice.
    const commits = new Map<string, number>();
    for (const r of after.records) {
      if (!("a" in r) || r.a.t !== "order.complete") continue;
      for (const w of r.a.writes ?? []) commits.set(w.path, (commits.get(w.path) ?? 0) + 1);
    }
    const expected = Object.fromEntries(
      ["design.md", ...Object.keys(CODER_FILES)].map((p) => [p, 1]),
    );
    expect(Object.fromEntries(commits)).toEqual(expected);
    for (const path of Object.keys(CODER_FILES)) {
      expect(wb.files?.[path]?.deleted).not.toBe(true);
    }
  }, 180_000);
});
