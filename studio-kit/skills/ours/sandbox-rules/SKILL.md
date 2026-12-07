---
name: sandbox-rules
description: "The rules every game's code lives under: a sealed frame with no network, no eval, no workers and no wall clock; imports only from the engine kit and the project; the fixed 60 Hz loop owns the simulation. What the build refuses, why, and what to write instead."
---

# Sandbox rules

The game you write runs inside a sealed frame. It has no network, no other pages and no disk. The engine builds it with its
own bundler, type-checks it, and lints it; then a tester plays it frame by frame and the engine **replays** the winning
route to prove it. These rules keep a game buildable and replayable. Most are enforced by `build_check`: a broken rule is
an error with a rule id, the file and the line.

## 1. The frame

The game frame's content security policy is, in short:

- `default-src 'none'`: anything not listed below is blocked;
- scripts only from the game's own build, plus WebAssembly compilation for the kit's engines (no `eval`, no `new Function`);
- images, media, fonts and connections only to `blob:` and `data:` URLs, which the kit makes from bundled bytes: no host
  of any kind can be reached;
- no forms and no `<base>`.

The frame is also sandboxed to scripts only: no popups, no navigation, no pointer lock. The build's lint tells you early;
the frame is the real wall. Code that slips past the lint still fails when the game runs.

## 2. Refused code (lint rule ids)

| Rule | Refused | Write instead |
|---|---|---|
| `no-network` | `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `WebTransport`, `RTCPeerConnection`, `navigator.sendBeacon`, `importScripts` | static imports of project files (section 4) |
| `no-cdn-url` | any string with `http://`, `https://`, `ws://`, `ftp://` or a leading `//host` | a file under `assets/` or `sounds/`, imported |
| `no-eval` | `eval`, `Function(...)`, `.constructor(...)`, `import()` of a computed name | plain code; data tables instead of generated code |
| `no-worker` | `Worker`, `SharedWorker`, `navigator.serviceWorker`, `audioWorklet` and other worklets | do the work in `update`, spread over frames |
| `no-nondeterminism` | `Math.random`, `crypto.getRandomValues`, `crypto.randomUUID` | `ctx.rng` / `ce.rng`; `ce.cosmetic` in the view |
| `no-nondeterminism` | `Date.now`, `new Date()`, `performance.now` | `ctx.frame` / `ce.time.frame()` |
| `no-nondeterminism` | `requestAnimationFrame`, `setTimeout`, `setInterval`, engine loops | a frame count in the store; the draw hook |
| `no-ce-test` | any name like `__CE_TEST__` or `__CE_..._` | nothing: the tester bridge belongs to the engine |
| `no-global-write` | writing `window.x`, `globalThis.x`, `self.x`, or `window[expr]` | module variables or the sim store |
| `no-prototype-write` | `Array.prototype.x = ...`, `Object.setPrototypeOf` tricks | a plain helper function |
| `no-ce-internal-import` | importing `src/ce/<anything but index>` or a `ce:` module | `import { ce, defineGame } from "../ce"` |
| `no-unknown-asset` | importing an asset that does not exist; an asset path written as a string | a static import of an existing file |

Guard errors (source `guard`) refuse these outright: `declare module`, `declare global`, `/// <reference>`, `require`,
`@ts-ignore`, `@ts-expect-error` and `@ts-nocheck`. Fix the type error instead of hiding it.

## 3. The loop owns the simulation

The kit runs one fixed loop at 60 ticks a second. Each tick of frame `f`: inputs for `f` apply, then your `update(state,
input, ctx)`, then the engine's own step (physics, tweens), then the win and lose checks. Drawing happens separately and
only reads the state.

- **All game state lives in the store** your `init(rng)` returns: plain JSON (numbers, strings, booleans, arrays, plain
  objects). No classes, `Map`, `Set`, functions, `NaN` or `Infinity` in it.
- **Change the store only in `update`.** View code (`render/**`, `ui/**`, sound) reads the store and never writes it. A
  test build throws when the view writes the store.
- **Time is frames.** `ctx.frame` in `update`, `ce.time.frame()` elsewhere; `ce.time.dt` is `1/60`. A cooldown is an
  absolute frame stored in the state (`readyAt: ctx.frame + 30`), never a timer.
- **Randomness is seeded.** `ctx.rng` (or `ce.rng`) works only inside `init` and `update`; it is part of the replayed
  state. Purely visual randomness in the view uses `ce.cosmetic.next()`.
- **Never start an engine loop.** Not `renderer.setAnimationLoop`, not Phaser's `loop.wake/start/step`, not
  `game.step`, not a Pixi `ticker.start` or `app.start`. The kit has stopped them; restarting one is a no-op that makes the
  game **ineligible for proof** for the rest of the session. Per-frame drawing goes in the template's draw hook.
- **Once won or lost, the run is over.** The kit stops calling `update` after the first tick where the win or lose check
  is true. Lives, respawn and "try again" are states inside the store, not a lose.
- The page is muted and never drawn in most test runs. Nothing in the game may depend on drawing having happened.

## 4. Imports

- Relative imports stay inside the project: `./x`, `../game/sim`. They resolve to `x`, `x.ts` or `x/index.ts`. Letter case
  must match exactly.
- The kit's API is **only** `src/ce/index.ts`: `import { ce, defineGame, type InputView } from "../ce"`. Everything else
  under `src/ce/**` is engine-owned and read-only.
- Bare specifiers come only from your engine's kit:

| Engine | Allowed bare imports |
|---|---|
| phaser | `phaser` |
| pixi | `pixi.js`, `pixi.js/math-extras`, `pixi.js/advanced-blend-modes`, `@dimforge/rapier2d-compat` |
| three | `three`, `three/addons/<path>` (or `three/examples/jsm/<path>`) for the listed addons, `@dimforge/rapier3d-compat` |
| canvas | `planck` |

  The three.js addons available: `controls/OrbitControls.js`, `controls/MapControls.js`, `loaders/GLTFLoader.js`,
  `loaders/DRACOLoader.js`, `loaders/FontLoader.js`, `geometries/TextGeometry.js`, `postprocessing/EffectComposer.js`,
  `postprocessing/RenderPass.js`, `postprocessing/UnrealBloomPass.js`, `postprocessing/OutputPass.js`,
  `utils/BufferGeometryUtils.js`, `utils/SkeletonUtils.js`, `math/SimplexNoise.js`. `PointerLockControls` imports but
  cannot work (no pointer lock). `KTX2Loader` and anything under `libs/` are not available.
- Nothing else: no `node:` modules, no package you would install, no URL, no `data:` import, no `require`.

## 5. Files and assets

- Code is TypeScript (`.ts`). The build refuses `.js`, `.html`, `.css`, `.wasm` and other types under `src/`. Allowed:
  `src/**` `.ts .json .glsl .wgsl`; `assets/**` `.png .webp .jpg .jpeg .svg .glb .json .woff2`; `sounds/**` `.wav .mp3 .ogg .json`.
- Assets reach code only by a **static import**, usually through `src/assets/manifest.ts`:
  `import heroPng from "../../assets/hero.png";` (binary files arrive as bytes, `.svg`/`.glsl`/`.wgsl` as text, `.json`
  as data). Turn bytes into handles with `ce.assets.image(bytes, mime)`, `ce.assets.sound(bytes)` or
  `ce.assets.font(bytes, family)`; the kit waits for them before frame 0 and refuses calls after it.
- Art is drawn in code and sound is synthesised in code by default. Files are used only when the approved brief lists a
  file source and the file is already in the project.
- Never write `src/ce/**`, `game.json`, `brief.md`, `design.md` (unless you are the Designer), `lore/**`, `dist/**`,
  `assets/uploads/**`, `sounds/uploads/**` or the `CREDITS.json` files. The tools refuse them.

## 6. Types

The type check is strict, with `noUncheckedIndexedAccess`: `arr[i]` and `record[key]` are `T | undefined`. Handle the
`undefined` (`const e = list[i]; if (e === undefined) return;`) instead of asserting with `!` everywhere. The DOM types are
available; Node's are not.

## 7. Keep lines short

The file tools page by lines, and a single line longer than about 20 KiB cannot be read whole: the reader shows only its
start. Write source with ordinary short lines (under about 120 characters). Never put a big level map, a data table or an
SVG on one line: one row per line.

## 8. Before you finish

Run `build_check`. It builds what you see now (the committed files plus your staged changes) and lists errors with rule
ids. Fix every error in your own files. A warning is worth fixing when it is yours and cheap. If an error is in a file you
may not write, say so in your report instead of working around it.
