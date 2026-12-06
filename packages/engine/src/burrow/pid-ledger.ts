/**
 * PID ledger (`userData/runs.jsonl`) and the startup orphan sweep.
 *
 * Format: append-only JSONL. `{"add":PidEntry}` records a run, `{"del":pid}` is a tombstone; replaying the lines in
 * order gives the live set (a later `add` for the same pid replaces the earlier one). Every append is fsynced. A
 * torn last line (crash mid-write) is ignored on read and terminated before the next append. `sweep` truncates the
 * file once it has acted, so the log never outgrows one app session.
 *
 * Recording a spawn: call `record` the moment the child has a pid, with `spawnedAt` (the parent's wall clock at
 * spawn) and no `startedAt`. The line is written synchronously, before `record` returns, so a crash right after
 * the spawn still leaves the pid in the ledger (the OS start-time lookup takes ~1 s on Windows; waiting for it
 * would orphan the child if the app died meanwhile). Where lookups are cheap (POSIX: `ps`, a few ms) the ledger
 * then looks up the OS start time with its probe and appends the entry again with `startedAt` (dropped when the
 * run was removed first, or when the lookup finds a process that didn't start inside the spawn window). On
 * Windows that lookup is a PowerShell/CIM process (~0.5 s wall clock and a CPU spike per spawn, measured; the
 * cost is the same for one pid or many), so there the spawn-time entry is all that is written (`fillStartTime`).
 * The spawn window below is already tight, so the late fill buys little.
 *
 * The sweep kills an entry's tree only when the process still exists AND is still the same process: with
 * `startedAt` (OS start time), within `toleranceMs` of it (both values come from the same probe, so a live process
 * reads back the very value that was stored; the ±1 s is slack for entries written by older builds and for clock
 * adjustments, and stays as it was); without, its OS start time inside the spawn window `[spawnedAt −
 * SPAWN_BEFORE_MS, spawnedAt + SPAWN_AFTER_MS]`. A reused pid belongs to someone else and is left alone. Entries
 * written before `spawnedAt` existed carry only `startedAt` and sweep as they always did.
 */
import { execFile } from "node:child_process";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { killPidTree } from "../providers/claude/adapter";

export interface PidEntry {
  pid: number;
  /** OS process start time, epoch ms (`ProcessProbe.startTimeOf`). Absent until the lookup after spawn returns. */
  startedAt?: number;
  /** The parent's wall clock when it saw the spawn, epoch ms. Absent in entries written before it existed. */
  spawnedAt?: number;
  buildId: string;
  orderId: string;
}

export interface ProcessProbe {
  /** The process's OS start time in epoch ms, or undefined when it doesn't exist (or can't be read). */
  startTimeOf(pid: number): Promise<number | undefined>;
  /** Kills the process and its descendants. */
  killTree(pid: number): Promise<void>;
}

const PROBE_TIMEOUT_MS = 10_000;

/**
 * The window a live process's OS start time must fall in, relative to an entry's `spawnedAt` (when the entry has
 * no `startedAt`), to count as ours. It is asymmetric on purpose:
 *  - Before `spawnedAt`, up to 2 s: `spawnedAt` is read just after `spawn()` returns, so the OS start time
 *    precedes it by the spawn latency (milliseconds; up to ~1 s on a saturated machine), and `ps -o lstart`
 *    truncates to whole seconds (up to 1 s more); timer slack adds a little.
 *  - After `spawnedAt`, only 50 ms: our process already existed when we read the clock, and a process that reuses
 *    our pid can only be created after ours is gone, i.e. after the spawn. The 50 ms covers only clock
 *    granularity between `Date.now()` and the OS clock, so a pid reused soon after the spawn is not mistaken for ours.
 */
const SPAWN_BEFORE_MS = 2000;
const SPAWN_AFTER_MS = 50;

const inSpawnWindow = (started: number, spawnedAt: number): boolean =>
  started >= spawnedAt - SPAWN_BEFORE_MS && started <= spawnedAt + SPAWN_AFTER_MS;

const noop = (): void => {};

const isPid = (pid: unknown): pid is number =>
  typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0;

function run(file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { windowsHide: true, timeout: PROBE_TIMEOUT_MS, encoding: "utf8", env },
      (err, stdout) => resolve(err ? undefined : stdout),
    );
  });
}

async function windowsStartTime(pid: number): Promise<number | undefined> {
  const ps = join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const script =
    `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; ` +
    "if ($p) { [DateTimeOffset]::new($p.CreationDate).ToUnixTimeMilliseconds() }";
  const out = await run(ps, ["-NoProfile", "-NonInteractive", "-Command", script]);
  const ms = Number.parseInt(out?.trim() ?? "", 10);
  return Number.isFinite(ms) ? ms : undefined;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `ps -o lstart=` in the C locale, e.g. `Sat Dec  6 12:34:56 2026` (local time, whole seconds). */
async function posixStartTime(pid: number): Promise<number | undefined> {
  const out = await run("ps", ["-o", "lstart=", "-p", String(pid)], {
    ...process.env,
    LC_ALL: "C",
  });
  const m = /^\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(
    out?.trim() ?? "",
  );
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[1] as string);
  if (month < 0) return undefined;
  const [d, h, mi, s, y] = [m[2], m[3], m[4], m[5], m[6]].map(Number) as number[];
  return new Date(y as number, month, d, h, mi, s).getTime();
}

/** The real probe: CIM `Win32_Process.CreationDate` on Windows, `ps -o lstart=` on POSIX. */
export function osProcessProbe(): ProcessProbe {
  return {
    startTimeOf: (pid) => {
      if (!isPid(pid)) return Promise.resolve(undefined);
      return process.platform === "win32" ? windowsStartTime(pid) : posixStartTime(pid);
    },
    killTree: (pid) => (isPid(pid) ? killPidTree(pid) : Promise.resolve()),
  };
}

const isTime = (t: unknown): t is number => typeof t === "number" && Number.isFinite(t);

function isEntry(v: unknown): v is PidEntry {
  if (typeof v !== "object" || v === null) return false;
  const e = v as Record<string, unknown>;
  return (
    isPid(e.pid) &&
    (e.startedAt === undefined || isTime(e.startedAt)) &&
    (e.spawnedAt === undefined || isTime(e.spawnedAt)) &&
    (e.startedAt !== undefined || e.spawnedAt !== undefined) &&
    typeof e.buildId === "string" &&
    typeof e.orderId === "string"
  );
}

/** Only the known fields, in a fixed order; an absent time is left out. */
function clean({ pid, startedAt, spawnedAt, buildId, orderId }: PidEntry): PidEntry {
  return {
    pid,
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(spawnedAt !== undefined ? { spawnedAt } : {}),
    buildId,
    orderId,
  };
}

function isNotFound(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === "ENOENT";
}

export interface PidLedgerOptions {
  /**
   * Look up the OS start time of every spawn-time entry and append it (default: off on Windows, on elsewhere).
   * Off, entries stay spawn-time-only and sweep on the spawn window.
   */
  fillStartTime?: boolean;
}

export class PidLedger {
  readonly #path: string;
  readonly #probe: ProcessProbe;
  #tail: Promise<unknown> = Promise.resolve();
  #tailChecked = false;
  /** Spawn-time entries whose OS start time is still being looked up, by pid. */
  readonly #pending = new Map<number, PidEntry>();

  readonly #fillStartTime: boolean;

  /** `probe` fills in the OS start time of entries recorded with only `spawnedAt` (see `PidLedgerOptions`). */
  constructor(
    path: string,
    probe: ProcessProbe = osProcessProbe(),
    options: PidLedgerOptions = {},
  ) {
    this.#path = path;
    this.#probe = probe;
    this.#fillStartTime = options.fillStartTime ?? process.platform !== "win32";
  }

  /**
   * Records a spawned run. The line is on disk when this returns (a synchronous append); the promise only
   * reports a failed write. An entry without `startedAt` gets it filled in later (see the module doc).
   */
  record(e: PidEntry): Promise<void> {
    if (!isEntry(e))
      return Promise.reject(new Error(`Invalid PID ledger entry: ${JSON.stringify(e)}`));
    const entry = clean(e);
    try {
      this.#append({ add: entry });
    } catch (err) {
      return Promise.reject(err);
    }
    if (entry.startedAt === undefined && this.#fillStartTime) {
      this.#pending.set(entry.pid, entry);
      this.#fill(entry).catch(noop);
    } else {
      this.#pending.delete(entry.pid);
    }
    return Promise.resolve();
  }

  /** Forgets a run that ended normally. */
  remove(pid: number): Promise<void> {
    this.#pending.delete(pid);
    return this.#serial(async () => this.#append({ del: pid }));
  }

  entries(): Promise<PidEntry[]> {
    return this.#serial(() => this.#read());
  }

  /** Kills the trees of recorded runs that are still the same process, then clears the ledger. */
  sweep(probe: ProcessProbe, toleranceMs = 1000): Promise<{ killed: number[]; skipped: number[] }> {
    return this.#serial(async () => {
      const killed: number[] = [];
      const skipped: number[] = [];
      const seen = await this.#text();
      for (const e of parse(seen)) {
        if (e.pid === process.pid) {
          skipped.push(e.pid);
          continue;
        }
        const started = await probe.startTimeOf(e.pid);
        const same =
          started !== undefined &&
          (e.startedAt !== undefined
            ? Math.abs(started - e.startedAt) <= toleranceMs
            : inSpawnWindow(started, e.spawnedAt as number));
        if (!same) {
          skipped.push(e.pid); // gone, or the pid now belongs to another process
          continue;
        }
        try {
          await probe.killTree(e.pid);
          killed.push(e.pid);
        } catch {
          skipped.push(e.pid);
        }
      }
      // Clear what was swept but keep anything recorded meanwhile (`record` appends outside the queue).
      // Synchronous, so no append can land between this read and the write.
      const now = this.#textSync();
      mkdirSync(dirname(this.#path), { recursive: true });
      writeFileSync(this.#path, now.startsWith(seen) ? now.slice(seen.length) : "");
      this.#tailChecked = true; // what's left is whole lines appended by `#append`
      this.#pending.clear();
      return { killed, skipped };
    });
  }

  /** Looks up a spawn-time entry's OS start time and records it, unless the run is gone or the pid isn't ours. */
  async #fill(e: PidEntry): Promise<void> {
    const started = await this.#probe.startTimeOf(e.pid).catch(() => undefined);
    const ours = started !== undefined && inSpawnWindow(started, e.spawnedAt as number);
    await this.#serial(async () => {
      if (this.#pending.get(e.pid) !== e) return; // removed, re-recorded or swept meanwhile
      this.#pending.delete(e.pid);
      if (ours) this.#append({ add: clean({ ...e, startedAt: started }) });
    });
  }

  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(fn, fn);
    this.#tail = next.catch(() => undefined);
    return next;
  }

  async #text(): Promise<string> {
    try {
      return await readFile(this.#path, "utf8");
    } catch (e) {
      if (isNotFound(e)) return "";
      throw e;
    }
  }

  #textSync(): string {
    try {
      return readFileSync(this.#path, "utf8");
    } catch (e) {
      if (isNotFound(e)) return "";
      throw e;
    }
  }

  async #read(): Promise<PidEntry[]> {
    return parse(await this.#text());
  }

  /** Appends one fsynced line, synchronously: appends never interleave, and a spawn is on disk at once. */
  #append(op: unknown): void {
    let prefix = "";
    if (!this.#tailChecked) {
      const text = this.#textSync();
      if (text !== "" && !text.endsWith("\n")) prefix = "\n"; // terminate a torn line
    }
    mkdirSync(dirname(this.#path), { recursive: true });
    const fd = openSync(this.#path, "a");
    try {
      writeSync(fd, `${prefix}${JSON.stringify(op)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    this.#tailChecked = true;
  }
}

/** Replays the ledger's lines into the live set, in the order of each pid's latest record. */
function parse(text: string): PidEntry[] {
  const live = new Map<number, PidEntry>();
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let op: unknown;
    try {
      op = JSON.parse(line);
    } catch {
      continue; // torn tail
    }
    if (typeof op !== "object" || op === null) continue;
    const { add, del } = op as { add?: unknown; del?: unknown };
    if (isEntry(add)) {
      live.delete(add.pid); // re-insert so the order follows the latest record
      live.set(add.pid, clean(add));
    } else if (isPid(del)) {
      live.delete(del);
    }
  }
  return [...live.values()];
}
