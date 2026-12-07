// The Canvas template's adapter (plan items 26, 29; `src/ce/adapter.ts` in a game project). Kit code: it owns the boot.
// `ce:entry` runs register.ts, then the bot's `src/main.ts` (which only calls `defineGame`), then `start(GAME, checks)`
// here, so the game always boots with `ce:game`'s controls and viewport and `ce:checks`' predicates — never with
// checks a bot passed itself.
//
// Canvas owns no engine loop: the kit's fixed 60 Hz loop ticks the sim, and `render()` clears the canvas and calls
// the game's `view.canvas(state, { ctx, width, height, frame })`. Text drawn with `fillText`/`strokeText` reaches the
// text log through the bridge's canvas hook (test builds, capture passes). No physics bodies (planck is the game's own
// business inside `update`), no engine text to scan, no engine RNG.
// Runs inside the game sandbox: type-only contract imports, no Node APIs, no inline style (CSSOM from JS only).
import type { ActionMap } from "@ce/contracts";
import { type AssetEnv, browserAssetEnv } from "./assets";
import { type Adapter, bootGame, type PlayerHost, takeDefinedGame } from "./boot";
import type { CanvasDraw, CeGame, GameChecks, GameDef, JsonObject } from "./index";
import type { AudioOut } from "./sound";

/** What `ce:game` exports, as far as the adapter reads it. */
export interface GameModule {
  readonly engine: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly controls: ActionMap;
}

/** The parts of a 2D context the adapter itself calls (the game's view uses the full context). */
type Ctx2D = Pick<CanvasRenderingContext2D, "clearRect" | "save" | "restore" | "setTransform">;

/** Where the game runs: the browser player by default; tests inject fakes. */
export interface CanvasEnv {
  /** A 2D context for a `width × height` canvas placed in the page. */
  context(width: number, height: number): CanvasRenderingContext2D;
  host?: PlayerHost;
  assets?: AssetEnv;
  audio?: AudioOut;
  showCredits?(): void;
}

/** The engine side of a Canvas game: clear, then the game's own drawing. */
export function canvasAdapter<S extends JsonObject>(
  ctx: CanvasRenderingContext2D,
  size: { width: number; height: number },
): Adapter<S> {
  let def: GameDef<S> | undefined;
  let game: CeGame | undefined;
  const base = ctx as Ctx2D;
  return {
    boot(d, g) {
      def = d;
      game = g;
    },
    render() {
      if (def === undefined || game === undefined) return;
      base.setTransform(1, 0, 0, 1, 0, 0);
      base.clearRect(0, 0, size.width, size.height);
      const draw: CanvasDraw = {
        ctx,
        width: size.width,
        height: size.height,
        frame: game.frame(),
      };
      base.save();
      try {
        def.view?.canvas?.(game.store() as Readonly<S>, draw);
      } finally {
        base.restore();
      }
    },
    bodies: () => [],
  };
}

interface BrowserWindow extends PlayerHost {
  document: Document;
  AudioContext?: new () => AudioContext;
}

/** The player page: a canvas appended to the body, the window's rAF and input, Web Audio and browser decoders. */
function browserEnv(): CanvasEnv {
  const win = globalThis as unknown as BrowserWindow;
  let audio: AudioContext | undefined;
  try {
    audio = win.AudioContext !== undefined ? new win.AudioContext() : undefined;
  } catch {
    audio = undefined; // no audio device: the game runs silent
  }
  return {
    context(width, height) {
      const doc = win.document;
      const canvas = doc.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.style.display = "block";
      canvas.style.margin = "0 auto";
      canvas.style.maxWidth = "100vw";
      canvas.style.maxHeight = "100vh";
      canvas.style.objectFit = "contain";
      doc.body.style.margin = "0";
      doc.body.style.background = "#000";
      doc.body.appendChild(canvas);
      const ctx = canvas.getContext("2d");
      if (ctx === null) throw new Error("this player has no 2D canvas");
      return ctx;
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
  env: CanvasEnv = browserEnv(),
): Promise<CeGame> {
  if (game.engine !== "canvas") {
    throw new Error(`the Canvas adapter cannot boot a ${game.engine} game`);
  }
  const def = takeDefinedGame();
  if (def === undefined) {
    throw new Error("src/main.ts must call defineGame(...) once; nothing was defined");
  }
  const size = { width: game.viewport.width, height: game.viewport.height };
  const ctx = env.context(size.width, size.height);
  return bootGame({
    def,
    checks,
    controls: game.controls,
    adapter: canvasAdapter(ctx, size),
    ...(env.host !== undefined ? { host: env.host } : {}),
    ...(env.assets !== undefined ? { assets: env.assets } : {}),
    ...(env.audio !== undefined ? { audio: env.audio } : {}),
    ...(env.showCredits !== undefined ? { showCredits: env.showCredits } : {}),
  });
}
