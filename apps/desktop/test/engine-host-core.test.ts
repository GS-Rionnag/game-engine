import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatasetWorld, EngineEvent } from "@ce/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDatasetLoader,
  createHostController,
  type StudioHostDeps,
  type StudioRunInput,
} from "../src/main/engine-host-core";
import { HostMessage, type UsageProbeResult } from "../src/main/host-protocol";
import type { HostProvider, ResolvedAccount } from "../src/main/host-provider";

const at = "2026-12-05T00:00:00.000Z";
const started = (buildId: string, seq: number): EngineEvent => ({
  type: "build.started",
  buildId,
  seq,
  at,
  prompt: "p",
});
const completed = (buildId: string, seq: number): EngineEvent => ({
  type: "build.completed",
  buildId,
  seq,
  at,
  gameId: "g",
});
const failed = (buildId: string, seq: number): EngineEvent => ({
  type: "build.failed",
  buildId,
  seq,
  at,
  reason: "cancelled",
});

const fakeDataset = { world: { slug: "quillbarrow" } } as unknown as DatasetWorld;

/** A test build: what the fake run hands back (the controller awaits `done`). */
interface HostBuild {
  done: Promise<unknown>;
}
type HostRun = (o: StudioRunInput) => HostBuild;

/** The studio deps over a simple fake run: every build is game "g" of its world. */
function studioFrom(run: HostRun): StudioHostDeps {
  return {
    run: async (input) => {
      const b = run(input);
      return {
        buildId: input.buildId,
        ref: { worldId: input.worldId, gameId: "g" },
        answerRound: () => true,
        approveBrief: () => true,
        control: () => true,
        message: () => {},
        readFile: () => Promise.reject(new Error("no file")),
        listFiles: () => ({ files: [] }),
        done: b.done,
      };
    },
    readFile: () => Promise.reject(new Error("no file")),
    listFiles: () => Promise.reject(new Error("no game")),
  };
}

/** A build that never finishes by itself (it settles only when `settle` is called). */
function hanging(): HostBuild & { settle: () => void } {
  let settle = () => {};
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { done, settle };
}

const finished = (): HostBuild => ({ done: Promise.resolve() });

const SENTINEL = "sk-SENTINEL-123";
const CONFIG_DIR = "C:\\acct\\one";
const account = (accountId = "acct-1"): ResolvedAccount => ({
  accountId,
  env: { ANTHROPIC_API_KEY: SENTINEL, CLAUDE_CONFIG_DIR: CONFIG_DIR },
});

const usageOk: UsageProbeResult = {
  checkedAt: 7,
  plan: "max",
  windows: [
    { id: "five_hour", kind: "session", label: "Session", usedPercent: 10, windowMins: 300 },
  ],
};

/** A provider whose methods can be overridden per test. */
function fakeProvider(over: Partial<HostProvider> = {}): HostProvider {
  return {
    detect: async () => ({ installed: true, version: "2.1.330" }),
    authStatus: async () => ({ installed: true, loggedIn: true, checkedAt: 1 }),
    signIn: async () => {},
    signOut: async () => ({ ok: true }),
    usage: async () => usageOk,
    ...over,
  };
}

function setup(
  run: HostRun,
  extra: {
    loadDataset?: (id: string) => Promise<DatasetWorld>;
    providerFor?: (account: ResolvedAccount | undefined) => HostProvider;
    onPost?: (message: HostMessage) => void;
    readCodexUsage?: () => Promise<UsageProbeResult>;
  } = {},
) {
  const posted: HostMessage[] = [];
  const replies: HostMessage[] = [];
  const exits: number[] = [];
  const loaded: string[] = [];
  const host = createHostController({
    studio: studioFrom(run),
    loadDataset:
      extra.loadDataset ??
      (async (id) => {
        loaded.push(id);
        return fakeDataset;
      }),
    providerFor: extra.providerFor ?? (() => fakeProvider()),
    readCodexUsage: extra.readCodexUsage ?? (async () => usageOk),
    post: (m) => {
      extra.onPost?.(m);
      (m.kind === "studioReply" ? replies : posted).push(m);
    },
    exit: (code) => exits.push(code),
    shutdownGraceMs: 50,
  });
  return { host, posted, replies, exits, loaded };
}

const start = (buildId: string, extra: Record<string, unknown> = {}) => ({
  kind: "studioStart",
  requestId: `r-${buildId}`,
  buildId,
  prompt: "hi",
  worldId: "quillbarrow",
  ...extra,
});

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("engine host controller", () => {
  it("runs a started build with the loaded dataset and posts each event", async () => {
    let seen: Parameters<HostRun>[0] | undefined;
    const { host, posted } = setup((o) => {
      seen = o;
      o.onEvent(started(o.buildId, 0));
      o.onEvent(completed(o.buildId, 1));
      return finished();
    });
    host.handle(start("b1"));
    await tick();
    expect(seen?.dataset).toBe(fakeDataset);
    expect(seen?.worldId).toBe("quillbarrow");
    expect(posted.map((m) => m.kind === "event" && m.event.type)).toEqual([
      "build.started",
      "build.completed",
    ]);
  });

  it("loads each world once and reuses it", async () => {
    const { host, loaded } = setup(() => finished());
    host.handle(start("b1"));
    host.handle(start("b2"));
    await tick();
    host.handle(start("b3"));
    await tick();
    expect(loaded).toEqual(["quillbarrow"]);
  });

  it("fails the build when its dataset cannot be loaded, without running it", async () => {
    let ran = false;
    const { host, posted } = setup(
      () => {
        ran = true;
        return hanging();
      },
      {
        loadDataset: async () => {
          throw new Error("no such world");
        },
      },
    );
    host.handle(start("b1", { worldId: "nope" }));
    await tick();
    expect(ran).toBe(false);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      kind: "event",
      event: { type: "build.failed", buildId: "b1", seq: 0, reason: "exited" },
    });
  });

  it("retries loading a world after a failed load", async () => {
    let attempts = 0;
    const { host, posted } = setup(() => hanging(), {
      loadDataset: async () => {
        attempts++;
        if (attempts === 1) throw new Error("transient");
        return fakeDataset;
      },
    });
    host.handle(start("b1"));
    await tick();
    host.handle(start("b2"));
    await tick();
    expect(attempts).toBe(2);
    expect(posted).toHaveLength(1); // only b1's synthetic failure
  });

  it("aborts the build's signal on cancel", async () => {
    let signal: AbortSignal | undefined;
    const { host } = setup((o) => {
      signal = o.signal;
      return hanging();
    });
    host.handle(start("b1"));
    await tick();
    expect(signal?.aborted).toBe(false);
    host.handle({ kind: "cancel", buildId: "b1" });
    expect(signal?.aborted).toBe(true);
  });

  it("does not run a build cancelled while its world was loading", async () => {
    let ran = false;
    const { host, posted } = setup(
      () => {
        ran = true;
        return hanging();
      },
      {
        loadDataset: async () => {
          await tick(5);
          return fakeDataset;
        },
      },
    );
    host.handle(start("b1"));
    host.handle({ kind: "cancel", buildId: "b1" });
    await vi.waitFor(() => expect(posted.length).toBeGreaterThan(0), 30_000);
    expect(ran).toBe(false);
    expect(posted[0]).toMatchObject({ event: { type: "build.failed", reason: "cancelled" } });
  });

  it("accepts a chat message for an unknown or running build without events or errors", async () => {
    const { host, posted } = setup(() => hanging());
    const msg = (buildId: string) => ({ kind: "message", buildId, text: "hello" });
    expect(() => host.handle(msg("nope"))).not.toThrow();
    host.handle(start("b1"));
    await tick();
    const before = posted.length;
    expect(() => host.handle(msg("b1"))).not.toThrow();
    expect(posted.length).toBe(before);
  });

  it("ignores cancel for an unknown build and a duplicate start", async () => {
    let runs = 0;
    const { host } = setup(() => {
      runs++;
      return hanging();
    });
    host.handle({ kind: "cancel", buildId: "nope" });
    host.handle(start("b1"));
    host.handle(start("b1", { prompt: "again" }));
    await tick();
    expect(runs).toBe(1);
  });

  it("posts a synthetic build.failed when the run rejects without a terminal event", async () => {
    const { host, posted } = setup((o) => {
      o.onEvent(started(o.buildId, 0));
      return { done: Promise.reject(new Error("boom")) };
    });
    host.handle(start("b1"));
    await tick();
    expect(posted.at(-1)).toMatchObject({
      kind: "event",
      event: { type: "build.failed", seq: 1, reason: "exited" },
    });
  });

  it("does not add a failure when the run already reported one", async () => {
    const { host, posted } = setup((o) => {
      o.onEvent(failed(o.buildId, 0));
      return { done: Promise.reject(new Error("cancelled")) };
    });
    host.handle(start("b1"));
    await tick();
    expect(posted).toHaveLength(1);
  });

  it("answers status with the detected claude provider", async () => {
    const { host, posted } = setup(() => hanging());
    host.handle({ kind: "status" });
    await tick();
    expect(posted).toEqual([
      {
        kind: "status",
        status: { providers: [{ id: "claude", status: { installed: true, version: "2.1.330" } }] },
      },
    ]);
  });

  it("reports not installed when detection throws", async () => {
    const posted: HostMessage[] = [];
    const host = createHostController({
      studio: studioFrom(() => hanging()),
      loadDataset: async () => fakeDataset,
      providerFor: () =>
        fakeProvider({
          detect: async () => {
            throw new Error("x");
          },
        }),
      readCodexUsage: async () => usageOk,
      post: (m) => posted.push(m),
      exit: () => {},
    });
    host.handle({ kind: "status" });
    await tick();
    expect(posted).toEqual([
      { kind: "status", status: { providers: [{ id: "claude", status: { installed: false } }] } },
    ]);
  });

  it("passes the start command's account to the run, and answers the start once", async () => {
    let seen: Parameters<HostRun>[0] | undefined;
    const { host, replies } = setup((o) => {
      seen = o;
      return finished();
    });
    const acct = account();
    host.handle(start("b1", { account: acct }));
    await tick();
    expect(seen?.account).toEqual(acct);
    host.handle(start("b2"));
    await tick();
    expect(seen?.account).toBeUndefined();
    expect(replies).toEqual([
      {
        kind: "studioReply",
        requestId: "r-b1",
        ok: true,
        buildId: "b1",
        ref: { worldId: "quillbarrow", gameId: "g" },
      },
      {
        kind: "studioReply",
        requestId: "r-b2",
        ok: true,
        buildId: "b2",
        ref: { worldId: "quillbarrow", gameId: "g" },
      },
    ]);
  });

  it("answers status from the plain provider (no account)", async () => {
    const accounts: Array<ResolvedAccount | undefined> = [];
    const { host } = setup(() => hanging(), {
      providerFor: (a) => {
        accounts.push(a);
        return fakeProvider();
      },
    });
    host.handle({ kind: "status" });
    await tick();
    expect(accounts).toEqual([undefined]);
  });

  describe("accounts", () => {
    const parsesAll = (posted: HostMessage[]) => {
      for (const m of posted) expect(HostMessage.safeParse(m).success).toBe(true);
    };

    it("accountStatus uses the command's account and echoes the requestId", async () => {
      const accounts: Array<ResolvedAccount | undefined> = [];
      const { host, posted } = setup(() => hanging(), {
        providerFor: (a) => {
          accounts.push(a);
          return fakeProvider();
        },
      });
      const acct = account();
      host.handle({ kind: "accountStatus", requestId: "r1", account: acct });
      await tick();
      expect(accounts).toEqual([acct]);
      expect(posted).toEqual([
        {
          kind: "accountStatus",
          requestId: "r1",
          status: { installed: true, loggedIn: true, checkedAt: 1 },
        },
      ]);
      parsesAll(posted);
    });

    it("accountStatus reports a generic error when authStatus throws", async () => {
      const { host, posted } = setup(() => hanging(), {
        providerFor: () =>
          fakeProvider({
            authStatus: async () => {
              throw new Error(`boom ${SENTINEL} ${CONFIG_DIR}`);
            },
          }),
      });
      host.handle({ kind: "accountStatus", requestId: "r1", account: account() });
      await tick();
      expect(posted).toHaveLength(1);
      expect(posted[0]).toMatchObject({
        kind: "accountStatus",
        requestId: "r1",
        status: { installed: false, error: "Couldn't check this account." },
      });
      expect(JSON.stringify(posted)).not.toContain(SENTINEL);
      parsesAll(posted);
    });

    it("signIn posts each progress with the account id and requestId, in order", async () => {
      const { host, posted } = setup(() => hanging(), {
        providerFor: () =>
          fakeProvider({
            signIn: async (_method, onProgress) => {
              onProgress({ state: "starting" });
              onProgress({ state: "waiting-for-browser", url: "https://claude.ai/login" });
              onProgress({ state: "signed-in" });
            },
          }),
      });
      host.handle({ kind: "signIn", requestId: "r9", method: "claudeai", account: account("a1") });
      await tick();
      expect(posted).toEqual([
        { kind: "signInProgress", requestId: "r9", progress: { id: "a1", state: "starting" } },
        {
          kind: "signInProgress",
          requestId: "r9",
          progress: { id: "a1", state: "waiting-for-browser", url: "https://claude.ai/login" },
        },
        { kind: "signInProgress", requestId: "r9", progress: { id: "a1", state: "signed-in" } },
      ]);
      parsesAll(posted);
    });

    it("signIn posts a plain failed progress when the provider throws", async () => {
      const { host, posted } = setup(() => hanging(), {
        providerFor: () =>
          fakeProvider({
            signIn: async () => {
              throw new Error(`x ${SENTINEL}`);
            },
          }),
      });
      host.handle({ kind: "signIn", requestId: "r1", method: "console", account: account("a1") });
      await tick();
      expect(posted).toHaveLength(1);
      expect(posted[0]).toMatchObject({
        kind: "signInProgress",
        progress: { id: "a1", state: "failed" },
      });
      expect(JSON.stringify(posted)).not.toContain(SENTINEL);
      parsesAll(posted);
    });

    /** A provider whose signIn records its signal and stays pending until aborted. */
    function pendingSignIns() {
      const signals: AbortSignal[] = [];
      const providerFor = () =>
        fakeProvider({
          signIn: (_m, _p, signal) =>
            new Promise<void>((resolve) => {
              if (signal) signals.push(signal);
              signal?.addEventListener("abort", () => resolve());
            }),
        });
      return { signals, providerFor };
    }

    it("a second signIn for the same account aborts the first", async () => {
      const { signals, providerFor } = pendingSignIns();
      const { host } = setup(() => hanging(), { providerFor });
      host.handle({ kind: "signIn", requestId: "r1", method: "claudeai", account: account("a1") });
      await tick();
      host.handle({ kind: "signIn", requestId: "r2", method: "claudeai", account: account("a1") });
      await tick();
      expect(signals.map((s) => s.aborted)).toEqual([true, false]);
    });

    it("sign-ins for different accounts do not abort each other", async () => {
      const { signals, providerFor } = pendingSignIns();
      const { host } = setup(() => hanging(), { providerFor });
      host.handle({ kind: "signIn", requestId: "r1", method: "claudeai", account: account("a1") });
      host.handle({ kind: "signIn", requestId: "r2", method: "claudeai", account: account("a2") });
      await tick();
      expect(signals.map((s) => s.aborted)).toEqual([false, false]);
    });

    it("signInCancel aborts that account's sign-in and ignores unknown accounts", async () => {
      const { signals, providerFor } = pendingSignIns();
      const { host } = setup(() => hanging(), { providerFor });
      host.handle({ kind: "signIn", requestId: "r1", method: "sso", account: account("a1") });
      await tick();
      host.handle({ kind: "signInCancel", accountId: "other" });
      expect(signals[0]?.aborted).toBe(false);
      host.handle({ kind: "signInCancel", accountId: "a1" });
      expect(signals[0]?.aborted).toBe(true);
    });

    it("forgets a settled sign-in (cancel afterwards is a no-op)", async () => {
      const { host, posted } = setup(() => hanging());
      host.handle({ kind: "signIn", requestId: "r1", method: "sso", account: account("a1") });
      await tick();
      expect(() => host.handle({ kind: "signInCancel", accountId: "a1" })).not.toThrow();
      expect(posted).toEqual([]);
    });

    it("signOut posts ok, and the error case", async () => {
      const results = [{ ok: true }, { ok: false, error: "Not signed in." }];
      const { host, posted } = setup(() => hanging(), {
        providerFor: () => fakeProvider({ signOut: async () => results.shift() ?? { ok: true } }),
      });
      host.handle({ kind: "signOut", requestId: "r1", account: account() });
      host.handle({ kind: "signOut", requestId: "r2", account: account() });
      await tick();
      expect(posted).toEqual([
        { kind: "signOutResult", requestId: "r1", ok: true },
        { kind: "signOutResult", requestId: "r2", ok: false, error: "Not signed in." },
      ]);
      parsesAll(posted);
    });

    it("signOut throwing posts ok:false with a plain error", async () => {
      const { host, posted } = setup(() => hanging(), {
        providerFor: () =>
          fakeProvider({
            signOut: async () => {
              throw new Error(SENTINEL);
            },
          }),
      });
      host.handle({ kind: "signOut", requestId: "r1", account: account() });
      await tick();
      expect(posted).toHaveLength(1);
      expect(posted[0]).toMatchObject({ kind: "signOutResult", requestId: "r1", ok: false });
      expect(JSON.stringify(posted)).not.toContain(SENTINEL);
      parsesAll(posted);
    });

    it("shutdown aborts active sign-ins", async () => {
      const { signals, providerFor } = pendingSignIns();
      const { host } = setup(() => hanging(), { providerFor });
      host.handle({ kind: "signIn", requestId: "r1", method: "claudeai", account: account("a1") });
      host.handle({ kind: "signIn", requestId: "r2", method: "claudeai", account: account("a2") });
      await tick();
      host.handle({ kind: "shutdown" });
      expect(signals.map((s) => s.aborted)).toEqual([true, true]);
    });

    it("never posts an env value, and every message parses as a HostMessage", async () => {
      const { host, posted } = setup(() => finished(), {
        providerFor: () =>
          fakeProvider({
            signIn: async (_m, onProgress) => onProgress({ state: "starting" }),
          }),
      });
      const acct = account("a1");
      host.handle(start("b1", { account: acct }));
      host.handle({ kind: "accountStatus", requestId: "r1", account: acct });
      host.handle({ kind: "signIn", requestId: "r2", method: "claudeai", account: acct });
      host.handle({ kind: "signOut", requestId: "r3", account: acct });
      host.handle({ kind: "status" });
      await tick();
      expect(posted.length).toBeGreaterThanOrEqual(4);
      const text = JSON.stringify(posted);
      expect(text).not.toContain(SENTINEL);
      expect(text).not.toContain("acct");
      parsesAll(posted);
    });
  });

  describe("usage", () => {
    const parsesAll = (posted: HostMessage[]) => {
      for (const m of posted) expect(HostMessage.safeParse(m).success).toBe(true);
    };
    const claudeUsage = (requestId: string, acct = account()) => ({
      kind: "usage",
      requestId,
      provider: "claude",
      account: acct,
    });
    const codexUsage = (requestId: string) => ({ kind: "usage", requestId, provider: "codex" });
    /** A probe that stays pending until `resolve` is called. */
    function deferred() {
      let resolve: (value: UsageProbeResult) => void = () => {};
      const promise = new Promise<UsageProbeResult>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }

    it("claude usage probes the command's account and echoes the requestId", async () => {
      const accounts: Array<ResolvedAccount | undefined> = [];
      const { host, posted } = setup(() => hanging(), {
        providerFor: (a) => {
          accounts.push(a);
          return fakeProvider();
        },
      });
      const acct = account();
      host.handle(claudeUsage("u1", acct));
      await tick();
      expect(accounts).toEqual([acct]);
      expect(posted).toEqual([{ kind: "usageResult", requestId: "u1", result: usageOk }]);
      parsesAll(posted);
    });

    it("codex usage uses the injected reader and never a Claude provider", async () => {
      let providers = 0;
      let reads = 0;
      const { host, posted } = setup(() => hanging(), {
        providerFor: () => {
          providers++;
          return fakeProvider();
        },
        readCodexUsage: async () => {
          reads++;
          return { checkedAt: 9, windows: [] };
        },
      });
      host.handle(codexUsage("u1"));
      await tick();
      expect(providers).toBe(0);
      expect(reads).toBe(1);
      expect(posted).toEqual([
        { kind: "usageResult", requestId: "u1", result: { checkedAt: 9, windows: [] } },
      ]);
    });

    it("a duplicate request while a probe runs reuses its result; both requestIds get it", async () => {
      const gate = deferred();
      let probes = 0;
      const { host, posted } = setup(() => hanging(), {
        providerFor: () =>
          fakeProvider({
            usage: () => {
              probes++;
              return gate.promise;
            },
          }),
      });
      host.handle(claudeUsage("u1"));
      host.handle(claudeUsage("u2"));
      await tick();
      expect(probes).toBe(1);
      expect(posted).toEqual([]);
      gate.resolve(usageOk);
      await tick();
      expect(posted).toEqual([
        { kind: "usageResult", requestId: "u1", result: usageOk },
        { kind: "usageResult", requestId: "u2", result: usageOk },
      ]);
    });

    it("probes different accounts, and claude vs codex, independently; probes again once settled", async () => {
      let claudeProbes = 0;
      let codexProbes = 0;
      const { host } = setup(() => hanging(), {
        providerFor: () =>
          fakeProvider({
            usage: async () => {
              claudeProbes++;
              return usageOk;
            },
          }),
        readCodexUsage: async () => {
          codexProbes++;
          return usageOk;
        },
      });
      host.handle(claudeUsage("u1", account("a1")));
      host.handle(claudeUsage("u2", account("a2")));
      host.handle(codexUsage("u3"));
      await tick();
      expect([claudeProbes, codexProbes]).toEqual([2, 1]);
      host.handle(claudeUsage("u4", account("a1")));
      host.handle(codexUsage("u5"));
      await tick();
      expect([claudeProbes, codexProbes]).toEqual([3, 2]);
    });

    it("a thrown probe replies probe-failed with no windows and none of the error text", async () => {
      const { host, posted } = setup(() => hanging(), {
        providerFor: () =>
          fakeProvider({
            usage: async () => {
              throw new Error(`boom ${SENTINEL} ${CONFIG_DIR}`);
            },
          }),
        readCodexUsage: async () => {
          throw new Error(`boom ${SENTINEL}`);
        },
      });
      host.handle(claudeUsage("u1"));
      host.handle(codexUsage("u2"));
      await tick();
      expect(posted).toHaveLength(2);
      for (const [i, id] of ["u1", "u2"].entries()) {
        expect(posted[i]).toMatchObject({
          kind: "usageResult",
          requestId: id,
          result: { windows: [], unavailable: { reason: "probe-failed" } },
        });
      }
      const text = JSON.stringify(posted);
      expect(text).not.toContain(SENTINEL);
      expect(text).not.toContain("boom");
      parsesAll(posted);
    });

    it("a result that fails the schema becomes probe-failed", async () => {
      const bad = {
        checkedAt: 1,
        windows: [],
        env: { ANTHROPIC_API_KEY: SENTINEL },
      } as unknown as UsageProbeResult;
      const { host, posted } = setup(() => hanging(), {
        providerFor: () => fakeProvider({ usage: async () => bad }),
        readCodexUsage: async () => ({
          checkedAt: 1,
          windows: [{ id: "x", kind: "session", label: "S", usedPercent: 5 }], // no windowMins
        }),
      });
      host.handle(claudeUsage("u1"));
      host.handle(codexUsage("u2"));
      await tick();
      expect(posted).toHaveLength(2);
      for (const m of posted) {
        expect(m).toMatchObject({
          kind: "usageResult",
          result: { windows: [], unavailable: { reason: "probe-failed" } },
        });
      }
      expect(JSON.stringify(posted)).not.toContain(SENTINEL);
      parsesAll(posted);
    });

    it("replaces an unavailable message with a fixed string for its reason", async () => {
      const leaky = (
        reason: "signed-out" | "unsupported" | "probe-failed" | "offline" | "not-installed",
      ) =>
        ({
          checkedAt: 3,
          windows: [],
          unavailable: { reason, message: `leak ${SENTINEL} ${CONFIG_DIR}` },
        }) satisfies UsageProbeResult;
      const reasons = [
        "signed-out",
        "unsupported",
        "probe-failed",
        "offline",
        "not-installed",
      ] as const;
      const { host, posted } = setup(() => hanging(), {
        providerFor: () => fakeProvider({ usage: async () => leaky("signed-out") }),
        readCodexUsage: async () => leaky("not-installed"),
      });
      host.handle(claudeUsage("u1"));
      host.handle(codexUsage("u2"));
      await tick();
      const texts = posted.map((m) =>
        m.kind === "usageResult" ? m.result.unavailable?.message : undefined,
      );
      expect(texts[0]).toBe("Sign in to see usage.");
      expect(texts[1]).toBe("Not installed.");
      const seen = new Set<string>();
      for (const reason of reasons) {
        const probe = setup(() => hanging(), {
          providerFor: () => fakeProvider({ usage: async () => leaky(reason) }),
        });
        probe.host.handle(claudeUsage("u"));
        await tick();
        const message = probe.posted[0];
        const text =
          message?.kind === "usageResult" ? message.result.unavailable?.message : undefined;
        expect(text).toBeTruthy();
        expect(text).not.toContain(SENTINEL);
        seen.add(text ?? "");
      }
      expect(seen.size).toBe(reasons.length);
      expect(JSON.stringify(posted)).not.toContain(SENTINEL);
      expect(JSON.stringify(posted)).not.toContain(CONFIG_DIR);
      parsesAll(posted);
    });

    it("posts nothing for a probe that settles after shutdown, and starts none after it", async () => {
      const gate = deferred();
      let probes = 0;
      const { host, posted } = setup(() => hanging(), {
        providerFor: () =>
          fakeProvider({
            usage: () => {
              probes++;
              return gate.promise;
            },
          }),
      });
      host.handle(claudeUsage("u1"));
      await tick();
      host.handle({ kind: "shutdown" });
      gate.resolve(usageOk);
      await tick(5);
      host.handle(claudeUsage("u2", account("a2")));
      await tick();
      expect(probes).toBe(1);
      expect(posted).toEqual([]);
    });

    it("a post that throws is not an unhandled rejection", async () => {
      const unhandled: unknown[] = [];
      const spy = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", spy);
      try {
        const { host } = setup(() => hanging(), {
          onPost: () => {
            throw new Error("post failed");
          },
        });
        host.handle(claudeUsage("u1"));
        await tick(10);
        expect(unhandled).toEqual([]);
      } finally {
        process.off("unhandledRejection", spy);
      }
    });

    it("never posts an env or account value", async () => {
      const { host, posted } = setup(() => hanging(), {
        providerFor: () => fakeProvider({ usage: async () => ({ ...usageOk, plan: "pro" }) }),
      });
      host.handle(claudeUsage("u1", account("acct-secret-1")));
      host.handle(codexUsage("u2"));
      await tick();
      expect(posted).toHaveLength(2);
      const text = JSON.stringify(posted);
      expect(text).not.toContain(SENTINEL);
      expect(text).not.toContain("acct-secret-1");
      parsesAll(posted);
    });
  });

  it("ignores malformed commands, including unsafe world ids", () => {
    const { host, posted, loaded } = setup(() => hanging());
    expect(() =>
      host.handle({ kind: "studioStart", requestId: "r", buildId: "", prompt: "", worldId: "" }),
    ).not.toThrow();
    expect(() => host.handle(start("b1", { worldId: "../etc" }))).not.toThrow();
    expect(() => host.handle("garbage")).not.toThrow();
    expect(posted).toEqual([]);
    expect(loaded).toEqual([]);
  });

  describe("shutdown", () => {
    it("aborts every build", async () => {
      const signals: AbortSignal[] = [];
      const { host } = setup((o) => {
        signals.push(o.signal);
        return hanging();
      });
      host.handle(start("a"));
      host.handle(start("b"));
      await tick();
      host.handle({ kind: "shutdown" });
      expect(signals.map((s) => s.aborted)).toEqual([true, true]);
    });

    it("exits once the aborted builds have settled, before the grace period", async () => {
      vi.useFakeTimers();
      try {
        const builds: Array<ReturnType<typeof hanging>> = [];
        const { host, exits } = setup(() => {
          const b = hanging();
          builds.push(b);
          return b;
        });
        host.handle(start("a"));
        await vi.advanceTimersByTimeAsync(1);
        host.handle({ kind: "shutdown" });
        await vi.advanceTimersByTimeAsync(10);
        expect(exits).toEqual([]);
        for (const b of builds) b.settle();
        await vi.advanceTimersByTimeAsync(1);
        expect(exits).toEqual([0]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("exits after the grace period even if a build never settles", async () => {
      vi.useFakeTimers();
      try {
        const { host, exits } = setup(() => hanging());
        host.handle(start("a"));
        await vi.advanceTimersByTimeAsync(1);
        host.handle({ kind: "shutdown" });
        await vi.advanceTimersByTimeAsync(49);
        expect(exits).toEqual([]);
        await vi.advanceTimersByTimeAsync(2);
        expect(exits).toEqual([0]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("exits right away when no build is running, and only once", async () => {
      const { host, exits } = setup(() => hanging());
      host.handle({ kind: "shutdown" });
      host.handle({ kind: "shutdown" });
      await vi.waitFor(() => expect(exits).toEqual([0]), 30_000);
      await tick(80); // past the grace period: a second exit would have fired by now
      expect(exits).toEqual([0]);
    });

    const signInCmd = (accountId: string) => ({
      kind: "signIn",
      requestId: `r-${accountId}`,
      method: "claudeai",
      account: account(accountId),
    });
    /** A sign-in that settles `delayMs` after its signal aborts (or never, when null). */
    const slowSignIn = (delayMs: number | null) => () =>
      fakeProvider({
        signIn: (_m, _p, signal) =>
          new Promise<void>((resolve) => {
            if (delayMs === null) return;
            signal?.addEventListener("abort", () => setTimeout(resolve, delayMs));
          }),
      });

    it("waits for an aborted sign-in to settle before exiting", async () => {
      vi.useFakeTimers();
      try {
        const { host, exits } = setup(() => hanging(), { providerFor: slowSignIn(30) });
        host.handle(signInCmd("a1"));
        await vi.advanceTimersByTimeAsync(1);
        host.handle({ kind: "shutdown" });
        await vi.advanceTimersByTimeAsync(20);
        expect(exits).toEqual([]);
        await vi.advanceTimersByTimeAsync(15);
        expect(exits).toEqual([0]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("exits once at the grace deadline when a sign-in never settles", async () => {
      vi.useFakeTimers();
      try {
        const { host, exits } = setup(() => hanging(), { providerFor: slowSignIn(null) });
        host.handle(signInCmd("a1"));
        await vi.advanceTimersByTimeAsync(1);
        host.handle({ kind: "shutdown" });
        await vi.advanceTimersByTimeAsync(49);
        expect(exits).toEqual([]);
        await vi.advanceTimersByTimeAsync(2);
        await vi.advanceTimersByTimeAsync(100);
        expect(exits).toEqual([0]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("builds and sign-ins share one grace deadline", async () => {
      vi.useFakeTimers();
      try {
        const { host, exits } = setup(() => hanging(), { providerFor: slowSignIn(null) });
        host.handle(start("a"));
        host.handle(signInCmd("a1"));
        await vi.advanceTimersByTimeAsync(1);
        host.handle({ kind: "shutdown" });
        await vi.advanceTimersByTimeAsync(51); // one deadline of 50ms, not 100ms
        expect(exits).toEqual([0]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("a post that throws during a sign-in failure is not an unhandled rejection", async () => {
      const unhandled: unknown[] = [];
      const spy = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", spy);
      try {
        let attempts = 0;
        const { host, posted } = setup(() => hanging(), {
          providerFor: () =>
            fakeProvider({
              signIn: async () => {
                if (++attempts === 1) throw new Error("boom");
              },
            }),
          onPost: () => {
            if (attempts === 1) throw new Error("post failed");
          },
        });
        host.handle(signInCmd("a1"));
        await tick(10);
        attempts = 2; // later posts work again
        host.handle({ kind: "signInCancel", accountId: "a1" });
        host.handle(signInCmd("a1"));
        await tick(10);
        expect(attempts).toBe(3);
        expect(unhandled).toEqual([]);
        expect(posted).toEqual([]);
      } finally {
        process.off("unhandledRejection", spy);
      }
    });

    it("refuses new builds once shutting down", async () => {
      let runs = 0;
      const { host } = setup(() => {
        runs++;
        return hanging();
      });
      host.handle({ kind: "shutdown" });
      host.handle(start("late"));
      await tick();
      expect(runs).toBe(0);
    });
  });

  describe("dataset loading from disk", () => {
    const miniDataset = path.resolve(
      __dirname,
      "../../../packages/world/test/fixtures/mini-dataset",
    );
    const tmpDirs: string[] = [];
    afterEach(() => {
      for (const d of tmpDirs.splice(0))
        rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });

    /** A temp worlds dir with `quillbarrow` holding a copy of the synthetic mini dataset (`nodata` has none). */
    function worldsDir(): string {
      const dir = mkdtempSync(path.join(tmpdir(), "ce-worlds-"));
      tmpDirs.push(dir);
      cpSync(miniDataset, path.join(dir, "quillbarrow"), { recursive: true });
      mkdirSync(path.join(dir, "nodata"));
      return dir;
    }

    function datasetSetup(run: HostRun, dir = worldsDir()) {
      const posted: HostMessage[] = [];
      const logs: string[] = [];
      const baseLoader = createDatasetLoader(dir, (l) => logs.push(l));
      const dataLoads: string[] = [];
      const host = createHostController({
        studio: studioFrom(run),
        loadDataset: (id) => {
          dataLoads.push(id);
          return baseLoader(id);
        },
        providerFor: () => fakeProvider(),
        readCodexUsage: async () => usageOk,
        post: (m) => {
          if (m.kind !== "studioReply") posted.push(m);
        },
        exit: () => {},
      });
      return { host, posted, dataLoads, logs };
    }

    // The dataset loads from real disk, so its duration is unbounded under load: wait for the
    // observable outcome (run called / event posted) instead of sleeping a fixed time.
    const untilRan = (ran: () => boolean) => vi.waitFor(() => expect(ran()).toBe(true), 30_000);
    // Each wait above may take up to 30 s under load; the test ceiling must outlast them (the "loads once" case waits twice).
    vi.setConfig({ testTimeout: 90_000 });

    it("runBuild gets the world's dataset from disk and the worldId", async () => {
      let seen: Parameters<HostRun>[0] | undefined;
      const { host } = datasetSetup((o) => {
        seen = o;
        return finished();
      });
      host.handle(start("b1"));
      await untilRan(() => seen !== undefined);
      expect(seen?.worldId).toBe("quillbarrow");
      const dataset: DatasetWorld | undefined = seen?.dataset;
      expect(dataset?.characters.length).toBeGreaterThan(0);
    });

    it("a world with no data/ folder: build.failed carrying the message, run not called", async () => {
      let ran = false;
      const { host, posted } = datasetSetup(() => {
        ran = true;
        return finished();
      });
      host.handle(start("b1", { worldId: "nodata" }));
      await untilRan(() => posted.length > 0);
      expect(ran).toBe(false);
      expect(posted).toHaveLength(1);
      expect(posted[0]).toMatchObject({
        kind: "event",
        event: {
          type: "build.failed",
          reason: "exited",
          detail: 'World "nodata" has no data/ folder to build from.',
        },
      });
    });

    it("loads the dataset once per world across builds", async () => {
      let runs = 0;
      const { host, dataLoads } = datasetSetup(() => {
        runs++;
        return finished();
      });
      host.handle(start("b1"));
      await untilRan(() => runs === 1);
      host.handle(start("b2"));
      await untilRan(() => runs === 2);
      expect(dataLoads).toEqual(["quillbarrow"]);
    });
  });
});
