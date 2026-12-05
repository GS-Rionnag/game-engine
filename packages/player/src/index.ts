import type { Blueprint } from "@ce/contracts";
import { Application, Container, Graphics, Text } from "pixi.js";
import { type Dir, layoutPlace, tryMove } from "./map";
import { installTestHook, type PlayerState } from "./test-hook";

export type { PlayerState };
export type PlayerHandle = { destroy(): void; state(): PlayerState };

const TILE_COLORS: Record<number, number> = { 0: 0x3b4a3a, 1: 0x2a2a35, 2: 0x6b5a2e };
const KEYS: Record<string, Dir> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

export async function mountPlayer(
  el: HTMLElement,
  bp: Blueprint,
  opts: { tileSize?: number } = {},
): Promise<PlayerHandle> {
  const tileSize = opts.tileSize ?? 32;
  const place = bp.places[0];
  if (!place) throw new Error("blueprint has no places");
  const layout = layoutPlace(place, tileSize);

  const app = new Application();
  await app.init({
    width: layout.size.w,
    height: layout.size.h,
    background: "#111118",
    antialias: true,
    autoStart: false,
  });
  el.appendChild(app.canvas);

  const world = new Container();
  app.stage.addChild(world);
  for (const t of layout.tiles) {
    world.addChild(
      new Graphics().rect(t.x, t.y, tileSize, tileSize).fill(TILE_COLORS[t.kind] ?? 0x555555),
    );
  }
  for (const o of bp.objects.filter((o) => o.placeId === place.placeId)) {
    const cx = (o.tile.x + 0.5) * tileSize;
    const cy = (o.tile.y + 0.5) * tileSize;
    const r = tileSize * 0.25;
    world.addChild(
      new Graphics().poly([cx, cy - r, cx + r, cy, cx, cy + r, cx - r, cy]).fill(0xe8c547),
    );
  }

  let tile = { x: 0, y: 0 };
  let playerView: Container | undefined;
  for (const c of bp.cast.filter((c) => c.placeId === place.placeId)) {
    const isPlayer = c.role === "player";
    const view = new Container();
    view.addChild(
      new Graphics()
        .circle(0, 0, tileSize * 0.38)
        .fill(isPlayer ? 0x4fc3f7 : 0xb0b0c0)
        .stroke({ width: isPlayer ? 3 : 1, color: isPlayer ? 0xffffff : 0x222222 }),
    );
    const label = new Text({
      text: c.characterId.split(".").pop() ?? c.characterId,
      style: { fill: 0xffffff, fontSize: 10 },
    });
    label.anchor.set(0.5, 1);
    label.y = -tileSize * 0.4;
    view.addChild(label);
    view.position.set((c.tile.x + 0.5) * tileSize, (c.tile.y + 0.5) * tileSize);
    world.addChild(view);
    if (isPlayer && !playerView) {
      playerView = view;
      tile = { ...c.tile };
    }
  }

  // The sprite eases toward the tile centre on the ticker; logical state moves instantly.
  app.ticker.add((t) => {
    if (!playerView) return;
    const k = Math.min(1, 0.03 * t.deltaMS);
    playerView.x += ((tile.x + 0.5) * tileSize - playerView.x) * k;
    playerView.y += ((tile.y + 0.5) * tileSize - playerView.y) * k;
  });

  const onKey = (e: KeyboardEvent) => {
    const dir = KEYS[e.key];
    if (!dir) return;
    e.preventDefault();
    tile = tryMove(place, tile, dir);
  };
  window.addEventListener("keydown", onKey);

  const state = (): PlayerState => ({
    placeId: place.placeId,
    player: { ...tile },
    ready: true,
  });
  let clock = performance.now();
  const uninstall = installTestHook({
    ready: true,
    state,
    step(ms) {
      clock += ms;
      app.ticker.update(clock);
    },
  });
  // Real-time rendering via rAF (ticker autoStart is off); step() drives it deterministically.
  let raf = 0;
  const loop = (now: number) => {
    clock = now;
    app.ticker.update(now);
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  app.ticker.update(clock);

  return {
    state,
    destroy() {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKey);
      uninstall();
      app.destroy({ removeView: true }, { children: true });
    },
  };
}
