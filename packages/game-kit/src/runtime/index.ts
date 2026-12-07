// The bots' API (`src/ce/index.ts`, plan §2): `defineGame` and the `ce` facade; the only kit module bot code may import.
// `src/main.ts` calls `defineGame` once; the kit then boots that definition (`boot.ts`, called by the template's
// adapter from `ce:entry`) with `ce:game`'s controls and `ce:checks`' predicates. Bot code cannot boot a game itself.
// Runs inside the game sandbox: type-only contract imports, no Node APIs.
import type { JsonValue } from "@ce/contracts";
import type { ImageHandle, SoundHandle } from "./assets";
import { bootServices, setDefinedGame } from "./boot";
import { activeGame, type GameDef, type JsonObject, type TextDraft } from "./game";
import { TICK_DT } from "./loop";
import type { Rng } from "./rng";
import { world } from "./world";

export type { ImageHandle, SoundHandle } from "./assets";
export type {
  CanvasDraw,
  CeGame,
  GameAdapter,
  GameChecks,
  GameDef,
  GameView,
  HudValue,
  InputView,
  JsonObject,
  SceneView,
  TextDraft,
  TextSource,
  TickCtx,
  TimerView,
} from "./game";
export type { Rng } from "./rng";
export type { WorldEntityView, WorldSlug } from "./world";
export type { WorldData, WorldEntity, WorldRelation } from "./world-data";

/** Validates the game definition, freezes it and hands it to the kit, which boots it (once per game). */
export function defineGame<S extends JsonObject>(g: GameDef<S>): GameDef<S> {
  if (typeof g.init !== "function" || typeof g.update !== "function") {
    throw new TypeError("defineGame needs init(rng) and update(state, input, ctx)");
  }
  const def = Object.freeze({ ...g });
  setDefinedGame(def as unknown as GameDef<JsonObject>);
  return def;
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
      need(bootServices().assets, "ce.assets").image(b, mime),
    sound: (b: Uint8Array): Promise<SoundHandle> =>
      need(bootServices().assets, "ce.assets").sound(b),
    font: (b: Uint8Array, family: string): Promise<void> =>
      need(bootServices().assets, "ce.assets").font(b, family),
  }),
  sound: Object.freeze({
    zzfx: (...p: (number | undefined)[]) => need(bootServices().sound, "ce.sound").zzfx(...p),
    play: (buffer: SoundHandle, volume?: number) =>
      need(bootServices().sound, "ce.sound").play(buffer, volume),
  }),
  credits: Object.freeze({
    show: () => need(bootServices().showCredits, "ce.credits")(),
  }),
});
