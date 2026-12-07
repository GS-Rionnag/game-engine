import { describe, expect, it, vi } from "vitest";
import { createPlayBridge, createPlayPortClient } from "../src/main/play-bridge";
import { PLAY_PNG_MAX_CHARS, type PlayErrorCode } from "../src/main/play-protocol";
import { PoolError, type RenderPool } from "../src/main/render-pool";

const DIST = { worldId: "synthetic", gameId: "toy-20261207-abc123", distKey: "f".repeat(64) };

class WindowError extends Error {
  constructor(
    readonly code: PlayErrorCode,
    message: string,
  ) {
    super(message);
  }
}

function fakePool(over: Partial<RenderPool> = {}): RenderPool {
  let n = 0;
  return {
    open: vi.fn(async () => `w-${++n}`),
    call: vi.fn(async () => JSON.stringify({ ok: true, v: { frame: 3 } })),
    capture: vi.fn(async () => ({ png: new Uint8Array([1, 2, 3]), markerOk: true })),
    takeErrors: vi.fn(() => ["Uncaught boom"]),
    close: vi.fn(),
    destroyAll: vi.fn(),
    onGone: vi.fn(() => () => undefined),
    memory: vi.fn(() => ({})),
    stats: vi.fn(),
    ...over,
  } as unknown as RenderPool;
}

/** Host client ↔ main bridge, wired through a structured clone as the parentPort would. */
function wire(pool: RenderPool) {
  const logs: string[] = [];
  let client: ReturnType<typeof createPlayPortClient>;
  const bridge = createPlayBridge({
    pool,
    post: (m) => queueMicrotask(() => client.handle(structuredClone(m))),
    log: (l) => logs.push(l),
  });
  client = createPlayPortClient({
    post: (m) => queueMicrotask(() => bridge.handle(structuredClone(m))),
    error: (code, message) => new WindowError(code, message),
  });
  return { bridge, client, logs };
}

describe("play bridge", () => {
  it("opens, calls, captures and closes through the pool, parsing each answer", async () => {
    const pool = fakePool();
    const { client } = wire(pool);
    const w = await client.port.open(DIST, {
      purpose: "critic",
      viewport: { width: 800, height: 600 },
    });
    expect(pool.open).toHaveBeenCalledWith(DIST, "critic", { width: 800, height: 600 });
    expect(await w.call({ op: "state" })).toEqual({ frame: 3 });
    expect(pool.call).toHaveBeenCalledWith("w-1", { op: "state" });
    expect(w.errors()).toEqual(["Uncaught boom"]);
    const cap = await w.capture(7, { x: 0, y: 0, w: 4, h: 4 });
    expect(cap.png).toEqual(new Uint8Array([1, 2, 3]));
    expect(cap.shotId).toMatch(/^[0-9a-f]{64}$/);
    expect(cap.markerOk).toBe(true);
    w.close();
    await new Promise((r) => setTimeout(r, 0));
    expect(pool.close).toHaveBeenCalledWith("w-1");
    await expect(w.call({ op: "state" })).rejects.toMatchObject({ code: "closed" });
  });

  it("drops invalid play messages with a kind-only log, and ignores other kinds", async () => {
    const pool = fakePool();
    const logs: string[] = [];
    const posted: unknown[] = [];
    const bridge = createPlayBridge({
      pool,
      post: (m) => posted.push(m),
      log: (l) => logs.push(l),
    });
    const secret = "C:\\Users\\someone\\secret";
    expect(
      bridge.handle({
        kind: "play",
        req: { type: "call", id: 1, window: secret, op: { op: "x" } },
      }),
    ).toBe(true);
    expect(bridge.handle({ kind: "event", event: {} })).toBe(false);
    expect(logs).toEqual(["play: dropped an invalid play message"]);
    expect(logs.join()).not.toContain("secret");
    expect(posted).toEqual([]);
    expect(pool.call).not.toHaveBeenCalled();
  });

  it("refuses windows this host did not open", async () => {
    const pool = fakePool();
    const posted: unknown[] = [];
    const bridge = createPlayBridge({ pool, post: (m) => posted.push(m) });
    bridge.handle({
      kind: "play",
      req: { type: "call", id: 9, window: "w-77", op: { op: "state" } },
    });
    expect(posted).toEqual([{ kind: "playResult", id: 9, ok: false, code: "closed" }]);
    expect(pool.call).not.toHaveBeenCalled();
  });

  it("maps the game's envelope and the pool's failures to window errors", async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify({ ok: false, error: "threw", message: "bad action" }))
      .mockResolvedValueOnce("not json")
      .mockResolvedValueOnce(JSON.stringify({ ok: true }))
      .mockRejectedValueOnce(new PoolError("crashed", "a game call took longer than 5 s"))
      .mockRejectedValueOnce(new Error("C:\\path leak"));
    const { client } = wire(fakePool({ call }));
    const w = await client.port.open(DIST, { purpose: "tester" });
    await expect(w.call({ op: "state" })).rejects.toMatchObject({
      code: "threw",
      message: "bad action",
    });
    await expect(w.call({ op: "state" })).rejects.toMatchObject({ code: "invalid" });
    await expect(w.call({ op: "state" })).rejects.toMatchObject({ code: "invalid" });
    await expect(w.call({ op: "state" })).rejects.toMatchObject({ code: "crashed" });
    const e = await w.call({ op: "state" }).catch((x: unknown) => x);
    expect(e).toMatchObject({ code: "crashed" });
    expect(String((e as Error).message)).not.toContain("path leak");
  });

  it("destroys the pool when the host exits, and fails pending calls when main goes away", async () => {
    const pool = fakePool();
    const bridge = createPlayBridge({ pool, post: () => undefined });
    bridge.hostExited();
    expect(pool.destroyAll).toHaveBeenCalled();
    const client = createPlayPortClient({
      post: () => undefined,
      error: (code, message) => new WindowError(code, message),
    });
    const p = client.port.open(DIST, { purpose: "proof" });
    client.mainGone();
    await expect(p).rejects.toMatchObject({ code: "crashed" });
    expect(client.handle({ kind: "playResult", id: 1, ok: true, window: "w-1" })).toBe(true);
    expect(client.handle({ kind: "status" })).toBe(false);
  });
  it("drops dead windows from its own set; the pool still answers their code", async () => {
    let gone: (id: string) => void = () => undefined;
    const call = vi.fn(async (w: string) => {
      if (w === "w-1") throw new PoolError("memory", "over the memory cap");
      return JSON.stringify({ ok: true, v: 1 });
    });
    const pool = fakePool({
      call: call as unknown as RenderPool["call"],
      onGone: (l) => {
        gone = l;
        return () => undefined;
      },
    });
    const posted: unknown[] = [];
    const bridge = createPlayBridge({ pool, post: (m) => posted.push(m) });
    bridge.handle({
      kind: "play",
      req: {
        type: "open",
        id: 1,
        dist: DIST,
        purpose: "tester",
        viewport: { width: 640, height: 360 },
      },
    });
    await new Promise((r) => setTimeout(r, 0));
    gone("w-1");
    bridge.handle({
      kind: "play",
      req: { type: "call", id: 2, window: "w-1", op: { op: "state" } },
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(posted.at(-1)).toMatchObject({ id: 2, ok: false, code: "memory" });
    // Closing a dead window is a no-op for the pool.
    bridge.handle({ kind: "play", req: { type: "close", window: "w-1" } });
    expect(pool.close).not.toHaveBeenCalled();
  });

  it("answers too-large for a capture over the PNG cap instead of posting it", async () => {
    const huge = new Uint8Array(PLAY_PNG_MAX_CHARS); // base64 grows it by a third
    const { client } = wire(
      fakePool({ capture: vi.fn(async () => ({ png: huge, markerOk: true })) }),
    );
    const w = await client.port.open(DIST, { purpose: "tester" });
    const t0 = Date.now();
    await expect(w.capture(1)).rejects.toMatchObject({ code: "too-large" });
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("fails a call at once when main's answer is off-schema", async () => {
    let post: (m: unknown) => void = () => undefined;
    const client = createPlayPortClient({
      post: (m) => post(m),
      error: (code, message) => new WindowError(code, message),
    });
    post = (m) =>
      queueMicrotask(() =>
        client.handle({ kind: "playResult", id: (m as { req: { id: number } }).req.id, ok: true }),
      );
    const t0 = Date.now();
    await expect(client.port.open(DIST, { purpose: "tester" })).rejects.toMatchObject({
      code: "invalid",
    });
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});
