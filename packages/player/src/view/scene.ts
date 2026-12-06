import { Container, Graphics, Text } from "pixi.js";
import type { GameState } from "../core";
import { placeOf } from "../core/state";
import type { Dir } from "../map";
import { type Blocker, labelVisible, layoutLabels, RING_CLEARANCE } from "./labels";
import { lerpPoint, MOVE_MS, tweenStep } from "./motion";
import { castInitials, nameIn } from "./names";
import {
  doorTiles,
  isOpenKind,
  type PathOp,
  roomBounds,
  roomShape,
  roundedPath,
  strokeRuns,
} from "./outline";
import { DEFAULT_PALETTE, isDarkPalette, type Palette } from "./palette";

/** Padding (px) around the room so outlines, rings and labels never clip. */
const PAD = 14;
const SERIF =
  "'Newsreader Variable', Newsreader, 'Iowan Old Style', 'Palatino Linotype', Georgia, serif";
const SANS = "'Schibsted Grotesk Variable', 'Schibsted Grotesk', system-ui, 'Segoe UI', sans-serif";
/** Names are drawn at this on-screen size (px) whatever the room is scaled to. */
const LABEL_PX = 12.5;
const LABEL_FONT = 10.5;
/** Names stay this far inside the room's outline (room px), so they never sit on the wall or outside it. */
const LABEL_INSET = 4;
const FACING_ROTATION: Record<Dir, number> = {
  right: 0,
  down: Math.PI / 2,
  left: Math.PI,
  up: -Math.PI / 2,
};

type Pt = { x: number; y: number };
const chebyshev = (a: Pt, b: Pt) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
type Token = { view: Container; label: Text | null; ring: Graphics | null };
type Npc = { id: string; token: Token; tile: Pt };
type Fx = { t: number; dur: number; step(p: number): void; done?(): void };

export interface SceneOptions {
  /** Read on every move, so the OS setting can change while playing. */
  reducedMotion?: () => boolean;
}

type SceneTarget =
  | { kind: "player" }
  | { kind: "character"; id: string }
  | { kind: "object"; id: string };

export interface Scene {
  /** Root to place in the stage; scale it to fit. */
  readonly root: Container;
  /** Canvas size in unscaled px for the room currently shown. */
  size(): { w: number; h: number };
  /** Brings the picture in line with the state. Returns true if the canvas size changed. */
  sync(state: GameState, opts?: { snap?: boolean }): boolean;
  /** Advances easing and effects by `ms`; deterministic for a given sequence of calls. */
  advance(ms: number): void;
  /** True while anything is still moving, so the host can stop rendering when idle. */
  busy(): boolean;
  /** Recolours the picture in place (room, tokens, labels) without losing positions or state. */
  setPalette(palette: Palette): void;
  /** Tells the scene how much the root is scaled, so text stays crisp. */
  setZoom(zoom: number): void;
  /** Hides every name while a panel, dialogue or ending is open over the picture. */
  setLabelsHidden(hidden: boolean): void;
  /** Rings the character who is speaking (thread colour), or clears the ring. */
  setSpeaker(characterId: string | null): void;
  /** A one-shot ring on an object in the current room; a clue was just taken from it. */
  glint(objectId: string): void;
  /** Where something is in root coordinates (unscaled px), if it is in the current room. */
  anchorOf(target: SceneTarget): Pt | undefined;
}

export function createScene(
  bp: GameState["blueprint"],
  tileSize: number,
  initial: Palette = DEFAULT_PALETTE,
  opts: SceneOptions = {},
): Scene {
  let palette = initial;
  let dark = isDarkPalette(palette);
  let zoom = 1;
  const reduced = () => opts.reducedMotion?.() ?? false;
  const ts = tileSize;

  const initials = new Map<string, string>();
  const names = bp.cast.map((c) => nameIn(bp, c.characterId));
  castInitials(names).forEach((letters, i) => {
    const c = bp.cast[i];
    if (c) initials.set(c.characterId, letters);
  });

  const root = new Container();
  const world = new Container();
  world.position.set(PAD, PAD);
  root.addChild(world);
  // Tile (x, y) is drawn at pixel (x, y) * ts inside `grid`; `grid` is shifted to crop the solid margin.
  const grid = new Container();
  world.addChild(grid);
  const room = new Container();
  const playerCast = bp.cast.find((c) => c.role === "player");
  const playerId = playerCast?.characterId ?? "player";
  const texts = new Set<Text>();
  let player = makeToken(playerId, true);
  grid.addChild(room, player.view);
  let facing = player.view.getChildByLabel("facing") as Container;

  let shownPlace: string | undefined;
  let worldW = ts;
  let worldH = ts;
  let target: Pt = { x: 0, y: 0 };
  let move: { from: Pt; t: number; dur: number } | undefined;
  let fx: Fx[] = [];
  let objectViews: { objectId: string; clueId: string | undefined; view: Container; at: Pt }[] = [];
  let npcs: Npc[] = [];
  let lastState: GameState | undefined;
  let speakerId: string | null = null;
  let labelsHidden = false;
  let furnitureBlockers: Blocker[] = [];

  function text(
    value: string,
    style: { fontFamily: string; fontSize: number; fontWeight?: "500" | "600"; fill: number },
    halo?: number,
  ): Text {
    const t = new Text({
      text: value,
      style: {
        ...style,
        ...(halo === undefined
          ? {}
          : { stroke: { color: halo, width: 3, join: "round" as const } }),
      },
      resolution: Math.min(4, (window.devicePixelRatio || 1) * zoom),
    });
    texts.add(t);
    t.on("destroyed", () => texts.delete(t));
    return t;
  }

  /** Keeps a name the same size on screen: the room is scaled up, so the text is scaled back down. */
  function labelScale(): number {
    return Math.min(1.2, Math.max(0.3, LABEL_PX / (LABEL_FONT * zoom)));
  }

  function makeToken(id: string, isPlayer: boolean): Token {
    const view = new Container();
    const r = ts * 0.4;
    view.addChild(
      new Graphics().circle(0, ts * 0.07, r).fill({ color: 0x000000, alpha: dark ? 0.35 : 0.13 }),
    );
    view.addChild(
      new Graphics()
        .circle(0, 0, r)
        .fill(isPlayer ? palette.playerFill : palette.piece)
        .stroke({ width: 1.6, color: isPlayer ? palette.playerRing : palette.line }),
    );
    const letters = initials.get(id) ?? "?";
    const initial = text(letters, {
      fontFamily: SERIF,
      fontSize: ts * (letters.length > 1 ? 0.37 : 0.46),
      fill: isPlayer ? palette.playerInk : palette.pieceInk,
    });
    initial.anchor.set(0.5);
    initial.y = ts * 0.01;
    view.addChild(initial);
    let ring: Graphics | null = null;
    let label: Text | null = null;
    if (isPlayer) {
      // Points right at rotation 0; the scene rotates it to the facing direction.
      const caret = new Container({ label: "facing" });
      caret.addChild(
        new Graphics()
          .moveTo(r + 3, -4.5)
          .lineTo(r + 8, 0)
          .lineTo(r + 3, 4.5)
          .stroke({ width: 2, color: palette.playerRing, cap: "round", join: "round" }),
      );
      view.addChild(caret);
    } else {
      ring = new Graphics().circle(0, 0, r + 5).stroke({ width: 1.5, color: palette.thread });
      ring.visible = false;
      view.addChild(ring);
      label = text(
        nameIn(bp, id),
        { fontFamily: SANS, fontSize: LABEL_FONT, fontWeight: "500", fill: palette.label },
        palette.floor,
      );
      label.anchor.set(0.5, 0);
      label.scale.set(labelScale());
      view.addChild(label);
    }
    return { view, label, ring };
  }

  function addFx(f: Fx): void {
    if (reduced()) {
      f.step(1);
      f.done?.();
      return;
    }
    fx.push(f);
  }

  function drawPath(g: Graphics, ops: readonly PathOp[]): void {
    for (const o of ops) {
      if (o.op === "M") g.moveTo(o.x * ts, o.y * ts);
      else if (o.op === "L") g.lineTo(o.x * ts, o.y * ts);
      else g.quadraticCurveTo(o.cx * ts, o.cy * ts, o.x * ts, o.y * ts);
    }
  }

  function buildRoom(state: GameState): void {
    for (const child of room.removeChildren()) child.destroy({ children: true });
    objectViews = [];
    npcs = [];
    furnitureBlockers = [];
    const place = placeOf(bp, state.placeId);
    if (!place) throw new Error(`unknown place ${state.placeId}`);
    const here = bp.cast.filter((c) => c.role !== "player" && c.placeId === place.placeId);
    const objs = bp.objects.filter((o) => o.placeId === place.placeId);
    const b = roomBounds(place, [
      ...here.map((c) => c.tile),
      ...objs.map((o) => o.tile),
      state.pos,
    ]);
    worldW = (b.x1 - b.x0 + 1) * ts;
    worldH = (b.y1 - b.y0 + 1) * ts;
    grid.position.set(-b.x0 * ts, -b.y0 * ts);

    const doors = doorTiles(place);
    const open = (x: number, y: number) =>
      isOpenKind(place.tiles[y]?.[x]) && !doors.has(`${x},${y}`);
    const radius = ts * 0.42;
    const lineW = Math.max(2, ts * 0.1);
    const shape = roomShape(place);

    // Floor: the open ground, then wall islands cut back out in the well colour.
    const floor = new Graphics();
    for (const hole of [false, true]) {
      for (const loop of shape.loops.filter((l) => l.hole === hole)) {
        floor.beginPath();
        drawPath(floor, roundedPath(loop.points, true, radius));
        floor.closePath();
        floor.fill(hole ? palette.background : palette.floor);
      }
    }
    room.addChild(floor);

    // Lattice: faint grid between open tiles, a dot at each inner corner, a diamond at each centre.
    const lattice = new Graphics();
    const rug = new Graphics();
    let hasLattice = false;
    let hasRug = false;
    place.tiles.forEach((row, y) => {
      row.forEach((kind, x) => {
        if (!open(x, y)) return;
        if (open(x + 1, y)) {
          lattice.moveTo((x + 1) * ts, y * ts).lineTo((x + 1) * ts, (y + 1) * ts);
          hasLattice = true;
        }
        if (open(x, y + 1)) {
          lattice.moveTo(x * ts, (y + 1) * ts).lineTo((x + 1) * ts, (y + 1) * ts);
          hasLattice = true;
        }
        if (kind === 3) {
          rug.roundRect(x * ts + 3, y * ts + 3, ts - 6, ts - 6, ts * 0.2);
          hasRug = true;
        }
      });
    });
    if (hasLattice) lattice.stroke({ width: 1, color: palette.line, alpha: dark ? 0.1 : 0.09 });
    const dots = new Graphics();
    place.tiles.forEach((row, y) => {
      row.forEach((_, x) => {
        if (!open(x, y)) return;
        const cx = (x + 0.5) * ts;
        const cy = (y + 0.5) * ts;
        const d = ts * 0.055;
        dots.poly([cx, cy - d, cx + d, cy, cx, cy + d, cx - d, cy]);
        if (open(x + 1, y) && open(x, y + 1) && open(x + 1, y + 1)) {
          dots.circle((x + 1) * ts, (y + 1) * ts, 1.2);
        }
      });
    });
    dots.fill({ color: palette.line, alpha: dark ? 0.26 : 0.2 });
    if (hasRug) rug.fill({ color: palette.line, alpha: dark ? 0.1 : 0.06 });
    room.addChild(rug, lattice, dots);

    // Furniture: blocked floor that is not wall, as porcelain pieces.
    const pad0 = ts * 0.1;
    const castTiles = new Set(here.map((c) => `${c.tile.x},${c.tile.y}`));
    const furniture = new Graphics();
    const shadows = new Graphics();
    const blocked = new Set<string>();
    place.tiles.forEach((row, y) => {
      row.forEach((_, x) => {
        if (!open(x, y) || place.collision[y]?.[x] !== true) return;
        if (castTiles.has(`${x},${y}`)) return;
        blocked.add(`${x},${y}`);
        furnitureBlockers.push({
          kind: "rect",
          l: x * ts + pad0,
          t: y * ts + pad0,
          w: ts - pad0 * 2,
          h: ts - pad0 * 2,
        });
        const pad = ts * 0.1;
        shadows.roundRect(x * ts + pad, y * ts + pad + 2, ts - pad * 2, ts - pad * 2, ts * 0.2);
        furniture.roundRect(x * ts + pad, y * ts + pad, ts - pad * 2, ts - pad * 2, ts * 0.2);
      });
    });
    if (blocked.size > 0) {
      shadows.fill({ color: 0x000000, alpha: dark ? 0.3 : 0.1 });
      furniture.fill(palette.piece).stroke({ width: 1.4, color: palette.line, alpha: 0.95 });
    }
    room.addChild(shadows, furniture);

    // Outline: the room's edge in the world accent, with a gap wherever an exit leaves.
    const outline = new Graphics();
    for (const loop of shape.loops) {
      for (const run of strokeRuns(loop)) {
        outline.beginPath();
        drawPath(outline, roundedPath(run.points, run.closed, radius));
        if (run.closed) outline.closePath();
        outline.stroke({ width: lineW, color: palette.line, cap: "round", join: "round" });
      }
    }
    room.addChild(outline);

    // Doorsteps: the exit tile beyond the gap, with a chevron pointing out.
    for (const exit of place.exits) {
      const { x, y } = exit.at;
      if (!isOpenKind(place.tiles[y]?.[x])) continue;
      const step = new Graphics();
      step
        .roundRect(x * ts + 3, y * ts + 3, ts - 6, ts - 6, ts * 0.22)
        .fill({ color: palette.line, alpha: dark ? 0.16 : 0.1 })
        .stroke({ width: 1.4, color: palette.line, alpha: 0.55 });
      const inward = (
        [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const
      ).find(([dx, dy]) => open(x + dx, y + dy));
      if (inward) {
        // Outward is opposite the neighbouring floor.
        const [ox, oy] = [-inward[0], -inward[1]];
        const cx = (x + 0.5) * ts;
        const cy = (y + 0.5) * ts;
        const s = ts * 0.15;
        const px = -oy;
        const py = ox;
        step
          .moveTo(cx - ox * s * 0.4 + px * s, cy - oy * s * 0.4 + py * s)
          .lineTo(cx + ox * s * 0.8, cy + oy * s * 0.8)
          .lineTo(cx - ox * s * 0.4 - px * s, cy - oy * s * 0.4 - py * s)
          .stroke({ width: 2, color: palette.line, alpha: 0.8, cap: "round", join: "round" });
      }
      room.addChild(step);
    }

    for (const o of objs) {
      const view = drawObject(
        o.interaction,
        o.clueId !== undefined,
        blocked.has(`${o.tile.x},${o.tile.y}`),
      );
      const at = { x: (o.tile.x + 0.5) * ts, y: (o.tile.y + 0.5) * ts };
      view.position.set(at.x, at.y);
      objectViews.push({ objectId: o.objectId, clueId: o.clueId, view, at });
      room.addChild(view);
    }

    for (const c of here) {
      const token = makeToken(c.characterId, false);
      token.view.position.set((c.tile.x + 0.5) * ts, (c.tile.y + 0.5) * ts);
      npcs.push({ id: c.characterId, token, tile: { ...c.tile } });
      room.addChild(token.view);
    }
    applySpeaker();
  }

  /** A porcelain pad with a glyph: lens for inspect, gem for collect, lever for use. */
  function drawObject(kind: string, hasClue: boolean, onFurniture: boolean): Container {
    const c = new Container();
    const h = ts * 0.34;
    if (!onFurniture) {
      c.addChild(
        new Graphics()
          .roundRect(-h, -h + 2, h * 2, h * 2, ts * 0.16)
          .fill({ color: 0x000000, alpha: dark ? 0.3 : 0.1 }),
        new Graphics()
          .roundRect(-h, -h, h * 2, h * 2, ts * 0.16)
          .fill(palette.piece)
          .stroke({ width: 1.4, color: palette.line }),
      );
    }
    const ink = hasClue ? palette.thread : palette.line;
    const g = new Graphics();
    const r = ts * 0.12;
    if (kind === "inspect") {
      g.circle(-r * 0.25, -r * 0.25, r).stroke({ width: 1.8, color: ink });
      g.moveTo(r * 0.55, r * 0.55)
        .lineTo(r * 1.5, r * 1.5)
        .stroke({ width: 2, color: ink, cap: "round" });
    } else if (kind === "collect") {
      g.poly([0, -r * 1.3, r * 1.1, 0, 0, r * 1.3, -r * 1.1, 0]).fill(ink);
    } else {
      g.roundRect(-r * 1.2, -r * 0.35, r * 2.4, r * 0.7, r * 0.3).fill(ink);
      g.circle(r * 0.7, 0, r * 0.45)
        .fill(palette.piece)
        .stroke({ width: 1.4, color: ink });
    }
    c.addChild(g);
    return c;
  }

  function applySpeaker(): void {
    for (const n of npcs) {
      const ring = n.token.ring;
      if (!ring) continue;
      const on = n.id === speakerId;
      if (on === ring.visible) continue;
      ring.visible = on;
      if (!on) continue;
      ring.alpha = 0;
      ring.scale.set(0.88);
      addFx({
        t: 0,
        dur: 240,
        step: (p) => {
          if (ring.destroyed) return;
          ring.alpha = p;
          ring.scale.set(0.88 + 0.12 * p);
        },
      });
    }
  }

  /** Everything a name must stay clear of, in the name layout space (the room, inset from its wall). */
  function blockersFor(): Blocker[] {
    const ox = grid.x - LABEL_INSET;
    const oy = grid.y - LABEL_INSET;
    const out: Blocker[] = furnitureBlockers.map((f) =>
      f.kind === "rect" ? { ...f, l: f.l + ox, t: f.t + oy } : f,
    );
    const half = ts * 0.34 + 1;
    for (const o of objectViews) {
      out.push({
        kind: "rect",
        l: o.at.x + ox - half,
        t: o.at.y + oy - half,
        w: half * 2,
        h: half * 2,
      });
    }
    // The player's token is never named, but its ring and facing arrow must stay readable.
    out.push({ kind: "circle", cx: target.x + ox, cy: target.y + oy, r: ts * 0.4 + 9 });
    return out;
  }

  function layoutNpcLabels(): void {
    const near = (n: Npc) =>
      lastState ? chebyshev(n.tile, lastState.pos) : Number.POSITIVE_INFINITY;
    const wanted = npcs
      .filter(
        (n) => n.token.label && !labelsHidden && lastState && labelVisible(n.tile, lastState.pos),
      )
      .sort((p, q) => near(p) - near(q));
    for (const n of npcs) if (n.token.label) n.token.label.visible = false;
    if (wanted.length === 0) return;
    const bounds = { w: worldW - LABEL_INSET * 2, h: worldH - LABEL_INSET * 2 };
    const ox = grid.x - LABEL_INSET;
    const oy = grid.y - LABEL_INSET;
    // Every other token is an obstacle, named or not.
    const unnamed: Blocker[] = npcs
      .filter((n) => !wanted.includes(n))
      .map((n) => ({
        kind: "circle",
        cx: n.token.view.x + ox,
        cy: n.token.view.y + oy,
        r: ts * 0.4 + RING_CLEARANCE,
      }));
    const placements = layoutLabels(
      wanted.map((n) => ({
        cx: n.token.view.x + ox,
        cy: n.token.view.y + oy,
        w: n.token.label?.width ?? 0,
        h: n.token.label?.height ?? 0,
        // A name with no clear spot stays hidden, but shows once you stand right beside it.
        force: near(n) <= 1,
      })),
      ts * 0.4,
      bounds,
      [...blockersFor(), ...unnamed],
    );
    wanted.forEach((n, i) => {
      const p = placements[i];
      const label = n.token.label;
      if (!p || !label) return;
      label.visible = true;
      label.x = p.cx - ox - n.token.view.x;
      label.y = p.top - oy - n.token.view.y;
    });
  }

  function sync(state: GameState, o: { snap?: boolean } = {}): boolean {
    lastState = state;
    const before = { w: worldW, h: worldH };
    const changedRoom = shownPlace !== state.placeId;
    if (changedRoom) {
      buildRoom(state);
      shownPlace = state.placeId;
      room.alpha = 0;
      if (!o.snap) {
        addFx({ t: 0, dur: 220, step: (p) => (room.alpha = p) });
      } else room.alpha = 1;
    }
    const next = { x: (state.pos.x + 0.5) * ts, y: (state.pos.y + 0.5) * ts };
    if (changedRoom || o.snap || reduced()) {
      player.view.position.set(next.x, next.y);
      move = undefined;
    } else if (next.x !== target.x || next.y !== target.y) {
      move = { from: { x: player.view.x, y: player.view.y }, t: 0, dur: MOVE_MS };
    }
    target = next;
    facing.rotation = FACING_ROTATION[state.facing];
    for (const v of objectViews) {
      v.view.alpha = v.clueId !== undefined && state.clues.includes(v.clueId) ? 0.45 : 1;
    }
    layoutNpcLabels();
    return before.w !== worldW || before.h !== worldH;
  }

  function setPalette(next: Palette): void {
    palette = next;
    dark = isDarkPalette(palette);
    const old = player;
    player = makeToken(playerId, true);
    player.view.position.copyFrom(old.view.position);
    facing = player.view.getChildByLabel("facing") as Container;
    grid.addChild(player.view);
    old.view.destroy({ children: true });
    if (lastState) {
      buildRoom(lastState);
      sync(lastState);
    }
  }

  return {
    root,
    setPalette,
    size: () => ({ w: worldW + PAD * 2, h: worldH + PAD * 2 }),
    sync,
    advance(ms) {
      if (ms <= 0) return;
      if (move) {
        move.t += ms;
        const p = tweenStep(move.t, move.dur);
        const at = lerpPoint(move.from, target, p);
        player.view.position.set(at.x, at.y);
        if (p >= 1) move = undefined;
      }
      for (const f of fx) {
        f.t += ms;
        f.step(Math.min(1, f.t / f.dur));
      }
      const finished = fx.filter((f) => f.t >= f.dur);
      fx = fx.filter((f) => f.t < f.dur);
      for (const f of finished) f.done?.();
    },
    busy: () => move !== undefined || fx.length > 0,
    setZoom(z) {
      zoom = Math.max(0.5, z);
      const res = Math.min(4, (window.devicePixelRatio || 1) * zoom);
      for (const t of texts) t.resolution = res;
      for (const n of npcs) n.token.label?.scale.set(labelScale());
      layoutNpcLabels();
    },
    setLabelsHidden(hidden) {
      if (hidden === labelsHidden) return;
      labelsHidden = hidden;
      layoutNpcLabels();
    },
    setSpeaker(id) {
      speakerId = id;
      applySpeaker();
    },
    glint(objectId) {
      const o = objectViews.find((v) => v.objectId === objectId);
      if (!o) return;
      const ring = new Graphics()
        .circle(0, 0, ts * 0.4)
        .stroke({ width: 2, color: palette.thread });
      ring.position.copyFrom(o.at);
      room.addChild(ring);
      addFx({
        t: 0,
        dur: 400,
        step: (p) => {
          if (ring.destroyed) return;
          ring.scale.set(1 + 0.4 * p);
          ring.alpha = 1 - p;
        },
        done: () => {
          if (!ring.destroyed) ring.destroy();
        },
      });
    },
    anchorOf(t) {
      const toRoot = (p: Pt): Pt => ({ x: p.x + grid.x + PAD, y: p.y + grid.y + PAD });
      if (t.kind === "player") return toRoot({ x: player.view.x, y: player.view.y });
      if (t.kind === "character") {
        const n = npcs.find((c) => c.id === t.id);
        return n ? toRoot({ x: n.token.view.x, y: n.token.view.y }) : undefined;
      }
      const o = objectViews.find((v) => v.objectId === t.id);
      return o ? toRoot(o.at) : undefined;
    },
  };
}
