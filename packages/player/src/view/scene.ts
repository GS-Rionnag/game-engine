import { Container, Graphics, Text } from "pixi.js";
import type { GameState } from "../core";
import { placeOf } from "../core/state";
import { type Dir, layoutPlace } from "../map";
import { chunkSteps, clampLabelX, easeToward, labelSide } from "../sim";
import { labelVisible } from "./labels";
import { nameIn } from "./names";
import { DEFAULT_PALETTE, type Palette } from "./palette";

/** Padding (px) around the world so edge tokens and labels never clip. */
const PAD = 14;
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
  /** Recolours the picture in place (room, tokens, labels) without losing positions or state. */
  setPalette(palette: Palette): void;
}

export function createScene(
  bp: GameState["blueprint"],
  tileSize: number,
  initial: Palette = DEFAULT_PALETTE,
): Scene {
  let palette = initial;
  // Fail early on malformed grids rather than when the player first walks in.
  for (const p of bp.places) layoutPlace(p, tileSize);

  const root = new Container();
  const world = new Container();
  world.position.set(PAD, PAD);
  root.addChild(world);
  const room = new Container();
  const playerCast = bp.cast.find((c) => c.role === "player");
  const playerName = playerCast ? nameIn(bp, playerCast.characterId) : "You";
  let player = makeToken(tileSize, true, palette, playerName);
  world.addChild(room, player.view);
  // The player is identified by colour and the facing arrow; only nearby NPCs get name labels.
  player.label.visible = false;
  let facingArrow = player.view.getChildByLabel("facing") as Container;

  let shownPlace: string | undefined;
  let worldW = tileSize;
  let worldH = tileSize;
  let target = { x: 0, y: 0 };
  let clock = 0;
  let exitGlows: Graphics[] = [];
  let objectViews: { clueId: string | undefined; view: Graphics }[] = [];
  let npcs: Npc[] = [];
  let lastState: GameState | undefined;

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
      tiles.rect(t.x, t.y, tileSize, tileSize).fill(tileColor(palette, t.kind));
    }
    room.addChild(tiles);

    for (const exit of place.exits) {
      const glow = new Graphics()
        .rect(exit.at.x * tileSize, exit.at.y * tileSize, tileSize, tileSize)
        .fill({ color: palette.exit, alpha: 0.3 })
        .stroke({ width: 2, color: palette.exit, alignment: 1 });
      exitGlows.push(glow);
      room.addChild(glow);
    }

    for (const o of bp.objects.filter((o) => o.placeId === place.placeId)) {
      const cx = (o.tile.x + 0.5) * tileSize;
      const cy = (o.tile.y + 0.5) * tileSize;
      const r = tileSize * 0.25;
      const view = new Graphics()
        .poly([cx, cy - r, cx + r, cy, cx, cy + r, cx - r, cy])
        .fill(palette.object);
      objectViews.push({ clueId: o.clueId, view });
      room.addChild(view);
    }

    for (const c of bp.cast) {
      if (c.role === "player" || c.placeId !== place.placeId) continue;
      const token = makeToken(tileSize, false, palette, nameIn(bp, c.characterId));
      token.view.position.set((c.tile.x + 0.5) * tileSize, (c.tile.y + 0.5) * tileSize);
      placeLabel(token);
      npcs.push({ token, tile: { ...c.tile } });
      room.addChild(token.view);
    }
  }

  function sync(state: GameState, opts: { snap?: boolean } = {}): boolean {
    lastState = state;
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

  function setPalette(next: Palette): void {
    palette = next;
    const old = player;
    player = makeToken(tileSize, true, palette, playerName);
    player.view.position.copyFrom(old.view.position);
    player.label.visible = false;
    facingArrow = player.view.getChildByLabel("facing") as Container;
    world.addChild(player.view);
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

function tileColor(palette: Palette, kind: number): number {
  switch (kind) {
    case 0:
      return palette.floor;
    case 1:
      return palette.wall;
    case 2:
      return palette.door;
    case 3:
      return palette.rug;
    default:
      return palette.wall;
  }
}

function makeToken(tileSize: number, isPlayer: boolean, palette: Palette, name?: string): Token {
  const view = new Container();
  view.addChild(
    new Graphics()
      .circle(0, 0, tileSize * 0.38)
      .fill(isPlayer ? palette.player : palette.npc)
      .stroke({
        width: isPlayer ? 3 : 1,
        color: isPlayer ? palette.playerRing : palette.npcRing,
      }),
  );
  if (isPlayer) {
    // Points right at rotation 0; the scene rotates it to the facing direction.
    const arrow = new Container({ label: "facing" });
    const r = tileSize * 0.38;
    arrow.addChild(
      new Graphics()
        .poly([r + 1, 0, r - 5, -5, r - 5, 5])
        .fill(palette.playerRing)
        .stroke({ width: 1, color: palette.background }),
    );
    view.addChild(arrow);
  }
  const label = new Text({
    text: name ?? "You",
    style: { fill: palette.label, fontSize: 10 },
  });
  view.addChild(label);
  return { view, label };
}
