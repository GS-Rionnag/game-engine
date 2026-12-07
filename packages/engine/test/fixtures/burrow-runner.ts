/**
 * A scripted Burrow build on the real clock with a real journal, PID ledger and file memo in `dir`
 * (tests only; never a real CLI). Run as a script it starts a build there and runs it to the end:
 *
 *   node --import tsx test/fixtures/burrow-runner.ts <dir>
 *
 * `kill9.test.ts` kills that process mid-build and resumes from the same `dir` in-process with
 * `createScriptedBuild`, so both sides share the Director, the content and the pins.
 *
 * The Director is state-driven (it reads the engine's workbench, so a resumed build picks up where the
 * journal left off): archivist → planner → scribes → tinker → inspector → finish, issuing each stage's
 * missing orders and waiting while they are live. `childExecutor` spawns one harmless sleeping node
 * process per run, logs it to `spawns.jsonl` and hands it to `onSpawn` at once (the engine records it in the
 * PID ledger), so a killed runner leaves real orphans behind.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { DirectorTurn, PlaytestResult } from "@ce/contracts";
import { loadDataset } from "@ce/world";
import {
  type BotExecutor,
  type BotRunOutcome,
  type BotRunRequest,
  type BurrowConfig,
  type BurrowEngine,
  type BurrowJournal,
  type Clock,
  createBurrowEngine,
  createChecksRunner,
  createFileMemo,
  JournalWriter,
  PidLedger,
  type Patch,
  type Workbench,
} from "../../src/burrow";
import { killPidTree } from "../../src/providers/claude/adapter";
import { indexDataset } from "../../src/checks";
import type { CanonV2Report } from "../../src/checks/canon-v2";

const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url));
const MINI_DATASET = here("../../../world/test/fixtures/mini-dataset");
const BLUEPRINT_FIXTURE = here("two-room-mystery.json");

export const JOURNAL_FILE = "journal.jsonl";
export const LEDGER_FILE = "runs.jsonl";
export const SPAWN_LOG_FILE = "spawns.jsonl";
export const PROMPT = "a mystery at the old bridge";
export const PINS: BurrowConfig["pins"] = {
  promptHashes: { archivist: "a1", planner: "p1", scribe: "s1", tinker: "t1", inspector: "i1" },
  cliVersion: "fake-cli 1.0.0",
};
export const CONFIG: BurrowConfig = {
  crew: "medium",
  critics: "off",
  softCapUsd: 5,
  hardCapUsd: 10,
  wallClockMs: 30 * 60_000,
  // The mystery path (C4 made studio the default; the D-wave deletes this runner with it).
  studio: false,
  pins: PINS,
};

// ── Content ─────────────────────────────────────────────────────────────────────────────────────

const done = (patch: Patch): BotRunOutcome => ({ kind: "done", patch, costUsd: 0.05 });
const lines = (slot: string): BotRunOutcome =>
  done({ slot, ops: [{ op: "append", field: "nodes", items: [{ id: `${slot}-n1` }] }] });

function content(): Record<string, BotRunOutcome> {
  const raw = JSON.parse(readFileSync(BLUEPRINT_FIXTURE, "utf8")) as Record<string, unknown>;
  return {
    "o-lore": done({
      slot: "lore",
      ops: [{ op: "append", field: "cards", items: [{ id: "card-bridge" }] }],
    }),
    "o-case": done({
      slot: "case",
      ops: [
        {
          op: "append",
          field: "cast",
          items: [
            { id: "pip-character", role: "player" },
            { id: "moth-warden-character" },
            { id: "old-fern-character" },
          ] as unknown as { id: string }[],
        },
        {
          op: "append",
          field: "clues",
          items: [
            {
              id: "c1",
              text: "Moth dust on the lantern.",
              implies: "moth-warden-character",
              foundAt: { objectId: "brass-lantern-object" },
            },
            { id: "c2", text: "A key by the bridge.", implies: "old-bridge-landmark" },
            {
              id: "c3",
              text: "Old Fern saw a shadow.",
              implies: "moth-warden-character",
              foundAt: { characterId: "old-fern-character" },
            },
          ] as unknown as { id: string }[],
        },
        { op: "set", field: "culprit", value: "moth-warden-character" },
        { op: "set", field: "motive", value: "guards the bridge jealously" },
      ],
    }),
    "o-board": done({
      slot: "board",
      ops: [
        { op: "append", field: "rooms", items: [{ id: "bridge" }, { id: "hollow" }] },
        { op: "set", field: "layout", value: "bridge-hollow" },
      ],
    }),
    "o-mw": lines("dialogue/moth-warden-character"),
    "o-fern": lines("dialogue/old-fern-character"),
    "o-bp": done({
      slot: "blueprint",
      ops: Object.entries(raw).map(([field, value]) => ({ op: "set" as const, field, value })),
    }),
    "o-inspect": done({
      slot: "report",
      ops: [
        { op: "set", field: "verdict", value: "pass" },
        { op: "set", field: "summary", value: "All lore holds." },
      ],
    }),
  };
}

/** The slot each scripted order writes (one accepted patch each in a finished build). */
export const SLOTS: Record<string, string> = {
  "o-lore": "lore",
  "o-case": "case",
  "o-board": "board",
  "o-mw": "dialogue/moth-warden-character",
  "o-fern": "dialogue/old-fern-character",
  "o-bp": "blueprint",
  "o-inspect": "report",
};

// ── The Director ────────────────────────────────────────────────────────────────────────────────

const STAGES = [
  { type: "archivist", name: "Ash", orders: ["o-lore"] },
  { type: "planner", name: "Pia", orders: ["o-case", "o-board"] },
  { type: "scribe", name: "Sol", orders: ["o-mw", "o-fern"] },
  { type: "tinker", name: "Tik", orders: ["o-bp"] },
  { type: "inspector", name: "Ida", orders: ["o-inspect"] },
] as const;

const ASSESS = { satisfied: false, progressing: true, looping: false, note: "on track" };

/** The next turn for `wb`: the first unfinished stage's missing orders, a wait, or the finish. */
export function nextTurn(wb: Workbench): DirectorTurn {
  for (const stage of STAGES) {
    const missing = stage.orders.filter((id) => wb.orders[id] === undefined);
    if (missing.length === 0 && stage.orders.every((id) => wb.orders[id]?.state === "completed")) {
      continue;
    }
    if (missing.length === 0) return { assessment: { ...ASSESS, note: "waiting on the crew" } };
    const botId = `${stage.type}-1`;
    return {
      assessment: ASSESS,
      ...(wb.bots[botId] ? {} : { spawn: [{ type: stage.type, name: stage.name }] }),
      orders: missing.map((id) => ({
        id,
        to: botId,
        task: `Write ${SLOTS[id]}.`,
        slot: SLOTS[id] as string,
      })),
    };
  }
  return {
    assessment: { ...ASSESS, satisfied: true },
    finish: { title: "The Moth Warden", pitch: "Who dimmed the lantern on the old bridge?" },
  };
}

// ── Executors ───────────────────────────────────────────────────────────────────────────────────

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

function outcomeFor(req: BotRunRequest, outcomes: Record<string, BotRunOutcome>): BotRunOutcome {
  const o = outcomes[req.order.id];
  if (!o) throw new Error(`burrow-runner: no scripted outcome for ${req.order.id}`);
  return o;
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

/**
 * Each run spawns a sleeping child, holds it for `holdMs`, kills it and returns the scripted outcome. An
 * abort kills the child too. In the same tick as the spawn (before any await), the child is appended to
 * `spawnLog` (when given) and handed to `onSpawn` with the wall-clock spawn time, as the Claude adapter
 * does, so the engine records it in the PID ledger at once.
 */
export function childExecutor(holdMs: number, spawnLog?: string): BotExecutor {
  const outcomes = content();
  return {
    async run(req) {
      req.onActivity();
      const child = sleeper();
      if (child.pid === undefined) {
        await spawned(child); // rejects with the spawn error
        throw new Error("burrow-runner: the sleeper has no pid");
      }
      const pid = child.pid;
      const spawnedAt = Date.now();
      if (spawnLog) {
        const line: SpawnRecord = { pid, spawnedAt, orderId: req.order.id };
        appendFileSync(spawnLog, `${JSON.stringify(line)}\n`);
      }
      req.onSpawn(pid, spawnedAt);
      try {
        await spawned(child);
        req.onActivity();
        await wait(holdMs, req.signal);
        return outcomeFor(req, outcomes);
      } finally {
        await killPidTree(pid);
      }
    },
  };
}

/** No processes: waits `holdMs` and returns the scripted outcome. `calls` lists order ids run. */
export function quickExecutor(holdMs: number): BotExecutor & { calls: string[] } {
  const outcomes = content();
  const calls: string[] = [];
  return {
    calls,
    async run(req) {
      calls.push(req.order.id);
      req.onActivity();
      await wait(holdMs, req.signal);
      return outcomeFor(req, outcomes);
    },
  };
}

// ── The build ───────────────────────────────────────────────────────────────────────────────────

const realClock: Clock = {
  now: () => Date.now(),
  setTimer(ms, fn) {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

const EMPTY: CanonV2Report = { errors: [], warnings: [] };
const PLAYTEST_OK: PlaytestResult = { passed: true, failures: [] };

/** An engine over `dir`'s memo and the given journal and ledger, with the scripted Director. */
export async function createScriptedBuild(opts: {
  dir: string;
  journal: BurrowJournal;
  pidLedger: PidLedger;
  executor: BotExecutor;
}): Promise<BurrowEngine> {
  const mini = (await loadDataset(MINI_DATASET)).world;
  const clock = realClock;
  let engine: BurrowEngine | undefined;
  engine = createBurrowEngine({
    executor: opts.executor,
    director: async () => {
      const wb = engine?.workbench();
      if (!wb) throw new Error("burrow-runner: the Director ran before the build");
      return nextTurn(wb);
    },
    journal: opts.journal,
    clock,
    resources: { snapshot: () => ({ at: clock.now(), freeMemMb: 16_000, cpus: 8 }) },
    memo: createFileMemo(join(opts.dir, "memo")),
    pidLedger: opts.pidLedger,
    checks: createChecksRunner({
      dataset: mini,
      clock,
      canon: () => EMPTY,
      tester: () => ({ ok: true, reasons: [] }),
      playtest: async () => PLAYTEST_OK,
    }),
    dataset: { index: indexDataset(mini), worldSummary: "The mini world: a bridge, a lantern." },
    onEvent: () => {},
    config: { newBuildId: () => "b-kill9", debounceMs: 20 },
  });
  return engine;
}

async function main(dir: string): Promise<void> {
  const journal = await JournalWriter.open(join(dir, JOURNAL_FILE));
  const engine = await createScriptedBuild({
    dir,
    journal,
    pidLedger: new PidLedger(join(dir, LEDGER_FILE)),
    executor: childExecutor(4000, join(dir, SPAWN_LOG_FILE)),
  });
  engine.start(PROMPT, CONFIG);
  const result = await engine.done;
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
