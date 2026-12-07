// The Phaser template's adapter (plan items 26, 29, 31; `src/ce/adapter.ts` in a game project). Kit code: it owns the
// boot. `ce:entry` runs register.ts, then the bot's `src/main.ts` (which only calls `defineGame`), then `start(GAME,
// checks)` here, so the game always boots with `ce:game`'s controls, viewport and physics and `ce:checks`' predicates.
//
// Phaser's own loop never drives the game. Once the scene exists, `game.loop.sleep()` stops Phaser's rAF loop, and
// the loop's entry points (`loop.wake/start/step/stepLimitFPS`, `loop.raf.start`, `game.step/headlessStep`) become
// no-ops that make the page proof-ineligible (`bypassed()`): game code gets the raw scene, so it could restart them.
// - the kit's fixed 60 Hz loop ticks the sim; `step()` updates Phaser's scenes (Arcade/Matter physics, tweens,
//   timers, animations) with the fixed 1000/60 ms delta and a frame-derived time, every tick, and never renders:
//   `game.step` renders on every call, so it would put a render into every fuzz and rewind tick (§1.31);
// - `render()` lets the template's `view.scene.draw` move display objects to match the store, then runs only Phaser's
//   render half (`preRender` → scenes → `postRender`). Text objects draw their text with `fillText` (the bridge's
//   canvas hook) when it changes; `scanText()` reports every visible Text/BitmapText with bounds each sim frame.
// - `reset()` re-seeds `Phaser.Math.RND` from the game seed and lets the template rebuild engine-side state.
// Input goes through the kit's frame-keyed queue (Phaser input plugins are off); sound through `ce.sound` (Phaser's
// sound manager is off). Runs inside the game sandbox: type-only contract imports, no Node APIs, no inline style.
import type { ActionMap, JsonValue } from "@ce/contracts";
import Phaser from "phaser";
import { type AssetEnv, browserAssetEnv } from "./assets";
import { type Adapter, bootGame, type PlayerHost, takeDefinedGame, trapEngineLoop } from "./boot";
import type { CeGame, GameChecks, GameDef, JsonObject, SceneView, TextDraft } from "./index";
import type { AudioOut } from "./sound";

/** What `ce:game` exports, as far as the adapter reads it. */
export interface GameModule {
  readonly engine: string;
  readonly physics: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly controls: ActionMap;
}

/** One sim tick in Phaser's milliseconds. */
const TICK_MS = 1000 / 60;
/** Phaser time at a frame start, exact for whole seconds (`frame * 1000 / 60`, not `frame * TICK_MS`). */
const timeAt = (frame: number): number => (frame * 1000) / 60;

type Renderer = Phaser.Renderer.Canvas.CanvasRenderer | Phaser.Renderer.WebGL.WebGLRenderer;

/** Phaser physics config for game.json's `physics` (zero gravity: the template sets its own per body). */
function physicsConfig(physics: string): Phaser.Types.Core.PhysicsConfig | undefined {
  if (physics === "arcade") {
    return { default: "arcade", arcade: { gravity: { x: 0, y: 0 }, fixedStep: true, fps: 60 } };
  }
  if (physics === "matter") return { default: "matter", matter: { gravity: { x: 0, y: 0 } } };
  return undefined;
}

const round = (n: number): number => Math.round(n * 1000) / 1000;

/** Every visible Text/BitmapText under `list` (containers included), with bounds in canvas pixels. */
function scan(
  list: readonly Phaser.GameObjects.GameObject[],
  out: TextDraft[],
  w: number,
  h: number,
) {
  for (const o of list) {
    if (o instanceof Phaser.GameObjects.Container) {
      if (o.visible) scan(o.list, out, w, h);
      continue;
    }
    const isText = o instanceof Phaser.GameObjects.Text;
    if (!isText && !(o instanceof Phaser.GameObjects.BitmapText)) continue;
    if (!o.visible || o.alpha <= 0 || o.text === "") continue;
    const b = o.getBounds();
    const clipped = b.x < 0 || b.y < 0 || b.right > w || b.bottom > h;
    out.push({
      text: o.text,
      source: "engine",
      box: { x: round(b.x), y: round(b.y), w: round(b.width), h: round(b.height), clipped },
    });
  }
}

/** Arcade or Matter bodies for the hash: position and velocity, in creation order. */
function listBodies(scene: Phaser.Scene, physics: string): JsonValue {
  const out: JsonValue[] = [];
  if (physics === "arcade") {
    for (const b of scene.physics.world.bodies) {
      out.push([round(b.x), round(b.y), round(b.velocity.x), round(b.velocity.y)]);
    }
  } else if (physics === "matter") {
    for (const b of scene.matter.world.getAllBodies()) {
      out.push([
        round(b.position.x),
        round(b.position.y),
        round(b.velocity.x),
        round(b.velocity.y),
      ]);
    }
  }
  return out;
}

/** The engine side of a Phaser game (see the file header). */
export function phaserAdapter<S extends JsonObject>(o: {
  game: GameModule;
  parent: HTMLElement;
}): Adapter<S> {
  const { width, height } = o.game.viewport;
  const physics = o.game.physics;
  let def: GameDef<S> | undefined;
  let game: CeGame | undefined;
  let phaser: Phaser.Game | undefined;
  let scene: Phaser.Scene | undefined;
  let bypassed = false;
  const bypass = () => {
    bypassed = true;
  };
  return {
    async boot(d, g) {
      def = d;
      game = g;
      const found = d.view?.scene;
      if (found === undefined) {
        throw new Error("a Phaser game draws through view.scene (src/render/scene.ts)");
      }
      const view: SceneView<S> = found;
      await new Promise<void>((resolve, reject) => {
        class CeScene extends Phaser.Scene {
          constructor() {
            super({ key: "ce" });
          }
          create(): void {
            try {
              view.create(this, g);
              scene = this;
              resolve();
            } catch (e) {
              reject(e);
            }
          }
        }
        const physicsCfg = physicsConfig(physics);
        phaser = new Phaser.Game({
          type: Phaser.AUTO,
          width,
          height,
          parent: o.parent,
          backgroundColor: "#000000",
          banner: false,
          autoFocus: false,
          disableContextMenu: true,
          audio: { noAudio: true },
          input: { keyboard: false, mouse: false, touch: false, gamepad: false },
          ...(physicsCfg !== undefined ? { physics: physicsCfg } : {}),
          scene: CeScene,
        });
      });
      // Phaser's own rAF loop is started right after the scene's create: stop it, then trap every way back in.
      phaser?.loop.sleep();
      trapEngineLoop(phaser?.loop, ["wake", "start", "step", "stepLimitFPS"], bypass);
      trapEngineLoop(phaser?.loop.raf, ["start"], bypass);
      trapEngineLoop(phaser, ["step", "headlessStep"], bypass);
    },
    step() {
      if (phaser === undefined || game === undefined) return;
      phaser.scene.update(timeAt(game.frame()), TICK_MS);
    },
    render() {
      if (phaser === undefined || def === undefined || game === undefined) return;
      def.view?.scene?.draw(game.store() as Readonly<S>, game.frame());
      const r = phaser.renderer as Renderer;
      const t = timeAt(game.frame());
      r.preRender();
      phaser.events.emit(Phaser.Core.Events.PRE_RENDER, r, t, TICK_MS);
      phaser.scene.render(r);
      r.postRender();
      phaser.events.emit(Phaser.Core.Events.POST_RENDER, r, t, TICK_MS);
    },
    bodies: () => (scene === undefined ? [] : listBodies(scene, physics)),
    scanText() {
      const out: TextDraft[] = [];
      if (scene !== undefined) scan(scene.children.list, out, width, height);
      return out;
    },
    bypassed: () => bypassed,
    reset() {
      if (game === undefined) return;
      Phaser.Math.RND.sow([String(game.seed())]);
      def?.view?.scene?.reset?.(game.store() as Readonly<S>);
    },
  };
}

interface BrowserWindow extends PlayerHost {
  document: Document;
  AudioContext?: new () => AudioContext;
}

/** Where the game runs: the browser player (tests inject their own). */
export interface PhaserEnv {
  parent: HTMLElement;
  host?: PlayerHost;
  assets?: AssetEnv;
  audio?: AudioOut;
  showCredits?(): void;
}

/** The player page: Phaser's canvas in the body (CSSOM only), the window's rAF and input, Web Audio for `ce.sound`. */
function browserEnv(): PhaserEnv {
  const win = globalThis as unknown as BrowserWindow;
  let audio: AudioContext | undefined;
  try {
    audio = win.AudioContext !== undefined ? new win.AudioContext() : undefined;
  } catch {
    audio = undefined; // no audio device: the game runs silent
  }
  const body = win.document.body;
  body.style.margin = "0";
  body.style.background = "#000";
  return {
    parent: body,
    host: win,
    assets: browserAssetEnv(globalThis as never, audio),
    ...(audio !== undefined ? { audio: audio as unknown as AudioOut } : {}),
  };
}

/** Boots the game `src/main.ts` defined. Called once, by `ce:entry`. */
export async function start(
  game: GameModule,
  checks: GameChecks<JsonObject>,
  env: PhaserEnv = browserEnv(),
): Promise<CeGame> {
  if (game.engine !== "phaser") {
    throw new Error(`the Phaser adapter cannot boot a ${game.engine} game`);
  }
  const def = takeDefinedGame();
  if (def === undefined) {
    throw new Error("src/main.ts must call defineGame(...) once; nothing was defined");
  }
  return bootGame({
    def,
    checks,
    controls: game.controls,
    adapter: phaserAdapter({ game, parent: env.parent }),
    ...(env.host !== undefined ? { host: env.host } : {}),
    ...(env.assets !== undefined ? { assets: env.assets } : {}),
    ...(env.audio !== undefined ? { audio: env.audio } : {}),
    ...(env.showCredits !== undefined ? { showCredits: env.showCredits } : {}),
  });
}
