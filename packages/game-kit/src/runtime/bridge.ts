// The tester bridge (plan item 30): the entry of the prebuilt `ce-bridge.js`, loaded before `game.js` in test builds.
//
// `installBridge()` runs at load, before any game code, and:
// - relies only on built-ins captured at evaluation (intrinsics.ts, hash.ts), so a game that monkeypatches
//   prototypes, `JSON`, `RegExp`, `Map`/`Set` or array iteration later cannot change hashes, routes or snapshots;
// - wraps `fillText`/`strokeText` (locked) so canvas text reaches the text log;
// - guards against child frames: S1's frame CSP (`default-src 'none'`, no `frame-src`) blocks URL-loaded frames, but
//   an `about:blank`/`srcdoc` child is not a fetch, shares the game's origin and would hand bot code an unhooked
//   realm (fresh `fillText`, fresh prototypes). So `createElement(NS)` refuses iframe/frame/object/embed,
//   `contentWindow`/`contentDocument`/`getSVGDocument` are locked to null, `document.open`/`write`/`writeln` are
//   refused, a MutationObserver on the document node (so a replaced root element stays watched) removes any such
//   element inserted by markup, and the `window.length` getter captured at install — which also counts frames
//   reached as `window[n]` — is read before every call, after every step/hold/render/loadRoute and in
//   `proofEligible`. Any child frame marks the page proof-ineligible for good;
// - defines `__CE_REGISTER__` (single-use: register.ts takes it before bot code runs) and `__CE_TEST__`, both
//   non-writable and non-configurable; `__CE_TEST__` is deep-frozen;
// - checks every argument against TESTER_LIMITS, copies each argument before validating it (no getter/proxy can
//   change a value after its check), and structured-clones every result (never `Object.assign`, N §8 N3);
// - owns the 4×4 committed-frame marker (R = frame & 255, G = (frame >> 8) & 255, B = 90) and, via the tester, the
//   investigate taint and the checkpoint list.
// Play and export builds never contain this file (`__CE_MODE__` DCE in register.ts; T9's post-bundle check).
import type { ActionId, CeTestV1, Checkpoint, InputEvent, Route } from "@ce/contracts";
import type { BridgeLink, GameHost } from "./game";
import { stateHash } from "./hash";
import {
  $ArrayProto,
  $apply,
  $defineProperty,
  $freeze,
  $getOwnPropertyDescriptor,
  $getPrototypeOf,
  $isArray,
  $isFinite,
  $isFrozen,
  $isSafeInteger,
  $keys,
  $ObjectProto,
  $parse,
  $stringify,
  $structuredClone,
  append,
  asciiLower,
  dict,
  isActionId,
  isDataDescriptor,
  isLowerHex,
} from "./intrinsics";
import { createTester, type LoadRouteOptions, type Tester } from "./tester";
import { hookCanvasText } from "./text-log";

/** Mirrors `TESTER_LIMITS` in @ce/contracts (a value import is not allowed in kit code; a test keeps them equal). */
export const BRIDGE_LIMITS = $freeze({
  frameMax: 1_000_000,
  stepMax: 600,
  holdFramesMax: 240,
  holdActionsMax: 8,
  scaleMin: 0.1,
  scaleMax: 4,
  routeEventsMax: 20_000,
  routeCheckpointsMax: 20_000,
  checkpointEvery: 60,
});

const NAME_MAX = 40;
const FLAG_STRING_MAX = 80;
/** Elements that create a child browsing context (a fresh, unhooked realm). */
const FRAME_TAGS = ["iframe", "frame", "object", "embed"] as const;

/** Thrown for a bad argument; the message names the call. */
export class BridgeArgumentError extends RangeError {
  constructor(call: string, message: string) {
    super(`__CE_TEST__.${call}: ${message}`);
    this.name = "BridgeArgumentError";
  }
}

const clone = <T>(v: T): T =>
  v === undefined
    ? v
    : $structuredClone !== undefined
      ? $structuredClone(v)
      : ($parse($stringify(v)) as T);

function deepFreeze<T>(o: T): T {
  if (typeof o === "object" && o !== null && !$isFrozen(o)) {
    $freeze(o);
    const keys = $keys(o);
    for (let i = 0; i < keys.length; i++) {
      deepFreeze((o as Record<string, unknown>)[keys[i] as string]);
    }
  }
  return o;
}

// ── argument checks (each returns a fresh primitive or plain copy) ─────────────────────────────────────────────────

function int(call: string, what: string, v: unknown, min: number, max: number): number {
  if (typeof v !== "number" || !$isSafeInteger(v) || v < min || v > max) {
    throw new BridgeArgumentError(call, `${what} must be an integer in [${min}, ${max}]`);
  }
  return v;
}

function finite(call: string, what: string, v: unknown): number {
  if (typeof v !== "number" || !$isFinite(v)) {
    throw new BridgeArgumentError(call, `${what} must be a finite number`);
  }
  return v;
}

function action(call: string, v: unknown): ActionId {
  if (!isActionId(v))
    throw new BridgeArgumentError(call, "action must match ^[a-z][a-z0-9-]{0,31}$");
  return v;
}

function name(call: string, what: string, v: unknown): string {
  if (typeof v !== "string" || v.length < 1 || v.length > NAME_MAX) {
    throw new BridgeArgumentError(call, `${what} must be a string of 1-${NAME_MAX} chars`);
  }
  return v;
}

/** A plain object's own data properties, copied once (rejects accessors, class instances and unknown keys). */
function plainRecord(
  call: string,
  what: string,
  v: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  if (typeof v !== "object" || v === null || $isArray(v)) {
    throw new BridgeArgumentError(call, `${what} must be an object`);
  }
  const proto = $getPrototypeOf(v);
  if (proto !== $ObjectProto && proto !== null) {
    throw new BridgeArgumentError(call, `${what} must be a plain object`);
  }
  const out = dict<unknown>();
  const keys = $keys(v);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i] as string;
    let known = false;
    for (let j = 0; j < allowed.length; j++) if (allowed[j] === k) known = true;
    if (!known) throw new BridgeArgumentError(call, `${what} has an unknown key "${k}"`);
    const d = $getOwnPropertyDescriptor(v, k);
    if (!isDataDescriptor(d)) {
      throw new BridgeArgumentError(call, `${what}.${k} must be a data property`);
    }
    out[k] = d.value;
  }
  return out;
}

function plainArray(call: string, what: string, v: unknown, max: number): unknown[] {
  if (!$isArray(v) || $getPrototypeOf(v) !== $ArrayProto) {
    throw new BridgeArgumentError(call, `${what} must be an array`);
  }
  const n = v.length;
  if (n > max) throw new BridgeArgumentError(call, `${what} holds at most ${max} items`);
  const out: unknown[] = [];
  for (let i = 0; i < n; i++) {
    const d = $getOwnPropertyDescriptor(v, i);
    if (!isDataDescriptor(d)) {
      throw new BridgeArgumentError(call, `${what}[${i}] must be a data item`);
    }
    append(out, d.value);
  }
  return out;
}

/**
 * Copy-then-validate a Route (the Phase N rules, without zod), stricter on one point: events and checkpoints must lie
 * BEFORE `endFrame`, since a replay ticks frames 0..endFrame-1 and could never apply or reproduce them.
 */
export function checkRoute(v: unknown): Route {
  const call = "input.loadRoute";
  const r = plainRecord(call, "route", v, [
    "v",
    "seed",
    "endFrame",
    "won",
    "events",
    "checkpoints",
  ]);
  if (r.v !== 1) throw new BridgeArgumentError(call, "route.v must be 1");
  const seed = int(call, "route.seed", r.seed, 0, 0xffff_ffff);
  const endFrame = int(call, "route.endFrame", r.endFrame, 0, BRIDGE_LIMITS.frameMax);
  if (typeof r.won !== "boolean")
    throw new BridgeArgumentError(call, "route.won must be a boolean");
  const events: InputEvent[] = [];
  let prev = 0;
  const rawEvents = plainArray(call, "route.events", r.events, BRIDGE_LIMITS.routeEventsMax);
  for (let i = 0; i < rawEvents.length; i++) {
    const e = plainRecord(call, "route event", rawEvents[i], ["f", "a", "d"]);
    const f = int(call, "event.f", e.f, 0, BRIDGE_LIMITS.frameMax);
    const a = action(call, e.a);
    if (typeof e.d !== "boolean") throw new BridgeArgumentError(call, "event.d must be a boolean");
    if (f < prev) throw new BridgeArgumentError(call, "route events must be sorted by frame");
    if (f >= endFrame)
      throw new BridgeArgumentError(call, "a route event lies at or past endFrame");
    prev = f;
    append(events, { f, a, d: e.d });
  }
  const checkpoints: Checkpoint[] = [];
  let prevCk = -1;
  const rawCks = plainArray(
    call,
    "route.checkpoints",
    r.checkpoints,
    BRIDGE_LIMITS.routeCheckpointsMax,
  );
  for (let i = 0; i < rawCks.length; i++) {
    const c = plainRecord(call, "checkpoint", rawCks[i], ["f", "h"]);
    const f = int(call, "checkpoint.f", c.f, 0, BRIDGE_LIMITS.frameMax);
    if (f % BRIDGE_LIMITS.checkpointEvery !== 0) {
      throw new BridgeArgumentError(
        call,
        `checkpoint frames are multiples of ${BRIDGE_LIMITS.checkpointEvery}`,
      );
    }
    if (f <= prevCk || f >= endFrame) {
      throw new BridgeArgumentError(
        call,
        "checkpoints must increase strictly and lie before endFrame",
      );
    }
    if (!isLowerHex(c.h, 16, 64)) {
      throw new BridgeArgumentError(call, "checkpoint.h must be 16-64 lowercase hex chars");
    }
    prevCk = f;
    append(checkpoints, { f, h: c.h });
  }
  return { v: 1, seed, endFrame, won: r.won, events, checkpoints };
}

function checkLoadOptions(v: unknown): LoadRouteOptions {
  if (v === undefined) return { capture: false };
  const o = plainRecord("input.loadRoute", "opts", v, ["capture"]);
  if (o.capture !== undefined && typeof o.capture !== "boolean") {
    throw new BridgeArgumentError("input.loadRoute", "opts.capture must be a boolean");
  }
  return { capture: o.capture === true };
}

// ── the committed-frame marker ─────────────────────────────────────────────────────────────────────────────────────

/** The marker colour for `frame`: the host reads R | G << 8 back and checks B = 90. */
export function markerColor(frame: number): string {
  return `rgb(${frame & 0xff}, ${(frame >> 8) & 0xff}, 90)`;
}

interface DocLike {
  createElement(tag: "canvas"): {
    width: number;
    height: number;
    style: Record<string, string>;
    getContext(kind: "2d"): {
      fillStyle: unknown;
      fillRect(x: number, y: number, w: number, h: number): void;
    } | null;
  };
  documentElement: { appendChild(node: unknown): unknown } | null;
}

/** A 4×4 overlay canvas at the top-left corner (CSSOM only, no inline style attribute), created on first use. */
export function domMarker(doc: DocLike): (frame: number) => void {
  let ctx: ReturnType<ReturnType<DocLike["createElement"]>["getContext"]> = null;
  return (frame) => {
    if (ctx === null) {
      const c = doc.createElement("canvas");
      c.width = 4;
      c.height = 4;
      const s = c.style;
      s.position = "fixed";
      s.left = "0";
      s.top = "0";
      s.width = "4px";
      s.height = "4px";
      s.zIndex = "2147483647";
      s.pointerEvents = "none";
      doc.documentElement?.appendChild(c);
      ctx = c.getContext("2d");
      if (ctx === null) return;
    }
    ctx.fillStyle = markerColor(frame);
    ctx.fillRect(0, 0, 4, 4);
  };
}

// ── child-frame guard ──────────────────────────────────────────────────────────────────────────────────────────────

type GlobalLike = Record<string, unknown>;

const isFrameTag = (tag: unknown): boolean => {
  if (typeof tag !== "string") return false;
  const t = asciiLower(tag);
  for (let i = 0; i < FRAME_TAGS.length; i++) if (FRAME_TAGS[i] === t) return true;
  return false;
};

interface NodeLike {
  nodeType?: number;
  tagName?: string;
  childNodes?: ArrayLike<NodeLike>;
  remove?(): void;
}

/** The descriptor of `key` on `o` or its prototype chain (captured built-ins only). */
function findDescriptor(o: unknown, key: string): PropertyDescriptor | undefined {
  for (let p = o; typeof p === "object" && p !== null; p = $getPrototypeOf(p)) {
    const d = $getOwnPropertyDescriptor(p, key);
    if (d !== undefined) return d;
  }
  return undefined;
}

/**
 * Installs the child-frame guard on `G` (see the file header) and returns `frameCount()`, which reads the
 * `window.length` getter captured now: it counts child browsing contexts however they were made, including the
 * `window[n]` access no getter lock can reach. `onFrame` fires whenever a frame shows up despite the guards (markup,
 * a replaced root, `document.open`/`write`). Everything it touches is locked (non-writable, non-configurable).
 */
function guardChildFrames(G: GlobalLike, onFrame: () => void): () => number {
  const lengthGet = findDescriptor(G, "length")?.get;
  const frameCount = (): number => {
    if (lengthGet === undefined) return 0;
    const n = $apply(lengthGet, G, []) as unknown;
    return typeof n === "number" ? n : 1; // anything odd counts as a frame
  };
  const lock = (proto: unknown, key: string, value: unknown): void => {
    if (typeof proto !== "object" || proto === null) return;
    $defineProperty(proto, key, { value, writable: false, configurable: false });
  };
  const lockGetter = (proto: unknown, key: string): void => {
    if (typeof proto !== "object" || proto === null) return;
    $defineProperty(proto, key, { get: () => null, configurable: false });
  };
  const protoOf = (ctor: string): unknown =>
    (G[ctor] as { prototype?: unknown } | undefined)?.prototype;

  const docProto = protoOf("Document");
  const create = (docProto as Record<string, unknown> | undefined)?.createElement;
  if (typeof create === "function") {
    lock(docProto, "createElement", function (this: unknown, ...args: unknown[]) {
      if (isFrameTag(args[0])) throw new Error("child frames are not allowed in a game");
      return $apply(create, this, args);
    });
  }
  const createNS = (docProto as Record<string, unknown> | undefined)?.createElementNS;
  if (typeof createNS === "function") {
    lock(docProto, "createElementNS", function (this: unknown, ...args: unknown[]) {
      if (isFrameTag(args[1])) throw new Error("child frames are not allowed in a game");
      return $apply(createNS, this, args);
    });
  }
  // document.open/write/writeln rebuild the page from markup (frames included): refused, and the run is tainted.
  const writers = ["open", "write", "writeln"];
  for (let i = 0; i < writers.length; i++) {
    const method = writers[i] as string;
    if (typeof (docProto as Record<string, unknown> | undefined)?.[method] !== "function") continue;
    lock(docProto, method, () => {
      onFrame();
      throw new Error(`document.${method} is not allowed in a game`);
    });
  }
  const frameCtors = [
    "HTMLIFrameElement",
    "HTMLFrameElement",
    "HTMLObjectElement",
    "HTMLEmbedElement",
  ];
  for (let i = 0; i < frameCtors.length; i++) {
    const proto = protoOf(frameCtors[i] as string);
    lockGetter(proto, "contentWindow");
    lockGetter(proto, "contentDocument");
    lock(proto, "getSVGDocument", () => null);
  }

  const MO = G.MutationObserver as
    | (new (
        cb: (records: ArrayLike<{ addedNodes: ArrayLike<NodeLike> }>) => void,
      ) => { observe(target: unknown, opts: { childList: boolean; subtree: boolean }): void })
    | undefined;
  // Observe the document node itself, not its root element: a replaced root (`document.replaceChild`) stays inside
  // the observed subtree.
  const doc = G.document;
  if (MO !== undefined && typeof doc === "object" && doc !== null) {
    const sweep = (n: NodeLike): void => {
      if (n.nodeType !== 1) return;
      if (isFrameTag(n.tagName)) {
        onFrame();
        n.remove?.();
        return;
      }
      const kids = n.childNodes;
      if (kids !== undefined) for (let i = 0; i < kids.length; i++) sweep(kids[i] as NodeLike);
    };
    new MO((records) => {
      for (let i = 0; i < records.length; i++) {
        const added = (records[i] as { addedNodes: ArrayLike<NodeLike> }).addedNodes;
        for (let j = 0; j < added.length; j++) sweep(added[j] as NodeLike);
      }
    }).observe(doc, { childList: true, subtree: true });
  }
  return frameCount;
}

// ── install ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface BridgeOptions {
  /** Writes the marker; default: `domMarker(g.document)` when a document exists. */
  marker?(frame: number): void;
  /** Prototypes whose fillText/strokeText are hooked; default: the global 2D and Offscreen 2D contexts. */
  canvasPrototypes?: readonly object[];
}

/** `CeTestV1` as installed: `loadRoute` also takes `{ capture }` (the proof capture pass). */
export type BridgeApi = CeTestV1 & {
  readonly input: CeTestV1["input"] & { loadRoute(r: Route, opts?: LoadRouteOptions): void };
};

/** Installs the bridge on `g` (the page's globalThis). Throws if a bridge is already there. */
export function installBridge(g: object = globalThis, opts: BridgeOptions = {}): void {
  const G = g as GlobalLike;
  if ("__CE_TEST__" in G || "__CE_REGISTER__" in G) {
    throw new Error("the tester bridge is already installed");
  }

  let tester: Tester | undefined;
  let registered = false;
  let attached = false;
  let childFrameSeen = false;

  const doc = G.document as DocLike | undefined;
  const marker = opts.marker ?? (doc !== undefined ? domMarker(doc) : undefined);

  let protos = opts.canvasPrototypes;
  if (protos === undefined) {
    const found: object[] = [];
    const ctors = ["CanvasRenderingContext2D", "OffscreenCanvasRenderingContext2D"];
    for (let i = 0; i < ctors.length; i++) {
      const p = (G[ctors[i] as string] as { prototype?: object } | undefined)?.prototype;
      if (p !== undefined) append(found, p);
    }
    protos = found;
  }
  hookCanvasText(protos, (d) => tester?.canvasText(d), true);
  const frameCount = guardChildFrames(G, () => {
    childFrameSeen = true;
  });
  /** A child browsing context exists now: taint the page for good (it may have been used already). */
  const checkFrames = (): void => {
    if (!childFrameSeen && frameCount() > 0) childFrameSeen = true;
  };

  const need = (call: string): Tester => {
    checkFrames(); // before every call
    if (tester === undefined) {
      throw new Error(`__CE_TEST__.${call}: the game has not registered yet (ready() is false)`);
    }
    return tester;
  };

  const link: BridgeLink = $freeze({
    attach(game: GameHost) {
      if (attached) throw new Error("the bridge link is single-use: a game is already attached");
      attached = true;
      tester = createTester(game, {
        hasher: stateHash,
        marker, // always an own key (possibly undefined): no inherited lookup
      });
    },
  });

  const register = (): BridgeLink => {
    if (registered) throw new Error("__CE_REGISTER__ is single-use");
    registered = true;
    return link;
  };

  const api: BridgeApi = {
    version: 1,
    ready: () => tester?.ready() ?? false,
    reset: (seed) => need("reset").reset(int("reset", "seed", seed, 0, 0xffff_ffff)),
    seed: () => need("seed").seed(),
    time: {
      frame: () => need("time.frame").time.frame(),
      step: (n) => {
        const t = need("time.step");
        const count = int("time.step", "n", n, 1, BRIDGE_LIMITS.stepMax);
        if (t.time.frame() + count > BRIDGE_LIMITS.frameMax) {
          throw new BridgeArgumentError(
            "time.step",
            `the sim may not pass frame ${BRIDGE_LIMITS.frameMax}`,
          );
        }
        const r = t.time.step(count);
        checkFrames(); // after the ticks and, in a capture pass, their renders
        return clone(r);
      },
      pause: () => need("time.pause").time.pause(),
      resume: () => need("time.resume").time.resume(),
      scale: (x) => {
        const v = finite("time.scale", "x", x);
        if (v < BRIDGE_LIMITS.scaleMin || v > BRIDGE_LIMITS.scaleMax) {
          throw new BridgeArgumentError(
            "time.scale",
            `x must be in [${BRIDGE_LIMITS.scaleMin}, ${BRIDGE_LIMITS.scaleMax}]`,
          );
        }
        need("time.scale").time.scale(v);
      },
    },
    input: {
      press: (a) => need("input.press").input.press(action("input.press", a)),
      release: (a) => need("input.release").input.release(action("input.release", a)),
      tap: (a) => need("input.tap").input.tap(action("input.tap", a)),
      hold: (a, frames, holdOpts) => {
        const t = need("input.hold");
        const raw = plainArray("input.hold", "actions", a, BRIDGE_LIMITS.holdActionsMax);
        if (raw.length < 1)
          throw new BridgeArgumentError("input.hold", "hold needs at least one action");
        const list: ActionId[] = [];
        const seen = dict<true>();
        for (let i = 0; i < raw.length; i++) {
          const x = action("input.hold", raw[i]);
          if (x in seen) throw new BridgeArgumentError("input.hold", "an action is listed twice");
          seen[x] = true;
          append(list, x);
        }
        const n = int("input.hold", "frames", frames, 1, BRIDGE_LIMITS.holdFramesMax);
        let rePress = false;
        if (holdOpts !== undefined) {
          const o = plainRecord("input.hold", "opts", holdOpts, ["rePress"]);
          if (o.rePress !== undefined && typeof o.rePress !== "boolean") {
            throw new BridgeArgumentError("input.hold", "opts.rePress must be a boolean");
          }
          rePress = o.rePress === true;
        }
        if (t.time.frame() + n + 1 > BRIDGE_LIMITS.frameMax) {
          throw new BridgeArgumentError(
            "input.hold",
            `the sim may not pass frame ${BRIDGE_LIMITS.frameMax}`,
          );
        }
        const r = t.input.hold(list, n, { rePress });
        checkFrames();
        return clone(r);
      },
      held: () => clone(need("input.held").input.held()),
      scheduled: () => clone(need("input.scheduled").input.scheduled()),
      route: () => clone(need("input.route").input.route()),
      loadRoute: (r, loadOpts?: LoadRouteOptions) => {
        const t = need("input.loadRoute");
        t.input.loadRoute(checkRoute(r), checkLoadOptions(loadOpts));
        checkFrames();
      },
    },
    state: () => clone(need("state").state()),
    hash: () => need("hash").hash(),
    hashes: () => clone(need("hashes").hashes()),
    entities: () => clone(need("entities").entities()),
    level: () => clone(need("level").level()),
    events: (since) =>
      clone(need("events").events(int("events", "sinceFrame", since, 0, BRIDGE_LIMITS.frameMax))),
    textLog: (since) =>
      clone(
        need("textLog").textLog(int("textLog", "sinceFrame", since, 0, BRIDGE_LIMITS.frameMax)),
      ),
    textBounds: () => clone(need("textBounds").textBounds()),
    win: { check: () => need("win.check").win.check() === true },
    lose: { check: () => need("lose.check").lose.check() === true },
    render: () => {
      const f = need("render").render();
      checkFrames();
      return f;
    },
    investigate: {
      teleport: (id, x, y) =>
        need("investigate.teleport").investigate.teleport(
          name("investigate.teleport", "id", id),
          finite("investigate.teleport", "x", x),
          finite("investigate.teleport", "y", y),
        ),
      give: (item, n) =>
        need("investigate.give").investigate.give(
          name("investigate.give", "item", item),
          int("investigate.give", "n", n, -1_000_000, 1_000_000),
        ),
      setFlag: (flag, v) => {
        const t = need("investigate.setFlag");
        const k = name("investigate.setFlag", "name", flag);
        const ok =
          typeof v === "boolean" ||
          (typeof v === "number" && $isFinite(v)) ||
          (typeof v === "string" && v.length <= FLAG_STRING_MAX);
        if (!ok) {
          throw new BridgeArgumentError(
            "investigate.setFlag",
            `v must be a boolean, a finite number or a string of at most ${FLAG_STRING_MAX} chars`,
          );
        }
        t.investigate.setFlag(k, v);
      },
    },
    proofEligible: () => {
      checkFrames();
      return !childFrameSeen && tester?.proofEligible() === true;
    },
  };

  $defineProperty(G, "__CE_REGISTER__", {
    value: $freeze(register),
    writable: false,
    configurable: false,
    enumerable: false,
  });
  $defineProperty(G, "__CE_TEST__", {
    value: deepFreeze(api),
    writable: false,
    configurable: false,
    enumerable: false,
  });
}
