import { type CeTestV1, CHECKPOINT_EVERY, Route, Snapshot, TESTER_LIMITS } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  BRIDGE_LIMITS,
  BridgeArgumentError,
  checkRoute,
  domMarker,
  installBridge,
  markerColor,
} from "../src/runtime/bridge";
import type { BridgeLink } from "../src/runtime/game";
import { FakeCtx, toyGame } from "./fixtures/toy-game";

interface FakeGlobal {
  __CE_TEST__?: CeTestV1;
  __CE_REGISTER__?: () => BridgeLink;
}

function install(withGame = true) {
  const g: FakeGlobal = {};
  const markers: number[] = [];
  class Ctx extends FakeCtx {}
  installBridge(g, { marker: (f) => markers.push(f), canvasPrototypes: [Ctx.prototype] });
  const api = g.__CE_TEST__ as CeTestV1;
  const toy = toyGame();
  if (withGame) {
    (g.__CE_REGISTER__ as () => BridgeLink)().attach(toy.game);
    toy.game.setReady(true);
  }
  return { g, api, markers, toy };
}

const expectBad = (fn: () => unknown, re?: RegExp): void => {
  let err: unknown;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(BridgeArgumentError);
  if (re) expect(String(err)).toMatch(re);
};

describe("tester bridge", () => {
  it("mirrors the contract limits", () => {
    const { checkpointEvery, ...limits } = BRIDGE_LIMITS;
    expect(checkpointEvery).toBe(CHECKPOINT_EVERY);
    for (const [k, v] of Object.entries(limits))
      expect(TESTER_LIMITS[k as keyof typeof TESTER_LIMITS]).toBe(v);
  });

  it("defines frozen, non-writable, non-configurable globals; a second install throws", () => {
    const { g, api } = install(false);
    for (const k of ["__CE_TEST__", "__CE_REGISTER__"]) {
      const d = Object.getOwnPropertyDescriptor(g, k);
      expect(d).toMatchObject({ writable: false, configurable: false, enumerable: false });
    }
    for (const o of [api, api.time, api.input, api.win, api.lose, api.investigate]) {
      expect(Object.isFrozen(o)).toBe(true);
    }
    expect(() => {
      (api.time as { step: unknown }).step = () => 0;
    }).toThrow(TypeError);
    expect(() => {
      (g as Record<string, unknown>).__CE_TEST__ = {};
    }).toThrow(TypeError);
    expect(() => installBridge(g)).toThrow(/already installed/);
  });

  it("register and attach are single-use; calls before registration fail clearly", () => {
    const { g, api, toy } = install(false);
    expect(api.ready()).toBe(false);
    expect(api.proofEligible()).toBe(false);
    expect(() => api.time.frame()).toThrow(/has not registered yet/);
    const link = (g.__CE_REGISTER__ as () => BridgeLink)();
    expect(() => (g.__CE_REGISTER__ as () => BridgeLink)()).toThrow(/single-use/);
    link.attach(toy.game);
    expect(() => link.attach(toy.game)).toThrow(/single-use/);
    expect(api.ready()).toBe(false); // not until boot marks the game ready
    toy.game.setReady(true);
    expect(api.ready()).toBe(true);
    expect(api.time.frame()).toBe(0);
  });

  it("checks argument bounds on every call", () => {
    const { api } = install();
    for (const n of [0, 601, 1.5, "3", Number.NaN])
      expectBad(() => api.time.step(n as number), /time.step/);
    expect(api.time.step(600).to).toBe(600);
    for (const s of [-1, 2 ** 32, 0.5]) expectBad(() => api.reset(s), /reset/);
    for (const x of [0.05, 5, Number.POSITIVE_INFINITY]) expectBad(() => api.time.scale(x));
    for (const a of ["Bad", "", 3, "x".repeat(33)]) expectBad(() => api.input.press(a as string));
    expectBad(() => api.input.hold([], 5), /at least one/);
    expectBad(() => api.input.hold(["left", "left"], 5), /twice/);
    expectBad(() => api.input.hold(Array(9).fill("left"), 5), /at most 8/);
    expectBad(() => api.input.hold(["left"], 241));
    expectBad(() => api.input.hold(["left"], 0));
    expectBad(() => api.input.hold(["left"], 5, { rePress: "yes" } as never), /rePress/);
    expectBad(() => api.input.hold(["left"], 5, { other: true } as never), /unknown key/);
    expectBad(() => api.events(-1));
    expectBad(() => api.textLog(1.5));
    expectBad(() => api.investigate.teleport("x".repeat(41), 0, 0));
    expectBad(() => api.investigate.teleport("player", Number.NaN, 0));
    expectBad(() => api.investigate.give("key", 0.5));
    expectBad(() => api.investigate.setFlag("f", {} as never));
    expectBad(() => api.investigate.setFlag("f", "s".repeat(81)));
    // A game.json-shaped but unknown action passes the bridge and is refused by the tester.
    expect(() => api.input.press("fly")).toThrow(/not a game.json action/);
  });

  it("copy-then-validates routes", () => {
    const good = {
      v: 1,
      seed: 7,
      endFrame: 120,
      won: false,
      events: [
        { f: 1, a: "right", d: true },
        { f: 5, a: "right", d: false },
      ],
      checkpoints: [{ f: 60, h: "0123456789abcdef" }],
    };
    expect(checkRoute(good)).toEqual(Route.parse(good));
    expect(checkRoute(good)).not.toBe(good);
    const bad: [unknown, RegExp][] = [
      [{ ...good, v: 2 }, /route.v/],
      [{ ...good, extra: 1 }, /unknown key/],
      [{ ...good, events: [good.events[1], good.events[0]] }, /sorted/],
      [{ ...good, endFrame: 3 }, /past endFrame/],
      [{ ...good, endFrame: 5 }, /at or past endFrame/],
      [{ ...good, endFrame: 60 }, /before endFrame/],
      [{ ...good, checkpoints: [{ f: 30, h: "0123456789abcdef" }] }, /multiples of 60/],
      [{ ...good, checkpoints: [{ f: 60, h: "XYZ" }] }, /lowercase hex/],
      [{ ...good, events: [{ f: 1, a: "Right", d: true }] }, /action/],
      [{ ...good, events: [{ f: 1, a: "right", d: 1 }] }, /event.d/],
      [{ ...good, events: new Array(20_001).fill({ f: 1, a: "right", d: true }) }, /at most 20000/],
    ];
    for (const [r, re] of bad) expectBad(() => checkRoute(r), re);
    // An accessor could answer differently after the check: refused outright.
    let reads = 0;
    const tricky = {
      ...good,
      get seed() {
        reads++;
        return reads === 1 ? 7 : 8;
      },
    };
    expectBad(() => checkRoute(tricky), /data property/);
    class RouteLike {
      v = 1;
    }
    expectBad(() => checkRoute(new RouteLike()), /plain object/);
  });

  it("returns structured clones; a recorded route replays through the bridge", () => {
    const { api } = install();
    api.input.hold(["right"], 25);
    const s1 = api.state();
    const s2 = api.state();
    expect(s1).not.toBe(s2);
    expect(Snapshot.parse(s1)).toEqual(s2);
    const h = api.hash();
    (s1.sim as { x: number }).x = 1000;
    expect(api.hash()).toBe(h);
    const route = api.input.route();
    expect(route.won).toBe(true);
    api.reset(route.seed);
    api.input.loadRoute(route);
    const r = api.time.step(route.endFrame);
    expect(r.events.map((e) => e.type)).toContain("win");
    expect(api.state().won).toBe(true);
  });

  it("game code that monkeypatches built-ins cannot change a hash", () => {
    const { api } = install();
    api.input.hold(["right"], 10);
    const before = api.hash();
    const hashesBefore = api.hashes();
    const saved = {
      sort: Array.prototype.sort,
      keys: Object.keys,
      stringify: JSON.stringify,
      imul: Math.imul,
      charCodeAt: String.prototype.charCodeAt,
      push: Array.prototype.push,
    };
    try {
      // biome-ignore lint/suspicious/noExplicitAny: deliberately hostile patching.
      (Array.prototype as any).sort = function () {
        return this;
      };
      Object.keys = () => [];
      JSON.stringify = () => '"x"';
      Math.imul = () => 0;
      String.prototype.charCodeAt = () => 0;
      expect(api.hash()).toBe(before);
    } finally {
      Array.prototype.sort = saved.sort;
      Object.keys = saved.keys;
      JSON.stringify = saved.stringify;
      Math.imul = saved.imul;
      String.prototype.charCodeAt = saved.charCodeAt;
      Array.prototype.push = saved.push;
    }
    expect(api.hashes()).toEqual(hashesBefore);
  });

  it("render writes the committed frame to the marker and canvas text reaches the log", () => {
    const { api, markers, toy } = install();
    api.time.step(5);
    expect(api.render()).toBe(5);
    expect(markers).toEqual([5]);
    expect(markerColor(300)).toBe("rgb(44, 1, 90)");
    expect(markerColor(5)).toBe("rgb(5, 0, 90)");
    expect(toy.counters.renders).toBe(1);
  });

  it("hooks the global canvas prototypes by default, locked", () => {
    class CanvasRenderingContext2D extends FakeCtx {}
    const g: Record<string, unknown> = { CanvasRenderingContext2D };
    installBridge(g, { marker: () => {} });
    const toy = toyGame();
    (g.__CE_REGISTER__ as () => BridgeLink)().attach(toy.game);
    const api = g.__CE_TEST__ as CeTestV1;
    const c = new CanvasRenderingContext2D();
    c.fillText("Level 1", 4, 30);
    expect(api.textLog(0)).toEqual([
      {
        f: 0,
        until: 0,
        text: "Level 1",
        source: "canvas",
        box: { x: 4, y: 22, w: 42, h: 10, text: "Level 1", clipped: false },
      },
    ]);
    expect(
      Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, "fillText"),
    ).toMatchObject({
      writable: false,
      configurable: false,
    });
  });

  it("domMarker paints a 4×4 overlay through CSSOM, created once", () => {
    const fills: unknown[] = [];
    let created = 0;
    const canvas = {
      width: 0,
      height: 0,
      style: {} as Record<string, string>,
      getContext: () => ({
        fillStyle: "" as unknown,
        fillRect(x: number, y: number, w: number, h: number) {
          fills.push([this.fillStyle, x, y, w, h]);
        },
      }),
    };
    const appended: unknown[] = [];
    const paint = domMarker({
      createElement: () => {
        created++;
        return canvas;
      },
      documentElement: { appendChild: (n) => appended.push(n) },
    });
    paint(1);
    paint(258);
    expect(created).toBe(1);
    expect(appended).toEqual([canvas]);
    expect([
      canvas.width,
      canvas.height,
      canvas.style.position,
      canvas.style.pointerEvents,
    ]).toEqual([4, 4, "fixed", "none"]);
    expect(fills).toEqual([
      ["rgb(1, 0, 90)", 0, 0, 4, 4],
      ["rgb(2, 1, 90)", 0, 0, 4, 4],
    ]);
  });
});
