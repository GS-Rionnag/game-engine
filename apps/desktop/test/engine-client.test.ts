import type { EngineEvent } from "@ce/contracts";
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

function setup(opts: { statusTimeoutMs?: number; killGraceMs?: number } = {}) {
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
});
