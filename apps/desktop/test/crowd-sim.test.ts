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
