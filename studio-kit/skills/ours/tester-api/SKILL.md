---
name: tester-api
description: "How the engine plays and proves a game: the kit's test API, the route replay, the no-input control run, the text capture and the fuzz. What a game must provide (entities, HUD, timers, level, events, checks, debug moves) so testers can read it and the proof can pass."
---

# Tester API

Every test build of a game carries the kit's **tester API**. The engine drives it to let a tester bot play, to prove the
game can be won, and to capture the text the player sees. The API itself is kit code: game code never touches it (the
build refuses any name like `__CE_TEST__`). Your job is to give it a game it can read and replay.

## 1. What the engine does with a game

1. **Play.** A tester bot plays through play tools. The game is paused between calls; time moves only when the tester
   steps it (60 frames is one second). Each call answers a state text built from the API (section 3).
2. **Record.** Every input is an event `{f, a, d}`: action `a` goes down (`d: true`) or up at the start of frame `f`. The
   first time the game is **won** by inputs alone, the engine freezes the route (seed, events, end frame, a state hash every
   60 frames).
3. **Prove.** In a fresh page the engine:
   - (a) **replays** the route from the same seed: it must win, at the same frame, with every 60-frame hash matching;
   - (b) runs a **control**: same seed, no inputs, same number of frames: it must **not** win;
   - (c) **captures** text: replays once more, drawing every frame, and logs every piece of text drawn.
4. **Fuzz.** Six seeds, 3,600 frames each, random holds of the game's actions, no drawing. A throw, a page error, a stuck
   step or a `NaN` in the state is a crash finding. A random win is a finding too: the game was too easy to win by accident.

A route that does not replay exactly fails the proof, however well the tester played. So determinism is not a style rule.

## 2. Determinism: what must replay

The state hash covers: the frame, every RNG state (the game's and each engine RNG the template seeds), the held actions,
won and lost, the template's engine bodies (pose, velocity) and **the whole sim store**. The same seed and the same
inputs must give the same hash at every checkpoint. That holds when:

- all state is in the store, changed only in `update` (view code reads it, never writes it);
- every random number in the sim comes from `ctx.rng` / `ce.rng`, and the view uses `ce.cosmetic` only;
- time is the frame number, never the wall clock;
- module-level variables that `update` reads are rebuilt from scratch in `init` (the kit calls `init` on every reset);
- nothing depends on whether a frame was drawn (most test runs never draw);
- engine bodies (physics) are rebuilt from the store when the game resets (the template's `reset` hook).

## 3. What the game provides

The template's `src/main.ts` passes these to `defineGame`. Missing optional hooks give the tester less to see.

| Hook | Shape | Notes |
|---|---|---|
| `init(rng)` | returns the store | plain JSON; the starting state for a seed |
| `update(s, input, ctx)` | changes `s` | the only place state changes |
| `entities(s)` | `{ id, type, x, y, w, h, vx?, vy?, z?, d? }[]` | the player has id `player` (or type `player`) and comes first |
| `hud(s)` | `{ [key]: string or number or boolean }` | at most 32 keys (40 characters), strings at most 80 |
| `timers(s)` | `{ id, nextChangeFrame }[]` | at most 32; **absolute** frames |
| `level(s)` | any JSON | defaults to `s.level`, else null |
| `investigate` | `teleport(s, id, x, y)`, `give(s, item, n)`, `setFlag(s, name, v)` | optional debug moves |

Details:

- **Entities** are boxes in world units (2D: x right, y down; 3D adds `z` and depth `d`). Ids (at most 40 characters) stay
  the same for the life of a thing; types are short words (`enemy`, `coin`, `door`). Only these fields: an extra field
  makes the tester's read fail. At most 1,000 are read.
- **HUD** holds every number the win depends on (`coins`, `lives`, `keys`, `wave`). If it matters to winning, it is here.
- **Timers** expose scheduled change. A hazard that toggles every 90 frames stores `nextToggleFrame` and lists
  `{ id: "spikes-1", nextChangeFrame: s.spikes.nextToggleFrame }`. Never "frames left": the tester computes
  `nextChangeFrame - frame` itself.
- **Store size.** The tester's state view and `level()` are capped at 64 KiB each; beyond that it sees a truncated stub.
  Keep the store compact: a tile map as an array of row strings, not an array of objects per tile.
- **Debug moves** help testers reach a state to inspect it. A missing one throws "not supported" (fine). Using any of them
  taints the session: a win after it is not proof until the tester resets. Make each move small and obvious:
  `teleport` moves an entity by id, `give` adds `n` of an item, `setFlag` sets one named flag.

## 4. Events

`ctx.emit(type, data?)` in `update` (or `ce.events.emit`) records something that happened at this frame. Testers see the
events since their last call, and findings cite them.

- `type` matches `^[a-z][a-z0-9.-]{0,31}$`. Reserved meanings: `win`, `lose`, `death`, `pickup`, `jump`, `land`,
  `checkpoint`, `level`. Add your own (`door.open`, `boss.phase`).
- `data` is JSON of at most 2 KiB: `{ item: "key", total: 2 }`. Emitting outside a tick throws.
- Emit on change, not every frame. A step reports at most 200 events; a flood hides the important ones.

## 5. Win and lose checks

`game.json` names the checks from the design: `winCheck` and optional `loseCheck`, each an exported pure function in a
`.ts` file under `src/` (by convention `src/game/rules.ts`, `won` and `lost`).

- Signature `(s: Readonly<Sim>) => boolean`. The kit calls it after every tick on a frozen copy of the store.
- Pure: no `ce.*`, no randomness, no time, no world lookups. A throw or a non-boolean counts as `false` and files a finding.
- The first tick where either check is true ends the run: `update` is never called again. Respawn, lives and "try again"
  belong inside the store; `lost` is only the final defeat.
- The no-input control run must not win. A game that is won by waiting still needs at least one input on the way.
- Not won at frame 0.

## 6. Text the player sees

Text reaches the capture log (and the Inspector) when it is drawn:

- Canvas text (`fillText`, `strokeText`) and engine text objects (Phaser and Pixi `Text`/`BitmapText`) are logged with their
  box. Three.js has no text object: draw text on a canvas texture and register each line with `ce.ui.text(id, text, box)`.
- A box that leaves the viewport is marked **clipped**; critics and the Inspector report clipped text. Keep text inside
  the screen with a margin.
- Text comes from `src/text/**` and world names from `ce.world.name(slug)`, so the Inspector can check it against the world.

## 7. Proof eligibility

A page stops being eligible for proof (for good, in that page) when game code restarts an engine loop
(`setAnimationLoop`, Phaser `loop.wake`, a Pixi `ticker.start`). A tester session also loses eligibility after a debug move
until it resets. Neither shows as a build error: the proof just never passes. Follow `ours/sandbox-rules`.

## 8. Readable source

Testers, builders and the Inspector read your files by lines. A line longer than about 20 KiB cannot be read whole. Keep
lines short; put tables and maps one row per line.

## 9. Checklist for a testable game

- The player entity is first, with id `player`.
- Every value the win depends on is in `hud`; every scheduled hazard is in `timers` as an absolute frame.
- `init` builds everything `update` uses; no hidden state survives a reset.
- The win needs inputs, cannot happen at frame 0 or by idling, and a deliberate route wins in a few thousand frames.
- Events mark the moments a tester needs: `pickup`, `death`, `checkpoint`, `level`, `win`.
- `build_check` is clean.
