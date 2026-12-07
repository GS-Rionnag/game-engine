import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  CeOpSchema,
  type CeOpWire,
  FrameEnvelope,
  frameScript,
  messageKind,
  opExpression,
  PLAY_RESULT_MAX_CHARS,
  parsePlayMessage,
  parsePlayResult,
} from "../src/main/play-protocol";

const DIST = { worldId: "synthetic", gameId: "toy-20261207-abc123", distKey: "b".repeat(64) };
const open = {
  kind: "play",
  req: {
    type: "open",
    id: 1,
    dist: DIST,
    purpose: "tester",
    viewport: { width: 640, height: 360 },
  },
};

/** Runs the frame script against a fake `__CE_TEST__` in a fresh realm, as the game frame would. */
function inFrame(op: CeOpWire, api: unknown): unknown {
  const out = runInNewContext(frameScript(op), { __CE_TEST__: api, JSON, String, Object });
  expect(typeof out).toBe("string");
  return FrameEnvelope.parse(JSON.parse(out as string));
}

describe("play messages", () => {
  it("accepts every request kind and drops anything off-schema", () => {
    expect(parsePlayMessage(open)).toEqual(open);
    const call = {
      kind: "play",
      req: { type: "call", id: 2, window: "w-1", op: { op: "step", n: 600 } },
    };
    expect(parsePlayMessage(call)).toEqual(call);
    const cap = {
      kind: "play",
      req: {
        type: "capture",
        id: 3,
        window: "w-1",
        frame: 5,
        region: { x: 0, y: 0, w: 10, h: 10 },
      },
    };
    expect(parsePlayMessage(cap)).toEqual(cap);
    expect(parsePlayMessage({ kind: "play", req: { type: "close", window: "w-9" } })).toBeDefined();
    const bad: unknown[] = [
      { ...open, extra: 1 },
      { kind: "play", req: { ...open.req, dist: { ...DIST, worldId: "../x" } } },
      { kind: "play", req: { ...open.req, dist: { ...DIST, distKey: "B".repeat(64) } } },
      { kind: "play", req: { ...open.req, purpose: "director" } },
      { kind: "play", req: { ...open.req, viewport: { width: 100000, height: 360 } } },
      { kind: "play", req: { ...call.req, op: { op: "step", n: 601 } } },
      { kind: "play", req: { ...call.req, op: { op: "step", n: "1); evil(" } } },
      { kind: "play", req: { ...call.req, op: { op: "press", a: "x');evil('" } } },
      { kind: "play", req: { ...call.req, op: { op: "eval", code: "1" } } },
      { kind: "play", req: { ...call.req, op: { op: "hold", a: [], frames: 1 } } },
      { kind: "play", req: { ...call.req, window: "w-1; x" } },
      {
        kind: "play",
        req: { ...call.req, op: { op: "investigate", kind: "teleport", args: ["p", "1", 2] } },
      },
      { kind: "play", req: { ...cap.req, region: { x: 3800, y: 0, w: 100, h: 1 } } },
      { kind: "play", req: { ...call.req, id: 0 } },
    ];
    for (const b of bad) expect(parsePlayMessage(b)).toBeUndefined();
  });

  it("names message kinds without echoing content", () => {
    expect(messageKind({ kind: "play" })).toBe("play");
    expect(messageKind({ kind: "playResult" })).toBe("playResult");
    expect(messageKind({ kind: "secret stuff" })).toBe("unknown");
    expect(messageKind(null)).toBe("unknown");
  });

  it("checks results: one of the four shapes, capped", () => {
    expect(parsePlayResult({ kind: "playResult", id: 1, ok: true, window: "w-1" })).toBeDefined();
    expect(parsePlayResult({ kind: "playResult", id: 1, ok: true, json: "{}" })).toBeDefined();
    expect(
      parsePlayResult({ kind: "playResult", id: 1, ok: true, png: "AAAA", markerOk: true }),
    ).toBeDefined();
    expect(
      parsePlayResult({ kind: "playResult", id: 1, ok: false, code: "crashed" }),
    ).toBeDefined();
    expect(
      parsePlayResult({
        kind: "playResult",
        id: 1,
        ok: true,
        json: "x".repeat(PLAY_RESULT_MAX_CHARS + 1),
      }),
    ).toBeUndefined();
    expect(
      parsePlayResult({ kind: "playResult", id: 1, ok: false, code: "pwned" }),
    ).toBeUndefined();
  });
});

describe("the frame script", () => {
  it("maps each op to a fixed call with JSON-literal arguments", () => {
    expect(opExpression({ op: "state" })).toBe("T.state()");
    expect(opExpression({ op: "winCheck" })).toBe("T.win.check()");
    expect(opExpression({ op: "hold", a: ["left", "jump"], frames: 3 })).toBe(
      'T.input.hold(["left","jump"], 3, {"rePress":false})',
    );
    expect(opExpression({ op: "investigate", kind: "setFlag", args: ['a"b', "x'); y('"] })).toBe(
      'T.investigate.setFlag("a\\"b", "x\'); y(\'")',
    );
    const route = { v: 1 as const, seed: 1, endFrame: 2, won: false, events: [], checkpoints: [] };
    expect(opExpression({ op: "loadRoute", route, capture: true })).toBe(
      `T.input.loadRoute(${JSON.stringify(route)}, {"capture":true})`,
    );
    // Every op the schema accepts has an expression.
    for (const op of [
      "ready",
      "seed",
      "frame",
      "hash",
      "hashes",
      "entities",
      "level",
      "route",
      "held",
    ]) {
      expect(opExpression(CeOpSchema.parse({ op }))).toMatch(/^T\./);
    }
  });

  it("answers the envelope: a value, the game's throw, no API, too large", () => {
    const api = {
      time: { step: (n: number) => ({ from: 0, to: n, events: [] }) },
      reset: () => undefined,
      level: () => "x".repeat(PLAY_RESULT_MAX_CHARS),
      input: {
        press: () => {
          throw new RangeError('"fly" is not a game.json action');
        },
      },
    };
    expect(inFrame({ op: "step", n: 3 }, api)).toEqual({
      ok: true,
      v: { from: 0, to: 3, events: [] },
    });
    expect(inFrame({ op: "reset", seed: 1 }, api)).toEqual({ ok: true, v: null });
    expect(inFrame({ op: "press", a: "fly" }, api)).toEqual({
      ok: false,
      error: "threw",
      message: '"fly" is not a game.json action',
    });
    expect(inFrame({ op: "level" }, api)).toEqual({ ok: false, error: "too-large" });
    expect(inFrame({ op: "state" }, undefined)).toEqual({ ok: false, error: "no-api" });
    // A getter that throws on the global is still answered.
    const hostile = {};
    Object.defineProperty(hostile, "state", {
      get() {
        throw new Error("gotcha");
      },
    });
    expect(inFrame({ op: "state" }, hostile)).toMatchObject({ ok: false, error: "threw" });
  });
});
