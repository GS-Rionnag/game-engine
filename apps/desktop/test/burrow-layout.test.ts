import { describe, expect, it } from "vitest";
import { createRng, type Rect } from "../src/renderer/burrow/crowd/crowd-sim";
import {
  planWanderCells,
  stepWander,
  syncWanderers,
  type WanderDot,
} from "../src/renderer/burrow/crowd/wander";
import {
  assignRest,
  assignSpots,
  boardMinWidth,
  bubbleRect,
  DOT_REACH,
  dotBoxAt,
  type PanelKind,
  type PanelsInput,
  placeBubbles,
  placeOf,
  resolveStage,
  wanderField,
} from "../src/renderer/screens/Burrow/layout";

/* The Burrow's stage layout: the board has first claim on the space. */

const hit = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The stage inside a window: the header (72) and the message strip (36) take the rest. */
const STAGES = [
  { name: "1280×800", w: 1280, h: 692 },
  { name: "1100×720", w: 1100, h: 612 },
];

const base = (w: number, h: number): PanelsInput => ({
  w,
  h,
  drawer: "closed",
  panel: null,
  chatOpen: false,
  pillBottom: 126,
  stripW: 260,
  criticsOn: false,
  criticsAuto: true,
  stamps: { drawer: 0, chat: 0, panel: 0 },
});

describe("resolveStage: the board is never covered and never too narrow", () => {
  for (const { name, w, h } of STAGES)
    for (const drawer of ["closed", "open"] as const)
      for (const chatOpen of [false, true])
        for (const panel of [null, "peek", "critics"] as (PanelKind | null)[])
          for (const criticsOn of [false, true])
            it(`${name}, drawer ${drawer}, chat ${chatOpen ? "open" : "shut"}, ${panel ?? "no card"}, critics ${criticsOn ? "on" : "off"}`, () => {
              const s = resolveStage({
                ...base(w, h),
                drawer,
                chatOpen,
                panel,
                criticsOn,
                stamps: { drawer: 1, chat: 2, panel: 3 },
              });
              const l = s.layout;
              expect(l.fits).toBe(true);
              expect(l.board.w).toBeGreaterThanOrEqual(boardMinWidth(w));
              expect(l.board.x).toBeGreaterThanOrEqual(0);
              expect(l.board.y).toBeGreaterThanOrEqual(0);
              expect(l.board.x + l.board.w).toBeLessThanOrEqual(w);
              expect(l.board.y + l.board.h).toBeLessThanOrEqual(h);
              const drawerW = s.drawerShown ? 320 : 30;
              const others: [string, Rect | null][] = [
                ["drawer", { x: 0, y: 0, w: drawerW, h }],
                ["card", l.panel],
                ["critics strip", l.criticsStrip],
                ["chat", l.chat],
                ["director's corner", l.zone],
              ];
              for (const [what, r] of others) if (r) expect(hit(l.board, r), what).toBe(false);
              if (l.criticsStrip)
                expect(l.criticsStrip.y + l.criticsStrip.h).toBeLessThanOrEqual(h);
            });
});

describe("resolveStage: who yields", () => {
  it("folds the drawer for the peek at the minimum window, and keeps the customer's wish", () => {
    const s = resolveStage({
      ...base(1100, 612),
      drawer: "open",
      panel: "peek",
      stamps: { drawer: 1, chat: 0, panel: 2 },
    });
    expect(s.drawerShown).toBe(false);
    expect(s.panel).toBe("peek");
    // Without the peek the drawer is back.
    expect(resolveStage({ ...base(1100, 612), drawer: "open" }).drawerShown).toBe(true);
  });

  it("keeps drawer and peek together when the window is wide enough", () => {
    const s = resolveStage({
      ...base(1600, 900),
      drawer: "open",
      panel: "peek",
      stamps: { drawer: 1, chat: 0, panel: 2 },
    });
    expect(s.drawerShown).toBe(true);
    expect(s.panel).toBe("peek");
  });

  it("the newest of chat and card wins; the drawer yields first", () => {
    const chatNewer = resolveStage({
      ...base(1100, 612),
      drawer: "open",
      chatOpen: true,
      panel: "peek",
      stamps: { drawer: 1, chat: 3, panel: 2 },
    });
    expect([chatNewer.drawerShown, chatNewer.chatOpen, chatNewer.panel]).toEqual([
      false,
      true,
      null,
    ]);
    const peekNewer = resolveStage({
      ...base(1100, 612),
      drawer: "open",
      chatOpen: true,
      panel: "peek",
      stamps: { drawer: 1, chat: 2, panel: 3 },
    });
    expect([peekNewer.drawerShown, peekNewer.chatOpen, peekNewer.panel]).toEqual([
      false,
      false,
      "peek",
    ]);
  });

  it("the drawer opened last pushes the card out instead of folding", () => {
    const s = resolveStage({
      ...base(1100, 612),
      drawer: "open",
      panel: "peek",
      stamps: { drawer: 5, chat: 0, panel: 2 },
    });
    expect(s.drawerShown).toBe(true);
    expect(s.panel).toBe(null);
  });

  it("shows the critics at real size when they fit beside the board, else a strip; peek and critics take turns", () => {
    // At the baseline the board keeps its place beside the corner: the critics start as a strip under it.
    const baseline = resolveStage({ ...base(1280, 692), criticsOn: true });
    expect(baseline.critics).toBe("strip");
    expect(baseline.layout.mode).toBe("beside");
    const roomy = resolveStage({ ...base(1720, 900), criticsOn: true });
    expect(roomy.critics).toBe("panel");
    expect(roomy.layout.mode).toBe("beside");
    expect(roomy.layout.panel?.w).toBeGreaterThanOrEqual(420);
    const withPeek = resolveStage({ ...base(1280, 692), criticsOn: true, panel: "peek" });
    expect(withPeek.critics).toBe("strip");
    expect(withPeek.layout.criticsStrip).not.toBeNull();
    const folded = resolveStage({ ...base(1280, 692), criticsOn: true, criticsAuto: false });
    expect(folded.critics).toBe("strip");
    const asked = resolveStage({
      ...base(1100, 612),
      criticsOn: true,
      criticsAuto: false,
      panel: "critics",
    });
    expect(asked.critics).toBe("panel");
  });

  it("only lets the drawer open itself when it fits", () => {
    expect(resolveStage({ ...base(1100, 612), panel: "peek" }).drawerFits).toBe(false);
    expect(resolveStage(base(1100, 612)).drawerFits).toBe(true);
  });
});

describe("work spots", () => {
  it("ring the board on every side, and the first bots spread across the sides", () => {
    const l = resolveStage(base(1280, 692)).layout;
    const sides = new Set(l.workSpots.map((s) => s.side));
    expect(sides.size).toBeGreaterThanOrEqual(3);
    const ids = Array.from({ length: 4 }, (_, i) => `b${i}`);
    const a = assignSpots(new Map(), ids, l.workSpots.length);
    const used = new Set(ids.map((id) => l.workSpots[a.get(id) ?? -1]?.side));
    expect(used.size).toBeGreaterThanOrEqual(3);
    for (const s of l.workSpots)
      expect(hit({ x: s.x - 24, y: s.y - 24, w: 48, h: 48 }, l.board)).toBe(false);
  });

  it("keeps a bot's spot, gives newcomers free ones, and shares when there are more bots than spots", () => {
    const first = assignSpots(new Map(), ["a", "b", "c"], 4);
    expect([...first.values()]).toEqual([0, 1, 2]);
    const next = assignSpots(first, ["c", "d"], 4);
    expect(next.get("c")).toBe(2);
    expect(next.get("d")).toBe(0);
    const crowded = assignSpots(new Map(), ["a", "b", "c"], 2);
    expect(crowded.size).toBe(3);
  });
});

describe("placeBubbles", () => {
  const box = { w: 60, h: 61 };
  const bounds = { x: 0, y: 0, w: 1000, h: 700 };

  it("puts a bubble on the free side, never over an obstacle or another bubble", () => {
    const board = { x: 300, y: 200, w: 400, h: 300 };
    // Two bots above the board and one left of it: three bubbles, none touching.
    const asks = [
      { id: "a", at: { x: 400, y: 150 }, box, h: 50, side: "n" as const },
      { id: "b", at: { x: 620, y: 150 }, box, h: 50, side: "n" as const },
      { id: "c", at: { x: 260, y: 350 }, box, h: 50, side: "w" as const },
    ];
    const out = placeBubbles(asks, [board], bounds);
    const rects = asks.flatMap((a) => {
      const side = out.get(a.id);
      return side ? [bubbleRect(side, a.at, a.box, a.h)] : [];
    });
    expect(rects.length).toBe(3);
    for (const r of rects) expect(hit(r, board)).toBe(false);
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++)
        expect(hit(rects[i] as Rect, rects[j] as Rect)).toBe(false);
  });

  it("gives up (null) when no side is free", () => {
    const out = placeBubbles(
      [{ id: "a", at: { x: 500, y: 350 }, box, h: 50, side: "n" }],
      [
        { x: 0, y: 0, w: 1000, h: 300 },
        { x: 0, y: 400, w: 1000, h: 300 },
        { x: 0, y: 0, w: 480, h: 700 },
        { x: 520, y: 0, w: 480, h: 700 },
      ],
      bounds,
    );
    expect(out.get("a")).toBeNull();
  });
});

describe("rest places for idle and queued Dots", () => {
  for (const { name, w, h } of STAGES)
    for (const criticsOn of [false, true])
      it(`${name}, critics ${criticsOn ? "on" : "off"}: Dot boxes inside the stage, clear of everything and each other`, () => {
        const l = resolveStage({ ...base(w, h), criticsOn }).layout;
        expect(l.restSpots.length).toBeGreaterThanOrEqual(6);
        const boxes = l.restSpots.map(dotBoxAt);
        const work = l.workSpots.map(dotBoxAt);
        const status = { x: l.zone.x, y: 0, w: l.zone.w, h: l.zone.h };
        for (const [i, b] of boxes.entries()) {
          expect(b.x).toBeGreaterThanOrEqual(0);
          expect(b.y).toBeGreaterThanOrEqual(0);
          expect(b.x + b.w).toBeLessThanOrEqual(w);
          expect(b.y + b.h).toBeLessThanOrEqual(h);
          expect(hit(b, l.board)).toBe(false);
          expect(hit(b, status)).toBe(false);
          if (l.criticsStrip) expect(hit(b, l.criticsStrip)).toBe(false);
          for (const o of work) expect(hit(b, o)).toBe(false);
          for (const o of boxes.slice(i + 1)) expect(hit(b, o)).toBe(false);
        }
        // Work spots never overlap each other either, nor the status line, and their icons clear the board.
        for (const [i, b] of work.entries()) {
          expect(hit(b, l.board)).toBe(false);
          expect(hit(b, status)).toBe(false);
          for (const o of work.slice(i + 1)) expect(hit(b, o)).toBe(false);
        }
      });

  it("the open space under and east of the board comes first", () => {
    const l = resolveStage(base(1280, 692)).layout;
    const first = l.restSpots[0];
    expect(first && (first.y > l.board.y + l.board.h || first.x > l.board.x + l.board.w)).toBe(
      true,
    );
  });

  it("assignRest never shares a place: a Dot keeps its own, queued ones go nearest the Director, the rest go without", () => {
    const places = [
      { x: 500, y: 500 },
      { x: 100, y: 200 },
      { x: 300, y: 300 },
    ].map(placeOf);
    const director = { x: 100, y: 100 };
    const a = assignRest(new Map(), ["q1"], ["i1", "i2", "i3"], places, director);
    expect(a.get("q1")?.key).toBe("100,200");
    expect(a.get("i1")?.key).toBe("500,500");
    expect(a.get("i2")?.key).toBe("300,300");
    expect(a.has("i3")).toBe(false); // no room: tucked into the Director
    const keys = [...a.values()].map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
    const b = assignRest(new Map([["i2", "500,500"]]), [], ["i1", "i2"], places, director);
    expect(b.get("i2")?.key).toBe("500,500");
    expect(b.get("i1")?.key).toBe("100,200");
  });
});

describe("idle Dots wander only in free space (U7)", () => {
  /** The rest places in the order the screen hands them out (open space first, then the unused work spots). */
  const crowd = (w: number, h: number, criticsOn: boolean, working: number, idle: number) => {
    const l = resolveStage({ ...base(w, h), criticsOn }).layout;
    const used = Array.from({ length: Math.min(working, l.workSpots.length) }, (_, i) => i);
    const open = (p: { x: number; y: number }) =>
      p.y > l.board.y + l.board.h || p.x > l.board.x + l.board.w;
    const free = l.workSpots.filter((_, i) => !used.includes(i));
    const places = [
      ...l.restSpots.filter(open).map(placeOf),
      ...free.map(placeOf),
      ...l.restSpots.filter((p) => !open(p)).map(placeOf),
    ];
    const ids = Array.from({ length: idle }, (_, i) => `i${i}`);
    const rest = assignRest(new Map(), [], ids, places, l.director);
    const dots: WanderDot[] = ids.flatMap((id, i) => {
      const p = rest.get(id);
      return p
        ? [{ id, home: p.at, mood: i % 3 === 2 ? ("nap" as const) : ("idle" as const) }]
        : [];
    });
    return { l, used, dots };
  };

  for (const { name, w, h } of STAGES)
    for (const criticsOn of [false, true])
      it(`${name}, critics ${criticsOn ? "on" : "off"}: 12 idle Dots drift for 10 minutes and never touch the board, status line, critics strip, working Dots or each other`, () => {
        const { l, used, dots } = crowd(w, h, criticsOn, 4, 12);
        expect(dots.length).toBeGreaterThanOrEqual(8);
        const field = wanderField(l, used);
        const cells = planWanderCells(dots, field, DOT_REACH);
        const rng = createRng(31);
        let cur = syncWanderers([], dots, cells, rng);
        const status = { x: l.zone.x, y: 0, w: l.zone.w, h: l.zone.h };
        const working = used.map((i) => dotBoxAt(l.workSpots[i] as { x: number; y: number }));
        const avoid = [l.board, status, ...(l.criticsStrip ? [l.criticsStrip] : []), ...working];
        let moved = 0;
        for (let t = 0; t < 10 * 60_000; t += 1000 / 20) {
          cur = stepWander(cur, cells, 1000 / 20, rng);
          const boxes = cur.map((c) => dotBoxAt(c.pos));
          boxes.forEach((b, i) => {
            if (b.x < 0 || b.y < 0 || b.x + b.w > w || b.y + b.h > h)
              throw new Error(`Dot ${i} left the stage at ${t} ms`);
            for (const o of avoid)
              if (hit(b, o)) throw new Error(`Dot ${i} touched ${JSON.stringify(o)} at ${t} ms`);
            for (const o of boxes.slice(i + 1))
              if (hit(b, o)) throw new Error(`Dots ${i} touched at ${t} ms`);
          });
          cur.forEach((c, i) => {
            const home = dots[i]?.home ?? c.pos;
            moved = Math.max(moved, Math.hypot(c.pos.x - home.x, c.pos.y - home.y));
          });
        }
        // They really do drift away from their rest places.
        expect(moved).toBeGreaterThan(20);
      });

  it("keeps a working Dot's box and the bubble sides it prefers clear, and every placed bubble", () => {
    const { l } = crowd(1280, 692, false, 4, 0);
    const bubble = { x: 100, y: 300, w: 172, h: 54 };
    const f = wanderField(l, [0, 1], [bubble]);
    expect(f.bounds).toEqual(l.world.bounds);
    expect(f.keepOut).toContainEqual(bubble);
    expect(f.keepOut).toContainEqual(l.zone);
    expect(f.keepOut).toContainEqual(l.board);
    for (const i of [0, 1]) {
      const box = dotBoxAt(l.workSpots[i] as { x: number; y: number });
      expect(f.keepOut).toContainEqual(box);
    }
    // A spot nobody works at stays open.
    expect(f.keepOut).not.toContainEqual(dotBoxAt(l.workSpots[3] as { x: number; y: number }));
  });

  it("the critics' strip under the board is kept clear too", () => {
    const { l } = crowd(1280, 692, true, 2, 0);
    expect(l.criticsStrip).not.toBeNull();
    const f = wanderField(l, []);
    const block = f.keepOut[0] as { y: number; h: number };
    expect(block.y + block.h).toBeGreaterThanOrEqual(
      (l.criticsStrip?.y ?? 0) + (l.criticsStrip?.h ?? 0),
    );
  });
});
