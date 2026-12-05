import type { Blueprint } from "@ce/contracts";
import { Application, Container, Graphics, Text } from "pixi.js";
import { type Dir, layoutPlace, tryMove } from "./map";
import { chunkSteps, clampLabelX, easeToward, fitScale, labelSide } from "./sim";
import { installTestHook, type PlayerState } from "./test-hook";

export type { PlayerState };
export type PlayerHandle = { destroy(): void; state(): PlayerState };

/** Padding (px) around the world so edge tokens and labels never clip. */
const PAD = 14;
const TILE_COLORS: Record<number, number> = { 0: 0x3b4a3a, 1: 0x2a2a35, 2: 0x6b5a2e };
const KEYS: Record<string, Dir> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

type Token = { view: Container; label: Text };

export async function mountPlayer(
  el: HTMLElement,
  bp: Blueprint,
  opts: { tileSize?: number } = {},
): Promise<PlayerHandle> {
  const tileSize = opts.tileSize ?? 32;
  const place = bp.places[0];
  if (!place) throw new Error("blueprint has no places");
  const layout = layoutPlace(place, tileSize);
  // Empty tile grids must not produce a 0x0 canvas.
  const worldW = Math.max(layout.size.w, tileSize);
  const worldH = Math.max(layout.size.h, tileSize);
  const totalW = worldW + PAD * 2;
  const totalH = worldH + PAD * 2;

  const cleanups: (() => void)[] = [];
  let destroyed = false;
  const app = new Application();
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    for (const fn of cleanups.splice(0).reverse()) {
      try {
        fn();
      } catch {
        // keep tearing down
      }
    }
  };

  try {
    await app.init({
      width: totalW,
      height: totalH,
      background: "#111118",
      antialias: true,
      autoStart: false,
      resolution: window.devicePixelRatio || 1,
      autoDensity: true,
    });
    cleanups.push(() => {
      const gl = (app.renderer as { gl?: WebGLRenderingContext }).gl;
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      app.destroy({ removeView: true }, { children: true, texture: true });
    });
    app.ticker.minFPS = 0;
    app.ticker.stop();
    const prevTabIndex = el.getAttribute("tabindex");
    el.tabIndex = 0;
    el.style.outline = "none";
    cleanups.push(() => {
      if (prevTabIndex === null) el.removeAttribute("tabindex");
      else el.setAttribute("tabindex", prevTabIndex);
    });
    el.appendChild(app.canvas);

    const scaled = new Container();
    const world = new Container();
    world.position.set(PAD, PAD);
    scaled.addChild(world);
    app.stage.addChild(scaled);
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
    let player: Token | undefined;
    const placeLabel = ({ view, label }: Token) => {
      const cx = clampLabelX(view.x, label.width / 2, -PAD, worldW + PAD);
      label.x = cx - view.x;
      if (labelSide(view.y + PAD, tileSize, label.height) === "below") {
        label.anchor.set(0.5, 0);
        label.y = tileSize * 0.4;
      } else {
        label.anchor.set(0.5, 1);
        label.y = -tileSize * 0.4;
      }
    };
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
      view.addChild(label);
      view.position.set((c.tile.x + 0.5) * tileSize, (c.tile.y + 0.5) * tileSize);
      world.addChild(view);
      const token = { view, label };
      placeLabel(token);
      if (isPlayer && !player) {
        player = token;
        tile = { ...c.tile };
      }
    }

    // Fixed-timestep simulation, separate from rendering. The sprite eases toward the tile
    // centre; logical state moves instantly.
    const advance = (ms: number) => {
      if (!player) return;
      const { view } = player;
      for (const dt of chunkSteps(ms)) {
        view.x = easeToward(view.x, (tile.x + 0.5) * tileSize, dt);
        view.y = easeToward(view.y, (tile.y + 0.5) * tileSize, dt);
      }
      placeLabel(player);
    };

    const fit = () => {
      const s = fitScale(totalW, totalH, el.clientWidth, el.clientHeight);
      scaled.scale.set(s);
      app.renderer.resize(totalW * s, totalH * s);
      app.render();
    };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    cleanups.push(() => ro.disconnect());

    const onKey = (e: KeyboardEvent) => {
      const dir = KEYS[e.key];
      if (!dir) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented) return;
      const t = e.target;
      if (
        t instanceof HTMLElement &&
        (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
      ) {
        return;
      }
      e.preventDefault();
      tile = tryMove(place, tile, dir);
    };
    el.addEventListener("keydown", onKey);
    cleanups.push(() => el.removeEventListener("keydown", onKey));
    el.focus({ preventScroll: true });

    const state = (): PlayerState => ({
      placeId: place.placeId,
      player: { ...tile },
      ready: true,
    });
    // After the first step() call the real-time loop stops advancing the simulation, so
    // stepping is exact and unaffected by rAF timing. Rendering continues.
    let manual = false;
    cleanups.push(
      installTestHook({
        ready: true,
        state,
        step(ms) {
          manual = true;
          advance(ms);
          app.render();
        },
      }),
    );
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(now - last, 100);
      last = now;
      if (!manual) advance(dt);
      app.render();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    cleanups.push(() => cancelAnimationFrame(raf));
    fit();

    return { state, destroy };
  } catch (err) {
    destroy();
    throw err;
  }
}
