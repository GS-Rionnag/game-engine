// The PixiJS template's adapter (plan items 26, 29, 31; `src/ce/adapter.ts` in a game project). Kit code: it owns the
// boot. `ce:entry` runs register.ts, then the bot's `src/main.ts` (which only calls `defineGame`), then `start(GAME,
// checks)` here, so the game always boots with `ce:game`'s controls and viewport and `ce:checks`' predicates.
//
// S1: `pixi.js/unsafe-eval` is imported first (the kit's pixi.js file installs it before any renderer exists; this
// import keeps the order explicit). Pixi never drives the game: `autoStart: false`, a private ticker, and the shared
// and system tickers stopped; after boot `Ticker.prototype.start` (every ticker: the app's, shared, system, new ones)
// and `app.start` become no-ops that make the page proof-ineligible (`bypassed()`), since game code gets the raw
// Application. The kit's fixed loop ticks the sim; `render()` lets the template's `view.scene.draw`
// move display objects to match the store, then renders the stage once. Pixi draws Text with `fillText` (the
// bridge's canvas hook) when its texture is (re)built; `scanText()` reports every visible Text/BitmapText/HTMLText
// with bounds each sim frame. Rapier 2D (game.json `physics: "rapier2d"`) is the game's own: it steps inside
// `update` and keeps its bodies in the template's code. Assets loaded through `Assets.load` from `blob:` URLs need a
// `parser` hint (S1). Runs inside the game sandbox: type-only contract imports, no Node APIs, no inline style.
import "pixi.js/unsafe-eval";
import type { ActionMap } from "@ce/contracts";
import { Application, BitmapText, type Container, HTMLText, Text, Ticker } from "pixi.js";
import { type AssetEnv, browserAssetEnv } from "./assets";
import { type Adapter, bootGame, type PlayerHost, takeDefinedGame, trapEngineLoop } from "./boot";
import type { CeGame, GameChecks, GameDef, JsonObject, TextDraft } from "./index";
import type { AudioOut } from "./sound";

/** What `ce:game` exports, as far as the adapter reads it. */
export interface GameModule {
  readonly engine: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly controls: ActionMap;
}

const round = (n: number): number => Math.round(n * 1000) / 1000;

/** Every visible text object under `node`, with bounds in canvas pixels. */
function scan(node: Container, out: TextDraft[], w: number, h: number): void {
  for (const child of node.children) {
    if (!child.visible || child.alpha <= 0) continue;
    if (child instanceof Text || child instanceof BitmapText || child instanceof HTMLText) {
      if (child.text === "") continue;
      const b = child.getBounds();
      const clipped = b.x < 0 || b.y < 0 || b.x + b.width > w || b.y + b.height > h;
      out.push({
        text: child.text,
        source: "engine",
        box: { x: round(b.x), y: round(b.y), w: round(b.width), h: round(b.height), clipped },
      });
      continue;
    }
    scan(child, out, w, h);
  }
}

/** The engine side of a Pixi game (see the file header). */
export function pixiAdapter<S extends JsonObject>(o: {
  game: GameModule;
  mount(canvas: HTMLCanvasElement): void;
}): Adapter<S> {
  const { width, height } = o.game.viewport;
  let def: GameDef<S> | undefined;
  let game: CeGame | undefined;
  let app: Application | undefined;
  let bypassed = false;
  const bypass = () => {
    bypassed = true;
  };
  return {
    async boot(d, g) {
      def = d;
      game = g;
      const view = d.view?.scene;
      if (view === undefined) {
        throw new Error("a Pixi game draws through view.scene (src/render/scene.ts)");
      }
      Ticker.shared.autoStart = false;
      Ticker.shared.stop();
      Ticker.system.autoStart = false;
      Ticker.system.stop();
      const a = new Application();
      await a.init({
        width,
        height,
        background: "#000000",
        preference: "webgl",
        antialias: true,
        autoStart: false,
        sharedTicker: false,
        hello: false,
      });
      a.ticker.stop();
      o.mount(a.canvas);
      trapEngineLoop(Ticker.prototype, ["start"], bypass);
      trapEngineLoop(a, ["start"], bypass);
      view.create(a, g);
      app = a;
    },
    render() {
      if (app === undefined || def === undefined || game === undefined) return;
      def.view?.scene?.draw(game.store() as Readonly<S>, game.frame());
      app.renderer.render(app.stage);
    },
    bodies: () => [],
    bypassed: () => bypassed,
    scanText() {
      const out: TextDraft[] = [];
      if (app !== undefined) scan(app.stage, out, width, height);
      return out;
    },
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
export interface PixiEnv {
  mount(canvas: HTMLCanvasElement): void;
  host?: PlayerHost;
  assets?: AssetEnv;
  audio?: AudioOut;
  showCredits?(): void;
}

/** The player page: Pixi's canvas in the body (CSSOM only), the window's rAF and input, Web Audio for `ce.sound`. */
function browserEnv(): PixiEnv {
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
  env: PixiEnv = browserEnv(),
): Promise<CeGame> {
  if (game.engine !== "pixi") {
    throw new Error(`the Pixi adapter cannot boot a ${game.engine} game`);
  }
  const def = takeDefinedGame();
  if (def === undefined) {
    throw new Error("src/main.ts must call defineGame(...) once; nothing was defined");
  }
  return bootGame({
    def,
    checks,
    controls: game.controls,
    adapter: pixiAdapter({ game, mount: env.mount }),
    ...(env.host !== undefined ? { host: env.host } : {}),
    ...(env.assets !== undefined ? { assets: env.assets } : {}),
    ...(env.audio !== undefined ? { audio: env.audio } : {}),
    ...(env.showCredits !== undefined ? { showCredits: env.showCredits } : {}),
  });
}
