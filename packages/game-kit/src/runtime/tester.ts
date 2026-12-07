// `CeTestV1` over the game host (plan items 30–31; Phase N §1.3). Bundled into `ce-bridge.js` (test builds only); the
// bridge (bridge.ts) adds argument bounds, structured clones and the global.
//
// - The tester owns the checkpoint hasher and the checkpoint list: it attaches its after-inputs hook to the host once
//   (`attachTester`), hashes every CHECKPOINT_EVERY frames with the bridge's hasher and keeps the list here. Bot
//   code never sees either.
// - The sim advances one tick at a time; after each tick the visible text is swept into the text log.
// - Capture mode: only `loadRoute(r, { capture: true })` — the proof capture pass, right after `reset(r.seed)` —
//   renders: frame 0 at once, then after every tick until the frame reaches `r.endFrame`, so canvas text reaches the
//   log at sim-frame resolution. A plain `loadRoute(r)` (rewinds, hash replays, rechecks) and every `step`/`hold`
//   (fuzz) never render. Test builds run no rAF driver, so nothing else draws.
// - Render never changes a hash: every render here is checked (hash before = hash after); a writing renderer throws.
// - Caps (N §8 N3): entities ≤ 1000, textBounds ≤ 256, events/textLog ≤ 2000, step events ≤ 200, HUD ≤ 32 entries,
//   timers ≤ 32, `sim`/`level()` ≤ 64 KiB (else a `{"$truncated": bytes}` stub).
// - Outputs are fresh copies; checks and views get frozen clones (game.ts). `investigate.*` taints until `reset`.
// - Only captured built-ins (intrinsics.ts): patched prototypes cannot rewrite hashes, routes or snapshots.
import type {
  ActionId,
  Checkpoint,
  EntityBox,
  GameEvent,
  InputEvent,
  JsonValue,
  Route,
  Snapshot,
  StepResult,
  TextBox,
  TextEntry,
} from "@ce/contracts";
import type { GameHost, TextDraft } from "./game";
import { canonicalJson, type HashedState } from "./hash";
import {
  $defineProperty,
  $freeze,
  $isFinite,
  $isSafeInteger,
  $keys,
  $parse,
  $String,
  append,
  jsonClone,
  strSlice,
} from "./intrinsics";
import { isCheckpointFrame } from "./loop";
import { createTextLog } from "./text-log";

export const TESTER_CAPS = $freeze({
  entities: 1000,
  textBounds: 256,
  events: 2000,
  textLog: 2000,
  stepEvents: 200,
  hud: 32,
  hudString: 80,
  timers: 32,
  held: 24,
  jsonBytes: 64 * 1024,
  routeEvents: 20_000,
  frameMax: 1_000_000,
});

export interface TesterOptions {
  /** The state hasher (the bridge passes its own `stateHash`, built from snapshotted built-ins). */
  hasher(s: HashedState): string;
  /** Writes the committed frame to the marker pixel after each `render()`. */
  marker: ((frame: number) => void) | undefined;
}

export interface LoadRouteOptions {
  /** The proof capture pass: render every tick so canvas text reaches the log. Default false. */
  capture?: boolean;
}

/** `CeTestV1`, with `loadRoute`'s capture option (an extra optional argument; the frozen API is unchanged). */
export interface Tester {
  readonly version: 1;
  ready(): boolean;
  reset(seed: number): void;
  seed(): number;
  readonly time: {
    frame(): number;
    step(n: number): StepResult;
    pause(): void;
    resume(): void;
    scale(x: number): void;
  };
  readonly input: {
    press(a: ActionId): void;
    release(a: ActionId): void;
    tap(a: ActionId): void;
    hold(a: readonly ActionId[], frames: number, opts?: { rePress?: boolean }): StepResult;
    held(): ActionId[];
    scheduled(): InputEvent[];
    route(): Route;
    loadRoute(r: Route, opts?: LoadRouteOptions): void;
  };
  state(): Snapshot;
  hash(): string;
  hashes(): Checkpoint[];
  entities(): EntityBox[];
  level(): JsonValue;
  events(sinceFrame: number): GameEvent[];
  textLog(sinceFrame: number): TextEntry[];
  textBounds(): TextBox[];
  readonly win: { check(): boolean };
  readonly lose: { check(): boolean };
  render(): number;
  readonly investigate: {
    teleport(id: string, x: number, y: number): void;
    give(item: string, n: number): void;
    setFlag(name: string, v: boolean | number | string): void;
  };
  proofEligible(): boolean;
  /** Canvas hook sink: text drawn now belongs to the committed frame. */
  canvasText(d: TextDraft): void;
  /** True while a capture window is open. */
  capturing(): boolean;
}

/** `v` if its canonical JSON is ≤ `maxBytes` UTF-16 units, else a truncation stub. */
function capJson(v: JsonValue, maxBytes: number): JsonValue {
  try {
    return $parse(canonicalJson(v, { maxDepth: 32, maxChars: maxBytes })) as JsonValue;
  } catch {
    let bytes = -1;
    try {
      bytes = canonicalJson(v).length;
    } catch {
      // not JSON at all
    }
    return { $truncated: bytes };
  }
}

const ID_MAX = 40;

function capHud(hud: Record<string, unknown>): Snapshot["hud"] {
  const out: Snapshot["hud"] = {};
  const keys = $keys(hud);
  let n = 0;
  for (let i = 0; i < keys.length && n < TESTER_CAPS.hud; i++) {
    const k = keys[i] as string;
    if (k.length < 1 || k.length > ID_MAX) continue;
    const v = hud[k];
    let value: string | number | boolean;
    if (typeof v === "string") value = strSlice(v, 0, TESTER_CAPS.hudString);
    else if (typeof v === "boolean") value = v;
    else if (typeof v === "number" && $isFinite(v)) value = v;
    else continue;
    // defineProperty: no inherited setter, and an own "__proto__" key stays a plain key.
    $defineProperty(out, k, { value, enumerable: true, writable: true, configurable: true });
    n++;
  }
  return out;
}

export function createTester(game: GameHost, opts: TesterOptions): Tester {
  let tainted = false;
  /** Frame at which the capture window closes; -1 when closed. */
  let captureUntil = -1;
  let checkpoints: Checkpoint[] = [];
  const log = createTextLog();
  const hasher = opts.hasher;

  game.attachTester({
    afterInputs(f) {
      if (isCheckpointFrame(f)) append(checkpoints, { f, h: hasher(game.hashedState()) });
    },
  });

  const hash = (): string => hasher(game.hashedState());

  const checkedRender = (): number => {
    const before = hash();
    game.render();
    if (hash() !== before) {
      throw new Error("render changed the sim state: render code must never write the store");
    }
    const f = game.frame();
    opts.marker?.(f);
    return f;
  };

  const checkAction = (a: string): ActionId => {
    if (!game.input.map.has(a)) throw new RangeError(`"${$String(a)}" is not a game.json action`);
    return a;
  };

  const advance = (n: number): StepResult => {
    if (!$isSafeInteger(n) || n < 0) throw new RangeError("step count must be an integer >= 0");
    const from = game.frame();
    if (from + n > TESTER_CAPS.frameMax) {
      throw new RangeError(`stepping past frame ${TESTER_CAPS.frameMax} is not allowed`);
    }
    for (let i = 0; i < n; i++) {
      game.loop.step(1);
      const f = game.frame();
      log.observe(f, game.scanText());
      if (captureUntil >= 0) {
        checkedRender();
        if (f >= captureUntil) captureUntil = -1;
      }
    }
    const to = game.frame();
    const all = game.eventsSince(from);
    const events: GameEvent[] = [];
    for (let i = 0; i < all.length && events.length < TESTER_CAPS.stepEvents; i++) {
      const e = all[i] as GameEvent;
      if (e.f > to) break;
      append(events, e);
    }
    return { from, to, events };
  };

  const entities = (): EntityBox[] => {
    const all = game.entities();
    const out: EntityBox[] = [];
    for (let i = 0; i < all.length && i < TESTER_CAPS.entities; i++) {
      append(out, jsonClone(all[i] as EntityBox));
    }
    return out;
  };

  const held = (): ActionId[] => {
    const all = game.input.held();
    const out: ActionId[] = [];
    for (let i = 0; i < all.length && i < TESTER_CAPS.held; i++) append(out, all[i] as ActionId);
    return out;
  };

  const copyCheckpoints = (below: number): Checkpoint[] => {
    const out: Checkpoint[] = [];
    for (let i = 0; i < checkpoints.length; i++) {
      const c = checkpoints[i] as Checkpoint;
      if (c.f < below) append(out, { f: c.f, h: c.h });
    }
    return out;
  };

  const routeEnd = (): number =>
    game.won() ? (game.outcomeFrame() ?? game.frame()) : game.frame();

  return {
    version: 1,
    ready: () => game.isReady(),
    reset(seed) {
      game.reset(seed);
      tainted = false;
      captureUntil = -1;
      checkpoints = [];
      log.clear();
    },
    seed: () => game.seed(),
    time: {
      frame: () => game.frame(),
      step: advance,
      pause: () => game.loop.pause(),
      resume: () => game.loop.resume(),
      scale: (x) => game.loop.setScale(x),
    },
    input: {
      press: (a) => game.input.press(checkAction(a)),
      release: (a) => game.input.release(checkAction(a)),
      tap: (a) => game.input.tap(checkAction(a)),
      hold(a, frames, holdOpts) {
        for (let i = 0; i < a.length; i++) checkAction(a[i] as string);
        const plan = game.input.hold(a, frames, { rePress: holdOpts?.rePress === true });
        return advance(plan.frames);
      },
      held,
      scheduled: () => game.input.scheduled(),
      route(): Route {
        const endFrame = routeEnd();
        const r = game.input.toRoute({
          seed: game.seed(),
          endFrame,
          won: game.won(),
          checkpoints: copyCheckpoints(endFrame),
        });
        if (r.events.length > TESTER_CAPS.routeEvents) {
          throw new RangeError(`the route has more than ${TESTER_CAPS.routeEvents} input events`);
        }
        return r;
      },
      loadRoute(r, loadOpts) {
        if (
          game.frame() !== 0 ||
          game.input.recorded().length > 0 ||
          game.input.scheduled().length > 0
        ) {
          throw new Error(
            "loadRoute needs a fresh reset(route.seed): the sim must be at frame 0 with no input",
          );
        }
        if (r.seed !== game.seed()) {
          throw new Error(
            `the route was recorded with seed ${r.seed}; call reset(${r.seed}) first`,
          );
        }
        for (let i = 0; i < r.events.length; i++) {
          const e = r.events[i] as InputEvent;
          checkAction(e.a);
          if (e.f >= r.endFrame) throw new RangeError("route events must lie before endFrame");
        }
        game.input.feed(r.events);
        if (loadOpts?.capture === true) {
          // The proof capture pass: frame 0 is drawn now, then every tick through endFrame.
          log.observe(0, game.scanText());
          checkedRender();
          captureUntil = r.endFrame > 0 ? r.endFrame : -1;
        }
      },
    },
    state(): Snapshot {
      const ents = game.entities();
      let player: EntityBox | undefined;
      for (let i = 0; i < ents.length && player === undefined; i++) {
        if ((ents[i] as EntityBox).id === "player") player = ents[i];
      }
      for (let i = 0; i < ents.length && player === undefined; i++) {
        if ((ents[i] as EntityBox).type === "player") player = ents[i];
      }
      const timers = game.timers();
      const t: Snapshot["timers"] = [];
      for (let i = 0; i < timers.length && i < TESTER_CAPS.timers; i++) {
        const x = timers[i] as { id: string; nextChangeFrame: number };
        append(t, { id: strSlice($String(x.id), 0, ID_MAX), nextChangeFrame: x.nextChangeFrame });
      }
      const snap: Snapshot = {
        v: 1,
        frame: game.frame(),
        seed: game.seed(),
        held: held(),
        won: game.won(),
        lost: game.lost(),
        hud: capHud(game.hud()),
        timers: t,
        sim: capJson(game.store() as JsonValue, TESTER_CAPS.jsonBytes),
        ...(player !== undefined ? { player: jsonClone(player) } : {}),
      };
      return snap;
    },
    hash,
    hashes: () => copyCheckpoints(1 / 0),
    entities,
    level: () => capJson(game.level(), TESTER_CAPS.jsonBytes),
    events(sinceFrame) {
      const all = game.eventsSince(sinceFrame);
      const out: GameEvent[] = [];
      for (let i = 0; i < all.length && i < TESTER_CAPS.events; i++)
        append(out, all[i] as GameEvent);
      return out;
    },
    textLog: (sinceFrame) => log.since(sinceFrame, TESTER_CAPS.textLog),
    textBounds: () => log.bounds(TESTER_CAPS.textBounds),
    win: { check: () => game.checkWin() },
    lose: { check: () => game.checkLose() },
    render: checkedRender,
    investigate: {
      teleport(id, x, y) {
        tainted = true;
        game.investigate.teleport(id, x, y);
      },
      give(item, n) {
        tainted = true;
        game.investigate.give(item, n);
      },
      setFlag(name, v) {
        tainted = true;
        game.investigate.setFlag(name, v);
      },
    },
    proofEligible: () => !tainted && !game.bypassed(),
    canvasText: (d) => log.observe(game.frame(), [d]),
    capturing: () => captureUntil >= 0,
  };
}
