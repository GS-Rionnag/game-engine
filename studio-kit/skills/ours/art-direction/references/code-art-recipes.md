# Code-art recipes

Short, engine-specific patterns. Colours are 0xRRGGBB numbers for Phaser, Pixi and Three, and CSS strings for Canvas. Check
exact method names for your engine in its skill (`phaser/graphics-and-shapes`, `phaser/render-textures`, `pixijs`,
`three-core/threejs-geometry`, `three-core/threejs-materials`); the studio has no network.

Put the palette in one object:

```ts
export const COLORS = {
  ground: 0x1d2330, player: 0x5fc9a8, goal: 0xf2c14e, hazard: 0xe4572e, ink: 0x0e1118, text: 0xe8ecf4,
} as const;
const css = (n: number): string => `#${n.toString(16).padStart(6, "0")}`;
```

## Canvas 2D

```ts
export function drawPlayer(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, frame: number): void {
  const squash = 1 + 0.03 * Math.sin(frame * 0.07);        // breathing, from the frame number
  ctx.save();
  ctx.translate(x + size / 2, y + size);                   // feet
  ctx.scale(1 / squash, squash);
  ctx.fillStyle = css(COLORS.player);
  ctx.beginPath();
  ctx.roundRect(-size / 2, -size, size, size, size * 0.25);
  ctx.fill();
  ctx.fillStyle = css(COLORS.ink);                         // eyes
  ctx.fillRect(-size * 0.22, -size * 0.65, size * 0.12, size * 0.12);
  ctx.fillRect(size * 0.1, -size * 0.65, size * 0.12, size * 0.12);
  ctx.restore();
}

const SPIKE = new Path2D("M0 24 L8 0 L16 24 Z");            // SVG path data, no file needed
export function drawSpike(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = css(COLORS.hazard);
  ctx.fill(SPIKE);
  ctx.restore();
}

export function drawSky(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, "#0b1020");
  g.addColorStop(1, "#27324f");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}
```

Text drawn with `fillText` reaches the text log, so keep art free of text; the HUD owns text.

## Phaser

```ts
import type Phaser from "phaser";
export function makeCoinTexture(scene: Phaser.Scene, key: string, r: number): void {
  const g = scene.add.graphics();
  g.fillStyle(COLORS.goal, 1);
  g.fillCircle(r, r, r);
  g.lineStyle(2, COLORS.ink, 1);
  g.strokeCircle(r, r, r - 1);
  g.fillStyle(0xffffff, 0.35);
  g.fillCircle(r * 0.65, r * 0.65, r * 0.25);              // highlight
  g.generateTexture(key, r * 2, r * 2);
  g.destroy();                                             // the texture stays
}
```

Call texture makers from the scene's `create` (the coder's render module). Then use `scene.add.image(x, y, key)` and move
it in `draw`. A Graphics object that redraws every frame is expensive; prefer textures for anything that repeats.

## Pixi (v8)

```ts
import { Graphics } from "pixi.js";
export function drawGem(g: Graphics, size: number, frame: number): void {
  const pulse = 1 + 0.05 * Math.sin(frame * 0.1);
  const r = (size / 2) * pulse;
  g.clear();
  g.poly([0, -r, r, 0, 0, r, -r, 0]).fill(COLORS.goal).stroke({ width: 2, color: COLORS.ink });
}
```

For many copies, build one `Graphics`, convert it once to a texture with the renderer's `generateTexture`, and use sprites.
`Graphics.svg(markup)` parses simple SVG on the main thread (paths, rects, circles; no transforms or text).

## Three

```ts
import { BoxGeometry, ConeGeometry, Group, Mesh, MeshStandardMaterial } from "three";
const boxGeo = new BoxGeometry(1, 1, 1);
const coneGeo = new ConeGeometry(0.5, 1, 6);
const mat = (c: number) => new MeshStandardMaterial({ color: c, flatShading: true });
export function buildTree(): Group {
  const tree = new Group();
  const trunk = new Mesh(boxGeo, mat(0x6b4f2a));
  trunk.scale.set(0.3, 1, 0.3);
  trunk.position.y = 0.5;
  const crown = new Mesh(coneGeo, mat(0x2f8f4e));
  crown.scale.set(1.6, 1.8, 1.6);
  crown.position.y = 1.9;
  tree.add(trunk, crown);
  return tree;
}
```

Lit materials need lights in the scene (the template's `MeshBasicMaterial` ignores lights). Share geometry and materials;
instance many identical objects (`InstancedMesh`) rather than cloning hundreds of groups.

## Procedural variation without Math.random

```ts
import { ce } from "../ce";
const tint = (base: number): number => {
  const d = Math.floor(ce.cosmetic.next() * 24) - 12;       // cosmetic: render-only, outside the replay hash
  const ch = (v: number) => Math.max(0, Math.min(255, v + d));
  return (ch((base >> 16) & 255) << 16) | (ch((base >> 8) & 255) << 8) | ch(base & 255);
};
```

`ce.cosmetic.next()` is for drawing only. Variation that must be stable across frames (a tree's lean) is computed once at
create time and stored in the drawing module, or derived from an id: `hash(id) % n`.

## Motion cues from the frame number

| Cue | Formula (frame `f`, state `s`) |
|---|---|
| Idle breathing | `1 + 0.03 * sin(f * 0.07)` |
| Hit flash | tint white while `f < s.hitUntilFrame` |
| Landing squash | scale Y by `1 - 0.25 * max(0, 1 - (f - s.landFrame) / 8)` |
| Pickup pop | scale `1 + 0.5 * (1 - t)^2` over 12 frames |
| Blink for invulnerability | hide when `floor(f / 4) % 2 === 0` while `f < s.invulnUntilFrame` |
