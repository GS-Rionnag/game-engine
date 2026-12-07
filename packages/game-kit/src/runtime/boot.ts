// The boot (plan items 26–27), kit-internal: `src/ce/boot.ts` in a game project. Bot code never reaches it (the guard
// and the `no-ce-internal-import` lint let bot code import only `src/ce/index.ts`), so a game cannot boot itself with
// its own win/lose checks: the template's adapter (`src/ce/adapter.ts`, also kit code) boots the game that
// `src/main.ts` defined, with `ce:game`'s controls and `ce:checks`' predicates, from `ce:entry`:
//
//   import "./src/ce/register"; import "./src/main";            // register first, then the bot's definition
//   import { GAME } from "ce:game"; import { … } from "ce:checks";
//   import { start } from "./src/ce/adapter"; start(GAME, checks); // the kit boots
//
// Play/export builds: live rAF loop, keyboard and pointer input through the frame-keyed queue (so play is recordable),
// sound on. Test builds (`__CE_MODE__ === "test"`): the game attaches to the tester bridge, starts paused and silent,
// and only `__CE_TEST__.time.step`/`input.hold` advance it. Every test-only branch sits behind a literal
// `__CE_MODE__ === "test"` so esbuild's define + DCE drops it from play and export builds.
// Runs inside the game sandbox: type-only contract imports, no Node APIs; the window is injected as `host`.
import type { ActionMap } from "@ce/contracts";
import { type AssetEnv, type Assets, createAssets } from "./assets";
import {
  activate,
  type CeGame,
  createGame,
  type GameAdapter,
  type GameChecks,
  type GameDef,
  type JsonObject,
  type TextDraft,
  takeBridgeLink,
} from "./game";
import { rafDriver } from "./loop";
import { type AudioOut, createSound, type Sound } from "./sound";

/** A template's engine adapter (plan §2 `Adapter`). @public */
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

/** The player window, as far as the runtime uses it. @public */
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

/** What the `ce` facade (index.ts) needs once the game has booted. */
export interface BootServices {
  assets: Assets | undefined;
  sound: Sound | undefined;
  showCredits: (() => void) | undefined;
}

const services: BootServices = { assets: undefined, sound: undefined, showCredits: undefined };
let booted = false;
let defined: GameDef<JsonObject> | undefined;
let definedOnce = false;

/** The services the `ce` facade reads (undefined until `bootGame` runs). */
export function bootServices(): Readonly<BootServices> {
  return services;
}

/** `defineGame` (index.ts) hands the bot's definition over here, once per page. */
export function setDefinedGame(def: GameDef<JsonObject>): void {
  if (definedOnce) {
    throw new Error("defineGame runs once per game (src/main.ts defines the game)");
  }
  definedOnce = true;
  defined = def;
}

/** The adapter takes the definition once; later calls get undefined. */
export function takeDefinedGame(): GameDef<JsonObject> | undefined {
  const d = defined;
  defined = undefined;
  return d;
}

/**
 * Adapters, after boot: replaces each named engine loop method on `target` (own or inherited) with a locked no-op
 * that reports the call, so game code holding the raw engine object cannot drive it outside the kit's fixed step
 * (Phaser `loop.wake`, Pixi `ticker.start`, Three `setAnimationLoop`, …). A name `target` lacks is skipped. @public
 */
export function trapEngineLoop(
  target: object | undefined,
  names: readonly string[],
  onCall: (name: string) => void,
): void {
  if (target === undefined) return;
  for (const name of names) {
    if (typeof (target as Record<string, unknown>)[name] !== "function") continue;
    Object.defineProperty(target, name, {
      value: () => onCall(name),
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
}

const MOUSE_BUTTONS = ["left", "middle", "right"] as const;

/** Boots the one game on this page. A second call throws. Kit code only: the template's adapter calls it. */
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
  const assets = createAssets(o.assets ?? NO_ASSETS);
  const sound = createSound({
    ...(o.audio !== undefined ? { audio: o.audio } : {}),
    random: () => host.cosmetic.next(),
  });
  services.assets = assets;
  services.sound = sound;
  services.showCredits = o.showCredits;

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
