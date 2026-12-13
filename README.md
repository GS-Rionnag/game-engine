# Character Engine

A desktop AI game studio, kept as an **archived reference**. It is not maintained and takes no issues or pull requests.

You describe a small game set in a story world, answer a short round of questions, approve a brief, and then watch a
crew of AI agents design, write, draw, build and play-test a playable web minigame. The agents are drawn as particle
"Dots" that walk, talk and work on a shared board while the build runs.

![The Burrow mid-build: Dots at work around the approved brief](docs/screenshots/burrow-light.png)

## What is in here

- **The Burrow** (`apps/desktop/src/renderer/burrow/`, `screens/Burrow/`): the animated workspace. Each agent is a
  Dot, a three.js particle swarm with a role prop (Director's crown, Coder's brackets, Critic's star). Dots hatch,
  queue, nap, wander, carry messages to each other, and gather as critics who file "polaroids" and vote.
- **Agent orchestration** (`packages/engine/`): a free Director plans the build and issues work orders; an event-sourced
  journal, leases on project files, budgets with soft and hard caps, a quota watchdog, crash recovery, peer mailboxes
  and gates (lore checks, build checks, a deterministic play-test, critics). The engine never imports Electron.
- **Provider adapters** (`packages/engine/src/providers/`): drive the user's own installed `claude` and `codex` CLIs
  (subscription logins, never `--bare`), parse their JSON streams, and expose project tools to them over a loopback MCP
  server. A fake CLI (`packages/engine/test/fixtures/fake-claude.mjs`) scripts whole builds for tests and the demo.
- **Game kit** (`packages/game-kit/`, `tools/game-kit/`): the browser runtime every generated game is built on
  (seeded RNG, fixed-step input replay, a world SDK, a tester API), templates for Canvas, Phaser, PixiJS and three.js,
  and an esbuild worker that bundles games into a sandboxed, CSP-locked frame.
- **UI kit** (Storybook, `apps/desktop/.storybook`): every component and screen as stories with interaction tests,
  light and dark, reduced motion, plus an automated layout check.
- **Contracts** (`packages/contracts/`): zod schemas for every event, IPC message, brief and world dataset.
- **A sample world** (`worlds/quillbarrow/`): *The Bottled Storm*, an invented story world (12 characters, 81
  relationships, a six-chapter book) in the dataset format the engine reads.

![Critics' corner, dark theme](docs/screenshots/burrow-critics-dark.png)

## Run it

Developed with Node 24 and npm on Windows; macOS and Linux should work for the checks and
Storybook.

```sh
npm ci
npm run demo        # the app with a scripted studio build (fake CLI, temp folders, nothing touches your config)
npm run check       # typecheck, Biome, Vitest, Knip, dependency-cruiser
npm run storybook   # the UI kit on http://localhost:6006
```

A real build (`npm run dev`) needs a signed-in `claude` CLI and spends your plan's usage. `npm run e2e` packages the
app and drives it with Playwright against the fake CLI.

## Worth reading

- **UI and motion**: `apps/desktop/src/renderer/burrow/dots/` (particle swarms, morphs, role props),
  `burrow/crowd/` (idle wandering and separation), `components/motion/` (type-on text, flights, hatching),
  `docs/design/DESIGN.md` (tokens, motion rules, components).
- **Agent orchestration**: `packages/engine/src/burrow/` (scheduler, journal, leases, mailbox, budgets) and
  `packages/engine/src/stages/bots/*.md` (the role prompts).
- **Agent-driven development, as worked examples**: `docs/superpowers/` holds the specs, plans, work orders, research
  spikes and the progress log the app was built from, almost entirely by coding agents working through small reviewed
  work orders. `AGENTS.md` is the instruction file those agents read.

![A quote card citing the sample world's book](docs/screenshots/quote-card.png)

## Notes on this public copy

- The app was first built around a dataset that is not part of this repository. It was replaced by the invented
  Quillbarrow world, and the history was rewritten to remove that dataset and some private details. Names in the
  older docs and commits were replaced mechanically, so some passages read oddly.
- Old commits may not build or pass their tests: the world data they expected is gone. Only the latest commit is
  checked.
- Third-party agent skills are vendored under their own licences; see `THIRD_PARTY_NOTICES.md`.

## Licence

MIT, see `LICENSE`. Vendored third-party skills keep their own licences.
