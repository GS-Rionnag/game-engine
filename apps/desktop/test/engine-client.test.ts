import type { EngineEvent, SignInProgress } from "@ce/contracts";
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

type Client = ReturnType<typeof setup>["client"];

/** The last command of `kind` the host got. */
function lastOf(host: FakeHost | undefined, kind: string): Record<string, unknown> {
  const found = ((host?.sent ?? []) as Array<{ kind: string }>).filter((m) => m.kind === kind);
  const m = found.at(-1);
  if (!m) throw new Error(`no ${kind} command`);
  return m as Record<string, unknown>;
}

/** Starts a studio build and lets the host accept it (game "g1"). */
async function start(
  client: Client,
  hosts: FakeHost[],
  payload: unknown = { prompt: "hi", worldId: "quillbarrow" },
): Promise<string> {
  const p = client.startBuild(payload);
  const host = hosts.at(-1);
  const cmd = lastOf(host, "studioStart");
  host?.emit({
    kind: "studioReply",
    requestId: cmd.requestId,
    ok: true,
    buildId: cmd.buildId,
    ref: { worldId: "quillbarrow", gameId: "g1" },
  });
  return (await p).buildId;
}

describe("engine client", () => {
  it("forks the host lazily, only on first use", async () => {
    const { client, hosts } = setup();
    expect(hosts).toHaveLength(0);
    await start(client, hosts);
    expect(hosts).toHaveLength(1);
    await start(client, hosts, { prompt: "again", worldId: "quillbarrow" });
    expect(hosts).toHaveLength(1);
  });

  it("issues the buildId in main, sends studioStart and answers with the build and its game", async () => {
    const { client, hosts } = setup();
    const p = client.startBuild({ prompt: "  hi ", worldId: "quillbarrow", accountId: "work" });
    expect(hosts[0]?.sent).toEqual([
      {
        kind: "studioStart",
        requestId: "build-2",
        buildId: "build-1",
        worldId: "quillbarrow",
        prompt: "hi",
      },
    ]);
    hosts[0]?.emit({
      kind: "studioReply",
      requestId: "build-2",
      ok: true,
      buildId: "build-1",
      ref: { worldId: "quillbarrow", gameId: "lantern-run" },
    });
    await expect(p).resolves.toEqual({ buildId: "build-1", gameId: "lantern-run" });
  });

  it("puts the account and the customer's settings in studioStart", async () => {
    const { client, hosts } = setup();
    const account = { accountId: "work", env: { CLAUDE_CONFIG_DIR: "C:\\acc\\work" } };
    void client.startBuild(
      { prompt: "hi", worldId: "quillbarrow", remixOf: "old-game" },
      { account, crew: "small", criticPanel: "full" },
    );
    expect(lastOf(hosts[0], "studioStart")).toMatchObject({
      remixOf: "old-game",
      account,
      crew: "small",
      criticPanel: "full",
    });
  });

  it("rejects a refused start with its code, and an invalid payload without forking", async () => {
    const { client, hosts } = setup();
    await expect(client.startBuild({ prompt: " ", worldId: "quillbarrow" })).rejects.toThrow();
    await expect(client.startBuild({ prompt: "a", worldId: "../x" })).rejects.toThrow();
    expect(hosts).toHaveLength(0);
    const p = client.startBuild({ prompt: "hi", worldId: "quillbarrow" });
    const cmd = lastOf(hosts[0], "studioStart");
    hosts[0]?.emit({ kind: "studioReply", requestId: cmd.requestId, ok: false, error: "busy" });
    await expect(p).rejects.toMatchObject({ name: "StudioCommandError", code: "busy" });
  });

  it("a start the host never answers times out; a host exit answers stopped", async () => {
    vi.useFakeTimers();
    try {
      const { client, hosts } = setup();
      const lost = client.startBuild({ prompt: "hi", worldId: "quillbarrow" });
      const check = expect(lost).rejects.toMatchObject({ code: "timeout" });
      await vi.advanceTimersByTimeAsync(120_001);
      await check;
      const p = client.startBuild({ prompt: "again", worldId: "quillbarrow" });
      hosts[0]?.exit(1);
      await expect(p).rejects.toMatchObject({ code: "stopped" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("forwards valid events for known builds and drops everything else", async () => {
    const { client, hosts, events } = setup();
    const buildId = await start(client, hosts);
    hosts[0]?.emit({ kind: "event", event: started(buildId, 0) });
    hosts[0]?.emit({ kind: "event", event: started("forged", 0) });
    hosts[0]?.emit({ kind: "event", event: { type: "evil" } });
    hosts[0]?.emit("garbage");
    expect(events.map((e) => e.buildId)).toEqual([buildId]);
  });

  it("events of a build pass before its start is answered (the host emits during start)", () => {
    const { client, hosts, events } = setup();
    void client.startBuild({ prompt: "hi", worldId: "quillbarrow" });
    const { buildId } = lastOf(hosts[0], "studioStart") as { buildId: string };
    hosts[0]?.emit({ kind: "event", event: started(buildId, 0) });
    expect(events).toHaveLength(1);
  });

  it("forwards cancel only for known builds", async () => {
    const { client, hosts } = setup();
    const buildId = await start(client, hosts);
    client.cancelBuild({ buildId: "unknown" });
    client.cancelBuild({ buildId });
    expect(hosts[0]?.sent.at(-1)).toEqual({ kind: "cancel", buildId });
    expect(hosts[0]?.sent.filter((m) => (m as { kind: string }).kind === "cancel")).toHaveLength(1);
    expect(() => client.cancelBuild(42)).toThrow();
  });

  describe("studio commands", () => {
    const you = { questionId: "tone", answer: { kind: "you-decide" } };

    /** Runs `act` and answers its command with `reply`. */
    async function answered<T>(
      hosts: FakeHost[],
      kind: string,
      act: () => Promise<T>,
      reply: { ok: boolean; error?: string },
    ): Promise<T> {
      const p = act();
      const cmd = lastOf(hosts[0], kind);
      hosts[0]?.emit({ kind: "studioReply", requestId: cmd.requestId, ...reply });
      return p;
    }

    it("answerRound, approveBrief and crewControl go to the host and resolve on ok", async () => {
      const { client, hosts } = setup();
      const buildId = await start(client, hosts);
      await answered(
        hosts,
        "answerRound",
        () => client.answerRound({ buildId, round: 1, answers: [you] }),
        {
          ok: true,
        },
      );
      expect(lastOf(hosts[0], "answerRound")).toMatchObject({ buildId, round: 1, answers: [you] });
      await expect(
        answered(hosts, "approveBrief", () => client.approveBrief({ buildId, version: 2 }), {
          ok: true,
        }),
      ).resolves.toEqual({ version: 2 });
      const edits = { title: "Lantern Run" };
      await expect(
        answered(hosts, "approveBrief", () => client.approveBrief({ buildId, version: 2, edits }), {
          ok: true,
        }),
      ).resolves.toEqual({ version: 3 });
      expect(lastOf(hosts[0], "approveBrief")).toMatchObject({ version: 2, edits });
      for (const op of ["pause", "resume", { raise: { hardCapUsd: 6 } }] as const) {
        await answered(hosts, "crew", () => client.crewControl({ buildId, op }), { ok: true });
        expect(lastOf(hosts[0], "crew")).toMatchObject({ buildId, op });
      }
      await answered(
        hosts,
        "crew",
        () =>
          client.crewControl({
            buildId,
            op: { waive: { findingId: "f-3", reason: "It's fine." } },
          }),
        { ok: true },
      );
    });

    it("a refusal rejects with its code; unknown builds and bad payloads never reach the host", async () => {
      const { client, hosts } = setup();
      const buildId = await start(client, hosts);
      await expect(
        answered(
          hosts,
          "answerRound",
          () => client.answerRound({ buildId, round: 1, answers: [you] }),
          {
            ok: false,
            error: "refused",
          },
        ),
      ).rejects.toMatchObject({ code: "refused" });
      const sent = hosts[0]?.sent.length;
      await expect(
        client.answerRound({ buildId: "other", round: 1, answers: [you] }),
      ).rejects.toMatchObject({
        code: "unknown-build",
      });
      await expect(client.answerRound({ buildId, round: 1, answers: [] })).rejects.toThrow();
      await expect(client.crewControl({ buildId, op: "explode" })).rejects.toThrow();
      await expect(
        client.crewControl({ buildId, op: { waive: { findingId: "f-1", reason: " " } } }),
      ).rejects.toThrow();
      expect(hosts[0]?.sent.length).toBe(sent);
    });

    it("readProjectFile asks the host and answers its file, or rejects with the refusal", async () => {
      const { client, hosts } = setup();
      const hash = "a".repeat(64);
      const ref = { worldId: "quillbarrow", gameId: "g1" };
      const p = client.readProjectFile({ ...ref, path: "src/main.ts", hash });
      const cmd = lastOf(hosts[0], "projectFile");
      expect(cmd).toMatchObject({ ref, path: "src/main.ts", hash });
      const file = { kind: "text", path: "src/main.ts", hash, text: "x", authors: [] };
      hosts[0]?.emit({ kind: "projectFile", requestId: cmd.requestId, file });
      await expect(p).resolves.toEqual(file);
      const q = client.readProjectFile({ ...ref, path: "src/main.ts", hash });
      hosts[0]?.emit({
        kind: "projectFile",
        requestId: lastOf(hosts[0], "projectFile").requestId,
        error: "not-recorded",
      });
      await expect(q).rejects.toMatchObject({ code: "not-recorded" });
      await expect(client.readProjectFile({ ...ref, path: "../x" })).rejects.toThrow();
    });

    it("listProjectFiles asks the host and answers its listing, or rejects with the refusal (Z)", async () => {
      const { client, hosts } = setup();
      const ref = { worldId: "quillbarrow", gameId: "g1" };
      const p = client.listProjectFiles(ref);
      const cmd = lastOf(hosts[0], "projectFiles");
      expect(cmd).toMatchObject({ kind: "projectFiles", ref });
      const files = {
        files: [{ path: "src/main.ts", hash: "a".repeat(64), bytes: 1, version: 2, by: "engine" }],
      };
      hosts[0]?.emit({ kind: "projectFiles", requestId: cmd.requestId, files });
      await expect(p).resolves.toEqual(files);
      const q = client.listProjectFiles(ref);
      hosts[0]?.emit({
        kind: "projectFiles",
        requestId: lastOf(hosts[0], "projectFiles").requestId,
        error: "not-found",
      });
      await expect(q).rejects.toMatchObject({ code: "not-found" });
      await expect(client.listProjectFiles({ ...ref, gameId: "../x" })).rejects.toThrow();
    });

    it("sendMessage reaches the host only for a running build main started", async () => {
      const { client, hosts } = setup();
      const buildId = await start(client, hosts);
      client.sendMessage({ buildId, text: " make it darker ", botId: "coder-1" });
      client.sendMessage({ buildId: "other", text: "x" });
      expect(lastOf(hosts[0], "message")).toEqual({
        kind: "message",
        buildId,
        text: "make it darker",
        botId: "coder-1",
      });
      expect(hosts[0]?.sent.filter((m) => (m as { kind: string }).kind === "message")).toHaveLength(
        1,
      );
      expect(() => client.sendMessage({ buildId, text: "  " })).toThrow();
    });
  });

  describe("oversized and unsafe payloads never reach the host (R5-fix)", () => {
    it("refuses an oversized message, approval or answer, and a path that escapes or is absolute", async () => {
      const { client, hosts } = setup();
      const buildId = await start(client, hosts);
      const sent = hosts[0]?.sent.length;
      expect(() => client.sendMessage({ buildId, text: "x".repeat(2001) })).toThrow();
      await expect(
        client.approveBrief({ buildId, version: 1, edits: { title: "x".repeat(81) } }),
      ).rejects.toThrow();
      await expect(
        client.approveBrief({ buildId, version: 1, edits: { pitch: "x".repeat(5000) } }),
      ).rejects.toThrow();
      await expect(client.approveBrief({ buildId: "b".repeat(65), version: 1 })).rejects.toThrow();
      await expect(
        client.answerRound({
          buildId,
          round: 1,
          answers: [{ questionId: "q", answer: { kind: "text", value: "x".repeat(501) } }],
        }),
      ).rejects.toThrow();
      const ref = { worldId: "quillbarrow", gameId: "g1" };
      for (const path of [
        "../secrets.txt",
        "src/../../x",
        "/etc/passwd",
        "C:/Windows/x",
        "C:\\x",
      ]) {
        await expect(client.readProjectFile({ ...ref, path })).rejects.toThrow();
      }
      expect(hosts[0]?.sent.length).toBe(sent);
    });
  });

  describe("the play bridge", () => {
    it("sees every host message first and the host's exit; postToHost reaches the live host only", async () => {
      const seen: unknown[] = [];
      const exits: number[] = [];
      const hosts: FakeHost[] = [];
      const events: EngineEvent[] = [];
      const client = createEngineClient({
        fork: () => {
          const h = new FakeHost();
          hosts.push(h);
          return h;
        },
        sendEvent: (e) => events.push(e),
        play: {
          handle: (raw) => {
            seen.push(raw);
            return (raw as { kind?: string }).kind === "play";
          },
          hostExited: () => exits.push(1),
        },
      });
      client.postToHost({ kind: "playResult" });
      expect(hosts).toHaveLength(0);
      void client.getStatus().catch(() => {});
      hosts[0]?.emit({ kind: "play", req: {} });
      hosts[0]?.emit({ kind: "status", status: { providers: [] } });
      expect(seen).toHaveLength(2);
      client.postToHost({ kind: "playResult", id: 1 });
      expect(hosts[0]?.sent.at(-1)).toEqual({ kind: "playResult", id: 1 });
      hosts[0]?.exit(1);
      expect(exits).toEqual([1]);
    });
  });

  it("fails in-flight builds with engine-crashed and re-forks on next use", async () => {
    const { client, hosts, events } = setup();
    const buildId = await start(client, hosts);
    hosts[0]?.emit({ kind: "event", event: started(buildId, 0) });
    hosts[0]?.exit(1);
    expect(events.at(-1)).toMatchObject({
      type: "build.failed",
      buildId,
      seq: 1,
      reason: "engine-crashed",
    });
    void client.startBuild({ prompt: "next", worldId: "quillbarrow" });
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
    await start(client, hosts);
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
      void client.startBuild({ prompt: "hi", worldId: "quillbarrow" }).catch(() => {});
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
