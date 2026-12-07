/* The Burrow stage's layout math (pure; unit-tested in test/burrow-layout.test.ts).

   The board has first claim on the stage. It is never covered and never narrower than `boardMinWidth(w)` (560 px at
   1100 wide, more on wider stages). Everything else yields to it, in this order:
   1. The dataset drawer folds to its spine (it comes back by itself once there is room again).
   2. Of the expanded chat thread and the right-hand card (the peek, or the expanded critics' corner), the older one
      closes: the newest thing the customer opened wins.
   The critics' corner shows at real size in the right-hand column when it fits there unasked with the board still
   beside the corner (a wide window); otherwise it is a compact strip under the board that expands, on click, into
   that column (the peek and it take turns; asked for, it may push the board below the corner).

   Board placement: "beside" the Director's corner (top of the stage, right of the Director, pill and crowd strip)
   when that leaves the board its minimum width, else "below" the corner. */
import type { Rect, Vec, World } from "../../burrow/crowd/crowd-sim";
import type { Reach, WanderField } from "../../burrow/crowd/wander";
import { panelPlacement } from "../../burrow/director/chat-model";

/** The drawer at rest: full width open, the spine alone closed (DatasetDrawer's DRAWER_W / SPINE_W). */
export const DRAWER_OPEN_W = 320;
export const DRAWER_SPINE_W = 30;
const GUTTER = 22;
/** Floating cards keep this far from the stage's edges. */
const EDGE = 16;
/** The least gap between the board and a floating card, when space is short. */
const GAP_MIN = 20;
/** A Dot's crowd radius (its body is 20 px; the hit button 23). */
const BOT_RADIUS = 24;
/** A Dot's drawing reaches this far above its centre (the role icon it wears over its head, the coder's window at
 *  its largest) and below it (body and floor shadow). Work spots keep the icon off the board and on stage. */
const DOT_UP = 76;
const DOT_DOWN = 28;
/** The box a Dot's drawing fills, centred `DOT_BOX_DY` above its centre (for bubble placement). */
export const DOT_BOX = { w: 64, h: DOT_UP + DOT_DOWN } as const;
export const DOT_BOX_DY = (DOT_UP - DOT_DOWN) / 2;
/** A Dot's crowd radius: more than its body, so Dots side by side never touch. */
const AGENT_RADIUS = BOT_RADIUS + 8;
/** The drawn box of a Dot standing at `p` (body, shadow and the icon over its head). */
export const dotBoxAt = (p: Vec): Rect => ({
  x: p.x - DOT_BOX.w / 2,
  y: p.y - DOT_UP,
  w: DOT_BOX.w,
  h: DOT_BOX.h,
});
/** Rest places (idle and queued Dots) are picked from a grid this fine, each a Dot's box clear of the rest by a gap. */
const REST_STEP = 8;
const REST_GAP = 8;
/** Between two avoid rects the crowd needs a corridor two bots wide, or it walks into a dead-end pocket. */
const CORRIDOR = 2 * BOT_RADIUS + 40;
/** The pill is at most 288 wide; the Director stands over its middle. */
const PILL_HALF = 144;
/** The crowd strip's height. */
const STRIP_H = 26;
const BOARD_MAX_W = 780;
const BOARD_MIN_H = 200;
const BOARD_MAX_H = 520;
/** Beside the corner, the board starts this far down (a row of working Dots, icons and all, above it) and leaves a
 *  row under it. */
const BOARD_TOP = 126;
const BOTTOM_ROOM = 126;
const NAP_H = 92;
/** The compact critics' strip under the board. */
const CRITICS_STRIP_H = 56;
const CRITICS_STRIP_GAP = 10;
/** The critics' corner at real size: its natural width, and the least it still reads at (no scaling). */
const CRITICS_MAX_W = 560;
const CRITICS_MIN_W = 420;
/** Crowd bounds keep this far inside the free area, so a bot's whole box (not just its radius) stays on stage. */
const INSET = 10;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The board's minimum width on a stage `w` wide: 560 at the 1100 px minimum window, growing to 680. */
export const boardMinWidth = (w: number) =>
  Math.round(Math.min(680, 560 + Math.max(0, w - 1100) * 0.4));

/** The peek card's width. */
const peekWidth = (w: number) => clamp(Math.round(w * 0.27), 300, 360);

export type PanelKind = "peek" | "critics";
type CriticsMode = "off" | "strip" | "panel";
export type Side = "n" | "s" | "e" | "w";
/** A place a working bot stands, and which side of the board it is on. */
interface Spot extends Vec {
  side: Side;
}

interface Geometry {
  w: number;
  h: number;
  /** 0 without a dataset, else the drawer's width at rest. */
  drawerW: number;
  /** The expanded chat thread is open. */
  chatOpen: boolean;
  /** The expanded thread's measured height (until measured: its cap). */
  chatH?: number;
  /** The chat pill's bottom edge in stage px; null until measured. */
  pillBottom: number | null;
  /** The crowd strip's measured width. */
  stripW: number;
}

interface StageInput extends Geometry {
  panel: { kind: PanelKind; w: number } | null;
  critics: CriticsMode;
}

export interface StageLayout {
  w: number;
  h: number;
  director: Vec;
  /** The point under the Director the chat hangs from. */
  anchor: Vec;
  /** The Director, the pill and the crowd strip: the crowd keeps out. */
  zone: Rect;
  /** Where the expanded thread will sit (predicted with the chat's own placement rule), or null. */
  chat: Rect | null;
  mode: "beside" | "below";
  board: Rect;
  boardMin: number;
  /** The board got at least its minimum width. */
  fits: boolean;
  /** The right-hand column a floating card may use (its height is a cap: the card hugs its content). */
  panel: Rect | null;
  criticsStrip: Rect | null;
  world: World;
  /** Work spots round the board, sides interleaved (n, e, s, w, n, …) so consecutive bots spread out. */
  workSpots: Spot[];
  /** Where idle and queued Dots stand, one Dot each, clear of everything else (the open space under and east of the
   *  board first). Queued Dots take the ones nearest the Director. */
  restSpots: Vec[];
  queueSpot: Vec;
  /** Where a new bot hatches. */
  spawn: Rect;
}

function cornerOf(g: Geometry) {
  const left = g.drawerW + GUTTER;
  // The Director Dot wears its crown above its head: it stands low enough for the crown to clear the stage's top.
  const director = { x: left + PILL_HALF + 8, y: 100 };
  const anchor = { x: director.x, y: director.y + 42 };
  const pillBottom = g.pillBottom ?? anchor.y + 40;
  const zone = {
    x: left,
    y: 0,
    w: Math.max(2 * PILL_HALF + 16, g.stripW + 16),
    h: pillBottom + 8 + STRIP_H + 6,
  };
  let chat: Rect | null = null;
  if (g.chatOpen) {
    const p = panelPlacement(anchor, { width: g.w, height: g.h });
    chat = {
      x: Math.round(p.left),
      y: Math.round(p.top),
      w: Math.round(p.width),
      h: Math.round(g.chatH ?? p.maxHeight),
    };
  }
  // Below the corner the board may start at the drawer's gutter; beside it, right of the corner. Either way it stays
  // right of an open thread.
  const chatRight = chat ? chat.x + chat.w + CORRIDOR : 0;
  const xBelow = Math.max(left, chatRight);
  const xBeside = Math.max(zone.x + zone.w + CORRIDOR, chatRight);
  return { left, director, anchor, zone, chat, xBelow, xBeside };
}

/** Width left for a right-hand card with the board at its minimum (negative: none). */
function panelRoom(g: Geometry): number {
  return g.w - EDGE - GAP_MIN - boardMinWidth(g.w) - cornerOf(g).xBelow;
}

/** Width left for a right-hand card with the board at its minimum and still beside the Director's corner. The corner
 *  takes the column unasked only then: it never pushes the board below the corner (board first). */
function panelRoomBeside(g: Geometry): number {
  return g.w - EDGE - GAP_MIN - boardMinWidth(g.w) - cornerOf(g).xBeside;
}

/** The board fits with nothing on the right. */
function fitsBare(g: Geometry): boolean {
  return g.w - GUTTER - cornerOf(g).xBelow >= boardMinWidth(g.w);
}

/** Pure: where everything stands on a stage of `w × h` px. */
function layoutStage(inp: StageInput): StageLayout {
  const { w, h, drawerW, panel } = inp;
  const { left, director, anchor, zone, chat, xBelow, xBeside } = cornerOf(inp);
  const boardMin = boardMinWidth(w);
  const panelX = panel ? w - EDGE - panel.w : w;
  const limitR = panel ? panelX - GAP_MIN : w - GUTTER;

  const mode = limitR - xBeside >= boardMin ? "beside" : "below";
  const x0 = mode === "beside" ? xBeside : xBelow;
  const span = Math.max(0, limitR - x0);
  // Leave the crowd a corridor where it walks: right of the board (and left of it, below the corner). A card on the
  // right already has GAP_MIN of it.
  const leftRoom = mode === "below" ? CORRIDOR : 0;
  const rightRoom = panel ? CORRIDOR - GAP_MIN : CORRIDOR;
  const avail = span - leftRoom - rightRoom;
  const bw = Math.round(clamp(avail, boardMin, BOARD_MAX_W));
  const stripH = inp.critics === "strip" ? CRITICS_STRIP_H + CRITICS_STRIP_GAP : 0;
  const top = mode === "beside" ? BOARD_TOP : zone.y + zone.h + CORRIDOR;
  const bottom = h - (mode === "below" ? NAP_H + 20 : BOTTOM_ROOM) - stripH;
  const bh = Math.round(clamp(Math.min(bottom - top, bw * 0.72), BOARD_MIN_H, BOARD_MAX_H));
  const board = {
    x: Math.round(clamp(x0 + leftRoom + (avail - bw) / 2, x0, x0 + span - bw)),
    y: Math.round(top + Math.max(0, (bottom - top - bh) / 2)),
    w: bw,
    h: bh,
  };
  const criticsStrip =
    inp.critics === "strip"
      ? { x: board.x, y: board.y + board.h + CRITICS_STRIP_GAP, w: board.w, h: CRITICS_STRIP_H }
      : null;
  const block = criticsStrip ? { ...board, h: criticsStrip.y + criticsStrip.h - board.y } : board;

  const right = (panel ? panelX - 4 : w) - INSET;
  const bounds = {
    x: drawerW + INSET,
    y: INSET,
    w: Math.max(200, right - drawerW - INSET),
    h: h - 2 * INSET,
  };
  // A Dot's icon rises DOT_UP over its centre: under the board and the Director's corner (its pill and status line),
  // the crowd keeps that much further away, so no icon ever covers them.
  const iconRoom = DOT_UP - AGENT_RADIUS;
  const under = (r: Rect): Rect => ({ ...r, h: r.h + iconRoom });
  const avoid: Rect[] = [under(block), under(zone), ...(chat ? [under(chat)] : [])];

  const workSpots = ringSpots(block, bounds, [zone, ...(chat ? [chat] : [])]);
  const restSpots = restGrid(
    bounds,
    [block, zone, ...(chat ? [chat] : []), ...workSpots.map(dotBoxAt)],
    block,
  );
  const spawn =
    mode === "below"
      ? {
          x: zone.x + zone.w + 40,
          y: 44,
          w: Math.max(120, bounds.x + bounds.w - (zone.x + zone.w) - 100),
          h: Math.max(40, board.y - 44 - CORRIDOR),
        }
      : {
          x: left + 24,
          y: zone.y + zone.h + 30,
          w: Math.max(80, Math.min(zone.w, block.x - left - CORRIDOR) - 48),
          h: Math.max(60, Math.min(160, h - NAP_H - 40 - (zone.y + zone.h + 30))),
        };

  return {
    w,
    h,
    director,
    anchor,
    zone,
    chat,
    mode,
    board,
    boardMin,
    fits: span >= boardMin,
    panel: panel ? { x: panelX, y: EDGE, w: panel.w, h: h - 2 * EDGE } : null,
    criticsStrip,
    // Queued Dots wait in the free band by the Director (who hands out the orders), so a queued Dot is a short walk
    // from any side of the board, never stuck in a far corner.
    queueSpot: {
      x: Math.round(spawn.x + spawn.w / 2),
      y: Math.round(spawn.y + spawn.h / 2 + DOT_UP / 3),
    },
    restSpots,
    workSpots:
      workSpots.length > 0
        ? workSpots
        : [{ x: block.x - BOT_RADIUS - 18, y: block.y + block.h, side: "w" }],
    spawn,
    world: {
      bounds,
      avoid,
      napArea: {
        x: left,
        y: h - NAP_H - 8,
        w: Math.min(260, Math.max(160, board.x - left - 8)),
        h: NAP_H,
      },
      seed: 11,
    },
  };
}

/**
 * Rest places: Dot-sized boxes packed into the free space (inside `bounds`, clear of `blockers` and of each other by
 * a gap), picked greedily from a fine grid in preference order: the open space under and east of `board` first, then
 * the rest, each nearest the board first. Irregular leftovers (a gutter east of the board) get used.
 */
function restGrid(bounds: Rect, blockers: readonly Rect[], board: Rect): Vec[] {
  const cx = board.x + board.w / 2;
  const cy = board.y + board.h / 2;
  const candidates: (Vec & { rank: number })[] = [];
  for (let y = bounds.y + DOT_UP + 2; y + DOT_DOWN <= bounds.y + bounds.h; y += REST_STEP)
    for (
      let x = bounds.x + DOT_BOX.w / 2 + 2;
      x + DOT_BOX.w / 2 <= bounds.x + bounds.w;
      x += REST_STEP
    ) {
      const box = dotBoxAt({ x, y });
      if (blockers.some((b) => hit(box, b, REST_GAP))) continue;
      const open = y > board.y + board.h || x > board.x + board.w ? 0 : 1;
      candidates.push({ x, y, rank: open * 1e6 + Math.hypot(x - cx, y - cy) });
    }
  candidates.sort((a, b) => a.rank - b.rank);
  const picked: Rect[] = [];
  const out: Vec[] = [];
  for (const c of candidates) {
    const box = dotBoxAt(c);
    if (picked.some((p) => hit(box, p, REST_GAP))) continue;
    picked.push(box);
    out.push({ x: c.x, y: c.y });
  }
  return out;
}

/** A place a Dot may stand, keyed by its coordinates so an assignment survives the list changing around it. */
export interface Place {
  key: string;
  at: Vec;
}
export const placeOf = (at: Vec): Place => ({ key: `${Math.round(at.x)},${Math.round(at.y)}`, at });

/**
 * Which place each idle or queued Dot stands at. A Dot keeps the place it had while that is still offered; a new
 * queued Dot takes the free place nearest the Director (who hands out the orders), a new idle Dot the first free one
 * in `places` order. Places are never shared: a Dot left without one is not in the result (the screen tucks it into
 * the Director until there is room).
 */
export function assignRest(
  prev: ReadonlyMap<string, string>,
  queued: readonly string[],
  idle: readonly string[],
  places: readonly Place[],
  director: Vec,
): Map<string, Place> {
  const out = new Map<string, Place>();
  const byKey = new Map(places.map((p) => [p.key, p]));
  const taken = new Set<string>();
  for (const id of [...queued, ...idle]) {
    const k = prev.get(id);
    const p = k === undefined ? undefined : byKey.get(k);
    if (p && !taken.has(p.key)) {
      out.set(id, p);
      taken.add(p.key);
    }
  }
  const near = [...places].sort(
    (a, b) =>
      Math.hypot(a.at.x - director.x, a.at.y - director.y) -
      Math.hypot(b.at.x - director.x, b.at.y - director.y),
  );
  const place = (ids: readonly string[], order: readonly Place[]) => {
    for (const id of ids) {
      if (out.has(id)) continue;
      const p = order.find((q) => !taken.has(q.key));
      if (!p) return;
      out.set(id, p);
      taken.add(p.key);
    }
  };
  place(queued, near);
  place(idle, places);
  return out;
}

const inside = (p: Vec, r: Rect, pad: number) =>
  p.x > r.x - pad && p.x < r.x + r.w + pad && p.y > r.y - pad && p.y < r.y + r.h + pad;

/** A Dot's box and a two-line bubble: what a work spot must have room for. */
const BOX_EST = DOT_BOX;
const BUBBLE_EST_H = 54;
const ALL_SIDES: readonly BubbleSide[] = ["n", "nw", "s", "sw", "e", "w"];

/**
 * Spots just outside the board on all four sides, each side ordered centre-out, the sides interleaved. A spot is kept
 * only when a bot there has room for its work bubble on some side (inside the bounds, clear of the board and the
 * blockers), so nobody works where it could only ever show "…".
 */
function ringSpots(block: Rect, bounds: Rect, blockers: readonly Rect[]): Spot[] {
  // How far outside the board a Dot stands on each side: its icon must clear the board's bottom edge.
  const offN = DOT_DOWN + 10;
  const offS = DOT_UP + 10;
  const offEW = BOT_RADIUS + 22;
  const across = Math.max(2, Math.floor(block.w / 120));
  const down = Math.max(2, Math.floor(block.h / 110));
  const centreOut = (n: number) =>
    Array.from({ length: n }, (_, i) => i).sort(
      (a, b) => Math.abs(a - (n - 1) / 2) - Math.abs(b - (n - 1) / 2) || a - b,
    );
  // A spot above or below the board must also leave its Dot room for a bubble; beside the board the gutter is narrow
  // (the board has first claim), so a Dot there may show "…" when no bubble fits.
  const ok = (p: Vec, side: Side) =>
    p.x > bounds.x + BOT_RADIUS &&
    p.x < bounds.x + bounds.w - BOT_RADIUS &&
    p.y - DOT_UP > bounds.y &&
    p.y + DOT_DOWN < bounds.y + bounds.h &&
    !blockers.some(
      (r) =>
        inside(p, r, BOT_RADIUS + 6) || inside({ x: p.x, y: p.y - DOT_UP + 12 }, r, BOT_RADIUS),
    ) &&
    (side === "e" ||
      side === "w" ||
      ALL_SIDES.some((bside) => {
        const r = bubbleRect(bside, { x: p.x, y: p.y - DOT_BOX_DY }, BOX_EST, BUBBLE_EST_H);
        return (
          r.x >= bounds.x &&
          r.y >= bounds.y &&
          r.x + r.w <= bounds.x + bounds.w &&
          r.y + r.h <= bounds.y + bounds.h &&
          !hit(r, block, 4) &&
          !blockers.some((b) => hit(r, b, 4))
        );
      }));
  const sides: Spot[][] = [
    centreOut(across).map((i) => ({
      x: block.x + ((i + 0.5) / across) * block.w,
      y: block.y - offN,
      side: "n" as const,
    })),
    centreOut(down).map((i) => ({
      x: block.x + block.w + offEW,
      y: block.y + ((i + 0.5) / down) * block.h,
      side: "e" as const,
    })),
    centreOut(across).map((i) => ({
      x: block.x + ((i + 0.5) / across) * block.w,
      y: block.y + block.h + offS,
      side: "s" as const,
    })),
    centreOut(down).map((i) => ({
      x: block.x - offEW,
      y: block.y + ((i + 0.5) / down) * block.h,
      side: "w" as const,
    })),
  ].map((list) => list.filter((p) => ok(p, p.side)));
  const out: Spot[] = [];
  for (let i = 0; sides.some((s) => i < s.length); i++)
    for (const s of sides) {
      const p = s[i];
      if (p) out.push(p);
    }
  return out;
}

/**
 * Which work spot each working bot takes: a bot keeps the spot it had; a newcomer takes the first free one (the spots
 * interleave the sides, so a crew spreads round the board). More bots than spots share, round-robin.
 */
export function assignSpots(
  prev: ReadonlyMap<string, number>,
  working: readonly string[],
  spots: number,
): Map<string, number> {
  const out = new Map<string, number>();
  if (spots <= 0) return out;
  const taken = new Set<number>();
  for (const id of working) {
    const k = prev.get(id);
    if (k !== undefined && k < spots && !taken.has(k)) {
      out.set(id, k);
      taken.add(k);
    }
  }
  let next = 0;
  working.forEach((id, i) => {
    if (out.has(id)) return;
    while (next < spots && taken.has(next)) next++;
    const k = next < spots ? next : i % spots;
    out.set(id, k);
    taken.add(k);
  });
  return out;
}

/* ---------- who gets the room ---------- */

export interface PanelsInput extends Omit<Geometry, "drawerW"> {
  /** The customer's wish for the drawer; "none" without a dataset. */
  drawer: "none" | "closed" | "open";
  /** The right-hand card the customer asked for. */
  panel: PanelKind | null;
  criticsOn: boolean;
  /** The corner may take the right-hand column unasked when it fits there (false: the customer folded it). */
  criticsAuto: boolean;
  /** When each was last opened (any increasing counter): the newest wins a conflict. */
  stamps: { drawer: number; chat: number; panel: number };
}

export interface Panels {
  drawerShown: boolean;
  /** The drawer could open now without squeezing the board (else it must not open itself). */
  drawerFits: boolean;
  chatOpen: boolean;
  panel: PanelKind | null;
  critics: CriticsMode;
  layout: StageLayout;
}

type Item = "drawer" | "chat" | "panel";

/** Pure: who gets the room, then where everything stands. */
export function resolveStage(inp: PanelsInput): Panels {
  const geo = (drawer: boolean, chatOpen: boolean): Geometry => ({
    ...inp,
    drawerW: inp.drawer === "none" ? 0 : drawer ? DRAWER_OPEN_W : DRAWER_SPINE_W,
    chatOpen,
  });
  const fits = (d: boolean, c: boolean, p: PanelKind | null) => {
    const g = geo(d, c);
    if (!p) return fitsBare(g);
    return panelRoom(g) >= (p === "peek" ? peekWidth(inp.w) : CRITICS_MIN_W);
  };

  const on: Record<Item, boolean> = {
    drawer: inp.drawer === "open",
    chat: inp.chatOpen,
    panel: inp.panel !== null,
  };
  const state = () => [on.drawer, on.chat, on.panel ? inp.panel : null] as const;
  if (!fits(...state())) {
    const open = (["drawer", "chat", "panel"] as const).filter((k) => on[k]);
    const newest = open.reduce<Item | null>(
      (a, k) => (a === null || inp.stamps[k] > inp.stamps[a] ? k : a),
      null,
    );
    // The drawer folds first unless it is the newest; then the others, oldest first; the newest goes last.
    const order = [
      ...(on.drawer && newest !== "drawer" ? (["drawer"] as const) : []),
      ...open
        .filter((k) => k !== "drawer" && k !== newest)
        .sort((a, b) => inp.stamps[a] - inp.stamps[b]),
      ...(newest ? [newest] : []),
    ];
    for (const k of order) {
      on[k] = false;
      if (fits(...state())) break;
    }
  }
  const [drawerShown, chatOpen, panel] = state();
  const g = geo(drawerShown, chatOpen);
  const room = panelRoom(g);
  const critics: CriticsMode = !inp.criticsOn
    ? "off"
    : panel === "critics" ||
        (panel === null && inp.criticsAuto && panelRoomBeside(g) >= CRITICS_MIN_W)
      ? "panel"
      : "strip";
  const panelW =
    panel === "peek"
      ? peekWidth(inp.w)
      : critics === "panel"
        ? Math.floor(clamp(room, CRITICS_MIN_W, CRITICS_MAX_W))
        : 0;
  const shownPanel: PanelKind | null =
    panel === "peek" ? "peek" : critics === "panel" ? "critics" : null;
  return {
    drawerShown,
    drawerFits: inp.drawer === "none" || fits(true, chatOpen, panel),
    chatOpen,
    panel,
    critics,
    layout: layoutStage({
      ...g,
      panel: shownPanel ? { kind: shownPanel, w: panelW } : null,
      critics,
    }),
  };
}

/* ---------- work bubbles ---------- */

export type BubbleSide = "n" | "nw" | "s" | "sw" | "e" | "w";
/** Burrow.tsx's `.bw-bubble`: 172 wide, 12.5 px italic serif, ≤ 3 lines, a 6 px tail. */
const BUBBLE_W = 172;

/** A bubble's height for `text` (an estimate: the bubble clamps at 3 lines). */
export function bubbleHeight(text: string): number {
  const lines = clamp(Math.ceil((text.length * 6.4) / (BUBBLE_W - 24)), 1, 3);
  return Math.round(21 + lines * 16.5);
}

/**
 * The rect a bubble takes on `side` of a bot centred at `p` whose box is `box`. Mirrors the side rules in Burrow.tsx's
 * CSS: n/s sit above/below, leaning right (nw/sw lean left); e/w sit beside the bot, low, the tail at its side.
 */
export function bubbleRect(
  side: BubbleSide,
  p: Vec,
  box: { w: number; h: number },
  bh: number,
): Rect {
  const top = p.y - box.h / 2;
  const bottom = p.y + box.h / 2;
  switch (side) {
    case "n":
      return { x: p.x - 38, y: top - 6 - bh, w: BUBBLE_W, h: bh };
    case "nw":
      return { x: p.x + 38 - BUBBLE_W, y: top - 6 - bh, w: BUBBLE_W, h: bh };
    case "s":
      return { x: p.x - 38, y: bottom + 2, w: BUBBLE_W, h: bh };
    case "sw":
      return { x: p.x + 38 - BUBBLE_W, y: bottom + 2, w: BUBBLE_W, h: bh };
    case "e":
      return { x: p.x + box.w / 2 - 8, y: top + 0.8 * box.h - bh, w: BUBBLE_W, h: bh };
    case "w":
      return { x: p.x - box.w / 2 + 8 - BUBBLE_W, y: top + 0.8 * box.h - bh, w: BUBBLE_W, h: bh };
  }
}

const PREFER: Record<Side, readonly BubbleSide[]> = {
  n: ["n", "nw", "e", "w", "s", "sw"],
  s: ["s", "sw", "e", "w", "n", "nw"],
  e: ["e", "n", "s", "nw", "sw", "w"],
  w: ["w", "nw", "sw", "n", "s", "e"],
};

export interface BubbleAsk {
  id: string;
  at: Vec;
  box: { w: number; h: number };
  h: number;
  /** Where the bot stands relative to the board: its bubble goes on that (free) side first. */
  side: Side;
  /** Where its bubble is now: kept while still clear, so bubbles don't hop. */
  current?: BubbleSide | null;
  /** Its own Dot's box among the obstacles: its bubble may touch that one (the tail points at it). */
  own?: Rect;
}

const hit = (a: Rect, b: Rect, pad: number) =>
  a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;

/**
 * Places bubbles in priority order: each takes the first side that stays inside `bounds` and clear of the
 * `obstacles` (board, drawer, cards, chat) and of the bubbles placed before it. No side: null (the bot shows "…").
 */
export function placeBubbles(
  asks: readonly BubbleAsk[],
  obstacles: readonly Rect[],
  bounds: Rect,
): Map<string, BubbleSide | null> {
  const out = new Map<string, BubbleSide | null>();
  const placed: Rect[] = [];
  for (const a of asks) {
    const sides = a.current ? [a.current, ...PREFER[a.side]] : PREFER[a.side];
    let chosen: BubbleSide | null = null;
    for (const s of sides) {
      const r = bubbleRect(s, a.at, a.box, a.h);
      if (
        r.x < bounds.x ||
        r.y < bounds.y ||
        r.x + r.w > bounds.x + bounds.w ||
        r.y + r.h > bounds.y + bounds.h
      )
        continue;
      if (obstacles.some((o) => o !== a.own && hit(r, o, 4)) || placed.some((o) => hit(r, o, 4)))
        continue;
      chosen = s;
      placed.push(r);
      break;
    }
    out.set(a.id, chosen);
  }
  return out;
}

/** Which side of `board` a point is on (outward), for a bubble's first choice. */
export function sideOf(p: Vec, board: Rect): Side {
  if (p.y < board.y) return "n";
  if (p.y > board.y + board.h) return "s";
  return p.x > board.x + board.w / 2 ? "e" : "w";
}

/* ---------- idle wandering (U7) ---------- */

/** How far a Dot's drawing reaches from its centre: the wander cells keep this whole box clear of everything. */
export const DOT_REACH: Reach = { l: DOT_BOX.w / 2, r: DOT_BOX.w / 2, u: DOT_UP, d: DOT_DOWN };
/** A three-line work bubble, the tallest it gets. */
const BUBBLE_MAX_H = bubbleHeight("x".repeat(300));

/**
 * Where idle Dots may drift (see crowd/wander.ts): inside the crowd's bounds, a Dot's whole box clear of the board
 * (and the critics' strip under it), the Director's corner (its pill, status line and crowd strip), an open chat
 * thread, and every working Dot: its box and the first two sides its bubble prefers. `bubbles` are the bubbles as
 * placed right now (so a bubble that fell back to another side is kept clear too); `used` are the work spots with
 * someone working at them.
 */
export function wanderField(
  l: StageLayout,
  used: Iterable<number>,
  bubbles: readonly Rect[] = [],
): WanderField {
  const keepOut: Rect[] = [
    l.criticsStrip ? { ...l.board, h: l.criticsStrip.y + l.criticsStrip.h - l.board.y } : l.board,
    l.zone,
    ...(l.chat ? [l.chat] : []),
    ...bubbles,
  ];
  for (const i of used) {
    const spot = l.workSpots[i];
    if (!spot) continue;
    keepOut.push(dotBoxAt(spot));
    for (const side of PREFER[spot.side].slice(0, 2))
      keepOut.push(bubbleRect(side, { x: spot.x, y: spot.y - DOT_BOX_DY }, DOT_BOX, BUBBLE_MAX_H));
  }
  return { bounds: l.world.bounds, keepOut };
}
