# Handoff — start here (2026-12-06)

State at commit "docs: progress — M7 complete, backlog". Read this, then `AGENTS.md`.

## What exists


play it. Red Thread visual identity, light + dark, in-app Motion setting. Real builds: ~90 s, ~$0.25 on a Claude
subscription via the user's own `claude` CLI.

## Run it
- `npm run dev` — visible app for the human. **Settings → Motion → Full** (the OS has reduced motion on).
- `npm run dev:hidden` — for agents (CDP on 127.0.0.1:9222). Agents must never open a visible window or steal focus.

- `npm run check` · `npm run test-storybook` · `npm run e2e` (hidden) · `npm run storybook`.
- `npm run engine -w @ce/engine -- make --prompt "..." --out <dir>` — full headless build.

## Where things are
- Spec: `docs/superpowers/specs/2026-12-05-character-engine-v1-design.md` · Design system: `docs/design/DESIGN.md`
- Plans: `docs/superpowers/plans/` (M0–M1, M2, M3, M7) · Progress + backlog: `docs/superpowers/progress.md`
- Orchestration playbook (small work orders, model routing, reviews): `docs/superpowers/orchestration.md`
- Demo screenshots: `docs/demo/2026-12-06/`
- Packages: `contracts` (zod), `engine` (pipeline, stages, checks, builder), `world` (pack loader), `player`

  (hand-cleaned — don't re-run `tools/world-builder/curate.mjs` over it).

## Known gaps / next

shelf/onboarding polish, packaging/signing (M9), Codex adapter. Only Windows has been exercised; macOS/Linux paths
in the Claude resolver are untested.

## Rules that bit us
- Never steal focus / open visible windows (owner games fullscreen). Kill only process trees you started.
- Rerun `npm run check` + `npm run e2e` yourself before trusting an agent's "done".
- Contracts change additively only. Never pass `--bare` to `claude`.
- Stop hook runs `npm run check` at session end unless `.claude/orchestrating` exists (create it only when
  orchestrating parallel agents).
