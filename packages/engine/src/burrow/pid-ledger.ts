/**
 * PID ledger (`userData/runs.jsonl`) and the startup orphan sweep.
 *
 * Format: append-only JSONL. `{"add":PidEntry}` records a run, `{"del":pid}` is a tombstone; replaying the lines in
 * order gives the live set (a later `add` for the same pid replaces the earlier one). Every append is fsynced. A
 * torn last line (crash mid-write) is ignored on read and terminated before the next append. `sweep` truncates the
 * file once it has acted, so the log never outgrows one app session.
 *
 * The sweep kills an entry's tree only when the process still exists AND its OS start time is within `toleranceMs`
 * of the recorded one: a reused pid belongs to someone else and is left alone. Record `startedAt` from
 * `probe.startTimeOf(pid)` right after spawning, so both sides of the comparison come from the same clock.
 */
import { execFile } from "node:child_process";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { killPidTree } from "../providers/claude/adapter";

export interface PidEntry {
  pid: number;
  /** OS process start time, epoch ms. */
  startedAt: number;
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

function isEntry(v: unknown): v is PidEntry {
  if (typeof v !== "object" || v === null) return false;
  const e = v as Record<string, unknown>;
  return (
    isPid(e.pid) &&
    typeof e.startedAt === "number" &&
    Number.isFinite(e.startedAt) &&
    typeof e.buildId === "string" &&
    typeof e.orderId === "string"
  );
}

function isNotFound(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === "ENOENT";
}

export class PidLedger {
  readonly #path: string;
  #tail: Promise<unknown> = Promise.resolve();
  #tailChecked = false;

  constructor(path: string) {
    this.#path = path;
  }

  /** Records a spawned run. */
  record(e: PidEntry): Promise<void> {
    if (!isEntry(e))
      return Promise.reject(new Error(`Invalid PID ledger entry: ${JSON.stringify(e)}`));
    const { pid, startedAt, buildId, orderId } = e;
    return this.#serial(() => this.#append({ add: { pid, startedAt, buildId, orderId } }));
  }

  /** Forgets a run that ended normally. */
  remove(pid: number): Promise<void> {
    return this.#serial(() => this.#append({ del: pid }));
  }

  entries(): Promise<PidEntry[]> {
    return this.#serial(() => this.#read());
  }

  /** Kills the trees of recorded runs that are still the same process, then clears the ledger. */
  sweep(probe: ProcessProbe, toleranceMs = 1000): Promise<{ killed: number[]; skipped: number[] }> {
    return this.#serial(async () => {
      const killed: number[] = [];
      const skipped: number[] = [];
      for (const e of await this.#read()) {
        if (e.pid === process.pid) {
          skipped.push(e.pid);
          continue;
        }
        const started = await probe.startTimeOf(e.pid);
        if (started === undefined || Math.abs(started - e.startedAt) > toleranceMs) {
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
      await mkdir(dirname(this.#path), { recursive: true });
      await writeFile(this.#path, "");
      this.#tailChecked = true;
      return { killed, skipped };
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

  async #read(): Promise<PidEntry[]> {
    const live = new Map<number, PidEntry>();
    for (const line of (await this.#text()).split("\n")) {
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
        live.set(add.pid, add);
      } else if (isPid(del)) {
        live.delete(del);
      }
    }
    return [...live.values()];
  }

  async #append(op: unknown): Promise<void> {
    let prefix = "";
    if (!this.#tailChecked) {
      const text = await this.#text();
      if (text !== "" && !text.endsWith("\n")) prefix = "\n"; // terminate a torn line
      this.#tailChecked = true;
    }
    await mkdir(dirname(this.#path), { recursive: true });
    const h = await open(this.#path, "a");
    try {
      await h.appendFile(`${prefix}${JSON.stringify(op)}\n`);
      await h.sync();
    } finally {
      await h.close();
    }
  }
}
