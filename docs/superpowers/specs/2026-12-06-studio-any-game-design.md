# The Studio, rev. 3 — bots write real games (2026-12-06, APPROVED)

**Approved by the owner on 2026-12-06, including every [C] call listed in §9.** Plan: `plans/2026-12-06-m12-studio.md`.

Supersedes every genre-specific part of `2026-12-06-burrow-design.md` (the Burrow spec, "B") and of the v1 spec's
game model (Mystery / Explore & Collect, the blueprint, the player core). What B says about the engine core still holds
unless this document replaces it: scheduling and scale (B §4.3), budgets, liveness and quota (B §4.5), communication
(B §4.6), durability (B §4.7), the dataset (B §5), and the Burrow UI basics (B §6). Research behind this revision:
`research/2026-12-06-studio-kit-skills-mcps.md` (**R3**).

Owner decisions are marked **[D]**. My calls are marked **[C]** with a reason; the owner can overrule any of them.

## 1. Why

Fixed game types turn the studio into a template filler. The owner wants an open studio: **any game the world and the
user's idea call for**, including real-time and 3D. That only works if the bots write real game code, the user steers
every important choice, and the app can still prove the game works and stays true to the world.

## 2. Decisions

| # | Decision | |
|---|---|---|
| 1 | Bots write real game code. No blueprint, no fixed genres. | [D] |
| 2 | Real-time and action games (platformers, arcade, physics, reflex) are in scope, and so is 3D. | [D] |
| 3 | Engines: **Phaser**, **PixiJS**, **Three.js**, and **plain Canvas**. The **user picks** the engine for every game; bots never choose. | [D] |
| 4 | The Director asks questions in rounds until nothing important is open, then shows a **one-page brief**. Nothing is built until the user approves or edits it. The Director **never assumes**: the freer the game, the more it asks. | [D] |
| 5 | Art: **drawn in code** (SVG, canvas, shaders, 3D primitives), **AI images through Codex** (signed in from Settings), or the **user's uploads**. No bundled asset packs. The user chooses per game. | [D] |
| 6 | Sound: the Director asks per game. **Procedural** sound effects and music are always available; an **AI-audio provider** is an optional Settings entry with the user's own key; the user can **upload** files. | [D] |
| 7 | Canon: **strings inside the code** are checked against the world. I add: text the game actually renders during play-tests is captured and checked too (catches text built at run time). | [D] + [C] |
| 8 | Proof the game works: **tester bots play the whole game** through tester-only functions and must reach the win. | [D] |
| 9 | Each bot role runs on **Claude or Codex**, picked by the user per role in Settings (default Claude). | [D] |
| 10 | Finished games: **play** in the app, **export** a web build, **view the source** in a panel, **remix**. | [D] |
| 11 | **Quality first, no time limit.** The user can stop at any time; the cost meter stays. | [D] |
| 12 | Skills and MCP tools are chosen at dev time (R3) and handed to bots per role. **Bots never search for or fetch skills.** | [D] |
| 13 | **Delete the old system** (fixed pipeline, blueprint, player core, mystery prompts and tests). | [D] |
| 14 | Bot actions get rich, specific animations (e.g. a bot carries a file to its place in the source panel). | [D] |

## 3. Bot roles

| Bot | Does | Model default [C] | Tools (ours, §4.8) |
|---|---|---|---|
| **Director** | Questions in rounds, the brief, the plan, orders, merges results, talks to the user. Never rules on lore. | Sonnet | — (orders go through the engine) |
| **Archivist** | Answers world-data questions; picks the lore the game uses. Code first, LLM only for free-text needs. | Haiku | `world.*` |
| **Designer** | Turns the brief into a design doc: core loop, controls, levels/encounters, difficulty, win/lose, **the win check** the testers verify, and the module map. | Sonnet | `world.*`, `fs.read` |
| **Coder** (many) | Writes one module at a time in the chosen engine's template. | Sonnet | `fs.*`, `build.check`, `world.*` |
| **Artist** | Draws art in code, or prompts Codex image generation, or places the user's uploads; writes the asset manifest. | Sonnet | `fs.*`, `assets.*`, `image.generate` (when enabled) |
| **Sound** | Procedural sound effects and music; AI audio when the provider is set; places uploads. | Sonnet | `sfx.*`, `audio.generate` (when enabled) |
| **Scribe** | In-world text: dialogue, item and level text, UI copy, in character and in canon. Writes it into the code. | Sonnet | `fs.*`, `world.*` |
| **Inspector** | Canon: reviews every extracted and captured string against the world; rules on warnings. Read-only. | Haiku | `strings.extract`, `world.*` |
| **Builder** | Assembles and builds; fixes build and sandbox-lint errors. Runs whenever code changes. | Sonnet | `fs.*`, `build.check` |
| **Tester** (1–3) | Plays the whole game through the tester API, records the winning route, files findings with evidence. | Sonnet | play server (§4.6) |
| **Critics** | The B §3.1 panel, re-aimed at real games (feel, difficulty, readability, accessibility, lore voice). | Sonnet / Haiku votes | play server, read-only |

Each role has a prompt file, a structured "report" output (plans, findings, rulings), and a studio-kit plugin folder
(R3 §1). Code-writing roles write files through tools; their structured output is a short report, not the code.

## 4. Engine

### 4.1 The game project (replaces the workbench slots)

Every build owns a **game project folder** under the app's data dir: `games/<worldId>/<gameId>/`, holding
`game.json` (title, engine, controls, tester-API version, win check), `brief.md`, `design.md`, `src/`, `assets/`,
`sounds/`, and `dist/` (build output). The engine template (§4.5) seeds it.

- **[C] Bots write files only through our `fs.*` tools** (read, list, search, write, edit, delete), never the CLI's own
  Write/Edit/Bash. Reason: every write becomes a journaled engine action. That gives durability (B §4.7), per-path
  ownership, undo, and the events the UI animates (§6.2).
- **Orders own paths.** An order names the paths it may write (globs). One writer per path at a time; readers see file
  versions. A write based on a stale read conflicts and the order re-runs on fresh files (the B §4.1 version rule at file
  level). The Director's plan splits modules so Coders rarely collide.
- **The journal stores file content** by hash (content-addressed blobs), so resume and remix replay exact files.
- The lore cards, the brief and the design doc are files too; the old slot kinds (case, board, dialogue, blueprint,
  tuning) go away. The canon report and tester findings stay engine records.

> **Departure (Phase W design, 2026-12-06):** the project folder holds no working tree. Truth is the journal plus a
> per-game content-addressed blob store (`games/<worldId>/<gameId>/{journal.jsonl, blobs/, dist/, head.json}`). Builds,
> the source panel, export and remix read files by hash; the layout above is the logical project, and export
> materialises it. *Why:* the engine is the only writer, and this removes the symlink/TOCTOU and long-path classes. See
> `plans/2026-12-06-m12-phase-wt.md` §1.11.

### 4.2 The Director: questions, brief, plan

**Question rounds [D].** The Director runs question cards (B §6) in rounds. Round one always covers: the kind of game and
its core loop; the player's role (which character, or someone new); the goal, win and lose; controls (keyboard, mouse,
gamepad); **the engine** (it explains Phaser / PixiJS / Canvas for 2D and Three.js for 3D in plain words; the user picks);
**art source**; **sound source**; length and difficulty; tone; which characters and places to feature. Later rounds dig
into whatever the answers opened up. Rules, enforced in code where possible:

- Every open item that would change what gets built is **asked**, never defaulted silently.
- "You decide" is allowed, but the Director must then write a **concrete** choice into the brief for approval.
- The Director may ask again mid-build ("needs you", B §6) when a real fork appears.

**The brief [D].** One page: the game in two sentences, core loop, controls, engine, art and sound sources, win and
lose, length, difficulty, featured world entities (with links into the dataset drawer), and anything the user said
explicitly. The user approves or edits it. **The engine refuses every build order until a brief is approved** [C].
Later changes to the brief go through the same approval.

**Planning.** After approval the Director orders the Designer; the design doc returns with a module map; the Director
turns it into orders (Coders per module, Artist, Sound, Scribe), then Builder, Inspector, Testers, Critics. The Director
stays free in what it orders and when (B §4.2), inside the guarantees (§4.4).

### 4.3 Canon on code

- **`strings.extract`** [C]: parses the project's source (TypeScript AST) and lists every player-visible string literal
  and the static parts of template strings, with file and line.
- **Run-time capture** [C]: in test builds, the template routes all on-screen text (engine text objects, HTML overlays)
  through a hook that logs what was actually drawn. Testers' playthroughs feed that log to the Inspector.
- The Inspector turns both lists into canon claims and runs the existing canon v2 checks (slugs, names, relations,
  facts) against the dataset; it rules on warnings as in B §4.4. Names of world entities must match the dataset.

### 4.4 Guarantees (code, not prompt rules)

`finish` is accepted only when all hold on the current project version:
1. An **approved brief** exists, and the build matches its engine.
2. **`build.check` is clean**: type-check, bundle, and the sandbox lint (no network calls, no CDN URLs, no `eval` outside
   the engine's allowed shim, no unknown asset paths, no Workers unless the template allows them).
3. **Canon**: 0 errors over extracted plus captured strings; the Inspector ruled on every warning.
4. **Proof of play** (§4.6): a Tester reached the win using **player inputs only**, and the recorded route replays to the
   win headless; the crash fuzz ran clean.
5. Verified critic blockers are fixed or waived with a reason shown to the user (B §3.1), unless the panel is off.

### 4.5 Engines, templates, build

- **Templates [C]**: one per engine (`phaser`, `pixi`, `three`, `canvas`), each a minimal working game with a fixed
  module layout (simulation / render / input / ui / assets manifest), a **fixed-timestep loop and a seeded random
  source** (so replays are deterministic), an input action map, the world-data SDK bridge, the tester-API bridge, and
  sound/asset loading that works inside the sandbox. Each template's skill tells Coders where code goes.
- **Engine versions are pinned** and pre-bundled; the vendored engine skills must match the pinned version (R3 §6 Q2).
  Pins are chosen in the first spike, not now.
- **3D [C]: Three.js only.** Phaser's 3D and `@pixi/3d` are too young (R3 §6 Q1). 3D art starts from primitives built in
  code, Codex-made textures, or user uploads.
- **Build [C]**: esbuild runs inside the engine utility process; no shell, no npm, no network. A test build includes the
  tester API and text capture; the play and export builds strip them.

> **Departure (Phase T design, 2026-12-06):** builds run in one `worker_threads` worker inside the engine host, not in a
> separate utility process (S2). It has a minimal env, verifies the esbuild binary's pinned sha256 before importing
> esbuild, and is restarted on any esbuild service death. *Why:* it keeps tsc off the engine loop and the MCP server
> without a third process or main-brokered ports. See `plans/2026-12-06-m12-phase-wt.md` §1.34.

### 4.6 Proof of play: tester API and play server

- **Tester API [D]** (`window.__CE_TEST__`, versioned, in test builds only): `state()` snapshot, `time.pause / step(n) /
  scale(x)`, `seed()`, `teleport`, `give`, `setFlag`, `entities()`, `win.check()` (from the design doc), `textLog()`,
  `textBounds()`, `screenshot()`, and an input recorder. Every template implements it; the `tester-api` skill teaches
  Coders to keep it working.
- **Play server**: our MCP tools over the tester API (B §3.1 "seeing and playing", decision 1 transport), running the
  game in the pooled **hidden render window** (never shown or focused).
- **Real-time play by an LLM**: testers pause, look, act and step time in frames, so a fast game becomes turn-based for
  them. Inputs are recorded with frame numbers.
- **The proof [C]**: the winning route must use **player inputs only** (time control is fine; teleport/give/setFlag are
  for investigating and setting up scenarios, never part of the proof). The engine replays the route headless with the
  same seed and requires `win.check()` to pass. A short random-input fuzz checks for crashes and stuck states.
- Findings carry evidence (frame, screenshot region, state diff, input route) and are verified by replay before the
  Director sees them (B §3.1 protocol, re-aimed).

### 4.7 Providers, art and sound

- **Per-role provider [D]**: Settings → Bots lets the user pick Claude or Codex per role; default Claude. Prompts and
  tools stay the same; the adapter changes.
- **Codex sign-in [D]**: Settings → Accounts gets a Codex entry (OAuth sign-in through the CLI's login flow, or the
  already-installed CLI's session). A spike confirms the flow and the image-generation call before building on it.
- **Image generation [D]**: the Artist's `image.generate` calls Codex image generation from the **engine process**, never
  from the game; results are sanitized, sized, hashed into `assets/`, and listed in the manifest.
- **AI audio [D]**: an optional provider in Settings with the user's key (stored in the secrets store); the Sound bot's
  `audio.generate` calls it from the engine process. A spike picks the first provider.
- **Uploads [D]**: the user can drop images, models and sounds into a game; they're copied into the project and checked
  (type, size, sanitized SVG).

### 4.8 Studio kit (R3)

Per role, a plugin folder of vetted, pinned skills plus our own MCP tools (R3 §1 table, minus the asset packs the owner
ruled out). Engine skills: Phaser's official skills, PixiJS's `pixijs` skill, a Three.js reference split from its
official `llms-full.txt`, each with the network/CDN/`npx` lines stripped. Ours: game-design core, genre references, game
feel, input/camera/loop, performance, tester-api, world-sdk, templates, sandbox rules, game accessibility, sound design,
in-character lines, canon adjudication, playtest. **No third-party MCP server runs inside bots** (R3 §0.3); we wrap
vetted libraries in our own tools. `openai/plugins` material is rewritten, not vendored, until its licence is clear [C].

### 4.9 Sandbox (game frame CSP) [C, needs owner approval]

Real engines break under today's frame policy (R3 §0.5). Proposed game-frame CSP, **still with no network**:
`default-src 'none'`; scripts from the game build only; `'wasm-unsafe-eval'` (physics and texture decoders);
`worker-src blob:`; `img-src`, `media-src`, `font-src`, `connect-src` limited to `blob:` and `data:` (so engine loaders
can read packed assets without any network). The renderer and main keep their current strict policies. Generated code
is untrusted and only ever runs inside this frame (and the hidden render window, under the same policy).

## 5. Finished games [D]

- **Shelf and play**: as today, per world.
- **Export**: a self-contained web build (zip: HTML + JS + assets, tester API stripped, the same CSP as a meta tag).
- **Source panel**: a file tree with a read-only code view (syntax highlighting, the lines each bot wrote). It also
  lives in the Burrow during a build (§6.2).
- **Remix**: open a finished game, tell the Director what to change; it asks its questions, shows a **brief diff** for
  approval, and builds a new version in a copy of the project. Old versions stay on the shelf.

## 6. The Burrow (UI) changes

### 6.1 Kept
Bots, crowds, Director pill and chat, question cards, needs-you, the dataset drawer, peek, crew controls, cost meter,
critics' corner, the playout buffer, reduced motion (B §6).

### 6.2 New and changed
- **The board becomes the live game.** The centre shows the latest build running (muted, test build hidden), refreshing
  after each successful build; before the first build it shows the brief as a paper sheet.
- **Source panel**: a collapsible file tree on the right. Files appear as they're created; a bot writing a file
  **carries a glowing chip to its place in the tree**, the file row pulses while it's being written, and a diff
  shimmer runs over changed lines.
- **Action animations (a starting catalogue — be creative within DESIGN.md §4):**
  - Coder: types into a floating code card that then folds and flies into the source tree.
  - Artist: a small easel; the sprite paints in stroke by stroke, then pops into the asset row.
  - Sound: a waveform ribbon pulses out of the bot when a sound renders; a tiny note hops into `sounds/`.
  - Builder: a hammer tap; a green check or a red crack across the build badge.
  - Inspector: a magnifier sweeps over a string ribbon; flagged words get an ink circle.
  - Tester: sits in front of a mini screen showing the game, with a controller wobbling on inputs; a trophy pops on the
    proof.
  - Director: stamps the brief "Approved" with a satisfying thunk.
- **Phase rail** becomes: Questions → Brief → Design → Build → Art & Sound → Check → Play-test.
- Performance gate stays: Large crew (20 bots) + 3 flights at 60 fps.

## 7. What gets deleted [D]

The fixed pipeline (`run-build`, stages director/lorekeeper/designer/writer and their prompts, the machine, focus
tracker), the blueprint contracts and builder, the player package (core, solver, view) and the player frame's blueprint
runtime, the mystery tester, the blueprint playtest (B8a1), mystery-shaped Burrow pieces (case/board/dialogue/blueprint/
tuning slots, PlannerCase/Board, ScribeDialogue, TinkerRepair, to-patch mappings for them), the recorded mystery
fixtures, and the e2e flows that build or play mystery games. **The app cannot build games between the deletion and the
first new end-to-end build** [D]. Kept: contracts for the dataset, events, provider, accounts and IPC; the provider
adapter; accounts and secrets; the Burrow engine core (journal, orders, scheduler, quota, retry, watchdog, resume, PID
ledger, mail, consult, Director runner, lookups); the canon v2 checker; the dataset explorer; the Burrow UI blocks.

## 8. Phasing (milestones; each split into work orders after approval)

1. **Spikes** (no product code): each engine renders sprites, text, sound and physics inside the proposed CSP; esbuild
   in the utility process; deterministic replay through the tester API in the hidden render window; Codex OAuth sign-in
   and image generation; one AI-audio provider.
2. **Delete the old system** and land the new contracts (game project, file ops, brief, tester API, events).
3. **Project workspace** in the engine: `fs.*` tools, path ownership, file journal, remix copy.
4. **Templates ×4**, world SDK, `build.check`, `strings.extract`, text capture.
5. **Studio kit**: vendoring and our own skills; tools wired per role.
6. **Director questions + brief**, Designer, Coders, Builder, Artist, Sound, Scribe, Inspector.
7. **Testers, play server, proof, critics.**
8. **UI**: live game board, source panel, animation catalogue, phase rail.
9. **Finished games**: shelf, export, source panel, remix.
10. **Providers**: per-role Claude/Codex, Codex sign-in, image generation, AI audio.
11. **Eval** on a spread of game ideas per engine (B10 re-aimed).

## 9. Risks and open questions

- **Reliability of generated real-time games** is the big unknown; the proof (§4.6) and fix loop carry it. Expect long
  builds; quality first [D] accepts that.
- **LLM testers on real-time games** may struggle even with time control; the spike in step 1 measures it before we
  commit.
- **Codex image generation and OAuth** behaviour must be confirmed by a spike (§4.7).
- **CSP loosening** (§4.9) needs the owner's approval.
- **Stakeholder scope**: the original ask was "one or two easy game types"; this widens it deliberately.
- **Owner approvals needed on my calls [C]**: fs tools instead of CLI Write/Edit; brief gate in code; Three.js-only 3D;
  esbuild in-process; player-input-only proof; run-time text capture; the CSP in §4.9; model defaults per role;
  rewriting `openai/plugins` material.
