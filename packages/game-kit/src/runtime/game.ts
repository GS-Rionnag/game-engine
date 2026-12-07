// The game host (plan item 27): one JSON sim store, the seeded RNG, the fixed loop and the frame-keyed input queue,
// shared by play, export and test builds.
//
// Two handles: the internal `GameHost` (loop, input queue, reset, render, tester hook) stays inside the kit — index.ts
// and the bridge only; bot code (`Adapter.boot`, `bootGame`'s result, `ce.*`) gets the frozen `CeGame` view, which
// cannot step, reset, feed input, mark the game ready or touch checkpoints. The tester's hook is attached once
// (`attachTester`, called by the bridge link in test builds before any bot code receives anything); the checkpoint
// hasher and the checkpoint list live in the tester (bridge side), never here.
//
// Each tick of frame f (loop.ts): inputs apply → the tester's after-inputs hook (checkpoints) →
// `def.update(store, input, ctx)` → `adapter.step()` → the win/lose checks on a frozen clone of the store.
// Once won or lost the sim stops updating (frames still count). `outcomeFrame` is the committed frame after the
// deciding tick, so a route's `endFrame` is exactly the number of ticks a replay runs.
//
// Determinism guards: the sim RNG works only inside `init`/`update` (render code gets `cosmetic`), events can only
// be emitted inside a tick, and checks, entities, HUD, timers and level views all receive frozen clones. Built-ins
// come from intrinsics.ts (captured before bot code runs).
// Runs inside the game sandbox: type-only contract imports, no Node APIs, no wall clock.
import type { ActionId, ActionMap, EntityBox, GameEvent, JsonValue } from "@ce/contracts";
import { canonicalJson, type HashedState } from "./hash";
import { createInput, type InputQueue } from "./input";
import {
  $ArrayProto,
  $defineProperty,
  $freeze,
  $getPrototypeOf,
  $isArray,
  $isFinite,
  $isInteger,
  $keys,
  $ObjectProto,
  $parse,
  $String,
  append,
  charCodeAt,
  copyRange,
  dict,
  isEventType,
} from "./intrinsics";
import { createLoop, type FixedLoop, TICK_DT } from "./loop";
import { createRng, type Rng } from "./rng";

declare global {
  /** Build mode, replaced by an esbuild `define`; play and export builds drop every test-only branch. */
  var __CE_MODE__: "test" | "play" | "export";
}

export type JsonObject = { [key: string]: JsonValue };

/** What `update` sees of the input for the current frame (input.ts semantics). */
export interface InputView {
  isDown(a: ActionId): boolean;
  pressed(a: ActionId): boolean;
  released(a: ActionId): boolean;
  held(): ActionId[];
}

export interface TickCtx {
  /** The frame being simulated. */
  readonly frame: number;
  /** Always TICK_DT (seconds). */
  readonly dt: number;
  readonly rng: Rng;
  /** Records a game event at this frame (`type` like `pickup`, data ≤ 2 KiB of JSON). */
  emit(type: string, data?: JsonValue): void;
}

export interface TimerView {
  id: string;
  nextChangeFrame: number;
}

export type HudValue = string | number | boolean;

/** What a Canvas template draws with: the game canvas's 2D context and size, and the committed frame. */
export interface CanvasDraw {
  readonly ctx: CanvasRenderingContext2D;
  readonly width: number;
  readonly height: number;
  readonly frame: number;
}

/**
 * Engine-specific drawing the template's adapter calls (only its own engine's hook). Draw code reads the store and
 * must never write it; text drawn with `fillText`/`strokeText` reaches the text log in capture passes.
 */
export interface GameView<S extends JsonObject = JsonObject> {
  /** Canvas template: draws one frame (the adapter clears the canvas first). */
  canvas?(s: Readonly<S>, d: CanvasDraw): void;
  /** Phaser, Pixi and Three templates: the engine scene the template's adapter drives. */
  scene?: SceneView<S>;
}

/**
 * The engine scene of a Phaser, Pixi or Three template. `engine` is the adapter's handle, typed by the template's own
 * `render/scene.ts`: Phaser → the `Phaser.Scene`; Pixi → the `Application`; Three → `{ scene, camera, renderer }`.
 * The adapter renders after `draw`; draw code reads the store and never writes it.
 */
export interface SceneView<S extends JsonObject = JsonObject> {
  /** Once, after the engine is up and before frame 0: build the display objects. */
  create(engine: unknown, game: CeGame): void;
  /** Before every rendered frame: move the display objects to match the store. */
  draw(s: Readonly<S>, frame: number): void;
  /** After a reset: rebuild engine-side state (physics bodies, engine timers) from the fresh store. */
  reset?(s: Readonly<S>): void;
}

export interface GameDef<S extends JsonObject = JsonObject> {
  init(rng: Rng): S;
  update(s: S, i: InputView, c: TickCtx): void;
  entities?(s: Readonly<S>): EntityBox[];
  hud?(s: Readonly<S>): Record<string, HudValue>;
  timers?(s: Readonly<S>): TimerView[];
  /** How the game looks: the hook for the template's engine. */
  view?: GameView<S>;
  /** The tester's `level()` view; defaults to `store.level` or null. */
  level?(s: Readonly<S>): JsonValue;
  /** Debug moves for `investigate.*` (each taints the session). Missing ones throw "not supported". */
  investigate?: {
    teleport?(s: S, id: string, x: number, y: number): void;
    give?(s: S, item: string, n: number): void;
    setFlag?(s: S, name: string, v: boolean | number | string): void;
  };
}

/** `ce:checks`: pure predicates over a frozen clone of the store. */
export interface GameChecks<S extends JsonObject = JsonObject> {
  winCheck(s: Readonly<S>): boolean;
  loseCheck?(s: Readonly<S>): boolean;
}

export type TextSource = "canvas" | "engine" | "dom";

/** One piece of visible text found by a sweep or a canvas draw. */
export interface TextDraft {
  text: string;
  source: TextSource;
  box?: { x: number; y: number; w: number; h: number; clipped?: boolean };
}

/** The engine side of a template (plan §2 `Adapter`), minus `boot`, which index.ts calls. */
export interface GameAdapter {
  /** The engine/physics step inside a tick, after `update`, with the fixed dt. */
  step?(): void;
  /** Draws the current state. Must never write the store. */
  render?(): void;
  /** Physics bodies for the hash: pose, velocity, body state. */
  bodies?(): JsonValue;
  /** Visible engine text (Phaser/Pixi Text, BitmapText, HTMLText) with bounds. */
  scanText?(): TextDraft[];
  /** Engine/physics RNG states the template seeds, by name (uint32 each). */
  rngs?(): Record<string, number>;
  /** Rebuilds engine state from the fresh store after `reset` (re-seed engine RNGs here). */
  reset?(): void;
  /**
   * True once game code drove the engine outside the kit's fixed step (an engine loop the adapter trapped, e.g.
   * Phaser `loop.wake`, Pixi `ticker.start`, Three `setAnimationLoop`): the page is proof-ineligible for good.
   */
  bypassed?(): boolean;
}

/** What register.ts receives from the bridge (test builds only). */
export interface BridgeLink {
  attach(game: GameHost): void;
}

export interface GameOptions<S extends JsonObject = JsonObject> {
  def: GameDef<S>;
  checks: GameChecks<S>;
  /** `game.json.controls`. */
  controls: ActionMap;
  adapter?: GameAdapter;
  /** Text under the game's DOM root (`source: "dom"`). */
  domText?(): TextDraft[];
  /** Initial seed (uint32); the tester's `reset(seed)` replaces it. */
  seed?: number;
}

/** What bot code sees of the running game: read-only views plus the `ce.*` sim/UI services. Frozen. */
export interface CeGame {
  frame(): number;
  seed(): number;
  /** The live store, for drawing. Render code must never write it (a test build throws if it does). */
  store(): Readonly<JsonObject>;
  won(): boolean;
  lost(): boolean;
  /** Render-only RNG, outside the hash; re-seeded on reset so captures are deterministic. */
  readonly cosmetic: Rng;
  /** The sim RNG; throws outside `init`/`update`. */
  readonly rng: Rng;
  /** Emits an event at the current tick frame; throws outside a tick. */
  emit(type: string, data?: JsonValue): void;
  readonly ui: {
    text(id: string, text: string, box?: TextDraft["box"]): void;
    clear(id: string): void;
  };
}

/** The tester's per-tick hook (bridge side). */
interface TesterHooks {
  /** After frame f's inputs apply, before update: where checkpoints are hashed. */
  afterInputs(frame: number): void;
}

/** The kit-internal game (index.ts, tester.ts). Never handed to bot code. */
export interface GameHost {
  readonly view: CeGame;
  readonly controls: ActionMap;
  readonly loop: FixedLoop;
  readonly input: InputQueue;
  readonly cosmetic: Rng;
  isReady(): boolean;
  /** The adapter saw game code drive the engine outside the fixed step (permanent; see `GameAdapter.bypassed`). */
  bypassed(): boolean;
  setReady(ready: boolean): void;
  seed(): number;
  frame(): number;
  /** Frame 0, paused, fresh store from `init`; clears input, events and UI text. */
  reset(seed: number): void;
  store(): Readonly<JsonObject>;
  won(): boolean;
  lost(): boolean;
  /** Committed frame after the tick that won or lost; undefined while playing. */
  outcomeFrame(): number | undefined;
  checkWin(): boolean;
  checkLose(): boolean;
  hashedState(): HashedState;
  /** Single-use: the bridge's tester hook. A second call throws. */
  attachTester(hooks: TesterHooks): void;
  /** Events with `f >= sinceFrame`, oldest first (copies). */
  eventsSince(sinceFrame: number): GameEvent[];
  entities(): EntityBox[];
  hud(): Record<string, HudValue>;
  timers(): TimerView[];
  level(): JsonValue;
  /** Draws once now (adapter.render). */
  render(): void;
  /** Whether live driver callbacks draw (play builds; test builds never run the driver). */
  setDriverRender(on: boolean): void;
  /** Visible text now: engine scan, the `ce.ui` registry, DOM text. */
  scanText(): TextDraft[];
  emit(type: string, data?: JsonValue): void;
  readonly investigate: {
    teleport(id: string, x: number, y: number): void;
    give(item: string, n: number): void;
    setFlag(name: string, v: boolean | number | string): void;
  };
}

interface StoredEvent {
  f: number;
  type: string;
  data: JsonValue | undefined;
}

const EVENT_DATA_BYTES = 2 * 1024;
const EVENT_LOG_MAX = 20_000;
const UI_IDS_MAX = 256;

/** UTF-8 length of `s`. */
function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = charCodeAt(s, i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/** A deep, frozen copy of a plain JSON value. Throws TypeError on anything else. */
export function frozenClone<T>(value: T): T {
  const walk = (x: unknown, depth: number): unknown => {
    if (x === null || typeof x === "string" || typeof x === "boolean") return x;
    if (typeof x === "number") {
      if (!$isFinite(x)) throw new TypeError("the store holds a non-finite number");
      return x;
    }
    if (typeof x !== "object") throw new TypeError(`the store holds a ${typeof x}`);
    if (depth > 64) throw new TypeError("the store nests deeper than 64");
    if ($isArray(x)) {
      if ($getPrototypeOf(x) !== $ArrayProto) {
        throw new TypeError("the store holds a non-plain array");
      }
      const out: unknown[] = [];
      for (let i = 0; i < x.length; i++) append(out, walk(x[i], depth + 1));
      return $freeze(out);
    }
    const proto = $getPrototypeOf(x);
    if (proto !== $ObjectProto && proto !== null) {
      throw new TypeError("the store holds a non-plain object");
    }
    const out: Record<string, unknown> = {};
    const keys = $keys(x);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i] as string;
      // defineProperty, not assignment: an own "__proto__" key stays a plain key.
      $defineProperty(out, k, {
        value: walk((x as Record<string, unknown>)[k], depth + 1),
        enumerable: true,
      });
    }
    return $freeze(out);
  };
  return walk(value, 1) as T;
}

let active: CeGame | undefined;

/** The booted game's view (the `ce` facade's target). */
export function activeGame(): CeGame {
  if (active === undefined) {
    throw new Error("no game is running yet (bootGame has not been called)");
  }
  return active;
}

/** bootGame points the `ce` facade at its game, once; a second call (or bot code calling first) throws. */
export function activate(view: CeGame): void {
  if (active !== undefined) throw new Error("a game is already active on this page");
  active = view;
}

let bridgeLink: BridgeLink | undefined;
let linkSet = false;

/** register.ts hands the bridge link over once; a second call throws. */
export function setBridgeLink(link: BridgeLink): void {
  if (linkSet) throw new Error("the bridge link is already set");
  linkSet = true;
  bridgeLink = link;
}

/**
 * bootGame takes the link once; later calls get undefined, so a boot after a theft fails loudly. What stops bot code
 * from stealing it first (and attaching a fake host): the `no-ce-internal-import` lint (T12) refuses any bot import
 * of `src/ce/*` internals (only `src/ce/index.ts` is public), plus single-use `attach` on the bridge side.
 */
export function takeBridgeLink(): BridgeLink | undefined {
  const l = bridgeLink;
  bridgeLink = undefined;
  return l;
}

function assertUint32(n: number, what: string): void {
  if (!$isInteger(n) || n < 0 || n > 0xffff_ffff) {
    throw new RangeError(`${what} must be a uint32, got ${$String(n)}`);
  }
}

export function createGame<S extends JsonObject>(opts: GameOptions<S>): GameHost {
  const { def, checks, adapter } = opts;
  const input = createInput(opts.controls);
  let seed = opts.seed ?? 0;
  assertUint32(seed, "seed");
  let simRng = createRng(seed);
  let cosmeticRng = createRng((seed ^ 0x9e3779b9) >>> 0);
  let store = {} as S;
  let phase: "idle" | "init" | "tick" = "idle";
  let tickFrame = 0;
  let won = false;
  let lost = false;
  let outcome: number | undefined;
  /** Stored with an own `data` key (possibly undefined), so no inherited getter can answer for it. */
  let events: StoredEvent[] = [];
  let tester: TesterHooks | undefined;
  let ready = false;
  let driverRender = true;
  let uiOrder: string[] = [];
  let uiText = dict<TextDraft>();

  const simOnly = (): Rng => {
    if (phase === "idle") {
      throw new Error(
        "ce.rng is the sim RNG: use it only in init/update (render code uses ce.cosmetic)",
      );
    }
    return simRng;
  };
  const rng: Rng = $freeze({
    next: () => simOnly().next(),
    uint32: () => simOnly().uint32(),
    float: (min?: number, max?: number) => simOnly().float(min, max),
    int: (min: number, max: number) => simOnly().int(min, max),
    pick: <T>(items: readonly T[]) => simOnly().pick(items),
    shuffle: <T>(items: T[]) => simOnly().shuffle(items),
    getState: () => simRng.getState(),
    setState: (st: number) => simOnly().setState(st),
  });
  const cosmetic: Rng = $freeze({
    next: () => cosmeticRng.next(),
    uint32: () => cosmeticRng.uint32(),
    float: (min?: number, max?: number) => cosmeticRng.float(min, max),
    int: (min: number, max: number) => cosmeticRng.int(min, max),
    pick: <T>(items: readonly T[]) => cosmeticRng.pick(items),
    shuffle: <T>(items: T[]) => cosmeticRng.shuffle(items),
    getState: () => cosmeticRng.getState(),
    setState: (st: number) => cosmeticRng.setState(st),
  });

  const pushEvent = (f: number, type: string, data?: JsonValue): void => {
    if (!isEventType(type)) {
      throw new RangeError(`event type "${$String(type)}" must match ^[a-z][a-z0-9.-]{0,31}$`);
    }
    let e: StoredEvent = { f, type, data: undefined };
    if (data !== undefined) {
      const text = canonicalJson(data, { maxDepth: 32, maxChars: EVENT_DATA_BYTES });
      if (utf8Length(text) > EVENT_DATA_BYTES) throw new RangeError("event data exceeds 2 KiB");
      e = { f, type, data: $parse(text) as JsonValue };
    }
    if (events.length >= EVENT_LOG_MAX) events = copyRange(events, EVENT_LOG_MAX / 2);
    append(events, e);
  };

  const emit = (type: string, data?: JsonValue): void => {
    if (phase !== "tick") throw new Error("events can only be emitted inside update");
    pushEvent(tickFrame, type, data);
  };

  const ctx = { frame: 0, dt: TICK_DT, rng, emit };
  const inputView: InputView = $freeze({
    isDown: (a: ActionId) => input.isDown(a),
    pressed: (a: ActionId) => input.pressed(a),
    released: (a: ActionId) => input.released(a),
    held: () => input.held(),
  });

  const view = (): Readonly<S> => frozenClone(store);

  const decide = (f: number): void => {
    const v = view();
    if (checks.winCheck(v)) {
      won = true;
      outcome = f;
      pushEvent(f > 0 ? f - 1 : 0, "win");
    } else if (checks.loseCheck?.(v)) {
      lost = true;
      outcome = f;
      pushEvent(f > 0 ? f - 1 : 0, "lose");
    }
  };

  const hashedState = (): HashedState => ({
    frame: loop.frame(),
    rng: { ...(adapter?.rngs?.() ?? {}), game: simRng.getState() },
    held: input.held(),
    won,
    lost,
    entities: (def.entities?.(view()) ?? []) as unknown as JsonValue,
    bodies: adapter?.bodies?.() ?? [],
    store: store as JsonValue,
  });

  const loop = createLoop({
    applyInputs: (f) => {
      input.apply(f);
    },
    afterInputs: (f) => {
      tester?.afterInputs(f);
    },
    update: (_dt, f) => {
      if (won || lost) return;
      phase = "tick";
      tickFrame = f;
      ctx.frame = f;
      try {
        def.update(store, inputView, ctx);
        adapter?.step?.();
      } finally {
        phase = "idle";
      }
      decide(f + 1);
    },
    render: () => {
      if (driverRender) adapter?.render?.();
    },
  });

  const reset = (s: number): void => {
    assertUint32(s, "seed");
    seed = s;
    simRng = createRng(s);
    cosmeticRng = createRng((s ^ 0x9e3779b9) >>> 0);
    input.reset();
    loop.pause();
    loop.reset(0);
    events = [];
    uiOrder = [];
    uiText = dict();
    won = false;
    lost = false;
    outcome = undefined;
    phase = "init";
    try {
      store = def.init(rng);
    } finally {
      phase = "idle";
    }
    canonicalJson(store); // the store must be plain JSON from the start
    adapter?.reset?.();
    decide(0);
  };

  const unsupported = (what: string): never => {
    throw new Error(`investigate.${what} is not supported by this game`);
  };

  const ui = $freeze({
    text(id: string, text: string, box?: TextDraft["box"]) {
      if (!(id in uiText)) {
        if (uiOrder.length >= UI_IDS_MAX) {
          throw new RangeError(`ce.ui holds at most ${UI_IDS_MAX} texts`);
        }
        append(uiOrder, id);
      }
      uiText[id] = box === undefined ? { text, source: "engine" } : { text, source: "engine", box };
    },
    clear(id: string) {
      if (!(id in uiText)) return;
      delete uiText[id];
      const next: string[] = [];
      for (let i = 0; i < uiOrder.length; i++) {
        if (uiOrder[i] !== id) append(next, uiOrder[i] as string);
      }
      uiOrder = next;
    },
  });

  const publicView: CeGame = $freeze({
    frame: () => loop.frame(),
    seed: () => seed,
    store: () => store,
    won: () => won,
    lost: () => lost,
    cosmetic,
    rng,
    emit,
    ui,
  });

  const appendAll = (out: TextDraft[], list: readonly TextDraft[] | undefined): void => {
    if (list === undefined) return;
    for (let i = 0; i < list.length; i++) append(out, list[i] as TextDraft);
  };

  const host: GameHost = {
    view: publicView,
    controls: opts.controls,
    loop,
    input,
    cosmetic,
    isReady: () => ready,
    bypassed: () => adapter?.bypassed?.() === true,
    setReady: (r) => {
      ready = r;
    },
    seed: () => seed,
    frame: () => loop.frame(),
    reset,
    store: () => store,
    won: () => won,
    lost: () => lost,
    outcomeFrame: () => outcome,
    checkWin: () => checks.winCheck(view()),
    checkLose: () => checks.loseCheck?.(view()) ?? false,
    hashedState,
    attachTester(hooks) {
      if (tester !== undefined) throw new Error("a tester is already attached to this game");
      tester = hooks;
    },
    eventsSince: (since) => {
      const out: GameEvent[] = [];
      for (let i = 0; i < events.length; i++) {
        const e = events[i] as StoredEvent;
        if (e.f < since) continue;
        append(
          out,
          e.data === undefined ? { f: e.f, type: e.type } : { f: e.f, type: e.type, data: e.data },
        );
      }
      return out;
    },
    entities: () => def.entities?.(view()) ?? [],
    hud: () => def.hud?.(view()) ?? {},
    timers: () => def.timers?.(view()) ?? [],
    level: () =>
      def.level !== undefined
        ? def.level(view())
        : (((store as JsonObject).level as JsonValue | undefined) ?? null),
    render: () => adapter?.render?.(),
    setDriverRender: (on) => {
      driverRender = on;
    },
    scanText: () => {
      const out: TextDraft[] = [];
      appendAll(out, adapter?.scanText?.());
      for (let i = 0; i < uiOrder.length; i++) {
        append(out, uiText[uiOrder[i] as string] as TextDraft);
      }
      appendAll(out, opts.domText?.());
      return out;
    },
    emit,
    investigate: {
      teleport: (id, x, y) =>
        def.investigate?.teleport !== undefined
          ? def.investigate.teleport(store, id, x, y)
          : unsupported("teleport"),
      give: (item, n) =>
        def.investigate?.give !== undefined
          ? def.investigate.give(store, item, n)
          : unsupported("give"),
      setFlag: (name, v) =>
        def.investigate?.setFlag !== undefined
          ? def.investigate.setFlag(store, name, v)
          : unsupported("setFlag"),
    },
  };
  reset(seed);
  return host;
}
