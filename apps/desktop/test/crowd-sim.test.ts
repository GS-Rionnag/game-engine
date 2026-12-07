import { describe, expect, it } from "vitest";
import {
  type Agent,
  atRest,
  type Behaviour,
  createRng,
  type Rect,
  rowsLayout,
  step,
  transformFor,
  type Vec,
  type World,
} from "../src/renderer/burrow/crowd/crowd-sim";
import {
  boxAround,
  planWanderCells,
  type Reach,
  stepWander,
  syncWanderers,
  type WanderDot,
  type Wanderer,
  type WanderField,
} from "../src/renderer/burrow/crowd/wander";

const DT = 1000 / 60;
const R = 14;

const BOARD: Rect = { x: 300, y: 180, w: 300, h: 200 };
const CHAT: Rect = { x: 720, y: 0, w: 180, h: 560 };
const WORLD: World = {
  bounds: { x: 0, y: 0, w: 900, h: 560 },
  avoid: [BOARD, CHAT],
  napArea: { x: 20, y: 440, w: 240, h: 100 },
  seed: 7,
};

const make = (
  id: string,
  group: string,
  x: number,
  y: number,
  behaviour: Behaviour,
  radius = R,
): Agent => ({ id, group, pos: { x, y }, vel: { x: 0, y: 0 }, behaviour, radius });

const run = (agents: Agent[], world: World, seconds: number, seed = world.seed): Agent[] => {
  const rng = createRng(seed);
  let cur = agents;
  for (let t = 0; t < seconds * 1000; t += DT) cur = step(cur, world, DT, rng);
  return cur;
};

const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);
const insideRect = (p: Vec, r: Rect, pad = 0) =>
  p.x > r.x - pad && p.x < r.x + r.w + pad && p.y > r.y - pad && p.y < r.y + r.h + pad;
const insideBounds = (a: Agent, b: Rect) =>
  a.pos.x >= b.x + a.radius - 0.01 &&
  a.pos.x <= b.x + b.w - a.radius + 0.01 &&
  a.pos.y >= b.y + a.radius - 0.01 &&
  a.pos.y <= b.y + b.h - a.radius + 0.01;

/** Worst overlap in px between any two agents (0 when none overlap). */
const worstOverlap = (agents: Agent[]) => {
  let worst = 0;
  for (let i = 0; i < agents.length; i++)
    for (let j = i + 1; j < agents.length; j++) {
      const a = agents[i];
      const b = agents[j];
      if (!a || !b) continue;
      worst = Math.max(worst, a.radius + b.radius - dist(a.pos, b.pos));
    }
  return worst;
};

const wanderers = (n: number): Agent[] => {
  const rng = createRng(99);
  return Array.from({ length: n }, (_, i) =>
    make(
      `w${i}`,
      i % 2 ? "scribe" : "tinker",
      40 + rng() * 240,
      40 + rng() * 120,
      { kind: "wander" },
      12 + (i % 3) * 2,
    ),
  );
};

const mixed = (): Agent[] => [
  ...wanderers(8),
  make("k1", "scribe", 150, 300, { kind: "work", target: { x: 450, y: 280 } }),
  make("k2", "tinker", 200, 320, { kind: "work", target: { x: 450, y: 280 } }),
  make("q1", "scribe", 650, 450, { kind: "queue", spot: { x: 640, y: 470 } }),
  make("s1", "critic", 500, 100, { kind: "sleep" }),
  make("s2", "critic", 520, 90, { kind: "sleep" }),
  make("g1", "archivist", 100, 100, { kind: "gather", around: BOARD }),
  make("g2", "archivist", 110, 120, { kind: "gather", around: BOARD }),
  make("h1", "director", 650, 60, { kind: "hold", at: { x: 650, y: 60 } }),
];

describe("createRng", () => {
  it("is deterministic per seed and stays in [0, 1)", () => {
    const a = createRng(5);
    const b = createRng(5);
    const c = createRng(6);
    const seqA = Array.from({ length: 50 }, a);
    expect(Array.from({ length: 50 }, b)).toEqual(seqA);
    expect(Array.from({ length: 50 }, c)).not.toEqual(seqA);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe("step: determinism", () => {
  it("same seed gives the same positions; a different seed does not", () => {
    const one = run(mixed(), WORLD, 6, 11);
    const two = run(mixed(), WORLD, 6, 11);
    const other = run(mixed(), WORLD, 6, 12);
    expect(two.map((a) => a.pos)).toEqual(one.map((a) => a.pos));
    expect(other.map((a) => a.pos)).not.toEqual(one.map((a) => a.pos));
  });

  it("does not mutate its input", () => {
    const before = mixed();
    const snapshot = JSON.parse(JSON.stringify(before));
    step(before, WORLD, DT, createRng(1));
    expect(JSON.parse(JSON.stringify(before))).toEqual(snapshot);
  });

  it("clamps a huge dt (tab switch) so nothing teleports", () => {
    const start = wanderers(4);
    const after = step(start, WORLD, 60_000, createRng(1));
    for (let i = 0; i < start.length; i++) {
      const a = start[i];
      const b = after[i];
      if (a && b) expect(dist(a.pos, b.pos)).toBeLessThan(5);
    }
  });
});

describe("step: constraints", () => {
  it("keeps every agent out of avoid rects and inside bounds over 10 s", () => {
    // Start some agents inside the board/chat and outside the bounds on purpose.
    const agents = [
      ...mixed(),
      make("in-board", "tinker", 450, 280, { kind: "wander" }),
      make("in-chat", "scribe", 800, 300, { kind: "wander" }),
      make("outside", "scribe", -50, 700, { kind: "wander" }),
    ];
    const rng = createRng(3);
    let cur = agents;
    for (let t = 0; t < 10_000; t += DT) {
      cur = step(cur, WORLD, DT, rng);
      for (const a of cur) {
        expect(insideBounds(a, WORLD.bounds)).toBe(true);
        for (const rect of WORLD.avoid) expect(insideRect(a.pos, rect, a.radius)).toBe(false);
      }
    }
  });

  it("separates a crowd spawned on one point (no overlap beyond 1 px once settled)", () => {
    const crowd = Array.from({ length: 12 }, (_, i) =>
      make(`c${i}`, "tinker", 120, 80, { kind: "wander" }),
    );
    const settled = run(crowd, WORLD, 12);
    expect(worstOverlap(settled)).toBeLessThanOrEqual(1);
  });

  it("wanderers move slowly (about 12-20 px/s on average, never fast)", () => {
    const rng = createRng(2);
    let cur = wanderers(6);
    let peak = 0;
    let travelled = 0;
    for (let t = 0; t < 20_000; t += DT) {
      const next = step(cur, WORLD, DT, rng);
      next.forEach((a, i) => {
        const prev = cur[i];
        if (!prev) return;
        const v = dist(a.pos, prev.pos) / (DT / 1000);
        peak = Math.max(peak, v);
        travelled += dist(a.pos, prev.pos);
      });
      cur = next;
    }
    expect(peak).toBeLessThan(45);
    const meanSpeed = travelled / 20 / 6;
    expect(meanSpeed).toBeGreaterThan(3);
    expect(meanSpeed).toBeLessThan(22);
  });

  it("same-group wanderers drift closer than strangers do (weak pod cohesion)", () => {
    const place = (group: (i: number) => string) =>
      [
        [40, 40],
        [240, 60],
        [60, 140],
        [250, 150],
      ].map(([x, y], i) => make(`a${i}`, group(i), x ?? 0, y ?? 0, { kind: "wander" }));
    const spread = (xs: Agent[]) => {
      let sum = 0;
      let n = 0;
      for (let i = 0; i < xs.length; i++)
        for (let j = i + 1; j < xs.length; j++) {
          const p = xs[i];
          const q = xs[j];
          if (p && q) {
            sum += dist(p.pos, q.pos);
            n++;
          }
        }
      return sum / n;
    };
    let pod = 0;
    let strangers = 0;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      pod += spread(
        run(
          place(() => "scribe"),
          WORLD,
          40,
          seed,
        ),
      );
      strangers += spread(
        run(
          place((i) => `type${i}`),
          WORLD,
          40,
          seed,
        ),
      );
    }
    expect(pod).toBeLessThan(strangers * 0.85);
  });
});

describe("step: work", () => {
  it("arrives at the target within 15 s without overshoot, then sways in place", () => {
    const target = { x: 100, y: 450 };
    let cur = [make("k", "scribe", 120, 60, { kind: "work", target })];
    const rng = createRng(1);
    let prev = dist(cur[0]?.pos ?? target, target);
    let arrivedAt = -1;
    for (let t = 0; t < 15_000; t += DT) {
      cur = step(cur, WORLD, DT, rng);
      const d = dist(cur[0]?.pos ?? target, target);
      if (arrivedAt < 0) {
        expect(d).toBeLessThanOrEqual(prev + 0.01); // monotonic: never overshoots
        if (d < 1.5) arrivedAt = t;
      }
      prev = d;
    }
    expect(arrivedAt).toBeGreaterThan(0);
    expect(arrivedAt).toBeLessThan(15_000);
    // After arriving it stays within the sway amplitude.
    expect(dist(cur[0]?.pos ?? target, target)).toBeLessThan(4);
  });

  it("walks around the board to reach a target on its far side", () => {
    const target = { x: 650, y: 280 };
    const cur = run([make("k", "scribe", 200, 280, { kind: "work", target })], WORLD, 30);
    expect(dist(cur[0]?.pos ?? target, target)).toBeLessThan(4);
  });

  it("stands at the board's edge when the target lies inside it", () => {
    const cur = run(
      [make("k", "scribe", 100, 280, { kind: "work", target: { x: 330, y: 280 } })],
      WORLD,
      20,
    );
    const p = cur[0]?.pos ?? { x: 0, y: 0 };
    expect(insideRect(p, BOARD, R)).toBe(false);
    expect(dist(p, { x: BOARD.x - R - 4, y: 280 })).toBeLessThan(3);
  });

  it("lets workers share one target without overlapping", () => {
    const target = { x: 100, y: 450 };
    const crew = ["a", "b", "c", "d"].map((id, i) =>
      make(id, "scribe", 100 + i * 30, 60, { kind: "work", target }),
    );
    const settled = run(crew, WORLD, 20);
    expect(worstOverlap(settled)).toBeLessThanOrEqual(1);
    for (const a of settled) expect(dist(a.pos, target)).toBeLessThan(70);
  });
});

describe("step: queue, gather, hold", () => {
  it("queued agents pace back and forth near their spot", () => {
    const spot = { x: 640, y: 480 };
    const rng = createRng(4);
    let cur = [make("q", "scribe", 640, 480, { kind: "queue", spot })];
    const xs: number[] = [];
    for (let t = 0; t < 12_000; t += DT) {
      cur = step(cur, WORLD, DT, rng);
      xs.push(cur[0]?.pos.x ?? 0);
    }
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(10);
    for (const x of xs) expect(Math.abs(x - spot.x)).toBeLessThan(60);
  });

  it("gather rings the rect without overlap, outside it", () => {
    const crowd = Array.from({ length: 8 }, (_, i) =>
      make(`g${i}`, "archivist", 50 + i * 20, 60, { kind: "gather", around: BOARD }),
    );
    const settled = run(crowd, WORLD, 25);
    expect(worstOverlap(settled)).toBeLessThanOrEqual(1);
    for (const a of settled) {
      expect(insideRect(a.pos, BOARD, a.radius)).toBe(false);
      expect(insideBounds(a, WORLD.bounds)).toBe(true);
      // Within a short walk of the board edge.
      expect(a.pos.x).toBeGreaterThan(BOARD.x - 60);
      expect(a.pos.x).toBeLessThan(BOARD.x + BOARD.w + 60);
    }
  });

  it("hold parks the agent exactly at its spot and then stays still", () => {
    const at = { x: 650, y: 60 };
    const cur = run([make("h", "director", 600, 100, { kind: "hold", at })], WORLD, 10);
    expect(dist(cur[0]?.pos ?? at, at)).toBeLessThan(0.5);
    expect(Math.hypot(cur[0]?.vel.x ?? 9, cur[0]?.vel.y ?? 9)).toBeLessThan(0.5);
  });
});

describe("step: sleep", () => {
  const sleepers = (n: number): Agent[] =>
    Array.from({ length: n }, (_, i) =>
      make(`s${i}`, "critic", 380 + (i % 4) * 40, 60 + Math.floor(i / 4) * 30, { kind: "sleep" }),
    );

  it("settles into the nap area without overlap", () => {
    const settled = run(sleepers(9), WORLD, 40);
    expect(worstOverlap(settled)).toBeLessThanOrEqual(1);
    const nap = WORLD.napArea;
    for (const a of settled) {
      expect(a.pos.x).toBeGreaterThanOrEqual(nap.x - 1);
      expect(a.pos.x).toBeLessThanOrEqual(nap.x + nap.w + 1);
      expect(a.pos.y).toBeGreaterThanOrEqual(nap.y - 1);
      expect(a.pos.y).toBeLessThanOrEqual(nap.y + nap.h + 1);
      expect(Math.hypot(a.vel.x, a.vel.y)).toBeLessThan(0.5);
    }
  });

  it("is at rest once everyone has settled, and not before", () => {
    const start = sleepers(4);
    expect(atRest(start)).toBe(false);
    const settled = run(start, WORLD, 40);
    expect(atRest(settled)).toBe(true);
  });
});

describe("atRest", () => {
  it("is true for nothing to simulate and false while anyone wanders or works", () => {
    expect(atRest([])).toBe(true);
    expect(atRest(wanderers(2))).toBe(false);
    const working = run(
      [make("k", "s", 100, 100, { kind: "work", target: { x: 100, y: 120 } })],
      WORLD,
      10,
    );
    expect(atRest(working)).toBe(false); // swaying
  });

  it("wakes up again when a settled sleeper is told to wander", () => {
    const settled = run([make("s", "critic", 100, 480, { kind: "sleep" })], WORLD, 30);
    expect(atRest(settled)).toBe(true);
    const woken = settled.map((a) => ({ ...a, behaviour: { kind: "wander" } as Behaviour }));
    expect(atRest(woken)).toBe(false);
    const later = run(woken, WORLD, 5);
    expect(atRest(later)).toBe(false);
  });
});

describe("rowsLayout (reduced motion)", () => {
  it("places every agent in tidy rows: no overlap, inside bounds, outside avoid rects", () => {
    const extra = wanderers(10).map((a) => ({ ...a, id: `x${a.id}` }));
    const agents = [...mixed(), ...extra];
    const rows = rowsLayout(agents, WORLD);
    expect(Object.keys(rows).sort()).toEqual(agents.map((a) => a.id).sort());
    const placed = agents.map((a) => ({ ...a, pos: rows[a.id] ?? a.pos }));
    expect(worstOverlap(placed)).toBeLessThanOrEqual(0.01);
    for (const a of placed) {
      expect(insideBounds(a, WORLD.bounds)).toBe(true);
      for (const rect of WORLD.avoid) expect(insideRect(a.pos, rect, a.radius)).toBe(false);
    }
  });

  it("is deterministic and keeps same-group agents adjacent", () => {
    const agents = mixed();
    expect(rowsLayout(agents, WORLD)).toEqual(rowsLayout(agents, WORLD));
    const rows = rowsLayout(agents, WORLD);
    const scribes = agents.filter((a) => a.group === "scribe").map((a) => rows[a.id]);
    // Same-group agents share a row or sit in consecutive rows: they are never scattered across the floor.
    const ys = scribes.map((p) => p?.y ?? 0);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(200);
  });

  it("copes with an empty crew", () => {
    expect(rowsLayout([], WORLD)).toEqual({});
  });
});

describe("transformFor", () => {
  it("writes translate3d only, rounded to 0.5 px", () => {
    expect(transformFor({ x: 10.2, y: 3.8 })).toBe("translate3d(10px, 4px, 0)");
    expect(transformFor({ x: 10.3, y: -0.2 })).toBe("translate3d(10.5px, 0px, 0)");
    expect(transformFor({ x: 10.2, y: 3.8 })).toBe(transformFor({ x: 10.24, y: 3.76 }));
  });
});

/* ---------- idle wandering (U7): private cells, gentle drift, never stuck ---------- */

const REACH: Reach = { l: 32, r: 32, u: 76, d: 28 };
const WANDER_BOUNDS: Rect = { x: 10, y: 10, w: 1000, h: 700 };
/** The board, the Director's corner, a chat thread, and the box + bubble of a working Dot. */
const KEEP_OUT: Rect[] = [
  { x: 300, y: 180, w: 300, h: 200 },
  { x: 20, y: 0, w: 290, h: 130 },
  { x: 700, y: 0, w: 190, h: 330 },
  { x: 400, y: 396, w: 260, h: 150 },
];
const FIELD: WanderField = { bounds: WANDER_BOUNDS, keepOut: KEEP_OUT };

const hitRects = (a: Rect, b: Rect, gap = 0) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** The rest places a screen would hand out: a grid over the free floor, the first `n` that clear the keep-out rects. */
function homesFor(n: number, pitchX = 90, pitchY = 120): WanderDot[] {
  const out: WanderDot[] = [];
  for (let y = 90; y + 28 <= 700 && out.length < n; y += pitchY)
    for (let x = 46; x + 32 <= 1008 && out.length < n; x += pitchX) {
      const box = boxAround({ x, y }, REACH);
      if (KEEP_OUT.some((k) => hitRects(box, k, 8))) continue;
      out.push({ id: `d${String(out.length).padStart(2, "0")}`, home: { x, y } });
    }
  return out;
}

/** The box a Dot's drawing sweeps over everywhere in `range`. */
const swept = (r: Rect): Rect => ({
  x: r.x - REACH.l,
  y: r.y - REACH.u,
  w: r.w + REACH.l + REACH.r,
  h: r.h + REACH.u + REACH.d,
});

describe("planWanderCells", () => {
  const dots = homesFor(20);

  it("finds room for 20 Dots", () => {
    expect(dots).toHaveLength(20);
  });

  it("gives every Dot a range around its home: inside the bounds, clear of keep-out rects and of every other cell", () => {
    const cells = planWanderCells(dots, FIELD, REACH);
    expect(cells.size).toBe(dots.length);
    const boxes: Rect[] = [];
    for (const d of dots) {
      const cell = cells.get(d.id);
      const r = cell?.range;
      if (!cell || !r) continue;
      // The Dot is seated near its rest place, inside its own range.
      expect(Math.abs(cell.home.x - d.home.x)).toBeLessThanOrEqual(150);
      expect(Math.abs(cell.home.y - d.home.y)).toBeLessThanOrEqual(90);
      expect(r.x).toBeLessThanOrEqual(cell.home.x);
      expect(r.x + r.w).toBeGreaterThanOrEqual(cell.home.x);
      expect(r.y).toBeLessThanOrEqual(cell.home.y);
      expect(r.y + r.h).toBeGreaterThanOrEqual(cell.home.y);
      const s = swept(r);
      expect(s.x).toBeGreaterThanOrEqual(WANDER_BOUNDS.x);
      expect(s.y).toBeGreaterThanOrEqual(WANDER_BOUNDS.y);
      expect(s.x + s.w).toBeLessThanOrEqual(WANDER_BOUNDS.x + WANDER_BOUNDS.w);
      expect(s.y + s.h).toBeLessThanOrEqual(WANDER_BOUNDS.y + WANDER_BOUNDS.h);
      for (const k of KEEP_OUT) expect(hitRects(s, k)).toBe(false);
      boxes.push(s);
    }
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1)) expect(hitRects(a, b)).toBe(false);
    // Most of them can actually drift.
    expect(boxes.length).toBeGreaterThanOrEqual(10);
  });

  it("is deterministic and independent of input order", () => {
    const a = planWanderCells(dots, FIELD, REACH);
    const b = planWanderCells([...dots].reverse(), FIELD, REACH);
    expect([...a]).toEqual([...b]);
  });

  it("keeps a wanderer near its rest place: a lone Dot drifts only so far", () => {
    const lone = planWanderCells([{ id: "a", home: { x: 150, y: 300 } }], FIELD, REACH).get("a");
    expect(lone?.range).toBeTruthy();
    expect(lone?.range?.w).toBeLessThanOrEqual(2 * 90);
    expect(lone?.range?.h).toBeLessThanOrEqual(2 * 54);
  });

  it("gives no range to a Dot whose rest place is in conflict, and keeps it at home", () => {
    const c = planWanderCells([{ id: "x", home: { x: 450, y: 280 } }], FIELD, REACH).get("x");
    expect(c?.range).toBeNull(); // inside the board
    expect(c?.home).toEqual({ x: 450, y: 280 });
  });

  it("seats Dots packed shoulder to shoulder a little apart, so they have room to drift", () => {
    // Rest places 8 px apart (a box wide) in open space, as the stage's rest grid hands them out.
    const row: WanderDot[] = Array.from({ length: 6 }, (_, i) => ({
      id: `r${i}`,
      home: { x: 120 + i * 72, y: 300 },
    }));
    const field = { bounds: { x: 10, y: 10, w: 800, h: 540 }, keepOut: [] };
    const cells = planWanderCells(row, field, REACH);
    const ranged = row.filter((d) => cells.get(d.id)?.range);
    expect(ranged.length).toBeGreaterThanOrEqual(5);
    for (const d of row) {
      const c = cells.get(d.id);
      expect(Math.abs((c?.home.x ?? 0) - d.home.x)).toBeLessThanOrEqual(150);
      expect(Math.abs((c?.home.y ?? 0) - d.home.y)).toBeLessThanOrEqual(90);
    }
    // Seated left to right in the same order, never swapped.
    const xs = row.map((d) => cells.get(d.id)?.home.x ?? 0);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
  });

  it("gives no range to a Dot packed in with no room", () => {
    const tight: WanderDot[] = [
      { id: "a", home: { x: 100, y: 200 } },
      { id: "b", home: { x: 174, y: 200 } },
      { id: "c", home: { x: 100, y: 314 } },
      { id: "d", home: { x: 174, y: 314 } },
    ];
    // Exactly the four boxes, a gap apart, filling the bounds.
    const bounds = { x: 68, y: 124, w: 138, h: 218 };
    const cells = planWanderCells(tight, { bounds, keepOut: [] }, REACH);
    for (const d of tight) expect(cells.get(d.id)?.range).toBeNull();
  });

  it("shares contested space between neighbours instead of letting one take it all", () => {
    const pair: WanderDot[] = [
      { id: "a", home: { x: 100, y: 300 } },
      { id: "b", home: { x: 200, y: 300 } },
    ];
    const field = { bounds: { x: 10, y: 10, w: 290, h: 540 }, keepOut: [] };
    const cells = planWanderCells(pair, field, REACH);
    const a = cells.get("a")?.range;
    const b = cells.get("b")?.range;
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    if (!a || !b) return;
    // a stands left of b: they meet in the middle, neither runs through the other's home.
    expect(a.x + a.w).toBeLessThanOrEqual(150);
    expect(b.x).toBeGreaterThanOrEqual(150);
    expect(a.x + a.w - a.x).toBeGreaterThan(0);
  });
});

describe("stepWander", () => {
  const dots = homesFor(20);
  const cells = planWanderCells(dots, FIELD, REACH);
  const runWander = (seconds: number, seed = 5) => {
    const rng = createRng(seed);
    let cur = syncWanderers([], dots, cells, rng);
    for (let t = 0; t < seconds * 1000; t += DT) cur = stepWander(cur, cells, DT, rng);
    return cur;
  };

  it("is deterministic per seed, and does not mutate its input", () => {
    const before = syncWanderers([], dots, cells, createRng(5));
    const snapshot = JSON.parse(JSON.stringify(before));
    stepWander(before, cells, DT, createRng(1));
    expect(JSON.parse(JSON.stringify(before))).toEqual(snapshot);
    expect(runWander(30).map((w) => w.pos)).toEqual(runWander(30).map((w) => w.pos));
    expect(runWander(30, 6).map((w) => w.pos)).not.toEqual(runWander(30).map((w) => w.pos));
  });

  it("starts staggered: a crowd never sets off together", () => {
    const first = runWander(0.5);
    expect(first.filter((w) => w.walking).length).toBeLessThan(first.length);
  });

  it("drifts gently: slow, eased, never a dash", () => {
    const rng = createRng(8);
    let cur = syncWanderers([], dots, cells, rng);
    let fastest = 0;
    for (let t = 0; t < 120_000; t += DT) {
      const next = stepWander(cur, cells, DT, rng);
      next.forEach((w, i) => {
        const p = cur[i] as Wanderer;
        fastest = Math.max(fastest, Math.hypot(w.pos.x - p.pos.x, w.pos.y - p.pos.y) / (DT / 1000));
      });
      cur = next;
    }
    expect(fastest).toBeLessThan(16);
  });

  it("naps drift slower than idle Dots", () => {
    const pair: WanderDot[] = [
      { id: "idle", home: { x: 100, y: 300 }, mood: "idle" },
      { id: "nap", home: { x: 100, y: 450 }, mood: "nap" },
    ];
    const field = { bounds: WANDER_BOUNDS, keepOut: [] };
    const c = planWanderCells(pair, field, REACH);
    const rng = createRng(3);
    let cur = syncWanderers([], pair, c, rng);
    const path = [0, 0];
    for (let t = 0; t < 300_000; t += DT) {
      const next = stepWander(cur, c, DT, rng);
      next.forEach((w, i) => {
        const p = cur[i] as Wanderer;
        path[i] = (path[i] ?? 0) + Math.hypot(w.pos.x - p.pos.x, w.pos.y - p.pos.y);
      });
      cur = next;
    }
    expect(path[1] ?? 0).toBeLessThan((path[0] ?? 0) * 0.85);
    expect(path[1] ?? 0).toBeGreaterThan(20);
  });

  it("rests after three goals that went nowhere instead of pushing", () => {
    const one: WanderDot[] = [{ id: "p", home: { x: 150, y: 300 } }];
    const c = planWanderCells(one, FIELD, REACH);
    const rng = createRng(2);
    // A walker whose legs make no progress (cruise speed 0).
    let cur: Wanderer[] = syncWanderers([], one, c, rng).map((w) => ({
      ...w,
      walking: true,
      goal: { x: 120, y: 300 },
      speed: 0,
    }));
    const states: boolean[] = [];
    for (let t = 0; t < 8000; t += DT) {
      cur = stepWander(cur, c, DT, rng);
      states.push(cur[0]?.walking ?? false);
    }
    // Still trying through the first two 2 s windows, resting by 7.5 s.
    expect(states[Math.floor(3500 / DT)]).toBe(true);
    expect(states[Math.floor(7500 / DT)]).toBe(false);
    expect(cur[0]?.goal).toBeNull();
  });

  it("holds a Dot with no range at its rest place", () => {
    const c = new Map([["z", { home: { x: 40, y: 50 }, range: null }]]);
    let cur = syncWanderers([], [{ id: "z", home: { x: 40, y: 50 } }], c, createRng(1));
    for (let i = 0; i < 600; i++) cur = stepWander(cur, c, DT, createRng(i));
    expect(cur[0]?.pos).toEqual({ x: 40, y: 50 });
  });

  it("when a cell shrinks around a Dot it lands inside the new range at once, and carries on clear", () => {
    const dot: WanderDot[] = [{ id: "s", home: { x: 150, y: 300 } }];
    const wide = planWanderCells(dot, FIELD, REACH);
    const rng = createRng(4);
    let cur = syncWanderers([], dot, wide, rng);
    for (let t = 0; t < 40_000; t += DT) cur = stepWander(cur, wide, DT, rng);
    // A bubble lands to the right of the Dot's old range.
    const bubble: Rect = { x: 230, y: 150, w: 100, h: 300 };
    const narrow = planWanderCells(dot, { ...FIELD, keepOut: [...KEEP_OUT, bubble] }, REACH);
    cur = syncWanderers(cur, dot, narrow, rng);
    const r = narrow.get("s")?.range;
    expect(r).toBeTruthy();
    if (!r) return;
    for (let t = 0; t < 30_000; t += DT) {
      cur = stepWander(cur, narrow, DT, rng);
      expect(hitRects(boxAround((cur[0] as Wanderer).pos, REACH), bubble)).toBe(false);
    }
  });
});

describe("ten minutes of 20 Dots wandering among obstacles", () => {
  it("never enters a keep-out rect, never overlaps another Dot, never pushes", () => {
    // Every other Dot naps.
    const moods = homesFor(20).map((d, i) => ({
      ...d,
      mood: i % 2 ? ("nap" as const) : ("idle" as const),
    }));
    const cells = planWanderCells(moods, FIELD, REACH);
    const rng = createRng(77);
    let cur = syncWanderers([], moods, cells, rng);
    const n = cur.length;
    const travelled = new Array<number>(n).fill(0);
    // One entry per second per Dot: its position, and whether it was walking in every frame of that second.
    const log: { pos: Vec; walked: boolean }[][] = cur.map(() => []);
    const walkedAll = new Array<boolean>(n).fill(true);
    let nextTick = 1000;
    for (let t = 0; t < 10 * 60 * 1000; t += DT) {
      const before = cur;
      cur = stepWander(cur, cells, DT, rng);
      const boxes = cur.map((w) => boxAround(w.pos, REACH));
      for (let i = 0; i < n; i++) {
        const w = cur[i] as Wanderer;
        const b = boxes[i] as Rect;
        const p = (before[i] as Wanderer).pos;
        travelled[i] = (travelled[i] ?? 0) + Math.hypot(w.pos.x - p.x, w.pos.y - p.y);
        if (!w.walking) walkedAll[i] = false;
        if (
          b.x < WANDER_BOUNDS.x - 1e-6 ||
          b.y < WANDER_BOUNDS.y - 1e-6 ||
          b.x + b.w > WANDER_BOUNDS.x + WANDER_BOUNDS.w + 1e-6 ||
          b.y + b.h > WANDER_BOUNDS.y + WANDER_BOUNDS.h + 1e-6
        )
          throw new Error(`${w.id} left the bounds at ${Math.round(t)} ms`);
        for (const k of KEEP_OUT)
          if (hitRects(b, k))
            throw new Error(`${w.id} entered a keep-out rect at ${Math.round(t)} ms`);
      }
      for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++)
          if (hitRects(boxes[i] as Rect, boxes[j] as Rect))
            throw new Error(
              `${(cur[i] as Wanderer).id} overlapped ${(cur[j] as Wanderer).id} at ${Math.round(t)} ms`,
            );
      if (t >= nextTick) {
        nextTick += 1000;
        cur.forEach((w, i) => {
          log[i]?.push({ pos: { ...w.pos }, walked: walkedAll[i] === true });
          walkedAll[i] = true;
        });
      }
    }
    // "Pushing": walking through a whole 2 s window yet moving under 1 px. Never.
    let pushing = 0;
    for (const entries of log)
      for (let k = 2; k < entries.length; k++) {
        const e = entries[k] as { pos: Vec; walked: boolean };
        const then = entries[k - 2] as { pos: Vec; walked: boolean };
        const mid = entries[k - 1] as { pos: Vec; walked: boolean };
        if (e.walked && mid.walked && Math.hypot(e.pos.x - then.pos.x, e.pos.y - then.pos.y) < 1)
          pushing++;
      }
    expect(pushing).toBe(0);
    // The Dots that have room do move, over 10 minutes.
    expect(travelled.filter((d) => d > 100).length).toBeGreaterThanOrEqual(10);
  });
});
