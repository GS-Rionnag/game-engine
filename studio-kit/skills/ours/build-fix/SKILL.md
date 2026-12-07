---
name: build-fix
description: "Builder's playbook: read build_check diagnostics (tsc, lint, guard, bundler), fix the root cause with the smallest edit in the files the errors name, never hide an error, and know the usual traps of strict TypeScript and the pinned Phaser 4, PixiJS 8 and three.js r187 APIs."
---

# Build fix

You are ordered when the game's test build fails. You may write **only the files that an error in that build names**
(your MODULE section lists them). Your job is to make the build clean without changing what the game does.

## 1. Loop

1. `build_check` first. The build you were ordered for may already have moved on; work from what it says now.
2. Group the errors by file. Read each file around each error with `fs_read` (use `offset` to jump near the line).
3. Fix the **first** error of each file first: one root cause often produces many messages below it.
4. `build_check` again. Repeat until it passes or only errors outside your files remain.
5. You have at most 30 `build_check`s in a run. Batch several fixes between checks.

## 2. Reading a diagnostic

`build_check` prints one line per problem: `severity file:line:col [source rule-or-code] message`.

| Source | Means | Typical fix |
|---|---|---|
| `tsc` | a TypeScript type error (`2322`, `2532`, `2345` …) | fix the types or the code, see section 3 |
| `lint` | a sandbox rule (`no-network`, `no-nondeterminism` …) | replace the call as `ours/sandbox-rules` says |
| `guard` | an import or directive the build refuses | fix the import path or remove the directive |
| `esbuild` | the bundler could not parse or resolve | syntax error, missing export, wrong import name |
| `map` | a project file problem (type, size, path) | rename, move or shrink the file |
| `reader` | the build could not read a project file | rarely yours to fix: re-check the path, then report it |

`(project)` instead of a file means the problem is not in one file; report it.

## 3. Strict TypeScript (the usual errors)

The check is `strict` with `noUncheckedIndexedAccess`.

- **TS2532 / TS18048 "possibly undefined"** on `arr[i]` or `map[key]`: read it into a constant and guard it.
  `const tile = row[x]; if (tile === undefined) continue;` Do not sprinkle `!`.
- **TS2322 / TS2345 type mismatch:** make the value match the declared type, or widen the declaration if the design needs it.
  A literal union (`"idle" | "run"`) often needs `as const` on the object that holds it.
- **TS2339 "property does not exist":** often an engine API from another version (section 4), or a store field added in
  `update` but missing from the `Sim` type. Add it to the type and to `init`.
- **TS2307 / "Cannot find":** the build resolves `x`, `x.ts`, `x/index.ts` only, with exact letter case. Fix the relative
  path. A bare import must be one of the engine's kit modules (the message lists them).
- **TS7006 implicit any:** type the parameter.
- **TS2554 wrong argument count / TS2551 did you mean:** read the message; it usually names the fix.
- **Readonly errors:** checks and views get `Readonly<Sim>`; only `update` may write. If a view writes, move that write into
  `update`.

Never hide an error: `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `declare module` and `declare global` are refused by
the build. `as any` and `as unknown as T` compile but move the bug to run time; use them only for a true engine typing gap,
with a one-line comment why.

## 4. Pinned engine APIs

Code written from memory of older versions is the most common cause of a failing build.

- **PixiJS 8.23:** `new Graphics().rect(x, y, w, h).fill(color)` and `.stroke({ width, color })`; `circle`, `poly`,
  `roundRect` likewise. Not `beginFill` / `drawRect` / `lineStyle` / `endFill` (v7). Text is `new Text({ text, style })`.
  `app.screen.width`; `app.stage.addChild(...)`. The kit creates the `Application`; never call `app.init` or `app.start`.
- **Phaser 4.2:** the scene the template receives is a `Phaser.Scene`; objects come from `scene.add.*`. Phaser 4 removed and
  renamed several v3 APIs: read `phaser/v3-to-v4-migration` before guessing. Input plugins and the sound manager are off
  (input comes from the kit's actions; sound from `ce.sound`).
- **three.js r187:** import from `three` and `three/addons/...` (or `three/examples/jsm/...`). There is no `Geometry` class
  (use `BufferGeometry` and `setAttribute`). Never call `renderer.setAnimationLoop`.
- **Canvas:** the 2D context API is the DOM's; no engine.

`kit_list` shows the engine skills you may read with `kit_read`; read the one that covers the failing call.

## 5. Lint errors (sandbox rules)

| Rule | Typical cause | Fix |
|---|---|---|
| `no-nondeterminism` | `Math.random` in a view, `setTimeout` for a delay, `Date.now` | `ce.cosmetic.next()` in the view; a frame counter in the store; `ctx.frame` |
| `no-nondeterminism` (engine loop) | `setAnimationLoop`, `ticker.start`, `loop.wake` | delete it: the kit calls the draw hook every rendered frame |
| `no-network` / `no-cdn-url` | a loader with a URL, `fetch` | draw in code, or import a project file |
| `no-unknown-asset` | an import of a missing file, or a path string | import an existing file; never pass paths as strings |
| `no-ce-internal-import` | `../ce/world` | `import { ce } from "../ce"` |
| `no-global-write` / `no-prototype-write` | `window.game = ...`, extending `Array.prototype` | a module variable; a helper function |
| `no-eval` / `no-worker` | `new Function`, a `Worker` | plain code in the loop |

## 6. Rules of the fix

- **Smallest change that fixes the cause.** Keep the author's structure, names and behaviour. Do not refactor, restyle or
  "improve" code that compiles.
- **Never delete a feature to silence an error.** Removing a mechanic, a level or a check changes the game. If a fix needs a
  design decision, report it in `asks`.
- **Only your files.** A fix that needs a change in a file you may not write (another module, `src/ce/**`) goes in your
  report: name the file, the line and the change it needs.
- **Keep it replayable.** Do not move state out of the store, add randomness or read the clock to make an error go away.
- **Edit, don't rewrite.** Prefer `fs_edit` with exact old and new text; rewrite a whole file with `fs_write` only when it is
  small or mostly broken.
- Keep lines short (under about 120 characters): files are read by lines.

## 7. Report

`summary`: which errors you fixed and how (two or three sentences), and any error left that you could not fix, with the
file and why. Use `noop` only if `build_check` already passes; `decline` only if no error is in a file you may write.
