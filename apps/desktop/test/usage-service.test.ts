import type { ClaudeAccount, UsageSnapshot } from "@ce/contracts";
import { UsageSnapshot as UsageSnapshotSchema } from "@ce/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountUnavailableError } from "../src/main/accounts-store";
import type { ResolvedAccount } from "../src/main/engine-client";
import type { UsageProbeResult } from "../src/main/host-protocol";
import { createUsageService } from "../src/main/usage-service";

type Req = { provider: "claude"; account: ResolvedAccount } | { provider: "codex" };

const acct = (id: string, displayName: string, enabled = true): ClaudeAccount => ({
  id,
  driver: "claude",
  displayName,
  enabled,
  managedConfigDir: false,
  env: [],
});

const session = (usedPercent: number) => ({
  id: "five_hour",
  kind: "session" as const,
  label: "Session",
  usedPercent,
  windowMins: 300,
});

const good = (usedPercent: number, checkedAt: number, plan = "max"): UsageProbeResult => ({
  checkedAt,
  plan,
  windows: [session(usedPercent)],
});

const failed = (
  reason: "signed-out" | "unsupported" | "probe-failed" | "not-installed",
  checkedAt: number,
) => ({ checkedAt, windows: [], unavailable: { reason, message: "fixed" } }) as UsageProbeResult;

interface Deferred {
  promise: Promise<UsageProbeResult>;
  resolve: (r: UsageProbeResult) => void;
}
function deferred(): Deferred {
  let resolve: (r: UsageProbeResult) => void = () => {};
  const promise = new Promise<UsageProbeResult>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function setup(
  opts: {
    accounts?: ClaudeAccount[];
    probe?: (req: Req) => Promise<UsageProbeResult>;
    resolve?: (id: string) => Promise<ResolvedAccount>;
    /** Read time from the (fake) timers instead of the manual clock. */
    timerClock?: boolean;
  } = {},
) {
  let accounts = opts.accounts ?? [acct("work", "Work"), acct("play", "Play")];
  let clock = 1_000_000;
  const calls: Req[] = [];
  const changes: UsageSnapshot[] = [];
  const resolved: string[] = [];
  const service = createUsageService({
    engine: {
      usage: (req) => {
        calls.push(req);
        return (opts.probe ?? (async () => good(10, clock)))(req);
      },
    },
    accounts: {
      list: async () => ({ accounts }),
      resolveAccountEnv: async (id) => {
        resolved.push(String(id));
        if (opts.resolve) return opts.resolve(String(id));
        return { accountId: String(id), env: {} };
      },
    },
    now: () => (opts.timerClock ? Date.now() : clock),
    setTimer: (fn, ms) => {
      const h = setInterval(fn, ms);
      return () => clearInterval(h);
    },
    onChanged: (s) => changes.push(s),
    log: () => {},
  });
  return {
    service,
    calls,
    changes,
    resolved,
    advance: (ms: number) => {
      clock += ms;
    },
    setAccounts: (next: ClaudeAccount[]) => {
      accounts = next;
    },
  };
}

const claudeRows = (s: UsageSnapshot) => s.providers.find((p) => p.provider === "claude")?.accounts;
const codexRows = (s: UsageSnapshot) => s.providers.find((p) => p.provider === "codex")?.accounts;

describe("usage service", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts with an empty, valid snapshot", () => {
    const { service } = setup();
    expect(service.snapshot().providers).toEqual([]);
    expect(UsageSnapshotSchema.safeParse(service.snapshot()).success).toBe(true);
  });

  it("assembles two Claude accounts and Codex into one valid snapshot", async () => {
    const { service, calls } = setup({
      probe: async (req) =>
        req.provider === "codex"
          ? { checkedAt: 5, plan: "plus", windows: [session(40)] }
          : good(req.account.accountId === "work" ? 20 : 70, 5),
    });
    const snap = await service.refresh();
    expect(UsageSnapshotSchema.safeParse(snap).success).toBe(true);
    expect(snap.providers.map((p) => p.provider)).toEqual(["claude", "codex"]);
    expect(claudeRows(snap)?.map((a) => [a.accountId, a.label, a.windows[0]?.usedPercent])).toEqual(
      [
        ["work", "Work", 20],
        ["play", "Play", 70],
      ],
    );
    expect(codexRows(snap)).toEqual([
      {
        provider: "codex",
        accountId: "codex-default",
        label: "Codex",
        plan: "plus",
        checkedAt: 5,
        windows: [session(40)],
      },
    ]);
    expect(calls).toHaveLength(3);
    expect(service.snapshot()).toEqual(snap);
  });

  it("probes with the resolved account env", async () => {
    const { service, calls } = setup({
      accounts: [acct("work", "Work")],
      resolve: async (id) => ({ accountId: id, env: { CLAUDE_CONFIG_DIR: "C:\\w" } }),
    });
    await service.refresh({ provider: "claude" });
    expect(calls).toEqual([
      { provider: "claude", account: { accountId: "work", env: { CLAUDE_CONFIG_DIR: "C:\\w" } } },
    ]);
  });

  it("skips disabled accounts", async () => {
    const { service, resolved } = setup({
      accounts: [acct("work", "Work"), acct("off", "Off", false)],
    });
    const snap = await service.refresh({ provider: "claude" });
    expect(claudeRows(snap)?.map((a) => a.accountId)).toEqual(["work"]);
    expect(resolved).toEqual(["work"]);
  });

  it("never probes the discovery pseudo-account", async () => {
    const { service, calls, resolved } = setup({
      accounts: [acct("discovery", "Discovery"), acct("work", "Work")],
    });
    const snap = await service.refresh({ provider: "claude" });
    expect(claudeRows(snap)?.map((a) => a.accountId)).toEqual(["work"]);
    expect(resolved).toEqual(["work"]);
    expect(JSON.stringify(calls)).not.toContain("discovery");
  });

  it("omits the Codex provider entirely when Codex is not installed", async () => {
    const { service } = setup({
      probe: async (req) => (req.provider === "codex" ? failed("not-installed", 5) : good(10, 5)),
    });
    const snap = await service.refresh();
    expect(snap.providers.map((p) => p.provider)).toEqual(["claude"]);
  });

  it("shows an account whose env cannot be resolved as probe-failed without probing it", async () => {
    const { service, calls } = setup({
      accounts: [acct("work", "Work"), acct("bad", "Bad")],
      resolve: async (id) => {
        if (id === "bad") throw new AccountUnavailableError("The saved value of X can't be read");
        return { accountId: id, env: {} };
      },
    });
    const snap = await service.refresh({ provider: "claude" });
    const bad = claudeRows(snap)?.find((a) => a.accountId === "bad");
    expect(bad).toMatchObject({
      label: "Bad",
      windows: [],
      unavailable: { reason: "probe-failed" },
    });
    expect(JSON.stringify(bad)).not.toContain("saved value");
    expect(calls.map((c) => (c.provider === "claude" ? c.account.accountId : "codex"))).toEqual([
      "work",
    ]);
    expect(UsageSnapshotSchema.safeParse(snap).success).toBe(true);
  });

  it("keeps the last good windows as stale with the old checkedAt when a later probe fails", async () => {
    let n = 0;
    const { service } = setup({
      accounts: [acct("work", "Work")],
      probe: async (req) => {
        if (req.provider === "codex") return failed("not-installed", 1);
        n++;
        return n === 1 ? good(33, 111) : failed("probe-failed", 222);
      },
    });
    await service.refresh();
    const snap = await service.refresh();
    expect(claudeRows(snap)).toEqual([
      {
        provider: "claude",
        accountId: "work",
        label: "Work",
        plan: "max",
        checkedAt: 111,
        windows: [session(33)],
        stale: true,
        unavailable: { reason: "probe-failed", message: "fixed" },
      },
    ]);
    expect(UsageSnapshotSchema.safeParse(snap).success).toBe(true);
  });

  it.each(["signed-out", "unsupported"] as const)(
    "drops the old numbers instead of keeping them stale when the account becomes %s",
    async (reason) => {
      let n = 0;
      const { service } = setup({
        accounts: [acct("work", "Work")],
        probe: async (req) => {
          if (req.provider === "codex") return failed("not-installed", 1);
          n++;
          return n === 1 ? good(33, 111) : failed(reason, 222);
        },
      });
      await service.refresh();
      const snap = await service.refresh();
      expect(claudeRows(snap)).toEqual([
        {
          provider: "claude",
          accountId: "work",
          label: "Work",
          checkedAt: 222,
          windows: [],
          unavailable: { reason, message: "fixed" },
        },
      ]);
      expect(UsageSnapshotSchema.safeParse(snap).success).toBe(true);
    },
  );

  it("a later success replaces the stale numbers and clears the flags", async () => {
    let n = 0;
    const { service } = setup({
      accounts: [acct("work", "Work")],
      probe: async (req) => {
        if (req.provider === "codex") return failed("not-installed", 1);
        n++;
        return [good(33, 111), failed("probe-failed", 222), good(44, 333)][
          n - 1
        ] as UsageProbeResult;
      },
    });
    await service.refresh();
    await service.refresh();
    const snap = await service.refresh();
    expect(claudeRows(snap)?.[0]).toEqual({
      provider: "claude",
      accountId: "work",
      label: "Work",
      plan: "max",
      checkedAt: 333,
      windows: [session(44)],
    });
  });

  it("a failure with no earlier success is plain unavailable with no windows", async () => {
    const { service } = setup({
      accounts: [acct("work", "Work")],
      probe: async (req) =>
        req.provider === "codex" ? failed("not-installed", 1) : failed("signed-out", 9),
    });
    const snap = await service.refresh();
    expect(claudeRows(snap)?.[0]).toEqual({
      provider: "claude",
      accountId: "work",
      label: "Work",
      checkedAt: 9,
      windows: [],
      unavailable: { reason: "signed-out", message: "fixed" },
    });
  });

  it("concurrent refreshes of the same account share one probe", async () => {
    const gate = deferred();
    const { service, calls } = setup({
      accounts: [acct("work", "Work")],
      probe: (req) =>
        req.provider === "codex" ? Promise.resolve(failed("not-installed", 1)) : gate.promise,
    });
    const a = service.refresh();
    const b = service.refresh({ provider: "claude", accountId: "work" });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.filter((c) => c.provider === "claude")).toHaveLength(1);
    gate.resolve(good(5, 7));
    const [sa, sb] = await Promise.all([a, b]);
    expect(claudeRows(sa)?.[0]?.windows[0]?.usedPercent).toBe(5);
    expect(sb).toEqual(sa);
    expect(calls.filter((c) => c.provider === "claude")).toHaveLength(1);
  });

  it("a forced refresh waits for the probe in flight, then probes once more", async () => {
    const first = deferred();
    const second = deferred();
    let n = 0;
    const { service, calls } = setup({
      accounts: [acct("work", "Work")],
      probe: (req) => {
        if (req.provider === "codex") return Promise.resolve(failed("not-installed", 1));
        n++;
        return n === 1 ? first.promise : second.promise;
      },
    });
    const a = service.refresh({ provider: "claude" });
    await vi.advanceTimersByTimeAsync(0);
    const b = service.refresh({ provider: "claude", force: true });
    const c = service.refresh({ provider: "claude", force: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    first.resolve(good(10, 1));
    await a;
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    second.resolve(good(60, 2));
    const [sb, sc] = await Promise.all([b, c]);
    expect(claudeRows(sb)?.[0]?.windows[0]?.usedPercent).toBe(60);
    expect(sc).toEqual(sb);
    expect(calls).toHaveLength(2);
  });

  it("an account change (a forced refresh) mid-probe ends on the new login, not the old numbers", async () => {
    const stale = deferred();
    let signedOut = false;
    const { service } = setup({
      accounts: [acct("work", "Work")],
      probe: (req) => {
        if (req.provider === "codex") return Promise.resolve(failed("not-installed", 1));
        // The first probe started before the sign-out and answers with the old login's numbers.
        if (!signedOut) {
          signedOut = true;
          return stale.promise;
        }
        return Promise.resolve(failed("signed-out", 2));
      },
    });
    const running = service.refresh({ accountId: "work" });
    await vi.advanceTimersByTimeAsync(0);
    // Sign out mid-probe: main refreshes that account with `force`.
    const change = service.refresh({ accountId: "work", force: true });
    stale.resolve(good(55, 1));
    await running;
    const final = await change;
    expect(claudeRows(final)?.[0]?.unavailable?.reason).toBe("signed-out");
    expect(claudeRows(final)?.[0]?.windows).toEqual([]);
    expect(claudeRows(service.snapshot())?.[0]?.unavailable?.reason).toBe("signed-out");
  });

  it("a narrowed refresh probes only that provider or account", async () => {
    const { service, calls } = setup();
    await service.refresh({ provider: "claude", accountId: "play" });
    expect(calls).toHaveLength(1);
    await service.refresh({ provider: "codex" });
    expect(calls.map((c) => c.provider)).toEqual(["claude", "codex"]);
  });

  it("drops accounts that were removed or turned off since the last refresh", async () => {
    const { service, setAccounts } = setup();
    await service.refresh();
    setAccounts([acct("work", "Work"), acct("play", "Play", false)]);
    const snap = await service.refresh({ provider: "codex" });
    expect(claudeRows(snap)?.map((a) => a.accountId)).toEqual(["work"]);
  });

  describe("ensureFresh", () => {
    it("probes everything the first time", async () => {
      const { service, calls } = setup();
      await service.ensureFresh();
      expect(calls).toHaveLength(3);
    });

    it("does nothing while the cache is within the max age", async () => {
      const { service, calls, advance } = setup();
      await service.ensureFresh();
      advance(60_000);
      const snap = await service.ensureFresh();
      expect(calls).toHaveLength(3);
      expect(snap).toEqual(service.snapshot());
    });

    it("probes again once the cache is older than the max age", async () => {
      const { service, calls, advance } = setup();
      await service.ensureFresh();
      advance(60_001);
      await service.ensureFresh();
      expect(calls).toHaveLength(6);
    });

    it("honours a custom max age", async () => {
      const { service, calls, advance } = setup();
      await service.ensureFresh();
      advance(10_001);
      await service.ensureFresh(10_000);
      expect(calls).toHaveLength(6);
    });

    it("re-probes a failed account by when it was tried, not by its stale checkedAt", async () => {
      let n = 0;
      const { service, calls, advance } = setup({
        accounts: [acct("work", "Work")],
        probe: async (req) => {
          if (req.provider === "codex") return failed("not-installed", 1);
          n++;
          return n === 1 ? good(10, 1) : failed("probe-failed", 2);
        },
      });
      await service.ensureFresh();
      advance(70_000);
      await service.ensureFresh();
      const afterFail = calls.length;
      advance(5_000);
      await service.ensureFresh();
      expect(calls).toHaveLength(afterFail);
    });

    it("probes only the accounts that are older than the max age", async () => {
      const { service, calls, advance } = setup();
      await service.refresh({ provider: "claude", accountId: "work" });
      advance(61_000);
      await service.refresh({ provider: "claude", accountId: "play" });
      calls.length = 0;
      await service.ensureFresh();
      const probed = calls.map((c) => (c.provider === "claude" ? c.account.accountId : "codex"));
      expect(probed.sort()).toEqual(["codex", "work"]);
    });
  });

  describe("onChanged", () => {
    it("fires once when the snapshot changes and not again when a refresh yields the same numbers", async () => {
      const { service, changes, advance } = setup({
        accounts: [acct("work", "Work")],
        probe: async (req) => (req.provider === "codex" ? failed("not-installed", 1) : good(10, 5)),
      });
      await service.refresh();
      expect(changes).toHaveLength(1);
      advance(1_000);
      await service.refresh();
      expect(changes).toHaveLength(1);
      expect(UsageSnapshotSchema.safeParse(changes[0]).success).toBe(true);
    });

    it("fires again when the numbers change", async () => {
      let pct = 10;
      const { service, changes } = setup({
        accounts: [acct("work", "Work")],
        probe: async (req) =>
          req.provider === "codex" ? failed("not-installed", 1) : good(pct, 5),
      });
      await service.refresh();
      pct = 20;
      await service.refresh();
      expect(changes).toHaveLength(2);
      expect(claudeRows(changes[1] as UsageSnapshot)?.[0]?.windows[0]?.usedPercent).toBe(20);
    });

    it("fires when an account is renamed", async () => {
      const { service, changes, setAccounts } = setup({ accounts: [acct("work", "Work")] });
      await service.refresh({ provider: "claude" });
      setAccounts([acct("work", "Work 2")]);
      await service.refresh({ provider: "claude" });
      expect(changes).toHaveLength(2);
    });
  });

  describe("polling", () => {
    const FIVE_MIN = 5 * 60_000;

    it("does not poll until the window is focused", async () => {
      const { calls } = setup();
      await vi.advanceTimersByTimeAsync(FIVE_MIN * 3);
      expect(calls).toHaveLength(0);
    });

    it("probes on focus, then every 5 minutes while focused", async () => {
      const { service, calls } = setup({ accounts: [acct("work", "Work")] });
      service.setFocused(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(2); // work + codex
      await vi.advanceTimersByTimeAsync(FIVE_MIN - 1);
      expect(calls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(FIVE_MIN);
      expect(calls).toHaveLength(6);
    });

    it("stops when the window loses focus", async () => {
      const { service, calls } = setup({ accounts: [acct("work", "Work")] });
      service.setFocused(true);
      await vi.advanceTimersByTimeAsync(0);
      service.setFocused(false);
      await vi.advanceTimersByTimeAsync(FIVE_MIN * 4);
      expect(calls).toHaveLength(2);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("focusing twice does not start two polls or probe twice", async () => {
      const { service, calls } = setup({ accounts: [acct("work", "Work")] });
      service.setFocused(true);
      service.setFocused(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(FIVE_MIN);
      expect(calls).toHaveLength(4);
      expect(vi.getTimerCount()).toBe(1);
    });

    it("refocusing within the poll interval does not probe again", async () => {
      const { service, calls } = setup({ accounts: [acct("work", "Work")] });
      service.setFocused(true);
      await vi.advanceTimersByTimeAsync(0);
      for (let i = 0; i < 5; i++) {
        service.setFocused(false);
        service.setFocused(true);
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(calls).toHaveLength(2);
    });

    it("refocusing after the poll interval refreshes at once", async () => {
      const { service, calls, advance } = setup({ accounts: [acct("work", "Work")] });
      service.setFocused(true);
      await vi.advanceTimersByTimeAsync(0);
      service.setFocused(false);
      advance(FIVE_MIN + 1);
      service.setFocused(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(4);
    });

    it("still refreshes when the window is refocused more often than every 5 minutes", async () => {
      const times: number[] = [];
      const { service } = setup({
        accounts: [acct("work", "Work")],
        timerClock: true,
        probe: async (req) => {
          if (req.provider === "claude") times.push(Date.now());
          return req.provider === "codex" ? failed("not-installed", 1) : good(10, 1);
        },
      });
      // 4 minutes focused, 4 minutes away, for 20 minutes: the 5-minute timer alone never fires.
      for (let i = 0; i < 5; i++) {
        service.setFocused(i % 2 === 0);
        await vi.advanceTimersByTimeAsync(4 * 60_000);
      }
      expect(times.length).toBeGreaterThanOrEqual(3);
      for (let i = 1; i < times.length; i++) {
        expect((times[i] as number) - (times[i - 1] as number)).toBeGreaterThanOrEqual(FIVE_MIN);
      }
    });

    it("dispose stops the poll, silences onChanged and ignores later refreshes", async () => {
      const { service, calls, changes } = setup({ accounts: [acct("work", "Work")] });
      service.setFocused(true);
      service.dispose();
      expect(vi.getTimerCount()).toBe(0);
      await service.refresh();
      expect(calls).toHaveLength(0);
      expect(changes).toHaveLength(0);
      service.setFocused(true);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("dispose", () => {
    it("while a probe is in flight caches and posts nothing, and the queued follow-up never runs", async () => {
      const gate = deferred();
      const { service, calls, changes } = setup({
        accounts: [acct("work", "Work")],
        probe: () => gate.promise,
      });
      const a = service.refresh({ provider: "claude" });
      await vi.advanceTimersByTimeAsync(0);
      const b = service.refresh({ provider: "claude", force: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(1);
      service.dispose();
      gate.resolve(good(50, 9));
      await Promise.all([a, b]);
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(1);
      expect(changes).toHaveLength(0);
      expect(service.snapshot().providers).toEqual([]);
    });

    it("between resolving the account and probing never reaches the engine", async () => {
      const gate = deferred();
      const { service, calls, resolved } = setup({
        accounts: [acct("work", "Work")],
        resolve: async (id) => {
          await gate.promise;
          return { accountId: id, env: {} };
        },
      });
      const done = service.refresh({ provider: "claude" });
      await vi.advanceTimersByTimeAsync(0);
      expect(resolved).toEqual(["work"]);
      service.dispose();
      gate.resolve(good(1, 1));
      await done;
      expect(calls).toHaveLength(0);
    });
  });

  it("a probe that throws while folding its result does not wedge later forced refreshes", async () => {
    const gates = [deferred(), deferred(), deferred(), deferred()];
    let n = 0;
    const logs: string[] = [];
    let clock = 1;
    const service = createUsageService({
      engine: {
        usage: () => {
          const gate = gates[n++];
          return (gate as Deferred).promise;
        },
      },
      accounts: {
        list: async () => ({ accounts: [acct("work", "Work")] }),
        resolveAccountEnv: async (id) => ({ accountId: String(id), env: {} }),
      },
      now: () => clock++,
      setTimer: () => () => {},
      onChanged: () => {},
      log: (line) => {
        logs.push(line);
        throw new Error("log failed");
      },
    });
    const claude = { provider: "claude" } as const;
    const a = service.refresh(claude);
    await vi.advanceTimersByTimeAsync(0);
    const b = service.refresh({ ...claude, force: true });
    await vi.advanceTimersByTimeAsync(0);
    // Duplicate window ids fail validation; logging that throws makes the probe itself reject.
    (gates[0] as Deferred).resolve({ checkedAt: 1, windows: [session(1), session(2)] });
    await expect(a).resolves.toBeDefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(n).toBe(2);
    (gates[1] as Deferred).resolve(good(5, 2));
    await expect(b).resolves.toBeDefined();

    const c = service.refresh(claude);
    await vi.advanceTimersByTimeAsync(0);
    const d = service.refresh({ ...claude, force: true });
    await vi.advanceTimersByTimeAsync(0);
    (gates[2] as Deferred).resolve(good(6, 3));
    await c;
    await vi.advanceTimersByTimeAsync(0);
    expect(n).toBe(4);
    (gates[3] as Deferred).resolve(good(7, 4));
    await d;
    expect(logs.length).toBeGreaterThan(0);
  });

  it("drops an account whose assembled usage fails validation, logging a fixed line", async () => {
    const logs: string[] = [];
    let clock = 1;
    const service = createUsageService({
      engine: {
        usage: async (req) =>
          // Two windows with one id: the contract rejects it (the host would have too).
          req.provider === "codex"
            ? failed("not-installed", 1)
            : {
                checkedAt: 1,
                windows: [session(1), session(2)],
              },
      },
      accounts: {
        list: async () => ({ accounts: [acct("work", "Work")] }),
        resolveAccountEnv: async (id) => ({ accountId: String(id), env: {} }),
      },
      now: () => clock++,
      setTimer: () => () => {},
      onChanged: () => {},
      log: (line) => logs.push(line),
    });
    const snap = await service.refresh();
    expect(claudeRows(snap) ?? []).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toContain("work");
    expect(UsageSnapshotSchema.safeParse(snap).success).toBe(true);
  });

  it("never rejects when the account list or the engine throws", async () => {
    const service = createUsageService({
      engine: {
        usage: async () => {
          throw new Error("boom C:\\secret");
        },
      },
      accounts: {
        list: async () => ({ accounts: [acct("work", "Work")] }),
        resolveAccountEnv: async (id) => ({ accountId: String(id), env: {} }),
      },
      now: () => 5,
      setTimer: () => () => {},
      onChanged: () => {},
      log: () => {},
    });
    const snap = await service.refresh();
    expect(claudeRows(snap)?.[0]).toMatchObject({ unavailable: { reason: "probe-failed" } });
    expect(JSON.stringify(snap)).not.toContain("secret");

    const broken = createUsageService({
      engine: { usage: async () => good(1, 1) },
      accounts: {
        list: async () => {
          throw new Error("disk");
        },
        resolveAccountEnv: async (id) => ({ accountId: String(id), env: {} }),
      },
      now: () => 5,
      setTimer: () => () => {},
      onChanged: () => {},
      log: () => {},
    });
    await expect(broken.refresh()).resolves.toEqual(broken.snapshot());
  });
});
