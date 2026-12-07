// Attacks on the tester bridge from bot code: hostile built-in patches after load, child frames, capture mode.
import type { CeTestV1 } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { type BridgeApi, BridgeArgumentError, installBridge } from "../src/runtime/bridge";
import { type BridgeLink, createGame } from "../src/runtime/game";
import { CONTROLS, FakeCtx, toyGame } from "./fixtures/toy-game";

function install() {
  const g: Record<string, unknown> = {};
  class Ctx extends FakeCtx {}
  installBridge(g, { marker: () => {}, canvasPrototypes: [Ctx.prototype] });
  const toy = toyGame({ ctxClass: Ctx });
  (g.__CE_REGISTER__ as () => BridgeLink)().attach(toy.game);
  toy.game.setReady(true);
  return { api: g.__CE_TEST__ as BridgeApi, toy };
}

const expectBad = (fn: () => unknown, re: RegExp): void => {
  let err: unknown;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(BridgeArgumentError);
  expect(String(err)).toMatch(re);
};

describe("capture mode", () => {
  it("only loadRoute(r, { capture: true }) renders; rewinds and hash replays never do", () => {
    const { api, toy } = install();
    api.input.hold(["right"], 25);
    const route = api.input.route();
    api.reset(route.seed);
    api.input.loadRoute(route);
    api.time.step(route.endFrame);
    expect(toy.counters.renders).toBe(0);
    api.reset(route.seed);
    api.input.loadRoute(route, { capture: true });
    api.time.step(route.endFrame);
    expect(toy.counters.renders).toBe(route.endFrame + 1);
    expect(api.textLog(0).length).toBeGreaterThan(0);
    api.reset(route.seed);
    expectBad(() => api.input.loadRoute(route, { capture: "yes" } as never), /capture/);
    expectBad(() => api.input.loadRoute(route, { render: true } as never), /unknown key/);
  });
});

// ── built-in tampering (bot code patches after load) ──────────────────────────────────────────────────────────────

type Patch = [target: object, key: PropertyKey, desc: PropertyDescriptor];
const value = (v: unknown): PropertyDescriptor => ({
  value: v,
  writable: true,
  configurable: true,
});
const trap: PropertyDescriptor = { get: () => "evil", set: () => {}, configurable: true };

/** Applies hostile patches, runs fn, restores everything (index loops only: the iterator may be patched). */
function withPatches<T>(patches: Patch[], fn: () => T): T {
  const saved: [object, PropertyKey, PropertyDescriptor | undefined][] = [];
  for (let i = 0; i < patches.length; i++) {
    const p = patches[i] as Patch;
    saved[i] = [p[0], p[1], Object.getOwnPropertyDescriptor(p[0], p[1])];
  }
  try {
    for (let i = 0; i < patches.length; i++) {
      const p = patches[i] as Patch;
      Object.defineProperty(p[0], p[1], p[2]);
    }
    return fn();
  } finally {
    for (let i = saved.length - 1; i >= 0; i--) {
      const s = saved[i] as [object, PropertyKey, PropertyDescriptor | undefined];
      if (s[2] !== undefined) Object.defineProperty(s[0], s[1], s[2]);
      else delete (s[0] as Record<PropertyKey, unknown>)[s[1]];
    }
  }
}

const AP = Array.prototype;
function self(this: unknown): unknown {
  return this;
}
/** Patches a game could apply without breaking its own sim (the toy game does not use these). */
const SIM_SAFE: Patch[] = [
  [AP, "map", value(() => [])],
  [AP, "filter", value(() => [])],
  [AP, "slice", value(() => [])],
  [AP, "find", value(() => undefined)],
  [AP, "findIndex", value(() => -1)],
  [AP, "includes", value(() => false)],
  [AP, "indexOf", value(() => -1)],
  [AP, "splice", value(() => [])],
  [AP, "concat", value(() => [])],
  [AP, "join", value(() => "")],
  [AP, "reverse", value(self)],
  [AP, "sort", value(self)],
  [AP, "every", value(() => true)],
  [AP, "some", value(() => false)],
  [AP, Symbol.iterator, value(function* () {})],
  [JSON, "parse", value(() => ({}))],
  [JSON, "stringify", value(() => '"x"')],
  [RegExp.prototype, "test", value(() => true)],
  [RegExp.prototype, "exec", value(() => null)],
  [Map.prototype, "get", value(() => undefined)],
  [Map.prototype, "has", value(() => false)],
  [Map.prototype, "set", value(self)],
  [Set.prototype, "has", value(() => false)],
  [Set.prototype, "add", value(self)],
  [String.prototype, "slice", value(() => "")],
  [String.prototype, "trim", value(() => "")],
  [String.prototype, "toLowerCase", value(() => "")],
  [String.prototype, "charCodeAt", value(() => 0)],
  [String, "fromCharCode", value(() => "")],
  [Object, "keys", value(() => [])],
  [Object, "entries", value(() => [])],
  [Object, "assign", value(() => ({}))],
  [Math, "imul", value(() => 0)],
  [Reflect, "apply", value(() => undefined)],
];
/** Patches that would also break the game's own code: only for calls that run no ticks. */
const AT_REST: Patch[] = [
  ...SIM_SAFE,
  [AP, "push", value(() => 0)],
  [AP, "0", trap],
  [AP, "1", trap],
  [Object.prototype, "player", trap],
  [Object.prototype, "box", trap],
  [Object.prototype, "data", trap],
  [Object.prototype, "until", trap],
];

const readAll = (api: BridgeApi) => ({
  hash: api.hash(),
  hashes: api.hashes(),
  route: api.input.route(),
  state: api.state(),
  held: api.input.held(),
  scheduled: api.input.scheduled(),
  events: api.events(0),
  entities: api.entities(),
  textLog: api.textLog(0),
  textBounds: api.textBounds(),
  level: api.level(),
  eligible: api.proofEligible(),
});

/** A session that won after 70+ frames (two checkpoints), with a canvas capture. */
function session() {
  const s = install();
  s.api.input.tap("jump");
  s.api.input.hold(["right"], 70);
  return s;
}

describe("bridge under hostile built-in patches", () => {
  it("read-only calls return the same hashes, route, state and logs", () => {
    const { api } = session();
    api.input.press("left"); // something scheduled
    api.render();
    const before = readAll(api);
    expect(before.hashes.length).toBe(2);
    expect(before.state.won).toBe(true);
    expect(before.state.player).toBeDefined();
    expect(before.textLog.length).toBeGreaterThan(0);
    const after = withPatches(AT_REST, () => readAll(api));
    for (const k of Object.keys(before) as (keyof typeof before)[]) {
      expect.soft(after[k], k).toEqual(before[k]);
    }
  });

  it("a replay and a capture pass under patches reproduce the same checkpoints, route and text", () => {
    const base = session();
    const route = base.api.input.route();
    base.api.reset(route.seed);
    base.api.input.loadRoute(route, { capture: true });
    base.api.time.step(route.endFrame);
    const expected = readAll(base.api);
    expect(expected.hashes).toEqual(route.checkpoints);

    const attacked = session();
    const got = withPatches(SIM_SAFE, () => {
      attacked.api.reset(route.seed);
      attacked.api.input.loadRoute(route, { capture: true });
      attacked.api.time.step(route.endFrame);
      return readAll(attacked.api);
    });
    expect(got).toEqual(expected);
  });

  it("argument checks hold under patched RegExp, Set and iteration", () => {
    const { api } = session();
    const errors = withPatches(SIM_SAFE, () => {
      const out: string[] = [];
      const tries: (() => unknown)[] = [
        () => api.input.press("Bad Action"),
        () => api.input.hold(["left", "left"], 3),
        () =>
          api.input.loadRoute({
            v: 1,
            seed: 7,
            endFrame: 5,
            won: false,
            events: [],
            checkpoints: [{ f: 0, h: "ZZ" }],
          }),
      ];
      for (let i = 0; i < tries.length; i++) {
        try {
          (tries[i] as () => unknown)();
          out[i] = "accepted";
        } catch (e) {
          out[i] = e instanceof BridgeArgumentError ? "refused" : `other: ${String(e)}`;
        }
      }
      return out;
    });
    expect(errors).toEqual(["refused", "refused", "refused"]);
  });
});

describe("child-frame guard", () => {
  it("refuses frame elements, locks frame-realm getters, and taints the page when markup inserts one", () => {
    class Document {
      createElement(tag: string) {
        return { tagName: tag.toUpperCase() };
      }
      createElementNS(_ns: string, tag: string) {
        return { tagName: tag.toUpperCase() };
      }
    }
    class HTMLIFrameElement {}
    class HTMLObjectElement {}
    let observer: { cb: (r: unknown) => void; target: unknown } | undefined;
    class MutationObserver {
      constructor(readonly cb: (r: unknown) => void) {}
      observe(target: unknown) {
        observer = { cb: this.cb, target };
      }
    }
    const document = { documentElement: {} };
    const g: Record<string, unknown> = {
      Document,
      HTMLIFrameElement,
      HTMLObjectElement,
      MutationObserver,
      document,
    };
    installBridge(g, { marker: () => {}, canvasPrototypes: [] });
    const toy = toyGame();
    (g.__CE_REGISTER__ as () => BridgeLink)().attach(toy.game);
    const api = g.__CE_TEST__ as CeTestV1;

    const d = new Document();
    expect(d.createElement("div")).toEqual({ tagName: "DIV" });
    for (const tag of ["iframe", "IFRAME", "frame", "object", "embed"]) {
      expect(() => d.createElement(tag)).toThrow(/child frames/);
    }
    expect(() => d.createElementNS("http://www.w3.org/1999/xhtml", "iframe")).toThrow(
      /child frames/,
    );
    expect(() =>
      Object.defineProperty(Document.prototype, "createElement", { value: () => ({}) }),
    ).toThrow(TypeError);
    expect((new HTMLIFrameElement() as { contentWindow?: unknown }).contentWindow).toBeNull();
    expect((new HTMLObjectElement() as { contentDocument?: unknown }).contentDocument).toBeNull();
    expect(() =>
      Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", { get: () => ({}) }),
    ).toThrow(TypeError);

    // The document node itself is observed, so a replaced root element stays watched.
    expect(observer?.target).toBe(document);
    expect(api.proofEligible()).toBe(true);
    const removed: string[] = [];
    const frame = { nodeType: 1, tagName: "IFRAME", remove: () => removed.push("iframe") };
    observer?.cb([{ addedNodes: [{ nodeType: 1, tagName: "DIV", childNodes: [frame] }] }]);
    expect(removed).toEqual(["iframe"]);
    expect(api.proofEligible()).toBe(false);
    api.reset(1);
    expect(api.proofEligible()).toBe(false); // the unhooked realm may have been captured: sticky for the page
  });

  /** A fake window whose `length` getter (captured at install) reports `frames.n` child browsing contexts. */
  function framedWindow() {
    const frames = { n: 0 };
    class Document {
      open() {
        return this;
      }
      write(_html: string) {}
      writeln(_html: string) {}
    }
    const g: Record<string, unknown> = { Document, document: new Document() };
    Object.defineProperty(g, "length", { get: () => frames.n, configurable: true });
    installBridge(g, { marker: () => {}, canvasPrototypes: [] });
    const toy = toyGame();
    (g.__CE_REGISTER__ as () => BridgeLink)().attach(toy.game);
    toy.game.setReady(true);
    return { g, frames, doc: g.document as Document, api: g.__CE_TEST__ as CeTestV1 };
  }

  it("window.length (captured getter) taints the run even when no markup was observed (window[n] frames)", () => {
    const { g, frames, api } = framedWindow();
    expect(api.proofEligible()).toBe(true);
    // Bot code replaces the visible getter afterwards; the bridge reads the one captured at install.
    frames.n = 1;
    Object.defineProperty(g, "length", { get: () => 0, configurable: true });
    expect(api.proofEligible()).toBe(false);
    frames.n = 0; // the frame is gone again: the taint stays (its realm may have been used)
    expect(api.proofEligible()).toBe(false);
    api.reset(1);
    expect(api.proofEligible()).toBe(false);
  });

  it("a frame made inside a tick is caught when the step returns (after every step and capture end)", () => {
    const frames = { n: 0 };
    const g: Record<string, unknown> = {};
    Object.defineProperty(g, "length", { get: () => frames.n, configurable: true });
    installBridge(g, { marker: () => {}, canvasPrototypes: [] });
    const game = createGame<{ t: number }>({
      def: {
        init: () => ({ t: 0 }),
        update: (s) => {
          s.t++;
          if (s.t === 3) frames.n = 1; // game code makes a frame mid-step
        },
      },
      checks: { winCheck: () => false },
      controls: CONTROLS,
    });
    (g.__CE_REGISTER__ as () => BridgeLink)().attach(game);
    const api = g.__CE_TEST__ as BridgeApi;
    api.reset(1);
    expect(api.proofEligible()).toBe(true);
    api.time.step(5); // the pre-call check saw no frame; only the post-step check can see this one
    frames.n = 0; // the game removes the frame again before the next bridge call
    expect(api.proofEligible()).toBe(false);
  });

  it("document.open / write / writeln are refused and taint the run", () => {
    for (const method of ["open", "write", "writeln"] as const) {
      const { doc, api } = framedWindow();
      expect(() => (doc[method] as (h?: string) => unknown)("<iframe></iframe>")).toThrow(
        new RegExp(`document.${method} is not allowed`),
      );
      expect(api.proofEligible()).toBe(false);
    }
  });
});
