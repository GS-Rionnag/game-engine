# Handoff — start here (2026-12-06, late: M12 The Studio)

Read this, then `AGENTS.md`, then `docs/superpowers/orchestration.md`.

## Your role: orchestrator only
The owner's rule: **split the work into small work orders and have agents do all of it. The orchestrator never writes
product code itself.** It plans waves, writes work-order briefs (template in orchestration.md §5), dispatches agents
(model/effort per the plan), sends every result to a fresh reviewer, reruns `npm run check` / `npm run e2e` itself before
trusting a "done", commits with explicit paths, and updates `progress.md`. Create `.claude/orchestrating` while
orchestrating (it skips the Stop hook) and remove it at the end. Work orders ≤ ~5 files; ≤ 3 writers at once; never two
agents on the same files.

## What changed (2026-12-06)
The owner rejected fixed game types. **Bots now write real game code, any genre, real-time and 3D included, in the
engine the user picks** (Phaser, PixiJS, Three.js, Canvas). The Director asks question rounds and gets a one-page brief
approved before anything is built. All M11 mystery-shaped work stopped; the old fixed pipeline, blueprint and player get
deleted.
- Spec (approved, incl. every [C] call): `docs/superpowers/specs/2026-12-06-studio-any-game-design.md` (rev. 3).
- Plan: `docs/superpowers/plans/2026-12-06-m12-studio.md` — execute it in its stated order.
- Studio-kit research: `docs/superpowers/research/2026-12-06-studio-kit-skills-mcps.md`.
- The Burrow spec (`specs/2026-12-06-burrow-design.md`) still holds for the engine core and UI basics where rev. 3 doesn't
  replace it. The M10 plan (settings + accounts) continues as Phase 0b.

## What exists (master, all green: check 2451 tests; e2e 10/10 on the last app-facing merge)
Burrow engine core (journal, orders, scheduler, quota, retry, watchdog, resume + kill-9 proof, PID ledger, mail,
consult, Director runner + lookups, engine hooks), the provider with bot-run flags, accounts store + secrets, the bot
catalogue/schemas/to-patch (mystery-shaped: Phase X deletes or replaces them), the deterministic blueprint playtest
(deleted in X), the dataset + canon v2, the Burrow UI building blocks. The fixed mystery pipeline still builds and plays
games until Phase X deletes it.

Uncommitted work in worktrees (see plan Phase 0 / R / U): B2c4 PID tune (done, unreviewed), B6-1 fake CLI v2 (rejected:
one fault), D6b Burrow screen (rejected: layout).

## Run it
- `npm run dev` is for the human only. Agents use `npm run dev:hidden` (CDP 127.0.0.1:9222) or `npm run e2e`. **Never open a
  visible window or steal focus** — the owner games fullscreen. Kill only process trees you started. The app takes a
  single-instance lock: only one e2e/dev:hidden at a time on the machine; the orchestrator runs e2e alone.
- `npm run check` · `npm run test-storybook` · `npm run e2e` · `npm run storybook`.
- Real CLI runs use `CLAUDE_CONFIG_DIR=%USERPROFILE%\.claude_work`.

## Rules that bit us
- **Disk:** C: filled to 0 bytes on 2026-12-06 (≈ 99 worktrees × ~480 MB node_modules) and T3 killed delegates with
  SQLITE_FULL. Keep ≥ 10 GB free (`df -h /c`), ≤ 3 writers, remove a worktree's `node_modules` after its order is committed.
- Delegates leave Storybook/dev servers running; check for and stop the ones your delegates started.
- Rerun check + e2e yourself before trusting a "done". Add paths explicitly; never `git add` a whole folder.
- `worlds/quillbarrow/data/` is **private**: never sent to external services; company names never in commit messages;
  tests, fixtures and spikes use synthetic worlds only. Web/Context7 queries use generic terms only (private).
- Never pass `--bare` to `claude`. Generated game code only ever runs in the game frame / hidden render window.
