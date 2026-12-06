import { EngineEvent, type SignInProgress } from "@ce/contracts";
import { describe, expect, it, vi } from "vitest";
import { createEngineClient, type HostHandle } from "../src/main/engine-client";

const at = "2026-12-05T00:00:00.000Z";

class FakeHost implements HostHandle {
  sent: unknown[] = [];
  killed = false;
  #onMessage: (m: unknown) => void = () => {};
  #onExit: (code: number) => void = () => {};
  postMessage(m: unknown) {
    this.sent.push(m);
  }
  kill() {
    this.killed = true;
    this.#onExit(1);
  }
  onMessage(cb: (m: unknown) => void) {
    this.#onMessage = cb;
  }
  onExit(cb: (code: number) => void) {
    this.#onExit = cb;
  }
  emit(m: unknown) {
    this.#onMessage(m);
  }
  exit(code: number) {
    this.#onExit(code);
  }
}

function setup(
  opts: { statusTimeoutMs?: number; killGraceMs?: number; accountTimeoutMs?: number } = {},
) {
  const hosts: FakeHost[] = [];
  const events: EngineEvent[] = [];
  let n = 0;
  const client = createEngineClient({
    fork: () => {
      const h = new FakeHost();
      hosts.push(h);
      return h;
    },
    sendEvent: (e) => events.push(e),
    newId: () => `build-${++n}`,
    ...opts,
  });
  return { client, hosts, events };
}

const started = (buildId: string, seq: number): EngineEvent => ({
  type: "build.started",
  buildId,
  seq,
  at,
  prompt: "p",
});

describe("engine client", () => {
  it("forks the host lazily, only on first use", () => {
    const { client, hosts } = setup();
    expect(hosts).toHaveLength(0);

    expect(hosts).toHaveLength(1);

    expect(hosts).toHaveLength(1);
  });

  it("generates the buildId in main and sends start to the host", () => {
    const { client, hosts } = setup();

    expect(hosts[0]?.sent).toEqual([

    ]);
  });

  it("rejects an invalid start payload without forking", () => {
    const { client, hosts } = setup();

    expect(hosts).toHaveLength(0);
  });

  it("forwards valid events for known builds and drops everything else", () => {
    const { client, hosts, events } = setup();

    hosts[0]?.emit({ kind: "event", event: started(buildId, 0) });
    hosts[0]?.emit({ kind: "event", event: started("forged", 0) });
    hosts[0]?.emit({ kind: "event", event: { type: "evil" } });
    hosts[0]?.emit("garbage");
    expect(events.map((e) => e.buildId)).toEqual([buildId]);
  });

  it("forwards cancel only for known builds", () => {
    const { client, hosts } = setup();

    client.cancelBuild({ buildId: "unknown" });
    client.cancelBuild({ buildId });
    expect(hosts[0]?.sent).toEqual([

      { kind: "cancel", buildId },
    ]);
    expect(() => client.cancelBuild(42)).toThrow();
  });

  it("forwards answers only for known builds and validates them", () => {
    const { client, hosts } = setup();

    const answers = [{ questionId: "tone", answer: "Spooky" }];
    client.submitAnswers({ buildId: "unknown", answers });
    client.submitAnswers({ buildId, answers });
    expect(hosts[0]?.sent).toEqual([

      { kind: "answers", buildId, answers },
    ]);
    expect(() => client.submitAnswers({ buildId, answers: "nope" })).toThrow();
  });

  it("does not fork a host for answers or cancel", () => {
    const { client, hosts } = setup();
    client.submitAnswers({ buildId: "b", answers: [] });
    client.cancelBuild({ buildId: "b" });
    expect(hosts).toHaveLength(0);
  });

  it("fails in-flight builds with engine-crashed and re-forks on next use", () => {
    const { client, hosts, events } = setup();

    hosts[0]?.emit({ kind: "event", event: started(buildId, 0) });
    hosts[0]?.exit(1);
    expect(events.at(-1)).toMatchObject({
      type: "build.failed",
      buildId,
      seq: 1,
      reason: "engine-crashed",
    });

    expect(hosts).toHaveLength(2);
  });

  it("resolves getStatus from the host's status message", async () => {
    const { client, hosts } = setup();
    const p = client.getStatus();
    const status = {
      providers: [{ id: "claude", status: { installed: true, version: "2.1.330" } }],
    };
    hosts[0]?.emit({ kind: "status", status });
    await expect(p).resolves.toEqual(status);
  });

  it("rejects getStatus when the host dies", async () => {
    const { client, hosts } = setup();
    const p = client.getStatus();
    hosts[0]?.exit(1);
    await expect(p).rejects.toThrow();
  });

  it("rejects getStatus on timeout", async () => {
    vi.useFakeTimers();
    try {
      const { client } = setup({ statusTimeoutMs: 100 });
      const assertion = expect(client.getStatus()).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(101);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("shutdown sends shutdown and resolves when the host exits", async () => {
    const { client, hosts } = setup();

    const done = client.shutdown();
    expect(hosts[0]?.sent.at(-1)).toEqual({ kind: "shutdown" });
    hosts[0]?.exit(0);
    await done;
    expect(hosts[0]?.killed).toBe(false);
  });

  it("shutdown kills the host after the grace period", async () => {
    vi.useFakeTimers();
    try {
      const { client, hosts } = setup({ killGraceMs: 2000 });

      const done = client.shutdown();
      await vi.advanceTimersByTimeAsync(1999);
      expect(hosts[0]?.killed).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      await done;
      expect(hosts[0]?.killed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shutdown without a host resolves immediately", async () => {
    const { client } = setup();
    await expect(client.shutdown()).resolves.toBeUndefined();
  });

  describe("accounts", () => {
    const account = { accountId: "work", env: { CLAUDE_CONFIG_DIR: "C:\\acc\\work" } };
    const other = { accountId: "play", env: {} };
    const progress = (
      id: string,
      state: SignInProgress["state"],
      extra: Partial<SignInProgress> = {},
    ): SignInProgress => ({ id, state, ...extra });
    const requestIdOf = (host: FakeHost | undefined, kind: string, index = 0): string => {
      const sent = (host?.sent ?? []) as Array<{ kind: string; requestId?: string }>;
      const found = sent.filter((m) => m.kind === kind);
      const id = found[index]?.requestId;
      if (!id) throw new Error(`no ${kind} command #${index}`);
      return id;
    };

    it("puts the account in the start command when given, and not otherwise", () => {
      const { client, hosts } = setup();


      expect(hosts[0]?.sent).toEqual([


      ]);
    });

    it("failBuild emits one build.failed with the reason and detail, and forks no host", () => {
      const { client, hosts, events } = setup();
      const res = client.failBuild("account", "Claude Work is turned off in Settings");
      expect(res).toEqual({ buildId: "build-1" });
      expect(hosts).toHaveLength(0);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: "build.failed",
        buildId: "build-1",
        seq: 0,
        reason: "account",
        detail: "Claude Work is turned off in Settings",
      });
      expect(EngineEvent.safeParse(events[0]).success).toBe(true);
    });

    it("failBuild without detail omits it", () => {
      const { client, events } = setup();
      client.failBuild("account");
      expect(events[0]).not.toHaveProperty("detail");
    });

    it("correlates two status requests in flight by requestId", async () => {
      const { client, hosts } = setup();
      const a = client.accountStatus(account);
      const b = client.accountStatus(other);
      expect(hosts[0]?.sent).toEqual([
        { kind: "accountStatus", requestId: "build-1", account },
        { kind: "accountStatus", requestId: "build-2", account: other },
      ]);
      const idA = requestIdOf(hosts[0], "accountStatus", 0);
      const idB = requestIdOf(hosts[0], "accountStatus", 1);
      hosts[0]?.emit({
        kind: "accountStatus",
        requestId: idB,
        status: { installed: true, version: "B", checkedAt: 2 },
      });
      hosts[0]?.emit({
        kind: "accountStatus",
        requestId: idA,
        status: { installed: true, version: "A", checkedAt: 1 },
      });
      await expect(a).resolves.toMatchObject({ version: "A" });
      await expect(b).resolves.toMatchObject({ version: "B" });
    });

    it("ignores replies with an unknown requestId", async () => {
      const { client, hosts } = setup();
      const a = client.accountStatus(account);
      hosts[0]?.emit({
        kind: "accountStatus",
        requestId: "forged",
        status: { installed: true, checkedAt: 1 },
      });
      hosts[0]?.emit({ kind: "signOutResult", requestId: "forged", ok: true });
      hosts[0]?.emit({
        kind: "signInProgress",
        requestId: "forged",
        progress: progress("work", "signed-in"),
      });
      const id = requestIdOf(hosts[0], "accountStatus");
      hosts[0]?.emit({
        kind: "accountStatus",
        requestId: id,
        status: { installed: false, checkedAt: 3 },
      });
      await expect(a).resolves.toEqual({ installed: false, checkedAt: 3 });
    });

    it("correlates two sign-outs in flight by requestId", async () => {
      const { client, hosts } = setup();
      const a = client.signOut(account);
      const b = client.signOut(other);
      const idA = requestIdOf(hosts[0], "signOut", 0);
      const idB = requestIdOf(hosts[0], "signOut", 1);
      hosts[0]?.emit({ kind: "signOutResult", requestId: idB, ok: false, error: "nope" });
      hosts[0]?.emit({ kind: "signOutResult", requestId: idA, ok: true });
      await expect(a).resolves.toEqual({ ok: true });
      await expect(b).resolves.toEqual({ ok: false, error: "nope" });
    });

    it("times out a status check and a sign-out with plain errors", async () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(1_000_000);
        const { client, hosts } = setup({ accountTimeoutMs: 100 });
        const status = client.accountStatus(account);
        const out = client.signOut(account);
        await vi.advanceTimersByTimeAsync(101);
        await expect(status).resolves.toEqual({
          installed: false,
          checkedAt: 1_000_100,
          error: "Timed out checking this account.",
        });
        await expect(out).resolves.toEqual({ ok: false, error: "Timed out signing out." });
        // A late reply after the timeout is dropped without effect.
        hosts[0]?.emit({
          kind: "accountStatus",
          requestId: requestIdOf(hosts[0], "accountStatus"),
          status: { installed: true, checkedAt: 1 },
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("uses a 20 s default account timeout", async () => {
      vi.useFakeTimers();
      try {
        const { client } = setup();
        const out = client.signOut(account);
        let settled = false;
        void out.then(() => {
          settled = true;
        });
        await vi.advanceTimersByTimeAsync(19_999);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(2);
        await expect(out).resolves.toMatchObject({ ok: false });
      } finally {
        vi.useRealTimers();
      }
    });

    it("streams sign-in progress in order and settles on signed-in", async () => {
      const { client, hosts } = setup();
      const seen: SignInProgress[] = [];
      const done = client.signIn(account, "claudeai", (p) => seen.push(p));
      expect(hosts[0]?.sent).toEqual([
        { kind: "signIn", requestId: "build-1", method: "claudeai", account },
      ]);
      const requestId = requestIdOf(hosts[0], "signIn");
      const url = "https://claude.ai/oauth/authorize?state=s";
      for (const p of [
        progress("work", "starting"),
        progress("work", "waiting-for-browser", { url }),
        progress("work", "signed-in"),
      ]) {
        hosts[0]?.emit({ kind: "signInProgress", requestId, progress: p });
      }
      await done;
      expect(seen.map((p) => p.state)).toEqual(["starting", "waiting-for-browser", "signed-in"]);
      expect(seen[1]?.url).toBe(url);
      // After a terminal state the request is forgotten.
      hosts[0]?.emit({
        kind: "signInProgress",
        requestId,
        progress: progress("work", "failed", { error: "late" }),
      });
      expect(seen).toHaveLength(3);
    });

    it.each([
      ["failed", { error: "Sign-in failed." }],
      ["canceled", {}],
    ] as const)("settles a sign-in on %s", async (state, extra) => {
      const { client, hosts } = setup();
      const seen: SignInProgress[] = [];
      const done = client.signIn(account, "console", (p) => seen.push(p));
      const requestId = requestIdOf(hosts[0], "signIn");
      hosts[0]?.emit({
        kind: "signInProgress",
        requestId,
        progress: progress("work", "starting"),
      });
      hosts[0]?.emit({
        kind: "signInProgress",
        requestId,
        progress: progress("work", state, extra),
      });
      await done;
      expect(seen.map((p) => p.state)).toEqual(["starting", state]);
    });

    it("supersedes a pending sign-in for the same account and drops the old run's late progress", async () => {
      const { client, hosts } = setup();
      const oldSeen: SignInProgress[] = [];
      const newSeen: SignInProgress[] = [];
      const oldDone = client.signIn(account, "claudeai", (p) => oldSeen.push(p));
      const oldId = requestIdOf(hosts[0], "signIn", 0);
      hosts[0]?.emit({
        kind: "signInProgress",
        requestId: oldId,
        progress: progress("work", "starting"),
      });
      const newDone = client.signIn(account, "sso", (p) => newSeen.push(p));
      const newId = requestIdOf(hosts[0], "signIn", 1);
      expect(newId).not.toBe(oldId);
      // The old one settles at once, without a terminal progress.
      await oldDone;
      // The host aborts the old run and still sends its late `canceled` under the old id.
      hosts[0]?.emit({
        kind: "signInProgress",
        requestId: oldId,
        progress: progress("work", "canceled"),
      });
      hosts[0]?.emit({
        kind: "signInProgress",
        requestId: newId,
        progress: progress("work", "starting"),
      });
      hosts[0]?.emit({
        kind: "signInProgress",
        requestId: newId,
        progress: progress("work", "signed-in"),
      });
      await newDone;
      expect(oldSeen.map((p) => p.state)).toEqual(["starting"]);
      expect(newSeen.map((p) => p.state)).toEqual(["starting", "signed-in"]);
    });

    it("lets sign-ins for different accounts run side by side", async () => {
      const { client, hosts } = setup();
      const a: SignInProgress[] = [];
      const b: SignInProgress[] = [];
      const doneA = client.signIn(account, "claudeai", (p) => a.push(p));
      const doneB = client.signIn(other, "claudeai", (p) => b.push(p));
      hosts[0]?.emit({
        kind: "signInProgress",
        requestId: requestIdOf(hosts[0], "signIn", 1),
        progress: progress("play", "signed-in"),
      });
      hosts[0]?.emit({
        kind: "signInProgress",
        requestId: requestIdOf(hosts[0], "signIn", 0),
        progress: progress("work", "canceled"),
      });
      await Promise.all([doneA, doneB]);
      expect(a.map((p) => p.state)).toEqual(["canceled"]);
      expect(b.map((p) => p.state)).toEqual(["signed-in"]);
    });

    it("signInCancel posts the cancel for the account and forks no host", () => {
      const none = setup();
      none.client.signInCancel("work");
      expect(none.hosts).toHaveLength(0);

      const { client, hosts } = setup();
      void client.signIn(account, "claudeai", () => {});
      client.signInCancel("work");
      expect(hosts[0]?.sent.at(-1)).toEqual({ kind: "signInCancel", accountId: "work" });
    });

    it("strips a disallowed sign-in url (keeping the state) and passes an allowed one", async () => {
      const { client, hosts } = setup();
      const seen: SignInProgress[] = [];
      const done = client.signIn(account, "claudeai", (p) => seen.push(p));
      const requestId = requestIdOf(hosts[0], "signIn");
      const bad = "https://claude.ai.evil.com/oauth?code=secret";
      const good = "https://claude.ai/oauth/authorize?state=s";
      hosts[0]?.emit({
        kind: "signInProgress",
        requestId,
        progress: progress("work", "waiting-for-browser", { url: bad }),
      });
      hosts[0]?.emit({
        kind: "signInProgress",
        requestId,
        progress: progress("work", "waiting-for-browser", { url: good }),
      });
      hosts[0]?.emit({ kind: "signInProgress", requestId, progress: progress("work", "canceled") });
      await done;
      expect(seen[0]).toEqual({ id: "work", state: "waiting-for-browser" });
      expect(seen[0]).not.toHaveProperty("url");
      expect(seen[1]?.url).toBe(good);
    });

    it("never logs the sign-in url, the account or its env", async () => {
      const spies = [
        vi.spyOn(console, "log").mockImplementation(() => {}),
        vi.spyOn(console, "error").mockImplementation(() => {}),
        vi.spyOn(console, "warn").mockImplementation(() => {}),
      ];
      try {
        const { client, hosts } = setup();
        const secretAccount = { accountId: "work", env: { ANTHROPIC_API_KEY: "sk-secret-value" } };
        const done = client.signIn(secretAccount, "claudeai", () => {});
        const requestId = requestIdOf(hosts[0], "signIn");
        hosts[0]?.emit({
          kind: "signInProgress",
          requestId,
          progress: progress("work", "waiting-for-browser", {
            url: "https://evil.example/?code=sign-in-secret",
          }),
        });
        hosts[0]?.emit({ kind: "signInProgress", requestId, progress: { id: "work" } });
        hosts[0]?.emit({ kind: "signInProgress", requestId, progress: progress("work", "failed") });
        await done;
        const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
        expect(logged).not.toContain("sign-in-secret");
        expect(logged).not.toContain("sk-secret-value");
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });

    it("keeps routing when onProgress throws, with no unhandled rejection", async () => {
      const { client, hosts } = setup();
      const seen: SignInProgress[] = [];
      const done = client.signIn(account, "claudeai", (p) => {
        seen.push(p);
        throw new Error("boom");
      });
      const requestId = requestIdOf(hosts[0], "signIn");
      hosts[0]?.emit({ kind: "signInProgress", requestId, progress: progress("work", "starting") });
      hosts[0]?.emit({
        kind: "signInProgress",
        requestId,
        progress: progress("work", "signed-in"),
      });
      await done;
      expect(seen.map((p) => p.state)).toEqual(["starting", "signed-in"]);
    });

    it("fails pending status, sign-out and sign-in when the host exits", async () => {
      const { client, hosts } = setup();
      const seen: SignInProgress[] = [];
      const status = client.accountStatus(account);
      const out = client.signOut(account);
      const inn = client.signIn(other, "claudeai", (p) => seen.push(p));
      hosts[0]?.exit(1);
      await expect(status).resolves.toMatchObject({
        installed: false,
        error: "The engine stopped.",
      });
      await expect(out).resolves.toEqual({ ok: false, error: "The engine stopped." });
      await inn;
      expect(seen).toEqual([{ id: "play", state: "failed", error: "The engine stopped." }]);
    });

    describe("usage", () => {
      const okResult = {
        checkedAt: 5,
        plan: "max",
        windows: [
          { id: "five_hour", kind: "session", label: "Session", usedPercent: 10, windowMins: 300 },
        ],
      };

      it("sends a claude usage command with the account and resolves with the host's result", async () => {
        const { client, hosts } = setup();
        const p = client.usage({ provider: "claude", account });
        expect(hosts[0]?.sent).toEqual([
          { kind: "usage", requestId: "build-1", provider: "claude", account },
        ]);
        hosts[0]?.emit({ kind: "usageResult", requestId: "build-1", result: okResult });
        await expect(p).resolves.toEqual(okResult);
      });

      it("sends a codex usage command without an account", async () => {
        const { client, hosts } = setup();
        const p = client.usage({ provider: "codex" });
        expect(hosts[0]?.sent).toEqual([
          { kind: "usage", requestId: "build-1", provider: "codex" },
        ]);
        hosts[0]?.emit({ kind: "usageResult", requestId: "build-1", result: okResult });
        await expect(p).resolves.toEqual(okResult);
      });

      it("correlates two usage requests in flight by requestId", async () => {
        const { client, hosts } = setup();
        const a = client.usage({ provider: "claude", account });
        const b = client.usage({ provider: "claude", account: other });
        const idA = requestIdOf(hosts[0], "usage", 0);
        const idB = requestIdOf(hosts[0], "usage", 1);
        hosts[0]?.emit({
          kind: "usageResult",
          requestId: idB,
          result: { ...okResult, checkedAt: 2 },
        });
        hosts[0]?.emit({
          kind: "usageResult",
          requestId: idA,
          result: { ...okResult, checkedAt: 1 },
        });
        await expect(a).resolves.toMatchObject({ checkedAt: 1 });
        await expect(b).resolves.toMatchObject({ checkedAt: 2 });
      });

      it("ignores a usage reply with an unknown requestId", async () => {
        const { client, hosts } = setup();
        const p = client.usage({ provider: "codex" });
        hosts[0]?.emit({ kind: "usageResult", requestId: "forged", result: okResult });
        hosts[0]?.emit({
          kind: "usageResult",
          requestId: requestIdOf(hosts[0], "usage"),
          result: { ...okResult, checkedAt: 9 },
        });
        await expect(p).resolves.toMatchObject({ checkedAt: 9 });
      });

      it("drops an invalid usage reply and lets the request time out as probe-failed", async () => {
        vi.useFakeTimers();
        try {
          vi.setSystemTime(1_000);
          const { client, hosts } = setup();
          const errors = vi.spyOn(console, "error").mockImplementation(() => {});
          const p = client.usage({ provider: "codex" });
          hosts[0]?.emit({
            kind: "usageResult",
            requestId: requestIdOf(hosts[0], "usage"),
            result: { ...okResult, env: { SECRET: "x" } },
          });
          await vi.advanceTimersByTimeAsync(25_000);
          await expect(p).resolves.toEqual({
            checkedAt: 26_000,
            windows: [],
            unavailable: { reason: "probe-failed" },
          });
          errors.mockRestore();
        } finally {
          vi.useRealTimers();
        }
      });

      it("gives up after 25 seconds with probe-failed", async () => {
        vi.useFakeTimers();
        try {
          vi.setSystemTime(2_000);
          const { client } = setup();
          const p = client.usage({ provider: "codex" });
          await vi.advanceTimersByTimeAsync(24_999);
          let settled = false;
          void p.then(() => {
            settled = true;
          });
          await vi.advanceTimersByTimeAsync(0);
          expect(settled).toBe(false);
          await vi.advanceTimersByTimeAsync(1);
          await expect(p).resolves.toEqual({
            checkedAt: 27_000,
            windows: [],
            unavailable: { reason: "probe-failed" },
          });
        } finally {
          vi.useRealTimers();
        }
      });

      it("resolves probe-failed when the host exits", async () => {
        const { client, hosts } = setup();
        const p = client.usage({ provider: "claude", account });
        hosts[0]?.exit(1);
        await expect(p).resolves.toMatchObject({
          windows: [],
          unavailable: { reason: "probe-failed" },
        });
      });

      it("resolves probe-failed when the host cannot be reached", async () => {
        const { client, hosts } = setup();
        const p0 = client.usage({ provider: "codex" });
        hosts[0]?.emit({ kind: "usageResult", requestId: "build-1", result: okResult });
        await p0;
        if (hosts[0]) {
          hosts[0].postMessage = () => {
            throw new Error("channel closed");
          };
        }
        await expect(client.usage({ provider: "codex" })).resolves.toMatchObject({
          unavailable: { reason: "probe-failed" },
        });
      });

      it("clears its timer once a reply arrives", async () => {
        vi.useFakeTimers();
        try {
          const { client, hosts } = setup();
          const p = client.usage({ provider: "codex" });
          hosts[0]?.emit({
            kind: "usageResult",
            requestId: requestIdOf(hosts[0], "usage"),
            result: okResult,
          });
          await p;
          expect(vi.getTimerCount()).toBe(0);
        } finally {
          vi.useRealTimers();
        }
      });
    });

    it("clears its timer once a reply arrives", async () => {
      vi.useFakeTimers();
      try {
        const { client, hosts } = setup({ accountTimeoutMs: 100 });
        const status = client.accountStatus(account);
        hosts[0]?.emit({
          kind: "accountStatus",
          requestId: requestIdOf(hosts[0], "accountStatus"),
          status: { installed: true, checkedAt: 7 },
        });
        await expect(status).resolves.toEqual({ installed: true, checkedAt: 7 });
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
