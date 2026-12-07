---
name: genre-3d-explore
description: "3D exploration and collect games on the Three.js engine: scale and speeds, camera and controls without pointer lock, simple collision, readable low-poly scenes, and win patterns."
---

# Genre: 3D explore

For first- or third-person games on the Three.js engine: walk a small space, find things, reach a place. Read
`ours/game-design-core` first. Keep scenes small, bright and low-poly (primitives drawn in code).

## Controls without pointer lock

The game runs in a sandboxed frame without pointer lock, and `update` sees only actions. So:

- Move and turn with keys: `forward`, `back`, `strafe-left`, `strafe-right`, `turn-left`, `turn-right` (and optional
  `look-up`, `look-down`, `interact`). Keyboard defaults: `KeyW` / `ArrowUp`, `KeyS`, `KeyA`, `KeyD`, `ArrowLeft`,
  `ArrowRight`, `KeyE`.
- No mouse look. Turn at 90 to 120 degrees per second (1.5 to 2 degrees per tick); store `yaw` in the sim.
- Third-person is easier to read and to test than first-person: a camera 4 to 6 u behind and 2 to 3 u above the player.

## Scale and numbers (1 unit = 1 meter)

The starter Three template lays its flat sim field (x right, y down, 640 x 360) on the ground plane and uses unlit
`MeshBasicMaterial`. You may keep that scale (scale the numbers below to match) or switch to meters; state which in
`design.md`, and use lit materials plus lights if you want shading.

| Name | Value |
|---|---|
| Eye height (first person) | 1.6 |
| Walk speed | 3 to 5 u/s (0.05 to 0.08 u/tick) |
| Turn speed | 100 degrees per second |
| Player radius | 0.4 |
| Camera field of view | 70 to 80 degrees |
| Interaction range | 1.5 u |
| World size | 30 x 30 u or smaller for a short game |

## Collision

Do it in the sim with a 2D top-view approximation: the player is a circle (radius 0.4) on the ground plane, obstacles are
axis-aligned boxes. Move on X then Z and push out of overlaps (as in `ours/genre-top-down`). Gravity and jumping are optional;
if present, a single ground height is enough. Engine physics (`rapier3d`) is only for bodies that must tumble (read
`ours/genre-physics`); exploration games use `physics: none`.

## Scene readability

- A bright sky colour or light fog (`near` 20, `far` 60) hides the edge of the world. Dark scenes make screenshots useless to
  the critics.
- Use landmarks: a tall tower, a coloured pillar, a glowing goal. The player should see the goal from the start.
- Light with one directional light plus an ambient light. Skip shadows unless the brief needs them.
- Flat or lightly shaded primitives (boxes, spheres, cones, cylinders) with a palette of 5 to 8 colours. Group many identical
  objects with instancing; read `ours/perf-budget`.
- Add a compass or a goal marker in the HUD (drawn with canvas `fillText` on the template's HUD texture, as `src/ui/hud.ts` does) so the player is not lost.
- No head bob and no screen shake by default (motion sickness); offer them only as options.

## State the testers read

```ts
type Sim = {
  player: { x: number; z: number; yaw: number; y: number };
  items: { id: string; x: number; z: number; taken: boolean }[];
  obstacles: { x: number; z: number; w: number; d: number }[];
  collected: number; total: number; reached: boolean;
};
```

`entities` returns boxes in ground-plane (top-view) coordinates, as the Three template documents, with the player first. `hud`
returns `collected`, `total`, `yaw` (degrees) and the goal's bearing if there is one.

## Win and lose

Win: `collected >= total`, or the player is within 1.5 u of the beacon. Lose: usually none; a timer or hazard zones if the brief
needs pressure. A tester navigates by state text, so give it numbers it can use: the distance and bearing to the next goal.

## Pitfalls

- A world so large that a route takes minutes. Keep a winning route under 90 seconds for short games.
- Turning that is too fast to aim at a target: test 100 degrees per second.
- Z-fighting and flicker from coplanar surfaces; offset by 0.01.
- Using `Math.random` for placement: use `ctx.rng` in `init`.
- Setting up your own render loop (`setAnimationLoop`): the kit owns it; draw in `view.scene.draw`.
- Unlit black meshes (a material that ignores lights, or no lights at all).
