// The bots' API (`src/ce/index.ts`, plan §2): `defineGame`, `bootGame` and the `ce` facade. `ce:entry` imports
// `./src/ce/register` first, then `./src/main`; main defines the game and the template's adapter boots it.
//
// Play/export builds: live rAF loop, keyboard and pointer input through the frame-keyed queue (so play is
// recordable), sound on. Test builds (`__CE_MODE__ === "test"`): the game attaches to the tester bridge, starts
// paused and silent, and only `__CE_TEST__.time.step`/`input.hold` advance it. Every test-only branch sits behind a
// literal `__CE_MODE__ === "test"` so esbuild's define + DCE drops it from play and export builds.
// Runs inside the game sandbox: type-only contract imports, no Node APIs; the window is injected as `host`.
import type { ActionMap, JsonValue } from "@ce/contracts";
import {
  type AssetEnv,
  type Assets,
  createAssets,
  type ImageHandle,
  type SoundHandle,
} from "./assets";
import {
  activate,
  activeGame,
  type CeGame,
  createGame,
  type GameAdapter,
  type GameChecks,
  type GameDef,
  type JsonObject,
  type TextDraft,
  takeBridgeLink,
} from "./game";
import { rafDriver, TICK_DT } from "./loop";
import type { Rng } from "./rng";
import { type AudioOut, createSound, type Sound } from "./sound";
import { world } from "./world";

export type { ImageHandle, SoundHandle } from "./assets";
export type {
  CeGame,
  GameAdapter,
  GameChecks,
  GameDef,
  HudValue,
  InputView,
  JsonObject,
  TextDraft,
  TextSource,
  TickCtx,
  TimerView,
} from "./game";
export type { Rng } from "./rng";
export type { WorldEntityView, WorldSlug } from "./world";
export type { WorldData, WorldEntity, WorldRelation } from "./world-data";

/** A template's engine adapter (plan §2 `Adapter`). */
export interface Adapter<S extends JsonObject = JsonObject> extends GameAdapter {
  /** Builds the engine scene; may load assets (they must settle before frame 0). */
  boot(def: GameDef<S>, game: CeGame): Promise<void> | void;
}

interface KeyLike {
  code: string;
  repeat?: boolean;
  preventDefault?(): void;
}
interface PointerLike {
  button: number;
}

/** The player window, as far as the runtime uses it. */
export interface PlayerHost {
  requestAnimationFrame(cb: (nowMs: number) => void): number;
  cancelAnimationFrame(handle: number): void;
  addEventListener(type: string, listener: (e: never) => void): void;
}

export interface BootOptions<S extends JsonObject> {
  def: GameDef<S>;
  /** `ce:checks`. */
  checks: GameChecks<S>;
  /** `ce:game` controls (`game.json.controls`). */
  controls: ActionMap;
  adapter: Adapter<S>;
  /** The window: drives rAF and live input. Omit for headless runs. */
  host?: PlayerHost;
  /** Image/audio/font decoding (`browserAssetEnv`). */
  assets?: AssetEnv;
  audio?: AudioOut;
  domText?(): TextDraft[];
  /** Initial seed (uint32, default 0). Tests pick their own through `reset(seed)`. */
  seed?: number;
  /** Shows the credits screen (its text never reaches the text log). */
  showCredits?(): void;
}

const NO_ASSETS: AssetEnv = {
  decodeImage: () => Promise.reject(new Error("ce.assets: no image decoder in this build")),
  decodeAudio: () => Promise.reject(new Error("ce.assets: no audio decoder in this build")),
  loadFont: () => Promise.reject(new Error("ce.assets: no font loader in this build")),
};

let assets: Assets | undefined;
let sound: Sound | undefined;
let showCredits: (() => void) | undefined;
let booted = false;

/** Validates a game definition and freezes it. */
export function defineGame<S extends JsonObject>(g: GameDef<S>): GameDef<S> {
  if (typeof g.init !== "function" || typeof g.update !== "function") {
    throw new TypeError("defineGame needs init(rng) and update(state, input, ctx)");
  }
  return Object.freeze({ ...g });
}

const MOUSE_BUTTONS = ["left", "middle", "right"] as const;

/** Boots the one game on this page. A second call throws. */
export async function bootGame<S extends JsonObject>(o: BootOptions<S>): Promise<CeGame> {
  if (booted) throw new Error("bootGame runs once per page");
  booted = true;
  const host = createGame<S>({
    def: o.def,
    checks: o.checks,
    controls: o.controls,
    adapter: o.adapter,
    ...(o.domText !== undefined ? { domText: o.domText } : {}),
    seed: o.seed ?? 0,
  });
  const game = host.view;
  activate(game);
  assets = createAssets(o.assets ?? NO_ASSETS);
  sound = createSound({
    ...(o.audio !== undefined ? { audio: o.audio } : {}),
    random: () => host.cosmetic.next(),
  });
  showCredits = o.showCredits;

  if (__CE_MODE__ === "test") {
    const link = takeBridgeLink();
    if (link === undefined) {
      throw new Error("test build: register.ts did not run before the game booted");
    }
    link.attach(host); // before any bot code receives anything: the tester hook is single-use
    sound.setMuted(true);
  }

  // Bot code (the adapter, the caller) only ever gets the frozen view, never the host.
  await o.adapter.boot(o.def, game);
  await assets.idle();
  assets.seal();
  host.reset(host.seed());
  host.setReady(true);

  // Test builds run no rAF driver: nothing draws unless the tester renders (capture pass, render()).
  if (__CE_MODE__ !== "test" && o.host !== undefined) {
    const win = o.host;
    host.loop.setDriver(rafDriver(win));
    host.loop.start();
    const key = (down: boolean) => (e: KeyLike) => {
      if (e.repeat) return;
      if (host.input.device("key", e.code, down)) e.preventDefault?.();
    };
    const pointer = (down: boolean) => (e: PointerLike) => {
      const b = MOUSE_BUTTONS[e.button];
      if (b !== undefined) host.input.device("mouse", b, down);
    };
    win.addEventListener("keydown", key(true));
    win.addEventListener("keyup", key(false));
    win.addEventListener("pointerdown", pointer(true));
    win.addEventListener("pointerup", pointer(false));
    win.addEventListener("blur", () => host.input.releaseAllNow());
    host.loop.resume();
  }
  return game;
}

const need = <T>(v: T | undefined, what: string): T => {
  if (v === undefined) throw new Error(`${what} is available once bootGame has started`);
  return v;
};

/** The sim RNG of the running game (init/update only). */
const rng: Rng = Object.freeze({
  next: () => activeGame().rng.next(),
  uint32: () => activeGame().rng.uint32(),
  float: (min?: number, max?: number) => activeGame().rng.float(min, max),
  int: (min: number, max: number) => activeGame().rng.int(min, max),
  pick: <T>(items: readonly T[]) => activeGame().rng.pick(items),
  shuffle: <T>(items: T[]) => activeGame().rng.shuffle(items),
  getState: () => activeGame().rng.getState(),
  setState: (s: number) => activeGame().rng.setState(s),
});

export const ce = Object.freeze({
  rng,
  cosmetic: Object.freeze({ next: () => activeGame().cosmetic.next() }),
  time: Object.freeze({ frame: () => activeGame().frame(), dt: TICK_DT }),
  events: Object.freeze({
    emit: (type: string, data?: JsonValue) => activeGame().emit(type, data),
  }),
  ui: Object.freeze({
    text: (id: string, text: string, box?: TextDraft["box"]) => activeGame().ui.text(id, text, box),
    clear: (id: string) => activeGame().ui.clear(id),
  }),
  world,
  assets: Object.freeze({
    image: (b: Uint8Array, mime: string): Promise<ImageHandle> =>
      need(assets, "ce.assets").image(b, mime),
    sound: (b: Uint8Array): Promise<SoundHandle> => need(assets, "ce.assets").sound(b),
    font: (b: Uint8Array, family: string): Promise<void> =>
      need(assets, "ce.assets").font(b, family),
  }),
  sound: Object.freeze({
    zzfx: (...p: (number | undefined)[]) => need(sound, "ce.sound").zzfx(...p),
    play: (buffer: SoundHandle, volume?: number) => need(sound, "ce.sound").play(buffer, volume),
  }),
  credits: Object.freeze({
    show: () => need(showCredits, "ce.credits")(),
  }),
});
