// The game's simulation: all state lives in one plain-JSON store, changed only in `update` (60 ticks a second).
// Starter game: move the box onto the goal. Replace it with your game; keep `init`/`update` pure (randomness from
// `ctx.rng`/`rng`, time from `ctx.frame`) so every run with the same seed and inputs replays exactly.
import type { InputView, Rng, TickCtx } from "../ce";

/** The play field in world units; the view scales it to the canvas. */
export const FIELD = { width: 640, height: 360 } as const;
/** World units per tick. */
const SPEED = 4;
const BOX = 24;
const GOAL = 40;

type Rect = { x: number; y: number; w: number; h: number };

export type Sim = {
  box: Rect;
  goal: Rect;
  /** Ticks the box moved. */
  steps: number;
  reached: boolean;
};

export function init(rng: Rng): Sim {
  return {
    box: { x: 40, y: (FIELD.height - BOX) / 2, w: BOX, h: BOX },
    goal: { x: FIELD.width - 40 - GOAL, y: rng.int(140, 180), w: GOAL, h: GOAL },
    steps: 0,
    reached: false,
  };
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const overlaps = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export function update(s: Sim, input: InputView, ctx: TickCtx): void {
  if (s.reached) return;
  const dx = (input.isDown("right") ? 1 : 0) - (input.isDown("left") ? 1 : 0);
  const dy = (input.isDown("down") ? 1 : 0) - (input.isDown("up") ? 1 : 0);
  if (dx === 0 && dy === 0) return;
  s.box.x = clamp(s.box.x + dx * SPEED, 0, FIELD.width - s.box.w);
  s.box.y = clamp(s.box.y + dy * SPEED, 0, FIELD.height - s.box.h);
  s.steps += 1;
  if (overlaps(s.box, s.goal)) {
    s.reached = true;
    ctx.emit("goal", { steps: s.steps });
  }
}

/** What the tester sees: the player first, by id "player". */
export function entities(s: Readonly<Sim>) {
  return [
    { id: "player", type: "player", ...s.box },
    { id: "goal", type: "goal", ...s.goal },
  ];
}

/** HUD values for the tester (the view draws its own HUD text). */
export function hud(s: Readonly<Sim>) {
  return { steps: s.steps, reached: s.reached };
}
