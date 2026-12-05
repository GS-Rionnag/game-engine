import { Container, Graphics, Text } from "pixi.js";
import type { GameState } from "../core";
import { placeOf } from "../core/state";
import { type Dir, layoutPlace } from "../map";
import { chunkSteps, clampLabelX, easeToward, labelSide } from "../sim";
import { labelVisible } from "./labels";
import { displayName } from "./names";

/** Padding (px) around the world so edge tokens and labels never clip. */
const PAD = 14;
const TILE_COLORS: Record<number, number> = { 0: 0x3b4a3a, 1: 0x2a2a35, 2: 0x6b5a2e, 3: 0x4a3f2a };
const EXIT_COLOR = 0x7ee787;
const FACING_ROTATION: Record<Dir, number> = {
  right: 0,
  down: Math.PI / 2,
  left: Math.PI,
  up: -Math.PI / 2,
};

type Token = { view: Container; label: Text };
type Npc = { token: Token; tile: { x: number; y: number } };

export interface Scene {
  /** Root to place in the stage; scale it to fit. */
  readonly root: Container;
  /** Canvas size in unscaled px for the room currently shown. */
  size(): { w: number; h: number };
  /** Brings the picture in line with the state. Returns true if the canvas size changed. */
  sync(state: GameState, opts?: { snap?: boolean }): boolean;
  /** Advances easing and pulses by `ms`; deterministic for a given sequence of calls. */
  advance(ms: number): void;
}

export function createScene(bp: GameState["blueprint"], tileSize: number): Scene {
  // Fail early on malformed grids rather than when the player first walks in.
  for (const p of bp.places) layoutPlace(p, tileSize);

  const root = new Container();
  const world = new Container();
  world.position.set(PAD, PAD);
  root.addChild(world);
  const room = new Container();
  const playerCast = bp.cast.find((c) => c.role === "player");
  const player = makeToken(
    tileSize,
    true,
    playerCast ? displayName(playerCast.characterId) : "You",
  );
  world.addChild(room, player.view);
  // The player is identified by colour and the facing arrow; only nearby NPCs get name labels.
  player.label.visible = false;
  const facingArrow = player.view.getChildByLabel("facing") as Container;

  let shownPlace: string | undefined;
  let worldW = tileSize;
  let worldH = tileSize;
  let target = { x: 0, y: 0 };
  let clock = 0;
  let exitGlows: Graphics[] = [];
  let objectViews: { clueId: string | undefined; view: Graphics }[] = [];
  let npcs: Npc[] = [];

  function placeLabel({ view, label }: Token): void {
    const cx = clampLabelX(view.x, label.width / 2, -PAD, worldW + PAD);
    label.x = cx - view.x;
    if (labelSide(view.y + PAD, tileSize, label.height) === "below") {
      label.anchor.set(0.5, 0);
      label.y = tileSize * 0.4;
    } else {
      label.anchor.set(0.5, 1);
      label.y = -tileSize * 0.4;
    }
  }

  function buildRoom(state: GameState): void {
    for (const child of room.removeChildren()) child.destroy({ children: true });
    exitGlows = [];
    objectViews = [];
    npcs = [];
    const place = placeOf(bp, state.placeId);
    if (!place) throw new Error(`unknown place ${state.placeId}`);
    const layout = layoutPlace(place, tileSize);
    worldW = Math.max(layout.size.w, tileSize);
    worldH = Math.max(layout.size.h, tileSize);

    const tiles = new Graphics();
    for (const t of layout.tiles) {
      tiles.rect(t.x, t.y, tileSize, tileSize).fill(TILE_COLORS[t.kind] ?? 0x555555);
    }
    room.addChild(tiles);

    for (const exit of place.exits) {
      const glow = new Graphics()
        .rect(exit.at.x * tileSize, exit.at.y * tileSize, tileSize, tileSize)
        .fill({ color: EXIT_COLOR, alpha: 0.3 })
        .stroke({ width: 2, color: EXIT_COLOR, alignment: 1 });
      exitGlows.push(glow);
      room.addChild(glow);
    }

    for (const o of bp.objects.filter((o) => o.placeId === place.placeId)) {
      const cx = (o.tile.x + 0.5) * tileSize;
      const cy = (o.tile.y + 0.5) * tileSize;
      const r = tileSize * 0.25;
      const view = new Graphics()
        .poly([cx, cy - r, cx + r, cy, cx, cy + r, cx - r, cy])
        .fill(0xe8c547);
      objectViews.push({ clueId: o.clueId, view });
      room.addChild(view);
    }

    for (const c of bp.cast) {
      if (c.role === "player" || c.placeId !== place.placeId) continue;
      const token = makeToken(tileSize, false, displayName(c.characterId));
      token.view.position.set((c.tile.x + 0.5) * tileSize, (c.tile.y + 0.5) * tileSize);
      placeLabel(token);
      npcs.push({ token, tile: { ...c.tile } });
      room.addChild(token.view);
    }
  }

  function sync(state: GameState, opts: { snap?: boolean } = {}): boolean {
    const before = { w: worldW, h: worldH };
    const changedRoom = shownPlace !== state.placeId;
    if (changedRoom) {
      buildRoom(state);
      shownPlace = state.placeId;
    }
    target = { x: (state.pos.x + 0.5) * tileSize, y: (state.pos.y + 0.5) * tileSize };
    if (changedRoom || opts.snap) player.view.position.set(target.x, target.y);
    facingArrow.rotation = FACING_ROTATION[state.facing];
    for (const o of objectViews) {
      o.view.alpha = o.clueId !== undefined && state.clues.includes(o.clueId) ? 0.3 : 1;
    }
    for (const n of npcs) n.token.label.visible = labelVisible(n.tile, state.pos);
    return before.w !== worldW || before.h !== worldH;
  }

  return {
    root,
    size: () => ({ w: worldW + PAD * 2, h: worldH + PAD * 2 }),
    sync,
    advance(ms) {
      for (const dt of chunkSteps(ms)) {
        player.view.x = easeToward(player.view.x, target.x, dt);
        player.view.y = easeToward(player.view.y, target.y, dt);
        clock += dt;
      }
      const pulse = 0.65 + 0.35 * Math.sin(clock / 330);
      for (const g of exitGlows) g.alpha = pulse;
    },
  };
}

function makeToken(tileSize: number, isPlayer: boolean, name?: string): Token {
  const view = new Container();
  view.addChild(
    new Graphics()
      .circle(0, 0, tileSize * 0.38)
      .fill(isPlayer ? 0x4fc3f7 : 0xb0b0c0)
      .stroke({ width: isPlayer ? 3 : 1, color: isPlayer ? 0xffffff : 0x222222 }),
  );
  if (isPlayer) {
    // Points right at rotation 0; the scene rotates it to the facing direction.
    const arrow = new Container({ label: "facing" });
    const r = tileSize * 0.38;
    arrow.addChild(
      new Graphics()
        .poly([r + 1, 0, r - 5, -5, r - 5, 5])
        .fill(0xffffff)
        .stroke({ width: 1, color: 0x111118 }),
    );
    view.addChild(arrow);
  }
  const label = new Text({
    text: name ?? "You",
    style: { fill: 0xffffff, fontSize: 10 },
  });
  view.addChild(label);
  return { view, label };
}
