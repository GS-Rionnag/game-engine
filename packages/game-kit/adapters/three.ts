// The Three.js template's adapter (plan items 26, 29, 31; `src/ce/adapter.ts` in a game project). Kit code: it owns
// the boot. `ce:entry` runs register.ts, then the bot's `src/main.ts` (which only calls `defineGame`), then `start(GAME,
// checks)` here, so the game always boots with `ce:game`'s controls and viewport and `ce:checks`' predicates.
//
// Three owns no loop: `renderer.setAnimationLoop` (the usual three.js loop) is a no-op that makes the page
// proof-ineligible (`bypassed()`), since game code gets the raw renderer. The kit's fixed 60 Hz loop ticks the sim;
// `render()` lets the template's `view.scene.draw` move meshes to match the store, then renders the main scene and,
// on top, the HUD scene (an orthographic overlay in canvas pixels). Three has no text object: templates draw text
// with `fillText` onto a `CanvasTexture` (the bridge's canvas hook logs it whenever it is drawn) and register HUD
// lines with `ce.ui.text` for the Inspector's bounds.
// Rapier 3D (game.json `physics: "rapier3d"`) is the game's own, stepped inside `update`. The kit and game bundles
// define `import.meta.url`, so Three's loaders get an absolute base (S1). DRACO decoders come from `blob:` URLs; no
// KTX2/Basis (they need `unsafe-eval`). Runs inside the game sandbox: type-only contract imports, no Node APIs, no
// inline style.
import type { ActionMap } from "@ce/contracts";
import { OrthographicCamera, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import { type AssetEnv, browserAssetEnv } from "./assets";
import { type Adapter, bootGame, type PlayerHost, takeDefinedGame, trapEngineLoop } from "./boot";
import type { CeGame, GameChecks, GameDef, JsonObject } from "./index";
import type { AudioOut } from "./sound";

/** What `ce:game` exports, as far as the adapter reads it. */
export interface GameModule {
  readonly engine: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly controls: ActionMap;
}

/** What the template's `view.scene.create` receives. */
export interface ThreeStage {
  readonly renderer: WebGLRenderer;
  /** The 3D world, seen through `camera`. */
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  /** Drawn over the world in canvas pixels: x right, y up, (0, 0) at the bottom-left corner. */
  readonly hud: Scene;
  readonly hudCamera: OrthographicCamera;
  readonly width: number;
  readonly height: number;
}

/** The engine side of a Three game (see the file header). */
export function threeAdapter<S extends JsonObject>(o: {
  game: GameModule;
  mount(canvas: HTMLCanvasElement): void;
}): Adapter<S> {
  const { width, height } = o.game.viewport;
  let def: GameDef<S> | undefined;
  let game: CeGame | undefined;
  let stage: ThreeStage | undefined;
  let bypassed = false;
  const bypass = () => {
    bypassed = true;
  };
  return {
    boot(d, g) {
      def = d;
      game = g;
      const view = d.view?.scene;
      if (view === undefined) {
        throw new Error("a Three game draws through view.scene (src/render/scene.ts)");
      }
      const renderer = new WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(1);
      renderer.setSize(width, height, false);
      renderer.autoClear = false;
      o.mount(renderer.domElement);
      trapEngineLoop(renderer, ["setAnimationLoop"], bypass);
      trapEngineLoop(renderer.xr, ["setAnimationLoop"], bypass);
      const camera = new PerspectiveCamera(50, width / height, 0.1, 5000);
      // Pixel space for the overlay (the camera looks down -z; near/far around z = 0).
      const hudCamera = new OrthographicCamera(0, width, height, 0, -10, 10);
      stage = { renderer, scene: new Scene(), camera, hud: new Scene(), hudCamera, width, height };
      view.create(stage, g);
    },
    render() {
      if (stage === undefined || def === undefined || game === undefined) return;
      def.view?.scene?.draw(game.store() as Readonly<S>, game.frame());
      const r = stage.renderer;
      r.clear();
      r.render(stage.scene, stage.camera);
      r.clearDepth();
      r.render(stage.hud, stage.hudCamera);
    },
    bodies: () => [],
    bypassed: () => bypassed,
    reset() {
      if (game !== undefined) def?.view?.scene?.reset?.(game.store() as Readonly<S>);
    },
  };
}

interface BrowserWindow extends PlayerHost {
  document: Document;
  AudioContext?: new () => AudioContext;
}

/** Where the game runs: the browser player (tests inject their own). */
export interface ThreeEnv {
  mount(canvas: HTMLCanvasElement): void;
  host?: PlayerHost;
  assets?: AssetEnv;
  audio?: AudioOut;
  showCredits?(): void;
}

/** The player page: Three's canvas in the body (CSSOM only), the window's rAF and input, Web Audio for `ce.sound`. */
function browserEnv(): ThreeEnv {
  const win = globalThis as unknown as BrowserWindow;
  let audio: AudioContext | undefined;
  try {
    audio = win.AudioContext !== undefined ? new win.AudioContext() : undefined;
  } catch {
    audio = undefined; // no audio device: the game runs silent
  }
  return {
    mount(canvas) {
      const body = win.document.body;
      body.style.margin = "0";
      body.style.background = "#000";
      canvas.style.display = "block";
      body.appendChild(canvas);
    },
    host: win,
    assets: browserAssetEnv(globalThis as never, audio),
    ...(audio !== undefined ? { audio: audio as unknown as AudioOut } : {}),
  };
}

/** Boots the game `src/main.ts` defined. Called once, by `ce:entry`. */
export async function start(
  game: GameModule,
  checks: GameChecks<JsonObject>,
  env: ThreeEnv = browserEnv(),
): Promise<CeGame> {
  if (game.engine !== "three") {
    throw new Error(`the Three adapter cannot boot a ${game.engine} game`);
  }
  const def = takeDefinedGame();
  if (def === undefined) {
    throw new Error("src/main.ts must call defineGame(...) once; nothing was defined");
  }
  return bootGame({
    def,
    checks,
    controls: game.controls,
    adapter: threeAdapter({ game, mount: env.mount }),
    ...(env.host !== undefined ? { host: env.host } : {}),
    ...(env.assets !== undefined ? { assets: env.assets } : {}),
    ...(env.audio !== undefined ? { audio: env.audio } : {}),
    ...(env.showCredits !== undefined ? { showCredits: env.showCredits } : {}),
  });
}
