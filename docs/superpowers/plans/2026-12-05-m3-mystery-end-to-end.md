# M3 Mystery End-to-End Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In the app, a prompt like "a detective game where someone stole the town's bottled storm" → setup questions → answers → agents build a Mystery from the Tamsin world → deterministic canon + solvability checks pass → the game plays in the frame: walk between rooms, talk to characters (dialogue in their voice), inspect objects, collect clues, accuse, win or lose.

**Architecture:** Agents never write tile grids or whole blueprints. Each stage emits a small object-rooted JSON: Lorekeeper → a *selection* of world facts; Designer → an *abstract design* (rooms, who/what is where, the mystery logic); Writer → dialogue graphs. Deterministic code (Builder) turns these into a `Blueprint` (generating tile grids from room sizes), then the Tester (using the player's DOM-free core in Node) and the canon checker validate it; failures route back to the responsible stage once. The player splits into a pure core (state + reducer) and a Pixi/DOM view.

**Tech Stack:** as before. XState v5 for the pipeline.

**Spec:** design §2.1 (canon contract), §5.3 (Mystery), §8 (blueprint), §9 (pipeline, events). Milestone-review inputs: `docs/superpowers/progress.md` (M0–M1 review bullets 1–6).

## Global Constraints

- All earlier Global Constraints apply. Contracts change **additively** only.
- Every agent stage output schema has an object root and passes `toCliJsonSchema`. No tuples, no records.
- Every stage call has a `timeoutMs` (Director/Lorekeeper 90 s, Designer/Writer 180 s) and an explicit model (default `sonnet`; Lorekeeper may use `haiku`).
- Worlds are read through `@ce/world` only. The engine host receives the worlds directory from main (`CE_WORLDS_DIR`/fork arg), never guesses paths.
- A build that fails a check after one repair round ends in `build.failed` with a readable reason; it never hands the player an invalid blueprint.
- Mystery v1 shape: 2–4 rooms (places), 1 player character, 3–4 suspects (one culprit), 0–3 witnesses, 3–6 clues, every clue reachable, the clue set implies the culprit uniquely.

## Review Focus

1. **Unsolvable mystery** (clue unreachable, culprit not implied, accuse option missing) → Tester fails it → repair → or `build.failed {reason:"unsolvable"}`. Task 9 tests.
2. **Non-world entity** in any stage output (e.g. `char.white-knight`) → canon check error → repair. Task 10 tests.
3. **Fact line without a valid citation** → canon error. Task 10.
4. **User answers then cancels mid-build / closes the app** → builds abort, no orphan CLI processes, no half-saved game. Task 12 e2e.
5. **Player edge cases**: walking through an exit into another room and back; talking to the same character twice (dialogue restarts at start or continues per graph); accusing before collecting clues (allowed — lose if wrong). Task 2 tests.

---

### Task 1: Contract additions

**Files:** `packages/contracts/src/{ipc,events,stages}.ts` (+ index, tests).
- Move `DirectorOutput` from engine into contracts `stages.ts`; add `LorekeeperOutput`, `DesignerOutput`, `WriterOutput` (shapes in Tasks 5–7) there too, so the UI can render stage outputs typed.
- `StartBuildRequest` gains `worldId: string` (default "tamsin" in UI).
- New IPC: `submitAnswers: "ce:submit-answers"` with `SubmitAnswersRequest { buildId; answers: { questionId; answer }[] }`.
- Events: add `build.awaiting-answers { questions }`; `build.completed` gains optional `blueprint: Blueprint`; `build.failed.reason` becomes an enum (`cancelled | engine-crashed | rate-limited | not-installed | not-signed-in | timeout | bad-output | unsolvable | canon | exited`).
- [ ] Tests for each addition; commit.

### Task 2: Player core (DOM-free)

**Files:** `packages/player/src/core/{state,reducer,conditions,dialogue,solver}.ts`, tests.
- `createGame(bp: Blueprint): GameState` — current place, player tile, collected clues, variables, active dialogue, outcome (`playing | won | lost`).
- `dispatch(state, action): GameState` — actions: `move(dir)`, `interact()` (adjacent character → start dialogue; adjacent object → inspect/collect, may give clue), `choose(index)`, `advance()`, `accuse(characterId)`, `useExit()` (standing on an exit tile).
- Conditions/effects per contracts; dialogue follows `next`/choices, respects `requires`, applies `effects`.
- `solve(bp): { solvable: boolean; reasons: string[]; path?: Action[] }` — BFS over rooms/tiles to reach every clue source and the accuse action; checks culprit is implied by collected clues (clue.implies === culprit for ≥ 1 clue, and no clue implies an innocent uniquely).
- [ ] Tests: Review Focus #5 cases, a tiny 2-room fixture; `solve` on the contracts fixture; deterministic.

### Task 3: Player view on the core

**Files:** `packages/player/src/{index,view/*}.ts` — Pixi renders the core state (multiple rooms, exits highlighted); a DOM overlay inside the frame for dialogue box (speaker name, line, choices with number keys), clue notebook (toggle `C`), accuse panel (`A`, lists suspects), win/lose screen. Keyboard: arrows move, `E`/Space interact. Keeps `window.__GAME__` (now exposes core state + `dispatch`).
- [ ] Verify in harness with a richer fixture (Task 2's 2-room mystery); commit.

### Task 4: Engine stage registry + pipeline shape

**Files:** `packages/engine/src/stages/registry.ts`, `pipeline/{machine,run-build}.ts`, `apps/desktop/vite.main.config.ts`, `apps/desktop/src/main/engine-host*.ts`.
- Registry: `{ id, instructions (string), output schema, model, timeoutMs }` per stage; instructions loaded via `?raw` imports (Vite) with a Node fallback, replacing the regex plugin.
- Machine: `director → awaitingAnswers → lorekeeper → designer → writer → builder → checks (tester ∥ canon) → (repair once) → done | failed`, all cancellable. Stage id flows into every provider event.
- `runBuild` takes `world: WorldPack`; answers arrive via `submitAnswers(buildId, answers)` on a build handle.
- Engine host: receives worlds dir; loads packs via `@ce/world`; handles `submitAnswers`; **exits after shutdown**.
- [ ] Tests with fake stages; commit.

### Task 5: Lorekeeper stage

`LorekeeperOutput { characters: { id: FactId; why }[] (4–8), places: { id; why }[] (2–4), objects: { id; why }[] (2–8), rules: { id; why }[] (0–5) }`. Input: world summary + prompt + answers. Post-validate ids exist (one retry with errors). Model haiku/medium-sized prompt.
- [ ] Fake-provider tests + one live call; commit.

### Task 6: Designer stage + layout builder

`DesignerOutput { title; logline; playerCharacter: FactId; rooms: { placeId; width (6–14); height (5–10); exits: { toPlaceId; side: "north"|"south"|"east"|"west" }[] }[]; cast: { characterId; role; placeId; x; y; behavior }[]; objects: { objectId; placeId; x; y; interaction; clueId? }[]; mystery: { culpritId; motive; clues: { id; text; foundAt: { objectId?; characterId? }; implies: FactId; provenance } [] }; provenance notes }`.
- `layoutRooms(design) → BlueprintPlace[]`: walls on borders, floor inside, exit door tiles centred on the given side, clamps positions to floor, resolves overlaps by nudging.
- [ ] Tests for layout; live call; commit.

### Task 7: Writer stage

`WriterOutput { dialogue: DialogueGraph[] }` — one graph per cast member except the player: 3–8 nodes, in the character's speech style (diction, catchphrases, sample lines as style references), every fact line cites ids, clue-giving nodes apply `giveClue` effects matching Designer clue ids. Input: design + selected characters' full records.
- [ ] Fake tests + live call; commit.

### Task 8: Builder

`buildBlueprint(world, director, answers, selection, design, writing) → Blueprint` — pure code: assemble, add provenance (canon facts / invented notes), logic.winWhen (`accused culprit`), validate with `Blueprint.parse`; returns errors instead of throwing.
- [ ] Tests with hand-made stage outputs; commit.

### Task 9: Tester

`testBlueprint(bp) → { ok; reasons[] }` using player `solve`, plus dialogue graph integrity (start exists, next/choice targets exist, every `giveClue` id exists). Emits `test.result`.
- [ ] Tests incl. Review Focus #1; commit.

### Task 10: Canon checker (deterministic)

`checkCanon(bp, world) → CanonIssue[]` per spec §2.1 rules 1, 2, 4: every id exists; cast characters/places/objects from the pack; fact lines cite valid ids; hazards/abilities don't contradict rules (v1: rule ids referenced must exist; character abilities used must be in their record — warning if not). Emits `canon.issue`/`canon.passed`.
- [ ] Tests incl. Review Focus #2/#3; commit.

### Task 11: Repair loop + game save

Issues route to the responsible stage (tester → designer; canon dialogue → writer; canon cast/objects → designer) with the issue list appended to its prompt; max 1 repair round. On success save `games/<worldId>/<gameId>/{blueprint.json,build-log.jsonl,report.json}` under userData; `build.completed` carries the blueprint.
- [ ] Tests with fake provider producing a fixable issue; commit.

### Task 12: Desktop flow

Skeleton screen grows into: prompt → questions with answers → Submit → live stage list (each stage: running/done/failed, live line) → on completion, PlayerFrame loads the produced blueprint full-width with a "Back" button. E2E with fake-claude fixtures per stage (fixture chosen by stage via a FAKE_CLAUDE_FIXTURE_DIR + stage hint in the system prompt), plus Review Focus #4.
- [ ] E2E green; live run with real Claude recorded (screenshots); commit.
