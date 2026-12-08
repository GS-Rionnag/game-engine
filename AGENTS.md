# Character Engine — agent instructions

> **PAUSED (owner, 2026-12-08).** All current work happens in the sibling repo **a private successor repo**
> (`a private successor repo`, GitHub `a private successor repo`): a Claude Code workspace where a Director
> agent and the agents it spawns make games from a story world. This desktop app comes **later** and will drive that
> workspace. Do not continue the plans, work orders or orchestration below unless the owner explicitly asks to resume
> the app; open the successor repo and read its `AGENTS.md` and `README.md` instead.

Shared instructions for every coding agent in this repo (Codex reads this file; Claude Code reads it via `CLAUDE.md`).

## What this project is

A cross-platform desktop app (Electron + React + TypeScript) — an AI game studio. The user describes a game,
answers preparation questions, picks characters/art styles/mechanics, then watches a team of AI agents build a
playable web minigame in an animated, interactive workspace. The app drives the user's own installed `claude` and
`codex` CLIs (the way T3 Code does) and also supports API-key providers.

**Current phase: implementation.** Design approved (`docs/superpowers/specs/`); work follows the plans in
`docs/superpowers/plans/` via small work orders from an orchestrator (`docs/superpowers/orchestration.md`).
Do only your work order; don't add dependencies or change contracts unless it says so.

Visual quality, motion, and responsiveness are first-class requirements. Avoid generic "AI dashboard" design.

## Two separate toolsets — never mix them

1. **App toolset (this repo's agents):** the skills in `.claude/skills/` + `.agents/skills/` and the MCP servers in
   `.mcp.json` / `.codex/config.toml`. These help *us* build the desktop app.
2. **Studio kit (the product's in-app agents):** game-engine, game-QA, and asset-generation skills that the app hands
   to the agents it spawns inside generated game projects. These will live in a dedicated product folder
   (e.g. `studio-kit/`) and must **never** be installed into `.claude/skills`, `.agents/skills`, `.mcp.json`, or
   `.codex/config.toml`.

## App toolset

Skills (mirrored for both agents, pinned in `skills-lock.json`):

| Skill | Use for |
|---|---|
| `frontend-design` | Visual direction, design tokens, layout; avoiding templated UI |
| `emil-design-eng`, `apple-design` | Design-engineering taste and polish |
| `animate`, `choreograph` | Building animations; multi-element sequences (e.g. agent cursors/activity) |
| `review-animations`, `find-animation-opportunities`, `animation-performance` | Reviewing motion, finding where motion helps, fixing jank |
| `motion` | Motion (`motion/react`) API — routes to Motion's hosted skills via the `motion` MCP server |
| `pixijs` | PixiJS v8 for the animated workspace canvas |
| `threejs-geometry`, `threejs-shaders`, `threejs-performance`, `threejs-postprocessing` | three.js (r187) for the Dots particle swarms (`burrow/dots/`): point clouds, GLSL, frame cost, glow |
| `shadcn` | shadcn/ui components via the shadcn CLI |
| `playwright-cli` | Driving and screenshotting the running app |

MCP servers:

- `context7` — current library docs. Uses this workspace's own Context7 account (`CONTEXT7_API_KEY` in `.env.local`).
- `chrome-devtools` — performance traces, console, network, screenshots. Attaches to the Electron dev app on
  `http://127.0.0.1:9222` (the dev build must expose that port; never in production builds).
- `motion` — Motion docs and hosted animation skills (free tier).

Installed (dev tooling, pinned): Biome, Vitest, Knip, dependency-cruiser, `@playwright/test` (desktop e2e) and
`@playwright/cli` (backs the `playwright-cli` skill: `npx playwright-cli --version`). A Claude Code `Stop` hook
(`tools/hooks/stop-check.mjs`) runs `npm run check` and blocks finishing while it fails. It is skipped while `.claude/orchestrating` exists (orchestrator sessions).
Storybook 11.0.2 (React-Vite, `@storybook/addon-vitest`) lives in `apps/desktop/.storybook`; stories are colocated
`*.stories.tsx` in the renderer. The toolbar sets theme (`data-theme`), world (`data-world`) and reduced motion
(`html[data-reduced-motion="true"]`). Storybook's agent skills are not installed as files: the CLI serves them from the
pinned package (`npx storybook skills [id]` from `apps/desktop`; local text, no remote fetch). Read them there when writing
stories (`write-stories`, `test-stories`, `ui-review`, `component-docs`, `setup`).
Still planned (not installed): `npm run live:notool` (the H45 standing NOTOOL check on a real CLI, haiku, ~$0.05,
for every CLI pin bump; no script yet), react-doctor (pinned, without its remote playbook fetch), the
`typescript-lsp` Claude Code plugin, and a project skill for Electron security/IPC rules.

## Commands

- `npm run dev` — Electron app via Forge (set `CE_DEV_DEBUG=1` to expose DevTools port 9222, or `CE_DEV_DEBUG_PORT`; never in packaged builds).
- `npm run demo` — the scripted studio in dev (fake CLI + its demo bots, Canvas kit built first, synthetic world, a signed-in temp account; all state in a temp folder removed on exit): round → brief → starter on the board.
- `npm run check` — typecheck, Biome, Vitest, Knip, dependency-cruiser. Must pass before claiming done.
- `npm run storybook` / `npm run build-storybook` — Storybook dev server (port 6006) / static build to `apps/desktop/storybook-static`.
- `npm run test-storybook` — story interaction tests in headless Chromium (not part of `check` yet).
- `npm run test-layout` — the automated layout check (studio, Burrow, crowd stories) in headless Chromium;
  run it after any UI change (1280×800 and 1100×720, light and dark).
- `npm run studio:make -- <script.json>` — one hidden scripted studio build on a synthetic world (`StudioMakeScript`;
  dev builds only; the real CLI on the script's account, e.g. `tools/studio/l1.json`; a budget pause stops it).
- `npm run e2e` — packages the desktop app and runs Playwright against it with the fake Claude CLI.
- `CE_CLAUDE_PATH` points the engine at a specific `claude` (or a `.mjs` fake, see `packages/engine/test/fixtures`).
- Game kit: `npm run kit:install` (the one pinned, networked engine install, into `tools/game-kit/` only),
  `npm run kit:build` (builds `apps/desktop/build-assets/game-kit/`; must equal `tools/game-kit/kit-pins.json`),
  `npm run kit:smoke` (every template in a hidden window under the game-frame CSP). Without a built kit,
  `npm run dev` uses the fixture kit and says so; `npm run e2e` always packages the fixture kit.
- **Release checklist:** `npm run kit:install` → `npm run kit:build` → `npm run kit:smoke` → `npm run make -w @ce/desktop`
  (Forge's `prePackage` verifies the kit and stages the pinned esbuild binary; `preMake` refuses any package whose
  `resources/game-kit` is not the real pinned kit).

## Packages and dependency rules

| Package | Role | May import |
|---|---|---|
| `@ce/contracts` | zod schemas: world pack, blueprint, events, provider, IPC | nothing internal |
| `@ce/engine` | provider adapters, burrow orchestration (Node only) | contracts |
| `@ce/world` | Node-only dataset tooling | contracts |
| `@ce/game-kit` | game runtime kit for generated games (browser) | contracts, as types only |
| `@ce/desktop` | Electron main, preload, React renderer, sandboxed player frame | contracts; engine and world (main/host only) |

Rules (enforced by dependency-cruiser, by `@ce/*` name and by relative path; negative tests in
`tools/depcruise/negative.test.mjs`): the engine never imports Electron or apps; the renderer, preload, shared
and player-frame code never import Node built-ins, engine or world; game-kit imports no Node built-ins; no
circular dependencies. Engine and desktop tests may use world fixtures. Contracts are frozen; change them
deliberately and update fixtures.

## Working rules

- Never pass `--bare` to the `claude` CLI; it disables the subscription login the app relies on.
- Evidence before done: run the commands (`npm run check`, `npm run e2e`) and show their output or screenshots before
  claiming something works.
- Never open a visible app window or steal focus: the owner may be in a fullscreen game. Agents verify the app only
  with `npm run dev:hidden` (CDP on 9222) or `npm run e2e` (hidden). Never `taskkill` all electron.exe — kill only the
  process tree you started.
- Keep the Electron security posture: sandboxed renderer, strict per-URL CSP, validated IPC, no debugger switches in
  packaged builds.

## Rules for adding tools

- Install skills only with `npx skills@<pinned> add <repo> --skill <name> -a claude-code -a codex --copy`
  with `DISABLE_TELEMETRY=1`, after reading every file in the skill. Commit `skills-lock.json`.
- Pin MCP server versions. Start stdio servers through `node tools/mcp/run.mjs <pkg@version>`. Keep `.mcp.json` and
  `.codex/config.toml` in sync.
- Never put secrets in committed files. Secrets go in `.env.local` (git-ignored); document keys in `.env.example`.
- Do not modify global Claude Code or Codex configuration.
- Skills or docs that fetch remote instructions at run time, or run unpinned `@latest` packages, need review first.
