import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { osProcessProbe, type PidEntry, PidLedger, type ProcessProbe } from "../../src/burrow";

const entry = (pid: number, startedAt: number, orderId = `o-${pid}`): PidEntry => ({
  pid,
  startedAt,
  buildId: "b-1",
  orderId,
});

/** Fake probe: a table of live pids → start times; records kills. */
function fakeProbe(live: Record<number, number>): ProcessProbe & { killed: number[] } {
  const killed: number[] = [];
  return {
    killed,
    startTimeOf: async (pid) => live[pid],
    killTree: async (pid) => {
      killed.push(pid);
    },
  };
}

/** Lets pending start-time fills (fake probes answer at once) reach the ledger. */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 20));

// Real processes are spawned here; under machine load a spawn can take seconds. Ceilings, not sleeps.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ce-pids-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("PidLedger", () => {
  it("round-trips record/remove/entries, including across instances", async () => {
    const path = join(dir, "sub", "runs.jsonl");
    const l = new PidLedger(path);
    expect(await l.entries()).toEqual([]);
    await l.record(entry(10, 1000));
    await l.record(entry(11, 2000));
    await l.record(entry(12, 3000));
    await l.remove(11);
    expect(await l.entries()).toEqual([entry(10, 1000), entry(12, 3000)]);
    expect(await new PidLedger(path).entries()).toEqual([entry(10, 1000), entry(12, 3000)]);
  });

  it("a re-recorded pid replaces the earlier entry", async () => {
    const l = new PidLedger(join(dir, "runs.jsonl"));
    await l.record(entry(10, 1000, "o-a"));
    await l.record(entry(10, 5000, "o-b"));
    expect(await l.entries()).toEqual([entry(10, 5000, "o-b")]);
  });

  it("tolerates a torn last line and appends cleanly after it", async () => {
    const path = join(dir, "runs.jsonl");
    await new PidLedger(path).record(entry(10, 1000));
    await appendFile(path, '{"add":{"pid":11,"startedAt":20');
    const l = new PidLedger(path);
    expect(await l.entries()).toEqual([entry(10, 1000)]);
    await l.record(entry(12, 3000));
    expect(await new PidLedger(path).entries()).toEqual([entry(10, 1000), entry(12, 3000)]);
    expect((await readFile(path, "utf8")).endsWith("\n")).toBe(true);
  });

  it("sweep kills only live, start-time-matching entries and clears the ledger", async () => {
    const path = join(dir, "runs.jsonl");
    const l = new PidLedger(path);
    await l.record(entry(10, 1000)); // live, exact match → kill
    await l.record(entry(11, 2000)); // live, within tolerance → kill
    await l.record(entry(12, 3000)); // pid reused (start time differs) → skip
    await l.record(entry(13, 4000)); // gone → skip
    const probe = fakeProbe({ 10: 1000, 11: 2900, 12: 9000 });
    expect(await l.sweep(probe)).toEqual({ killed: [10, 11], skipped: [12, 13] });
    expect(probe.killed).toEqual([10, 11]);
    expect(await l.entries()).toEqual([]);
    expect(await new PidLedger(path).entries()).toEqual([]);
  });

  it("sweep honours a custom tolerance and never kills this process", async () => {
    const l = new PidLedger(join(dir, "runs.jsonl"));
    await l.record(entry(10, 1000));
    await l.record(entry(process.pid, 1000));
    const probe = fakeProbe({ 10: 1500, [process.pid]: 1000 });
    expect(await l.sweep(probe, 100)).toEqual({ killed: [], skipped: [10, process.pid] });
    expect(probe.killed).toEqual([]);
  });

  it("an entry with an OS start time sweeps on it, whatever its spawn time says", async () => {
    const l = new PidLedger(join(dir, "runs.jsonl"), fakeProbe({}));
    await l.record({ ...entry(40, 1000), spawnedAt: 1020 }); // start time matches exactly → kill
    await l.record({ ...entry(41, 1000), spawnedAt: 2500 }); // matches the spawn time only → keep
    const probe = fakeProbe({ 40: 1000, 41: 2500 });
    expect(await l.sweep(probe)).toEqual({ killed: [40], skipped: [41] });
  });

  it("a spawn-time-only entry is killed only within ±2 s of its spawn time", async () => {
    const l = new PidLedger(join(dir, "runs.jsonl"), fakeProbe({}));
    const spawned = (pid: number): PidEntry => ({
      pid,
      spawnedAt: 10_000,
      buildId: "b-1",
      orderId: `o-${pid}`,
    });
    for (const pid of [30, 31, 32, 33, 34]) await l.record(spawned(pid));
    // 30: +1.5 s → ours; 31: +2.5 s → recycled; 32: −1.9 s → ours; 33: −3 s → recycled; 34: gone
    const probe = fakeProbe({ 30: 11_500, 31: 12_500, 32: 8_100, 33: 7_000 });
    expect(await l.sweep(probe)).toEqual({ killed: [30, 32], skipped: [31, 33, 34] });
    expect(probe.killed).toEqual([30, 32]);
  });

  it("old entries (OS start time, no spawn time) still sweep as before", async () => {
    const path = join(dir, "runs.jsonl");
    await appendFile(
      path,
      '{"add":{"pid":50,"startedAt":1000,"buildId":"b","orderId":"o"}}\n' +
        '{"add":{"pid":51,"startedAt":1000,"buildId":"b","orderId":"o"}}\n',
    );
    const l = new PidLedger(path, fakeProbe({}));
    expect(await l.entries()).toEqual([
      { pid: 50, startedAt: 1000, buildId: "b", orderId: "o" },
      { pid: 51, startedAt: 1000, buildId: "b", orderId: "o" },
    ]);
    expect(await l.sweep(fakeProbe({ 50: 1900, 51: 2500 }))).toEqual({
      killed: [50],
      skipped: [51],
    });
  });

  it("rejects an entry with neither a start time nor a spawn time", async () => {
    const l = new PidLedger(join(dir, "runs.jsonl"), fakeProbe({}));
    await expect(l.record({ pid: 10, buildId: "b", orderId: "o" })).rejects.toThrow(/Invalid/);
  });

  it("records a spawn synchronously, then fills in the OS start time", async () => {
    const path = join(dir, "runs.jsonl");
    const l = new PidLedger(path, fakeProbe({ 60: 9_990 }));
    const spawned = { pid: 60, spawnedAt: 10_000, buildId: "b-1", orderId: "o-60" };
    void l.record(spawned);
    // On disk before any await: a kill right after spawn still leaves the pid in the ledger.
    expect(readFileSync(path, "utf8")).toContain('"pid":60');
    await vi.waitFor(async () => {
      expect(await new PidLedger(path).entries()).toEqual([{ ...spawned, startedAt: 9_990 }]);
    });
  });

  it("leaves the start time out when the lookup finds another process (or none)", async () => {
    const l = new PidLedger(join(dir, "runs.jsonl"), fakeProbe({ 61: 20_000 }));
    const recycled = { pid: 61, spawnedAt: 10_000, buildId: "b-1", orderId: "o-61" };
    const gone = { pid: 62, spawnedAt: 10_000, buildId: "b-1", orderId: "o-62" };
    await l.record(recycled);
    await l.record(gone);
    await settle();
    expect(await l.entries()).toEqual([recycled, gone]);
  });

  it("a start time that arrives after the run was removed doesn't bring it back", async () => {
    let answer: (v: number | undefined) => void = () => {};
    const probe: ProcessProbe = {
      startTimeOf: () => new Promise((r) => (answer = r)),
      killTree: async () => {},
    };
    const l = new PidLedger(join(dir, "runs.jsonl"), probe);
    await l.record({ pid: 70, spawnedAt: 10_000, buildId: "b-1", orderId: "o-70" });
    await l.remove(70);
    answer(10_000);
    await settle();
    expect(await l.entries()).toEqual([]);
  });

  it("a failing kill is reported as skipped", async () => {
    const l = new PidLedger(join(dir, "runs.jsonl"));
    await l.record(entry(10, 1000));
    const probe: ProcessProbe = {
      startTimeOf: async () => 1000,
      killTree: async () => {
        throw new Error("denied");
      },
    };
    expect(await l.sweep(probe)).toEqual({ killed: [], skipped: [10] });
  });
});

describe("osProcessProbe (real processes on this OS)", () => {
  const children: ChildProcess[] = [];
  afterEach(async () => {
    // Only the children this test spawned; wait for each to exit so nothing outlives the test.
    const spawned = children.splice(0);
    for (const c of spawned) {
      if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
    }
    await Promise.all(spawned.map((c) => exited(c)));
  });

  function sleeper(): Promise<ChildProcess> {
    const c = spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"], {
      stdio: "ignore",
      windowsHide: true,
      detached: process.platform !== "win32", // POSIX: lead a process group, like provider runs
    });
    children.push(c);
    return new Promise((resolve, reject) => {
      c.once("spawn", () => resolve(c));
      c.once("error", reject);
    });
  }

  const exited = (c: ChildProcess): Promise<void> =>
    c.exitCode !== null || c.signalCode !== null
      ? Promise.resolve()
      : new Promise((r) => c.once("exit", () => r()));

  it("reads a start time near spawn, kills a matching entry and spares a mismatched one", async () => {
    const probe = osProcessProbe();
    const before = Date.now();
    const target = await sleeper();
    const bystander = await sleeper();
    const after = Date.now();
    const pidT = target.pid as number;
    const pidB = bystander.pid as number;

    const startedAt = await probe.startTimeOf(pidT);
    expect(startedAt).toBeDefined();
    // The OS start time lies between "before spawn" and "spawn reported", give or take clock granularity;
    // not a fixed distance from `before`, because spawning takes seconds when the machine is saturated.
    expect(startedAt as number).toBeGreaterThanOrEqual(before - 5000);
    expect(startedAt as number).toBeLessThanOrEqual(after + 5000);

    const l = new PidLedger(join(dir, "runs.jsonl"));
    await l.record(entry(pidT, startedAt as number));
    await l.record(entry(pidB, (startedAt as number) - 3_600_000)); // right pid, wrong start time
    expect(await l.sweep(probe)).toEqual({ killed: [pidT], skipped: [pidB] });

    await exited(target);
    expect(bystander.exitCode).toBeNull();
    expect(bystander.signalCode).toBeNull();
    expect(await probe.startTimeOf(pidB)).toBeDefined();
    expect(await probe.startTimeOf(pidT)).toBeUndefined();
  });
});
