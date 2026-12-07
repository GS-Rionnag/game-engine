---
name: perf-budget
description: "Coder's performance budget for games in the studio's sandbox: frame cost per tick, state size limits, entity counts, draw-call and texture habits for Phaser, Pixi, Three and Canvas, and asset size caps."
---

# Performance budget

A game must run at 60 frames per second on a modest laptop and replay exactly. Keep these budgets and habits. The testers
also run the game headless thousands of frames at a time (the engine's proof and fuzz), so a slow `update` slows the build.

## Budgets

| Item | Budget |
|---|---|
| Whole frame (sim + render) | 16 ms; aim for 8 ms or less on a normal laptop |
| `update` per tick | 2 ms or less (it can run several times per displayed frame to catch up) |
| Ticks per displayed frame | the kit runs at most 5 and drops older backlog; a stalled tab does not fast-forward |
| Sim state size | tens of KiB at most; the testers snapshot it (the snapshot caps at 64 KiB) |
| State depth | at most 64 levels; numbers finite; plain JSON only |
| Live entities | below 500 for 2D, below 200 draw calls for 3D |
| Game events | a payload of at most 2 KiB each; do not emit events every tick |
| Bundled assets | at most about 24 MiB in total; at most 10 asset files per Artist order |
| One source file | stay far below 512 KiB; keep lines short |

## Sim habits

- Do small, bounded work per tick. No unbounded loops, no search over the whole world every tick. Cap live lists (bullets,
  particles in the sim, spawned hazards).
- Avoid allocations in hot loops: reuse objects, update fields in place, remove items by swapping with the last element or by
  building one new filtered list per tick (not per item).
- Spatial grids beat all-pairs checks above about 50 objects.
- Precompute once in `init`: tile grids, path tables, level data parsed from strings.
- Keep derived data out of the state (it must be hashed and copied): compute it where it is used.
- No timers or loops outside `update`. No `JSON.stringify` of the whole state per tick.

## Render habits (all engines)

- Draw static things once: backgrounds, tile layers, UI panels. Cache them as a texture or an offscreen canvas.
- Move display objects; do not recreate them each frame. Pool the ones that appear and disappear (bullets, particles).
- Update an object only when its value changed (compare to the last drawn value).
- Text is costly to rebuild. Change a text object's string only when the string changes.
- Keep canvas and render sizes to the viewport; do not draw at 4x when the game's viewport is small.
- Shadows, blur filters and full-screen post effects are expensive; use at most one, and only if the brief needs it.

## By engine

- **Canvas 2D:** batch fills by colour; avoid `shadowBlur`; clear once; use `Path2D` for repeated outlines; use an
  offscreen canvas for static layers; round pixel positions for crisp, cheaper draws.
- **Phaser:** a `Graphics` object that redraws every frame is expensive; prefer generated textures and sprites. Use groups
  and pools; limit physics bodies (hundreds, not thousands); see the `phaser/*` skills for particles and tilemaps.
- **Pixi:** use sprites sharing one texture or spritesheet to batch; use `ParticleContainer` for many similar particles;
  avoid redrawing `Graphics` every frame for static shapes; cache with `cacheAsTexture` where the pixi skill says it fits.
- **Three:** keep draw calls low: share geometries and materials, use `InstancedMesh` for repeated objects, merge static
  geometry. Prefer `MeshBasicMaterial` or `MeshLambertMaterial` over physical materials; one directional light plus ambient;
  skip shadows unless needed; cap the pixel ratio at 2; dispose of geometries and textures you stop using.

## Measure before you fix

You cannot see a profiler. Use `build_check` for errors, count objects in your head, and read the tester's `performance`
findings: they report frame anomalies and huge entity counts. If a finding says the game is slow, look first for allocation in
`update`, redrawing a `Graphics` or text every frame, too many live objects, and unbounded lists.

## Pitfalls

- Pushing to arrays that never shrink (bullets, particles, floating text).
- Rebuilding the whole display list every frame.
- Large images when a shape would do; the bundle has a cap.
- A sim that does work proportional to the number of frames played so far (history arrays, ever-growing logs). Cap them.
