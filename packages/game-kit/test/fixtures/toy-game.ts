// A tiny deterministic game for the runtime tests: walk right to x ≥ goal to win; an RNG drops coins; the renderer
// draws "x=<n>" with a fake 2D context whose prototype the canvas hook wraps.
import type { ActionMap, EntityBox, JsonValue } from "@ce/contracts";
import { createGame, type GameAdapter, type GameDef, type JsonObject } from "../../src/runtime/game";

export const CONTROLS: ActionMap = {
  pointer: false,
  actions: [
    { id: "left", label: "Left", keys: ["ArrowLeft"] },
    { id: "right", label: "Right", keys: ["ArrowRight"] },
    { id: "jump", label: "Jump", keys: ["Space"] },
  ],
};

export interface ToyStore extends JsonObject {
  x: number;
  coins: number[];
  jumps: number;
  flags: { [k: string]: boolean | number | string };
  big: string;
}

/** A fake CanvasRenderingContext2D: `drawn` records what reached the original fillText. */
export class FakeCtx {
  canvas = { width: 320, height: 240 };
  drawn: string[] = [];
  fillText(text: string, _x: number, _y: number): void {
    this.drawn.push(text);
  }
  strokeText(text: string, _x: number, _y: number): void {
    this.drawn.push(`stroke:${text}`);
  }
  measureText(text: string) {
    return { width: text.length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 };
  }
}

export interface ToyOptions {
  goal?: number;
  entityCount?: number;
  eventsPerTick?: number;
  hudEntries?: number;
  renderMutates?: boolean;
  bigStore?: boolean;
  /** The 2D context class the renderer draws with (a fresh subclass per locked canvas hook). */
  ctxClass?: new () => FakeCtx;
  seed?: number;
  /** What the adapter reports as an engine loop bypass. */
  bypassed?: () => boolean;
}

export function toyGame(o: ToyOptions = {}) {
  const goal = o.goal ?? 20;
  const ctx = new (o.ctxClass ?? FakeCtx)();
  const counters = { renders: 0, steps: 0 };
  let renderTick = 0;
  const def: GameDef<ToyStore> = {
    init: (rng) => ({
      x: 0,
      coins: [rng.int(0, 9)],
      jumps: 0,
      flags: {},
      big: o.bigStore ? "z".repeat(70 * 1024) : "",
    }),
    update(s, input, c) {
      if (input.isDown("right")) s.x += 1;
      if (input.isDown("left")) s.x -= 1;
      if (input.pressed("jump")) {
        s.jumps++;
        c.emit("jump", { at: c.frame });
      }
      for (let i = 0; i < (o.eventsPerTick ?? 0); i++) c.emit("tick.noise", i);
      if (c.rng.next() < 0.1) s.coins.push(c.rng.int(0, 99));
    },
    entities: (s) => {
      const out: EntityBox[] = [{ id: "player", type: "player", x: s.x, y: 0, w: 10, h: 10 }];
      for (let i = 0; i < (o.entityCount ?? 0); i++) {
        out.push({ id: `e${i}`, type: "rock", x: i, y: 1, w: 1, h: 1 });
      }
      return out;
    },
    hud: (s) => {
      const h: Record<string, string | number | boolean> = { x: s.x, long: "L".repeat(200) };
      for (let i = 0; i < (o.hudEntries ?? 0); i++) h[`k${i}`] = i;
      return h;
    },
    timers: () => [{ id: "saw", nextChangeFrame: 90 }],
    investigate: {
      teleport: (s, _id, x) => {
        s.x = x;
      },
      setFlag: (s, name, v) => {
        s.flags[name] = v;
      },
    },
  };
  const adapter: GameAdapter = {
    step: () => {
      counters.steps++;
    },
    render: () => {
      counters.renders++;
      renderTick++;
      const s = game.store() as ToyStore;
      ctx.fillText(`x=${s.x}`, 10, 20);
      if (o.renderMutates) (s as { x: number }).x += 0; // reads only…
      if (o.renderMutates && renderTick % 2 === 0) (s as { jumps: number }).jumps += 1; // …until it writes
    },
    bodies: () => [] as JsonValue,
    bypassed: () => o.bypassed?.() === true,
  };
  const game = createGame<ToyStore>({
    def,
    checks: { winCheck: (s) => s.x >= goal, loseCheck: (s) => s.x <= -5 },
    controls: CONTROLS,
    adapter,
    seed: o.seed ?? 7,
  });
  return { game, ctx, counters };
}
