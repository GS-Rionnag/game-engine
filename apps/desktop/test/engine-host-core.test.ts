import type { EngineEvent } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { createHostController, type HostRun } from "../src/main/engine-host-core";
import type { HostMessage } from "../src/main/host-protocol";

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

function setup(run: HostRun) {
  const posted: HostMessage[] = [];
  const host = createHostController({
    run,
    detect: async () => ({ installed: true, version: "2.1.330" }),
    post: (m) => posted.push(m),
  });
  return { host, posted };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("engine host controller", () => {
  it("runs a started build and posts each event", async () => {
    const { host, posted } = setup(async (o) => {
      o.onEvent(started(o.buildId, 0));
      o.onEvent(completed(o.buildId, 1));
    });
    host.handle({ kind: "start", buildId: "b1", prompt: "hi" });
    await tick();
    expect(posted.map((m) => m.kind === "event" && m.event.type)).toEqual([
      "build.started",
      "build.completed",
    ]);
  });

  it("aborts the build's signal on cancel", () => {
    let signal: AbortSignal | undefined;
    const { host } = setup((o) => {
      signal = o.signal;
      return new Promise(() => {});
    });
    host.handle({ kind: "start", buildId: "b1", prompt: "hi" });
    expect(signal?.aborted).toBe(false);
    host.handle({ kind: "cancel", buildId: "b1" });
    expect(signal?.aborted).toBe(true);
  });

  it("ignores cancel for an unknown build and a duplicate start", () => {
    let runs = 0;
    const { host } = setup(() => {
      runs++;
      return new Promise(() => {});
    });
    host.handle({ kind: "cancel", buildId: "nope" });
    host.handle({ kind: "start", buildId: "b1", prompt: "hi" });
    host.handle({ kind: "start", buildId: "b1", prompt: "again" });
    expect(runs).toBe(1);
  });

  it("aborts every build on shutdown", () => {
    const signals: AbortSignal[] = [];
    const { host } = setup((o) => {
      signals.push(o.signal);
      return new Promise(() => {});
    });
    host.handle({ kind: "start", buildId: "a", prompt: "x" });
    host.handle({ kind: "start", buildId: "b", prompt: "y" });
    host.handle({ kind: "shutdown" });
    expect(signals.map((s) => s.aborted)).toEqual([true, true]);
  });

  it("posts a synthetic build.failed when the run rejects without a terminal event", async () => {
    const { host, posted } = setup(async (o) => {
      o.onEvent(started(o.buildId, 0));
      throw new Error("boom");
    });
    host.handle({ kind: "start", buildId: "b1", prompt: "hi" });
    await tick();
    expect(posted.at(-1)).toMatchObject({
      kind: "event",
      event: { type: "build.failed", seq: 1, reason: "exited" },
    });
  });

  it("does not add a failure when the run already reported one", async () => {
    const { host, posted } = setup(async (o) => {
      o.onEvent(failed(o.buildId, 0));
      throw new Error("cancelled");
    });
    host.handle({ kind: "start", buildId: "b1", prompt: "hi" });
    await tick();
    expect(posted).toHaveLength(1);
  });

  it("answers status with the detected claude provider", async () => {
    const { host, posted } = setup(async () => {});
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
      run: async () => {},
      detect: async () => {
        throw new Error("x");
      },
      post: (m) => posted.push(m),
    });
    host.handle({ kind: "status" });
    await tick();
    expect(posted).toEqual([
      { kind: "status", status: { providers: [{ id: "claude", status: { installed: false } }] } },
    ]);
  });

  it("ignores malformed commands", () => {
    const { host, posted } = setup(async () => {});
    expect(() => host.handle({ kind: "start", buildId: "", prompt: "" })).not.toThrow();
    expect(() => host.handle("garbage")).not.toThrow();
    expect(posted).toEqual([]);
  });
});
