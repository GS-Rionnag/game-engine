# Studio host (`src/studio/`, R2)

`runStudio()` composes one studio build for the desktop engine host and the dev CLI (`npm run studio:make`).

| File | What |
|---|---|
| `run-studio.ts` | The composition: project opener, journal, memo, MCP host, executor + Director runner, checks, engine files, the engine; new / remix / resume; GC; the board's play build. |
| `build-checks.ts` | `BuildChecks` over the build worker. Never throws: failures are failed `BuildResult`s with an engine code (escalated to the Director, never bounced to a bot). Writes passing dists. |
| `engine-files.ts` | The engine-file call sites, derived from the workbench: `game.write`, the seed, the world module, lore, `brief.md`/`game.json`. Idempotent. |
| `game-json.ts` | `game.json`'s record from the approved brief + design (+ remix lineage). |
| `project-files.ts` | Peek reads (live or journal-recorded versions only). |
| `make-script.ts` | The dev CLI's `StudioMakeScript`, its answers, and the driver (a budget pause stops the run). |
| `queue.ts` | The per-project serial queue (GC, engine files, dist writes, `writeHead`). |

**Rules.** One opener per game. GC runs only while no order runs (on open, at build end) and never removes a pinned
dist (`RunStudioOptions.pinnedDists`, the host's open play windows). An old journal (not a studio build, or another
kit template version) is refused with `UnsupportedBuildError`; the host ends it with `build.failed { reason:
"unsupported" }`.

**Privacy note (WT W0 row 7).** The `claude` CLI copies any tool result over its own size cap into
`<configDir>/projects/<cwd-slug>/tool-results/`, inside the user's account folder. Every `ce` tool caps its result at
24 KiB (R1), under that cap, so game files and dataset text are never copied there. Keep it so: a new tool must cap its
output the same way.
