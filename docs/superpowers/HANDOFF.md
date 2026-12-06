# Handoff — start here (2026-12-06, evening)

Read this, then `AGENTS.md`, then `docs/superpowers/orchestration.md`.

## Your role: orchestrator only
The owner's rule (2026-12-06): **split the work into small work orders and have agents do all of it. The orchestrator
never writes product code itself.** It plans waves, writes work-order briefs (template in orchestration.md §5),
dispatches agents (model/effort per the plans), reviews, reruns `npm run check` / `npm run e2e` itself before trusting a
"done", commits, and updates `progress.md`. Create `.claude/orchestrating` while orchestrating (it skips the Stop hook) and
remove it at the end. Keep work orders ≤ ~5 files; run independent ones in parallel; never let two agents write the same
files.

## What to execute
Both plans in full, in their stated order:
1. **M11 The Burrow:** `docs/superpowers/plans/2026-12-06-m11-burrow.md`, spec `docs/superpowers/specs/2026-12-06-burrow-design.md`
   (rev. 2). Research behind it is in `docs/superpowers/research/`. A1 and R are done.
2. **M10 Settings + Claude accounts:** `docs/superpowers/plans/2026-12-06-m10-settings-and-accounts.md`. It runs alongside
   M11 Phase B, its Settings screen hosts Crew size + Critics, and it includes account auto-detection.

Next up: A2 (canon v2) ∥ H1 (pixijs skill fetch line) ∥ C1 (bot style sheet) ∥ B0 (CLI spike on `~/.claude_work`, back up
first) ∥ M10 WO10.0 + 10.1. **C1 needs the owner to pick a bot style before Phase D starts.** Ask only for the choices
the plans mark as the owner's; everything else is decided (spec [D]/[C] marks).

## What exists


services, company names never in commit messages) is loaded by `@ce/world` `loadDataset` + query helpers, but the


## Run it
- `npm run dev` is for the human only. Agents use `npm run dev:hidden` (CDP 127.0.0.1:9222) or `npm run e2e`. **Never open a
  visible window or steal focus.** The owner games fullscreen. Kill only process trees you started.
- `npm run check` · `npm run test-storybook` · `npm run e2e` · `npm run storybook` ·
  `npm run engine -w @ce/engine -- make --prompt "..." --out <dir>`.
- Real builds use the owner's Claude subscription via `claude`. For tests, use `CLAUDE_CONFIG_DIR=%USERPROFILE%\.claude_work`.

## Rules that bit us
- Rerun check + e2e yourself before trusting an agent's "done". Don't let `git add docs/…` sweep in another agent's
  half-written file: add paths explicitly.
- Contracts change additively only. Never pass `--bare` to `claude`.
- Every web/Context7 query uses generic terms only (private).
