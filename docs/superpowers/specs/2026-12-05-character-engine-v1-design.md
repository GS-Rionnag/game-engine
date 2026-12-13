# Character Engine — v1 design

**Date:** 2026-12-05 · **Status:** draft for approval · **Owner:** Owner

## 1. Intent

Character Engine turns a **structured story world** plus a short request into a **brand-new, playable mini-game**, and
can do it again and again from the same world. A person picks a world, describes the game they want, answers a few
setup questions, and watches a team of AI agents build it live. Every character, place, object, line of dialogue, and
piece of art comes from the world's data, and the result is checked against the world's canon before it is played.

Why it exists: it is a first scoped project for a stakeholder who asked for a working demo. The point is to prove that structured canon data can feed a **repeatable pipeline** (an "engine") that
produces faithful, fun derivative content. The engine must be separable from this app.

Two people must love it:
- **The stakeholder** judges: does it go from prompt to playable, reliably, using only the world data, staying in canon?
- **The builder (Owner)** cares most about visual design and how the agents' work is represented. It must look and feel
  like a premium desktop product with its own identity, not a generic AI dashboard.

## 2. Goals, non-goals, anti-goals

**Goals (v1)**
1. One world (The Bottled Storm, public domain), built as a structured world pack with source citations.
2. Two game types: **Mystery** and **Explore & Collect**.
3. Prompt → setup questions → live build → playable game, in **under ~5 minutes** typical, on a $20/month plan.
4. Canon check before play; automated playability test before play.
5. A watch-only **live build view** that makes the pipeline visible and impressive.
6. Every game saved to a per-world shelf; make another from the same world any time.
7. Runs on Windows, macOS, Linux. Uses the user's own `claude` and/or `codex` CLI.

**Non-goals (v1)** — designed for, not built
- Annotating or steering the build mid-flight (stakeholder: "later version").
- Multiple worlds, world import/editing UI, user-made worlds.
- API-key providers (interface exists; adapter later).
- Agent-written custom game code ("mechanics plugins").
- 3D, multiplayer, audio generation, sharing/export to web.

**Anti-goals** — failure even if it "works"
- Games that use facts, characters, or places not in the world data.
- Characters acting or speaking out of character.
- A build that often ends in a broken or unwinnable game.
- A UI that looks like a template AI dashboard, or motion that feels slow or decorative.
- An engine welded to Electron so it can't be reused elsewhere.

### 2.1 What "in canon" means (the canon contract)

Games are new stories set in the world, so they must invent things (a new crime, motives, clues, alibis, new lines).
The rule is **"invent freely, never contradict"**:
1. **Identity is fixed.** Only characters, places, and objects from the world pack appear. Appearance, personality,
   speech style, and relationships come from the pack.
2. **Rules are hard.** A game never breaks a world rule (abilities, constraints, physics). Hazards and powers must be
   backed by a rule or object property.
3. **Invention is allowed but labelled.** New events, motives, clues, and dialogue are allowed if they contradict no
   world fact. The blueprint marks each element `canon` (cites a fact id) or `invented` (with what it builds on).
4. **Claims about the world must cite.** Any dialogue line that states a fact about the world (who someone is, what
   happened in the book, what something can do) must reference a world fact id; flavour lines need not.
5. **Locations are soft.** A character may appear outside their usual places unless a rule forbids it; the canon judge
   flags placements that feel wrong, but this is a warning, not a failure.
6. **Map details** (walls, hedges, furniture) are free set-dressing as long as they fit the place description.

Deterministic checks enforce 1, 2, 4 (citations exist and are valid); the agent judge reviews 3, 5 and character
voice, citing sources. Failures route to repair; warnings appear in the build report.

## 3. Constraints

- **Platforms:** Windows (primary dev), macOS, Linux.
- **AI access:** the app drives the user's **own installed, self-logged-in** `claude` and `codex` CLIs as child
  processes (T3 Code pattern). It never reads, stores, or proxies their credentials. This is the subscription path
  Anthropic explicitly allows (unmodified binary, user's own login). Paid/closed distribution of Codex-subscription use
  would need OpenAI partner approval — irrelevant for v1 (internal demo).
- **Budget:** $20/month plans. Minimize tokens: small focused agent calls, deterministic code wherever possible.
- **Privacy:** work is private. No company details in commits, public places, or outside services.
- **Copyright:** v1 world uses only the public-domain text (Project Gutenberg) and public-domain illustrations
  as style reference.
- **Who runs it:** v1 runs locally on the developer's machine (demoed by screen share). Release packaging is last and
  optional (M9).
- **Provider:** Claude only for v1.
- **Time:** check-in Monday 2026-12-07. Target: design approved, Tamsin world pack, one game type end to end.

## 4. Approaches (decided)

| # | Decision | Chosen | Rejected and why |
|---|---|---|---|
| A | What agents produce | **Game blueprint** (structured data) run by **our own game player** | Agents write full game code each time: slow, frequently broken, can't be canon-checked mechanically |
| B | How agents run | **Drive user's `claude` / `codex` CLIs**, one focused non-interactive run per step, strict JSON output | Direct API SDKs only: needs paid keys; kept as a later adapter |
| C | Who coordinates | **Our own pipeline** (state machine) runs stages, retries, emits events | One big agent session with sub-agents: black box, no reliable live view or retries |
| D | World storage | **World pack** = versioned, schema-validated data files with citations | Database or RAG search: overkill for one book; the whole pack fits in context |
| E | Code layout | **pnpm monorepo**, engine independent of app | Single Electron app: blocks reuse of the engine |

Extension path for A: a later "mechanics plugin" lets agents add small sandboxed code modules for unusual ideas.

## 5. Product

### 5.1 Flow
1. **Pick a world** (v1: Tamsin).
2. **Describe a game** in one sentence ("a detective game where someone stole the town's bottled storm").
3. **Setup questions** (3–5, generated by the Director, with world-aware defaults): game type, length, who you play as,
   which characters/places to feature, art style.
4. **Live build** — agents pull from the world, design, paint, write, assemble, test, and canon-check.
5. **Play** inside the app.
6. **Shelf** — the game is saved under the world; replay, rename, delete, or "make another".

### 5.2 Screens
| Screen | Purpose |
|---|---|
| Worlds | Library of worlds (v1 shows one) |
| World explorer | Browse characters, places, objects, events, rules; each fact shows its source passage |
| New game | Prompt, then the setup questions as a short, animated conversation |
| Live build | The pipeline made visible (§9) |
| Play | The game, full-bleed, with pause / restart / back |
| Shelf | Games made from this world |
| Settings | Which CLI to use per role, detected CLIs and login status, art style defaults |

### 5.3 Game types (v1)
- **Mystery:** a top-down scene of a few connected locations. Talk to characters, inspect objects, collect clues,
  accuse. One culprit; the clues must logically point to them. Showcases character data and voice.
- **Explore & Collect:** a top-down map (e.g. the orchard maze). Find items, avoid hazards that follow world rules,
  reach a goal. Showcases places, objects, and rules.

Both share one engine: tile map + entities + dialogue + interactions + win/lose conditions.

## 6. System architecture

```
apps/desktop (Electron)
  main process ──── engine host (Electron utilityProcess, Node)
      │                 └─ packages/engine  ── spawns `claude` / `codex` CLI runs
      │                                      └─ reads packages/worlds/quillbarrow
  renderer (React UI) ◄── typed IPC + event stream
      └─ game frame (sandboxed iframe) ── packages/player (PixiJS) ◄── blueprint + assets
```

### 6.1 Packages
| Package | Responsibility | Depends on |
|---|---|---|
| `packages/contracts` | Zod schemas + TS types: world pack, blueprint, engine events, IPC channels, provider interface | — |
| `packages/world` | Load/validate world packs, query helpers, citation lookup | contracts |
| `packages/engine` | Pipeline, agent stages, provider adapters, art pipeline, tester, canon checker. **No Electron imports.** Has a CLI (`engine make --world tamsin --prompt "..."`) | contracts, world, player (for testing) |
| `packages/player` | Game runtime: renders and runs a blueprint in a browser (PixiJS v8) | contracts |
| `packages/ui` | Design tokens and shared React components | — |
| `apps/desktop` | Electron shell, screens, live build view, IPC bridge | all of the above |
| `worlds/quillbarrow` | The Tamsin world pack (data + sources + art kit) | — |
| `tools/world-builder` | Dev-time scripts that help extract a world pack from a book (agent-assisted, human-reviewed) | engine |

dependency-cruiser enforces these directions (e.g. `engine` may never import `electron` or `apps/*`; the renderer may
never import Node APIs).

### 6.2 Processes and security
- **Main process:** windows, menus, IPC routing, launching the engine host. Thin.
- **Engine host:** Electron `utilityProcess` running `packages/engine`; owns all child CLI processes so a slow build
  never stalls the UI.
- **Renderer:** React UI. `contextIsolation` on, `sandbox` on, `nodeIntegration` off, strict CSP. Talks only through a
  preload bridge exposing typed channels from `contracts`.
- **Game frame:** sandboxed iframe on its own origin; receives the blueprint and asset URLs by `postMessage`; no preload,
  no Node, no network. Ready for future agent-written code.
- **Electron fuses:** RunAsNode off, NODE_OPTIONS off, ASAR integrity on in packaged builds.
- Dev builds only: remote-debugging port 9222 behind an env flag so agents can attach Playwright/DevTools.

### 6.3 Storage
App data dir (`app.getPath('userData')`):
```
worlds/<worldId>/            (bundled worlds copied/linked on first run)
games/<worldId>/<gameId>/
  blueprint.json  build-log.jsonl  report.json  assets/*.png  thumbnail.png
art-kits/<worldId>/<styleId>/  (reusable character/tile art, grows over time)
settings.json
```

## 7. The world pack

A folder of JSON files validated by `contracts`:

```
worlds/quillbarrow/
  world.json        id, title, source edition, summary, tone, themes, default art styles
  characters.json   id, name, aliases, description, appearance, personality traits, speech style
                    (diction, catchphrases, sample lines), abilities, relationships, usual locations, sources[]
  places.json       id, name, description, connections, atmosphere, inhabitants, sources[]
  objects.json      id, name, description, properties, where found, sources[]
  events.json       id, summary, participants, place, chapter order, sources[]
  rules.json        id, statement ("Bottled weather keeps for decades"), applies-to, kind
                    (ability | constraint | physics | social), sources[]
  sources/          chapter text (a public-domain e-text), illustration references
```

- Every fact carries `sources[]` pointing to chapter + passage span. The World explorer shows them; the canon checker
  cites them.
- Size target for v1: ~25 characters, ~15 places, ~30 objects, ~40 events, ~30 rules (fits comfortably in an agent's
  context).
- **How it gets made:** for Monday, a one-off agent-assisted extraction (chapter by chapter, with citations, then a
  merge/dedupe pass), reviewed by spot checks plus an automated citation verifier (every quoted span must exist in the
  source text). After Monday this becomes the reusable `tools/world-builder` pipeline for future worlds.
- **Format isolation:** packages work against an internal world model exposed by `packages/world`, loaded through an
  importer for this file format. If the stakeholder's own data model differs, we add another importer instead of
  changing every package.

## 8. The game blueprint

The single artifact every build produces. Validated by zod; rendered by `player`.

```
blueprint.json
  meta        id, worldId, type (mystery | explore), title, logline, prompt, setupAnswers, createdAt
  cast[]      characterId (from world), role (player | suspect | culprit | witness | npc | hazard), placement,
              sprite/portrait asset ids, behavior (idle, wander, patrol, follow)
  places[]    placeId (from world), tile map (layers, collision, spawn points, exits), lighting/mood
  objects[]   objectId (from world), placement, interaction (inspect | collect | use), clue/item ids
  dialogue    per character: graph of nodes (lines, choices, conditions, effects); every line tagged with the
              character's speech-style traits used and, where it states a fact, the world fact id it relies on
  logic       variables, triggers, conditions, win/lose conditions
  mystery?    culprit, motive, clues[] (what, where, what it implies, which fact supports it), solution path
  explore?    goal, collectibles, hazards (each backed by a world rule), par time
  art         style id, palette, asset manifest
  provenance  every world fact id used, by which stage
```

Because games are data, the player can be tested once and trusted; builds fail only when the blueprint fails
validation, solvability, or canon — all checked before play.

## 9. The pipeline

### 9.1 Stages
| Stage | Kind | Input → output |
|---|---|---|
| **Director** | agent | prompt + world summary → game type guess + 3–5 setup questions with defaults |
| (user answers) | UI | → setup answers |
| **Lorekeeper** | agent | world pack + request → **selection**: chosen characters, places, objects, rules, with fact ids and why |
| **Designer** | agent | selection → blueprint skeleton: cast roles, map layout, logic, mystery or explore structure |
| **Writer** | agent | skeleton + character data → dialogue graphs in each character's voice |
| **Artist** | agent + tools | cast/places + style → portraits, sprites, tiles (reusing the world art kit when possible) |
| **Builder** | code | merge into a complete blueprint; schema validation; auto-fix trivial issues |
| **Tester** | code (+ optional agent) | headless solvability: path exists, clues reachable, culprit deducible, win reachable; runs the blueprint in the player headlessly and captures screenshots |
| **Canon checker** | code + agent | deterministic checks per the canon contract (§2.1: ids exist, rules not broken, factual lines cite valid facts) + an agent judge for voice, behaviour, placement and invented elements, with citations → pass, warnings, or a list of issues |
| **Repair loop** | agents | issues route back to the responsible stage (max 2 rounds), then the build fails with a clear report |

Writer and Artist run in parallel after Designer. Tester and canon checker run in parallel after Builder.

### 9.2 Orchestration
- A pipeline state machine (XState v5) per build: stage states, parallel regions, retries with backoff, cancellation,
  timeouts, repair loop.
- Each agent stage = **one non-interactive CLI run** in a fresh temp working directory containing only the files that
  stage needs (relevant world slice, prior outputs, stage instructions). Output is constrained by a JSON schema.
- Stage instructions live as versioned Markdown prompt files in `packages/engine/stages/` — the "engine" in the
  stakeholder's sense: a repeatable process defined in MD files.

### 9.3 Provider adapters
Common interface in `contracts`: `run({ instructions, files, schema, model, onEvent, signal }) → result`.

- **Claude adapter:** `claude -p --output-format stream-json --verbose --include-partial-messages --json-schema <file>`
  `--tools "Read"` (or none) `--strict-mcp-config --setting-sources "" --no-session-persistence --permission-mode`
  `dontAsk`-style safe mode; working dir = stage temp dir. Not `--bare`, because `--bare` refuses subscription login.
  (Exact flag set to be verified against the installed CLI version during M0.)
- **Codex adapter:** `codex exec --json --output-schema <file> --sandbox read-only --ephemeral --skip-git-repo-check`
  with the stage temp dir as cwd. Later: `codex app-server` for richer streaming.
- **v1 runs on Claude only.** Every runtime agent stage uses the Claude adapter. The Codex adapter is specified here but
  built later; the provider interface and per-role routing setting exist from the start so adding it is cheap.
- CLI detection at startup: installed? version? logged in? Shown in Settings and onboarding.

### 9.4 Art pipeline
Claude cannot generate raster images, so v1 art works in three layers:
- **Pre-made art kit for bundled worlds (primary).** The Tamsin kit is made at development time and shipped with the
  app: character portraits, top-down sprites, tiles, and UI ornaments. Sources: the original
  illustrations (public domain) as canon reference and as directly usable ink art, plus dev-time image generation
  (whatever the developer has, e.g. Codex image generation) styled to match. Every world character gets a complete set.
- **Runtime art by Claude (for anything new in a game).** Claude writes **SVG** in the kit's style (ink line, limited
  palette) for new objects, props, clue items, and scene decoration, rasterised locally with `sharp`. Small, fast, no
  extra cost.
- **Procedural fallback.** Palette-driven silhouettes and tiles so a build never fails for lack of art.
- **Later:** an image-API adapter (OpenAI or Google key, stored in the OS keychain) and Codex image generation for
  live raster art.
- **Consistency:** each world + style gets an **art kit**: a style sheet prompt, palette, and a reference image per
  character. Portraits and sprites for a character are generated once per style and **reused across games**, so the
  world's look stays consistent and later builds are much faster.
- Post-processing (local, `sharp`): background removal/chroma key, trim, resize, pack sprites into atlases.

### 9.5 Event stream
Every stage emits typed events (`contracts/events`), streamed to the UI and appended to `build-log.jsonl`:
`build.started`, `stage.started|progress|completed|failed`, `agent.thinking` (partial text), `agent.tool`,
`fact.selected` (world fact id), `asset.created` (path + thumbnail), `blueprint.patched`, `test.result`,
`canon.issue|passed`, `repair.started`, `build.completed|failed`.
The live build view renders this stream. Replaying a `build-log.jsonl` re-plays a build — used for demos, design work in
Storybook, and tests.

## 10. The live build view (v1, watch-only)

The centrepiece. Proposal, to be refined in the visual design phase:
- **Left:** the agent crew as distinct characters (each stage has its own mark and colour), with a one-line live status
  in plain words ("Writing the clerk's alibi in his voice").
- **Centre:** the game taking shape — map tiles laying down, characters dropping into place as their art arrives,
  dialogue snippets appearing over speakers, clue links drawn between objects and suspects.
- **Right / overlay:** a "canon ledger" — each world fact being used lights up with its source quote; issues appear as
  marked cards and resolve as repairs land.
- Smooth, interruptible motion (Motion for UI, PixiJS for the canvas); respects reduced-motion.
- Ends with a short reveal into Play.

## 11. Visual direction (proposal)

To be developed with the `frontend-design`, `emil-design-eng`, and `apple-design` skills, with mockups for approval
before UI build:
- **Concept: "the world is the theme."** A restrained, ink-dark studio shell; each world brings its own accent palette,
  type pairing, and texture drawn from its source (Quillbarrow: copper, honey and slate). The app
  feels like opening a living book's workshop, not a dashboard.
- Avoid: generic SaaS cards, purple gradients, cream-and-terracotta, emoji icons.
- Motion: fast, purposeful, physical; one orchestrated moment per screen (the build reveal), restraint elsewhere.
- Tokens first (colour, type, spacing, radius, motion durations/easings), then components in Storybook, then screens.

## 12. Quality

- **Gates (every change):** `tsc --noEmit` (strict), Biome, Vitest, Knip, dependency-cruiser, react-doctor (pinned,
  no remote playbook).
- **Engine tests:** schema tests; recorded CLI outputs as fixtures so pipeline tests run without spending tokens;
  solvability and canon-checker unit tests with hand-made good/bad blueprints.
- **Player tests:** Playwright drives sample blueprints with a test hook (`window.__GAME__`: state, step(ms), seeded
  RNG); screenshot baselines.
- **App tests:** Playwright Electron E2E for the main flow using a replayed build log; Storybook for components and
  the live build view (driven by recorded logs).
- **Live smoke:** a script that runs one real build end to end (spends tokens; run deliberately).
- Agents must show evidence (command output, screenshots) before claiming done; test changes get flagged for review.

## 13. Build order

| Milestone | Delivers |
|---|---|
| **M0 Skeleton** | Monorepo, quality gates, Electron shell with secure defaults, engine host, one Claude CLI run streaming events to the UI, a hard-coded tiny blueprint rendered by the player. Spikes: Claude CLI flags and structured output on a subscription login; Claude SVG art quality |
| **M1 Contracts** | World pack, blueprint, events, IPC, provider schemas frozen in `contracts` |
| **M2 Tamsin world** | World builder tool + reviewed Tamsin pack + World explorer screen |
| **M3 Mystery end to end** | Director → … → Builder with real agents, placeholder art, playable, plus the deterministic canon checks (§2.1) |
| **M4 Explore & Collect** | Second game type on the same engine |
| **M5 Art** | Art kits, Codex image generation, post-processing, reuse |
| **M6 Trust** | Tester + canon checker + repair loop |
| **M7 Live build view + design** | Visual identity, tokens, Storybook components, live build view, all screens polished |
| **M8 Shelf + polish** | Shelf, make another, settings, onboarding (CLI detection) |
| **M9 Release (if time)** | Packaging, code signing/notarization, auto-update for 3 OSes. v1 is run locally by the developer until then |

**Monday target:** M0–M3, demoed through the app UI. Mystery goes first because it shows off character voice and the
world data, which is the stakeholder's core interest. If time runs short, cut in this order: World explorer polish →
quality-gate breadth (keep tsc + tests) → Electron shell polish. Never cut: prompt-to-playable through the app, and the
deterministic canon checks.

**Parallel work (after M1):** up to 3–4 worker chats in separate git worktrees — (1) world pack + explorer, (2) player,
(3) engine pipeline, (4) design system + live build view against recorded logs. An orchestrator chat owns the plan and
merges one branch at a time. Claude and Codex review each other's branches.

## 14. Risks

| Risk | Mitigation |
|---|---|
| Claude-only art looks crude | Pre-made Tamsin kit carries characters and scenes; Claude SVG only for small new items; style-locked SVG prompts; procedural fallback; image-API adapter later |
| Subscription rate limits during long builds | Small focused calls, caching (art kits, world summaries), deterministic stages, per-build token report |
| CLI flags change between versions | Adapter layer, version detection, recorded-output tests, smoke script |
| Agents produce invalid or unwinnable blueprints | Schema-constrained output, Builder auto-fix, Tester, repair loop |
| World pack extraction quality | Citations required, human review, small v1 scope |
| Anthropic subscription policy for third-party apps | We run the user's unmodified CLI with their own login; API-key adapter planned; confirm with Anthropic before any commercial release |
| Scope creep vs Monday | Milestone order puts prompt-to-playable before polish |

## 15. Open questions (non-blocking)

- Product name for the UI (repo name "Character Engine" for now).
- Whether the stakeholder wants the world pack format aligned with their own data model (ask on Monday).
- Final art styles offered in v1 (proposal: "engraved ink", "storybook watercolour", "pixel").

## 16. Left to the builder

Exact component library usage, file layout inside packages, prompt wording for stages, map generation details,
tile sizes, dialogue UI layout in the player, retry/backoff numbers, and test fixture design — within the constraints
above.
