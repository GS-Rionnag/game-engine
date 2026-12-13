# Progress log

Orchestrator-maintained. Plan: `docs/superpowers/plans/2026-12-05-m0-m1-foundation.md`. Playbook: `orchestration.md`.

## M0–M1 dispatch table

| # | Work order (plan task) | Model / effort | Skills | Depends on | Status |
|---|---|---|---|---|---|
| 1 | Workspace root + quality gates (T1) | Sonnet / medium | TDD, verification | — | done |
| 2a | Tiny Tamsin fixture with verbatim book quotes (T2 fixture) | Haiku / medium | verification | 1 | done |
| 2b | World pack schemas + `validateWorldPack` (T2) | Sonnet / medium | TDD, verification | 1, 2a | done |
| 3a | Blueprint schema + fixture (T3) | Sonnet / high | TDD, verification | 2b | done |
| 3b | Events, provider, IPC contracts (T3) | Sonnet / medium | TDD, verification | 2b | done |
| 4a | Claude args builder + stream parser + fixtures (T4) | Sonnet / medium | TDD, verification | 3b | done |
| 4b | ClaudeProvider spawn / cancel / detect, cross-platform (T4) | Opus / high | TDD, systematic-debugging, verification | 4a | done |
| 5 | Pipeline skeleton (XState) + engine CLI (T5) | Sonnet / high | TDD, verification | 4b | done |
| 6 | Player package (T6) | Sonnet / medium | TDD, pixijs, playwright-cli, verification | 3a | done |
| 7 | Electron secure shell + engine host (T7) | Opus / high | TDD, verification | 3b, 5 | done |
| 8 | Skeleton screen + sandboxed player frame (T8) | Sonnet / medium | shadcn, playwright-cli, verification | 6, 7 | done |
| 9 | E2E + agent guardrails (T9) | Sonnet / medium | TDD, playwright-cli, verification | 8 | done |
| R | Per-task review | Opus / medium | — | each | — |
| M | Milestone whole-branch review | Fable / high | — | 9 | — |

Parallel waves: {2a} → {2b} → {3a ∥ 3b} → {4a ∥ 6} → {4b} → {5} → {7} → {8} → {9}.

## Log

- 2026-12-05: setup, design approved, plan written, playbook written.
- WO1 done: TypeScript pinned to 6.0.3 (dependency-cruiser 18.9 can't parse TS 7.0). Review fixes applied (Biome includes, depcruise electron rule).
- Carry-forward for WO7: re-verify `engine-no-electron` once electron is installed (resolved `node_modules/electron/` path); add `apps/desktop` entries to knip.json. Every package overrides base tsconfig (`types`, DOM lib, `jsx`) as needed.
- Contracts reviewed by Opus and fixed (LLM-friendly arrays, non-recursive conditions, gameType union, {x,y} tiles, seq + richer events). Spike: Claude CLI produced a valid Blueprint; adapter requirements added to plan Task 4. Contracts FROZEN.
- WO4a/4b/5/6 done + reviewed + fixed. Claude adapter verified against the real CLI (subscription login, structured output, cancel, tree-kill). Child env is allowlisted so API keys can't silently override the subscription. Director stage runs end to end from `npm run engine -w @ce/engine -- make --prompt ...`.
- Carry-forward for WO7: abort all running builds on app quit.
- Security review of the shell (Opus): must-fix after WO7b lands — fuse GrantFileProtocolExtraPrivileges off; per-URL CSP (+ base-uri/form-action/object-src 'none', frame-ancestors 'none', frame-src ce-player://player); ce-app handler try/catch + nosniff; will-frame-navigate guard; deny device/HID/serial/USB/display-media/downloads. Later: drop corsEnabled if possible, webviewTag false, no DevTools in packaged builds, check event.senderFrame on IPC.
- Requirements for WO8 `ce-player:` frame: scheme standard+secure only (no corsEnabled/bypassCSP/SW); handler serves a fixed allowlist of player build files; iframe `sandbox="allow-scripts"` (never allow-same-origin) + `allow=""`; frame CSP `default-src 'none'; script-src ce-player://player; img-src blob: data:; connect-src 'none'; frame-ancestors <app origin>`; Pixi via `pixi.js/unsafe-eval` import (no 'unsafe-eval'); data + assets via MessageChannel transferables (frame origin is null); zod-validate every message and check event.source both ways.
- WO7c done: hardening applied; ce-player frame works in dev + packaged (MessageChannel, strict CSP, origin null). Open risk for WO9: packaged exe still honours a --remote-debugging-port switch — quit in main if app.isPackaged and that switch is present.
- WO8 done: skeleton screen verified with real Claude (Director questions render, cancel works). Note for M3: Director currently invents suggestions beyond the world pack (e.g. a character from another story) because the world summary is a placeholder — M2/M3 must feed the real pack and constrain options to world ids.
- WO9 done: 5/5 e2e pass against the fake CLI; Stop hook runs `npm run check`; packaged builds refuse debugger switches. M0–M1 implementation complete; milestone review next.
- M0–M1 milestone review (Fable 5.2): READY FOR M2/M3; check + e2e green; security probes confirmed. Inputs for the M3 plan:
  1. Contracts/IPC stop at the Director: add worldId to StartBuildRequest, `ce:submit-answers` + HostCommand + `awaitingAnswers` machine state, blueprint delivery on completion; move DirectorOutput into contracts.
  2. Player is the long pole: split a DOM-free core (state, dispatch, conditions, dialogue, clues, accusation, win) usable by the Tester in Node, then the Pixi view on top.
  3. Per-stage options in run-build (stage id, default timeoutMs, model); no hardcoded "director".
  4. Stage registry instead of the regex md-inlining Vite plugin; inject worldDir via engine-host.
  5. Engine host must exit after shutdown (quit currently waits the 2 s grace).
  6. Security e2e (CSP, sender checks, nav guards, ce-app path) + host-crash e2e.
  Later: host crash orphans CLI grandchildren; CE_CLAUDE_PATH honoured when packaged; FAKE_CLAUDE_ in prod allowlist; `npx ce-engine` broken (npm script works); typed build.failed.reason; detect().signedIn; SVG-art spike.
- Player view done; cosmetic: adjacent token labels overlap (fix in M7 visual pass).
- 2026-12-05 M3 DONE: real app + real Claude built "The Clerk, the Storm, and the Missing Page" (3 rooms, 6 clues, culprit Wick Pollard) in ~80 s / $0.22, 0 repairs, 0 canon issues; won with real key presses. Screenshots: docs/demo/2026-12-05/. E2E stable (fake per-stage CLI); 536 unit tests.
- UX issues from the live run (next wave): stage cards show raw streamed JSON; "New clue" toast overlaps the dialogue box; default white scrollbar in notebook; room renders small in the frame; some clue text clips; adjacent token labels overlap.
- Still open from M2: World explorer screen (T6); Director options constrained to world ids (T7).
- M7: tokens/theme done (localStorage persistence; swap to settings IPC in T7). Carry-forward: BrowserWindow.backgroundColor per theme to avoid flash; existing screens use neutral-* until T7.
- M7 T4A done. Wiring notes: PromptInput maxLength must come from contracts (2000, not 1000); knip needs src/**/*.stories.tsx as desktop entry once screens consume components.
- Tamsin pack hand-cleaned after curation (≈110 text fields, 34 quotes expanded, ≈75 sample lines verified). WARNING: re-running tools/world-builder/curate.mjs would overwrite these edits — treat worlds/quillbarrow/*.json as the source of truth now; future world-builder runs must merge, not overwrite.
- Live Build (T5a/b) done. Found in replay: canon name-scan false positive ("Muttered the Mayor'd"); board labels crowd in busy rooms; Writer stage ~50 ms React work per event in dev (check in production build).
- 2026-12-06 M7 DONE (Red Thread, light + dark): crew cards, cue lights, book pane with footnoted quotes, pencil→ink board with paced red threads, inspectable finished board + Play button, themed game (dialogue with real book quote, notebook, accuse, spoiler-free lose), in-app Motion setting (System/Full/Reduced), hidden test mode (CE_HIDDEN; agents never show/focus windows). 881 unit, 106 storybook, 10 e2e. Demo shots: docs/demo/2026-12-06/.
- Backlog: M4 Explore game type; M5 art (engraved-ink art kit + Claude SVG props); M6 deeper canon judge (agent); live steering/annotation (stakeholder's "later version"); M8 shelf/onboarding polish; M9 packaging/signing; Codex adapter; per-world crew themes beyond Tamsin.

## M11 The Burrow + M10 Settings/accounts — dispatch table (execution session, 2026-12-06)

Plans: `plans/2026-12-06-m11-burrow.md`, `plans/2026-12-06-m10-settings-and-accounts.md`. Workers run as T3 delegated
tasks ("Claude Work" account); code writers in their own worktrees, spikes in the main checkout writing only their note.

| WO | Work order | Model / effort | Isolation | Depends on | Status |
|---|---|---|---|---|---|
| A2a | Blueprint world refs accept dataset slugs (`WorldRef`) + slug fixture | Sonnet / medium | worktree | — | done d60e21c |
| A2b | Canon v2 (`CanonClaim` contract + `checks/canon-v2.ts`) | Opus / high | worktree | — | done 2ca907e |
| A2 review | Fresh review of A2a + A2b | Opus / high | read-only | A2a, A2b | ACCEPT WITH FIXES |
| A2-fix | belongs_to false error, name-mismatch → warning, stable issue ids, possessives, out-of-world, owns↔belongs_to | Opus / high | worktree | review | done b652d60 |
| H1 | pixijs skill: strip remote-fetch line, re-hash lock | Haiku / medium | main | — | done 7fcdb56 |
| C1 | Bot style sheet, 3 styles × 9 types × 10 states (Storybook) | Opus / high | worktree | — | done ed53576; **owner picked B · Ink & wash** |
| B0a | CLI spike: streaming, cache, resources, skills, MCP | Sonnet / high | main (note) | backup | done 236ad2e |
| B0b | Render spike: hidden window + capturePage, GPU on/off | Sonnet / high | main (note) | — | done 7eba70f |
| B0c | Config-corruption spike (50 spawns, stagger, `--no-session-persistence`) | Sonnet / high | main (note) | B0a | done aa40c62 (no corruption) |
| QW | Stable per-stage cwd + cache-token usage (B0 quick win) | Sonnet / high | worktree | B0a | done fda1208 |
| A3a | Stage/event contracts accept slugs; `getDataset` IPC | Sonnet / medium | worktree | A2a | done fca72c6 |
| A3b | Synthetic mystery dataset fixture | Haiku / medium | worktree | — | done 9ef51bd |
| A3c | `createWorldView` helper | Sonnet / medium | worktree | — | done e658384 |
| A3d/e/f | Director+Lorekeeper / Designer / Writer dataset path (strangler: `dataset?` input, legacy untouched) | Sonnet / high | worktree ×3 | a, c | done 6b3a64a, 04f2773, 2492e5e |
| A3g, A3i | Engine helpers on slugs / dataset IPC in main | Sonnet / medium | worktree ×2 | a, c | done d9383ae, 436f696 |
| A3h | run-build dataset path (strangler) + cache usage wiring | Sonnet / high | worktree | d–g | dispatched |
| A3x | `--no-session-persistence` in default args | Haiku / medium | worktree | B0c | dispatched |
| A3d2 | Lorekeeper full compact roster | Sonnet / medium | worktree | A3d | dispatched |
| A3h, A3j–q | see `work-orders/2026-12-06-m11-a3-split.md` | | | | waiting |
| B1a | Orchestrator contracts (`orchestrator.ts`) | Sonnet / medium | worktree | A2 | done 497156c |
| B1b | Critic + playtest contracts (`critics.ts`) | Sonnet / medium | worktree | B1a | done 5958259 |
| B1d1 | crewSize/criticPanel settings, `ce:send-message`, shared Question | Sonnet / medium | worktree | B1a | done 6d06b03 |
| B1c | §4.9 events + cache fields on `usage.updated` | Sonnet / medium | worktree | B1b, QW | done a9269a7 (`bot.spawned.botType`) |
| B1d2 | HostCommand `message` + settings store accepts crewSize/criticPanel | Sonnet / medium | worktree | B1d1 | done c7d0307 |
| D1a | `<TypeOn>` + `useSpringAutoScroll` + ↓ latest pill | Sonnet / high | worktree | C1 pick | dispatched |
| D1c | Event playout buffer (pure) | Sonnet / medium | worktree | — | done 0cd7cc2 |
| D1b | Note/plane flight, hatch/retire/fall/iris transitions (Style B look) | Sonnet / high | worktree | — | dispatched |
| 10.0 | Spike: headless `claude auth login` | Opus / high | main (note) | — | done 8b7c24f (headless works) |
| 10.1a | Account contracts (`accounts.ts`, Settings, StartBuildRequest, IPC names) | Sonnet / medium | worktree | — | done ae22752 |
| 10.1b | HostCommand/HostMessage account commands | Sonnet / medium | worktree | 10.1a | done 97ec467 |
| 10.2a | Per-account ClaudeProvider + `mergeAccountEnv` | Sonnet / high | worktree | QW | done 93c1929 |
| 10.2b | authStatus / signIn / signOut + fake CLI auth | Sonnet / high | worktree | 10.2a | dispatched |
| 10.3a | Secrets store over safeStorage | Opus / high | worktree | — | dispatched |
| B2 plan | B2 interfaces + split (read-only) | Opus / high | read-only | B1 | dispatched |

- 2026-12-06: execution session started; baseline `npm run check` green on 8d6990c (890 tests). `~/.claude_work`
  `.claude.json` + `.credentials.json` backed up to the session scratchpad before B0 (no `settings.json` exists there).
- 2026-12-06: owner allows normal (visible) testing too; hidden mode stays the agents' default.
- First wave landed (A2a, A2b, H1, B0a, B0b, 10.0, 10.1a, 10.1b, A3a–c); each gated by `npm run check` + `npm run e2e`
  (10/10) on master before commit. Check now 1011 tests.
- Pre-existing drift found by H1's hash check: `skills-lock.json` `shadcn.computedHash` doesn't match the committed files
  (since 93cb0c1). Re-vet shadcn and fix the hash in a housekeeping order.
- Second wave landed: A2-fix, A3d/e/f (strangler dataset paths), QW (stable cwd), B0c, B1a, B1b, B1d1, C1. Owner picked
  bot style **B · Ink & wash** (Phase D builds it). Check 1101 tests; e2e 10/10; storybook 111/111.
- Rule learned: the app takes a single-instance lock, so two `npm run e2e`/`dev:hidden` runs anywhere on the machine
  (any worktree) make each other's launches exit ("Target page, context or browser has been closed"). Workers don't run
  e2e; the orchestrator runs it alone after each merge.
- WO10.3 note: `mergeAccountEnv` drops `CLAUDE_CONFIG_DIR` when no `configDir` is given, so main's `resolveAccountEnv`
  must resolve "inherit" itself (account `configDir` ?? the app's non-empty `CLAUDE_CONFIG_DIR`) and always send it.

### Wave log (cont.)
| WO | Status |
|---|---|
| A3h run-build dataset path + CLI `--dataset` | done 57a31bc |
| A3j host dataset path (was behind an env flag until A3p made it the default; the flag is gone, A3q1c) | done b2f6f82 |
| A3x / A3d2 `--no-session-persistence` pinned / Lorekeeper full roster | done 45a4b66, a934a42 |
| 10.2b auth status / sign-in / sign-out | done d507eb2 |
| 10.3a secrets store / 10.3b account discovery | done 4213767, 849b29e |
| D1a TypeOn + auto-scroll / D1b flights + transitions | done dabc134, 1503d14 |
| B2 split doc (frozen interfaces) | a7f888e |
| B2-0 types/constants/helpers + pure-layer rule | done 30f3b73 |
| B2a1 order machine + slots / B2a3 journal | done 806f4c4 |
| B2b2 ledger / B2d1 scheduler | done b01647c |
| B2c0 provider hooks / fake-CLI temp-dir guard | done 577086e, 4e21c4f |
| D2b crowd sim | applied, gating with D2a/D3a |
| Running: D2a Bot, D3a Director chat, B2a2 workbench, B2b1 validate, B2d2 quota+cost, B2c2 PID ledger+memo, B2c1 retry+watchdog, B2d1-fix `crew` wait reason | dispatched |
- Check now 1601 tests; e2e 10/10 after every merge.
| D2a Bot (ink & wash, 20 at 60 fps) / D3a Director chat / D3b question card + needs-you + crowd strip / D4 dataset drawer | done 70a3c93, 9a9772c, f45afcd, 1074016 |
| B2a2 workbench / B2b1 validate / B2d2 quota+cost / B2c1 retry+watchdog | done 5c54d93 |
| B2c2 PID ledger + memo / `crew` wait reason / D2b crowd sim | done e6fdaa6, 2fd7b75, 4feaba8 |
| A3k World Explorer on dataset (structural e2e) / A3l live-build data layer / A3n in-game dataset quotes | done 0e7c3a6, d0403e3, fd009bb |
| B2a4 reducer / B2b3 gates + budgets | done dc1a952 |
| flake fix (host dataset tests) / retry: not-installed fails | done 4f7c86f, d2966f3 |
| Running: A3m drawer in Live Build, D5a peek, D5c controls + phase rail, D5b critics' corner, load-robust spawn tests, B2a4-fix (`consumedCustomer`), B3a mailbox | dispatched |
- Check 1967 tests; e2e 10/10. Lesson: with ~9 agents running Vitest the machine saturates; spawn tests with fixed sleeps
  flake — tests must wait for outcomes. Storybook's first run after new imports can fail on Vite dep re-optimisation
  ("Failed to fetch dynamically imported module"); rerun passes — housekeeping: pin `optimizeDeps.include` for stories.
- B2 notes: `reduce(wb, a, meta?: {seq, at})`; escalation = order stored `failed` with reason; `checkBudgets(wb, now,
  startedAt)`; MIN_CLUES 3; a critic fix = re-check marks the finding `dropped` ("fixed at v<N>"). Open for B2b5:
  `build.finish` has nowhere to store title/pitch/gameId and `finishRefused` isn't carried by an action.
| B3a mailbox | done ed112b1 |
| A3o1 first REAL dataset build (engine CLI, fixed pipeline) | done — see baseline below |
- **B10 baseline #1 (fixed pipeline on the real dataset, 2026-12-06):** 166 s wall, $0.586, 8 calls (director 2,
  lorekeeper 1, designer 2 incl. 1 repair, writer 3); cache read 25.0K / created 100.2K tokens (stages don't share a
  prefix, so first calls per stage miss); 3 rooms, 5 clues, 7 cast, 24 dialogue nodes; canon v2 0 errors / 12
  `unknown-name` warnings; tester solvable after one designer repair (2 unreachable clues on the first pass).
- Privacy decision: fixtures, stories and e2e use the SYNTHETIC mystery world only. A3o2 re-records the dev replay
  log + e2e fake-CLI stage fixtures from a real build over the synthetic world; A3p points e2e at a synthetic worlds dir
  (`CE_WORLDS_DIR`) and flips the dataset pipeline on. The real-data game is only played/screenshotted (A3o3).
| A3m drawer in Live Build / D5c controls + phase rail / load-robust spawn tests | done 58a0fdd, 830b1a8, c4bb1d0 |
| B2a4-fix consumedCustomer / D5a peek panel | done 70fdc18, 70ced49 |
| B2b4 Director runner + wake / B3b consult / per-call cost + CLI paths / D5b critics' corner | done 0f8b0b4, 6ee58e2, 894deeb, 63dab60 |
| A3o2 synthetic real build → dataset replay log + stage fixtures (105 s, $0.23) | done 92fecf1 |
| dedupe heuristic / B2b5a checks-runner + `slot.lock` (check-gated; e2e confirmed in the next batch) | done 03885e7, 3b8050e |
| B5 live JSON / D6a view model (+ contract gaps, work-counting perf test) / Storybook robustness | done cf2815c, 45d6177, c3ba2b4 |
| **A3p dataset pipeline default; e2e on a synthetic world** (legacy escape hatch since removed, A3q1c) | done 8de1ecf |
| **B2b5 Burrow engine shell** (journaled loop end to end under a fake clock) | done 193569c |
| Running: B2c3 resume/kill-9, B2 seams (quota ms, build.completed title/pitch), A3q1a stage legacy removal, 10.3c accounts store, D6b Burrow screen, B4–B10 planning pass | dispatched |
- Check 2234 tests; storybook 258; e2e 10/10. Open: Studio/WorldExplorer hard-code world id `tamsin` (e2e's synthetic
  world sits under that folder name) — fix with D6. Inspector verdict format to be defined in B4.
- **Disk-full incident (2026-12-06):** C: hit 0 bytes free mid-wave (≈99 worktrees × ~480 MB node_modules); T3 failed
  with SQLITE_FULL and killed B2c3, D6b, A3q1a, B4-1, B4-2. Freed 34 GB by removing node_modules from 72 merged worktrees;
  failed orders restarted in their own worktrees. Rules: ≤ 3 writers; check `df` before a wave (keep ≥ 10 GB); remove a
  worktree's node_modules once its order is committed.
| 10.3c accounts store (fix order queued: disabled default, mkdir-after-save, device-name ids, queue + log tests) | done 4c800de |
| B4-0 provider flags (+fix: whitespace split for token redaction, loopback-only MCP URLs) | done f5f4424 |
| B4-2 bot catalogue + schemas (fix order queued, see B4 split "Review carry-forwards") | done 9dc9949 |
| A3q1a+b stages + run-build dataset-only (fix: restore writer/lorekeeper validation tests) / B2c3 resume + kill-9 (+fix: spawn log, ledger spawn gap) | in review |
- Host wiring order (10.4) must pass the account's config dir as the adapter's `configDir` option: `mergeAccountEnv` drops
  `CLAUDE_CONFIG_DIR` from env, so `resolveAccountEnv`'s `env.CLAUDE_CONFIG_DIR` must be split out or every account runs
  against `~/.claude`. Legacy pack leftovers for the A3q1 world-pack order: `build/builder.ts` (`world?`, `namesOf`),
  `pipeline/machine.ts` (`sourceOf`), `pipeline/focus.ts` (`char.` branch); A3q1c (done) removed the legacy-pack
  env hatch and made `RunBuildOptions.dataset` required.
| B4-1 engine hooks (+fix: lookup answers kept whole) / B4-2-fix / B4-3 patch mappers (+fix) | done b5f8639, b961fac, 30cdd91, 4de3caf |
| A3q1a+b stages, run-build, CLI dataset-only (+ test restore) / A3q1c escape hatch removed / 10.3c-fix | done 75d4d69, 704b5cf, fba1fdc |
| B2c3 resume + kill-9 (+ spawn log, ledger spawn gap) / B8a1 blueprint playtest | done db0617a, 232d2f6 |
| B2c4 PID tune (done, unreviewed) · B6-1 fake CLI v2 (rejected: schema-invalid fault ends wrong) · D6b Burrow screen (rejected: layout) | uncommitted in their worktrees |
- Check 2451 tests; e2e 10/10 after A3q1c.

## 2026-12-06 — redirect: any game, bots write code (M12)
- Owner: no fixed game types. Bots write real game code; any genre incl. real-time and 3D; the user picks the engine
  (Phaser / PixiJS / Three.js / Canvas); the Director asks question rounds and gets a brief approved; canon on strings in
  code; tester bots prove the game with tester-only functions; play / export / source / remix; delete the old system.
- **All M11 work stopped** (D6b-fix and B4-4 cancelled mid-run; B4-5…B4-10, B8a1-fix, B8a2… not started). Spec rev. 3
  approved: `specs/2026-12-06-studio-any-game-design.md`; plan: `plans/2026-12-06-m12-studio.md`; studio-kit research:
  `research/2026-12-06-studio-kit-skills-mcps.md`. Execution moves to a new orchestrator chat.

## M12 The Studio — execution (orchestrator session, 2026-12-06)
| WO | Status |
|---|---|
| 0a B2c4 PID-ledger tune (review: accept, Opus) | done e220f22 — check 2454 tests; e2e 10/10 |
| S3 replay + LLM tester (Opus; review: accept, Opus) | done — GO/GO: 15/15 fresh-process replays identical (batch 1/7/60/240); Sonnet won 3/3 with inputs only, 8–23 turns, $0.05–0.09/run, total $0.20. Easy level → S3b added |
| S1 engines in the sandbox (Opus) · S2 build in the utility process (Sonnet) | reported; docs in review (Opus). S1: one CSP for all four engines, no network, scheme stays standard+secure, assets inside the bundle; pins Phaser 4.2.1, pixi.js 8.23.0, three r187, rapier-compat 0.21.0, planck 1.5.1. S2: native esbuild as an extraResource + ESBUILD_BINARY_PATH (esbuild-wasm ~40× slower); engine pre-bundled to an IIFE global, game bundle ~11 ms; type-check in its own utility process, warm edit 85–180 ms |
| 0b-1 host provider per command + account commands (Sonnet; review: accept, Opus) | done 62c8240 — check 2475; e2e 8/10 + the 2 failures passed on rerun (status line >5 s under another agent's load) |
| Phase X map (read-only inventory) | done d749a6d (`plans/2026-12-06-m12-phase-x-map.md`) |
| S1 doc (review: accept, 2 wording fixes) | done 172b9eb |
| 0b-2b accounts IPC + preload (review: accept, Opus) | done f60f9da — check 2493; e2e 10/10 |
| 0b-1-fix shutdown waits for sign-ins (review: accept, Opus) | done 911c30c — check 2497; e2e 10/10 |
| X-3b Burrow core decoupled from Blueprint/tester (review: accept, Opus) | done 09c6749 — check 2498; e2e 10/10. No default tester → the tester gate BLOCKS finish ("tester has not run yet") until Phase Q injects one |
| X-1 renderer stops building/playing (review: accept, Opus) | done 87569dd — check 2346; e2e 2/10 by design (status + world explorer pass; build/play flows removed in X-2) |
| X-3a canon v2 standalone (review: accept, Opus) | done ee0407d — check 2318 (8 skipped: 5 old-pipeline tests until X-4); e2e covered by the X-2 run |
| S2 build spike, after S2-fix (re-review: accept, Opus) | done (this commit) — esbuild native as extraResource, sha256-pinned and verified before each service start, main-built minimal env; lstat/realpath/nlink-safe project reader with caps; engine kit pre-bundled to S1's rules, smoke-tested under the S1 CSP |
| S5 AI-audio survey (reject → S5-fix → re-review: 2 citation slips, fixed by the orchestrator) | done (this commit) — first: ElevenLabs (`eleven_text_to_sound_v3` SFX + music, one key; free plan non-commercial); fallback: Stability Stable Audio 2.5 (seed, flat 8 credits). Owner picks + supplies the key in Phase P |
| 0b-2a engine-client account requests (review: accept, Opus) | done e1e336d — check 2356 |
| X-2 main/preload/frame/e2e (review: accept, Opus) | done 29ea9d6 — check 2339; e2e 4/4 (covers 0b-2a, X-3a) |
| X-4 engine old pipeline deleted, 64 files (review: accept, Opus) | done 5f9bf09 — check 2105 |
| 0b-2c main accounts wiring + e2e isolation (review: accept, Opus) | done 0d0c049 — check 2118; e2e 5/5 (temp userData + temp home per test; first-run discovery test) |
| X-5 @ce/player deleted; AGENTS.md + depcruise updated (review: accept, Sonnet) | done 7038947 — check 1958; e2e 5/5 |
| WO10.4a Settings screen (reject → fixed → accept, Opus) | done 27c77cf — check 1972; e2e 5/5 |
| WO10.4b Accounts cards (reject: 15 s empty-list poll → main list() waits for first run → accept) | done 1e7ac20 — check 1898; e2e 5/5 |
| WO10.4c sign-in/out flow (reject ×2 → accept, Opus) | done 037c8a0 |
| WO10.4d add/edit/duplicate form + rescan (reject: secret rename, arrow-key dialog, device-name ids, shared folders → fixed → accept) | done 330399f |
| WO10.6a accounts e2e (sign-in, default, secret never leaks, managed-folder removal; review: accept, Opus) | done abbf213 — check 2304; e2e 9/9 |
| WO10.6b e2e hardening (review: accept with notes → applied) | done (see git log) — no show/focus events and `expectHidden` after every test; unreadable files may be skipped only if named LOCK; `expect.poll` removal; e2e 9/9 |
| K2 studio-kit three r187 (llms-full split; mostly TSL) | done b993e6f · K2b core three skills running |
| Phase N design (rev. 1 → 4; three Opus reviews + one verification; design converged at rev. 2, rev. 3–4 fixed the split so every order stays green) | **frozen** — `plans/2026-12-06-m12-phase-n-contracts.md`, waves W1–W19 |
| K1 studio-kit Phaser + PixiJS | done c37fa7c |
| X-6 contracts (review: reject — lost default-in-options refine → fixed → accept) | done 6f4893a — check 1916; e2e 5/5 |
| X-7 WorldPack retirement (review: reject — FactId regex lost its escaped dot → fixed → accept) | done (see git log) — check 1873; e2e 5/5. **Phase X complete** |
| Phase N contracts design (Opus) | review: ACCEPT WITH CHANGES (Opus xhigh) → rev. 2 queued for a writer slot |
| Phase X deletion inventory (read-only, Sonnet) | running |
| 0b host wiring, rest: 0b-2a (after X-1; supersede rule added from the 0b-1 review) engine-client account requests + sign-in URL allowlist + `account` fail reason; 0b-2b accounts IPC + preload; 0b-2c index.ts wiring | queued behind the spikes (≤ 3 writers) |
- Note (0a review): `kill9.test.ts` still cites a removed `SPAWN_TOLERANCE_MS` and a symmetric ±2 s helper window; harmless (stricter), tidy with the next engine-test order.
- S3 carry-forwards for Phase Q / tester API v1: the proof hash is only as strong as the game's `snapshot()` (say so in
  the tester-api skill or derive it generically); run-time text capture must be per simulation frame, not per draw; the
  play server runs tool calls strictly in order (Sonnet sends two in one message) and must fail loudly when its MCP server
  doesn't connect (the CLI only reports it in `init.mcp_servers`; the model then fakes tool calls as text).
- 0b-1 review notes queued as a small fix order: host `shutdown` should also wait (within the grace) for active
  sign-ins so the `claude auth login` tree is killed before exit; guard the sign-in failure handler's `.finally`.
- Load flakes seen: `kill9.test.ts` (90 s timeout in a full run while two spikes ran Electron; 11 s alone, green on rerun);
  e2e status line > 5 s while another agent ran Vitest. Run e2e only when no delegate is in its check step if possible.
- S1 review (accept) carry-forward for Phase K: the Phaser 4.2.1 tarball has no `phaser4-core` router skill, but R3's
  Coder (Phaser) loadout (R3 §1) names it — fix the loadout when vendoring.
- S2 review: REJECT → S2-fix (Opus): symlink/junction-safe project reader in map mode with caps; esbuild binary sha256
  pinned in the integrity-checked main bundle and verified before spawn (or a written risk acceptance); pre-bundles built
  to S1's rules (pixi unsafe-eval, Three `import.meta.url` define, Rapier-compat) and the smoke test re-run under the S1
  CSP in a sandboxed iframe on a standard+secure scheme; minimal env for the utility process + esbuild child.
- 0b-2b review (accept) carry-forward for 0b-2c: main's `sendProgress` must never throw (check `isDestroyed()`, catch).
- X-3b review carry-forwards: canon no longer lore-checks the assembled game (checkBlueprint gone) — Phase T/Q re-add a
  check over the built files (strings.extract + run-time capture); when the Burrow engine is wired (Phase R), a missing
  tester should read "no tester configured", not "the tester has not run yet".
- 0b-2c review notes: first-run discovery holds the accounts store lock (builds started meanwhile queue up to ~10 s+
  with no UI progress) — the Settings/Studio UI should show "checking accounts…"; a relative CE_USER_DATA_DIR throws
  (dev/test only).
- X-5 review note: AGENTS.md still calls the frame "sandboxed player frame" — reword to "game frame" when Phase U/F lands.
- X-6 review note for Phase N: `DirectorTurn.ask` allows 1+ questions (orchestrator.ts ~L148) but
  `build.awaiting-answers` requires 3–5 — a Director asking 1–2 questions would fail host-protocol validation. Phase N's
  question-round contracts must reconcile them.
- Phase N decisions (orchestrator, from the design review): atomic per-order writes (staged, committed in
  `order.complete`); case-folded path keys; nothing a bot writes can influence `src/ce/**`; proof hardened (no-input
  control, fuzz wins, engine-picked seed, full-state hash); no "you decide" on the engine; canon includes run-time
  captured text; gates keyed by input hashes. **No cap ever fails a build**: soft cost cap = Director notice; hard cost cap,
  MAX_ORDERS, MAX_DIRECTOR_TURNS pause the crew with a needs-you card (continue / raise / stop). Brief edits approve only via
  "Approve with edits". Split keeps check green per order (additive contracts → engine beside slots → studio default →
  delete slots).
- S3b (review: accept, Opus): stress level won 3/3 (20–32 turns, $0.13–0.22, 2-frame jump window), unwinnable variants
  reported 2/2 (22/26 turns) — prompt-primed, so Phase Q re-tests detection with neutral examples and a game without
  physics numbers. Phase Q carry-forwards: tools game_sequence / game_rewind (prefix replay, 2–4 ms) / game_report;
  strict in-order execution; checkpoint hash after a frame's inputs apply (excludes the future queue); after a rewind,
  report state with keys already released.
- K2 finding: three.js r187 `llms-full.txt` is ~7.4k lines of TSL reference + an index of ~880 doc URLs — NO core-class
  docs (scene, camera, materials, loaders). Queued K2b: adapt `CloudAI-X/threejs-skills` (MIT, R3 §2 S7, pin
  0e181866…, targets r186 → annotate for r187; strip `npx @gltf-transform/cli`) for core-API coverage, same vetting.

### Phase N execution
| WO | Status |
|---|---|
| N1 paths (reject: node_modules writes → fixed → accept, Opus security) | done 73d7994 — 34 tests |
| A0 desktop role maps (accept) | done 5c880b8 |
| A0b engine role maps (reject: catalogue tests iterate every BotType → fixed → accept) | done f0df64b — wave 1 complete |
| N2 project contracts (reject: col cap → fixed → accept) | done 8ddc681 — 47 tests |
| N3 tester API v1 (accept, Opus) | done c585183 — 56 tests |
| N4 brief contracts (reject ×2: placeholder bypasses, slug `new`, dotted TBD → fixed → accept) | done 48fe6bd |
| A1a roles, orders, Director turn, critics (accept, Opus) | done (see git log) — check 2323 |
| A1c IPC + settings (scope cut: no `Settings.bots`, see owner direction; review: accept with notes, Opus) | done (see git log) — check 2336; e2e 9/9 |
| A1b events + `budget` pause (review: accept with notes → fix: `AssetSource` derived from Art/SoundSource, `order.queued.writes` 1–20, `design.updated.modules` ≥ 1) | done 4075e81 — check 2414; e2e 9/9. **Wave 4 complete** |
| B0 engine types (+ `files.engine`, `importedFrom`, `budget.raise`; review: accept with notes) | done f76359e — check 2488; e2e 9/9 |
| C1 desktop studio state (reject-lite: build staleness, stable empties → fixed) | done f60af10 — check 2536; e2e 9/9 |
| C3 critics evidence + studio phase rail (fix: "Art & Sound" truncated) | done 6ac3e82 — check 2564; e2e 9/9. **Wave 5 complete** |
| W6–W7: B1a file store (in review) · C2 Peek diff · B5 role reports + catalogue · B9 budgets pause + CLI pins | running |
| Phase W+T design (rev. 1 → review: 5 must-changes → rev. 2 → verification: 3 wording fixes applied) | **frozen** bd97a5b — `plans/2026-12-06-m12-phase-wt.md`, 41 orders; first wave W0 (MCP spike), T1, W4, T16 |
### Phase 0c usage meter (owner request)
- Research done (`research/2026-12-06-usage-meter.md`): CLI only — Claude `get_usage` control request, Codex
  `app-server` `account/rateLimits/read`; owner OK'd Codex CLI use for usage. U0 verification running (read-only).
- 2026-12-06 17:40–17:50 UTC: the Claude Work 5-hour limit stopped all four delegates (N2, U1, the 10.4c fix-2
  re-review, the K2b vetting); the other Claude account was already at 0 %. Resumed in their own threads (same
  worktrees, partial work kept) right after the 12:50 pm ET reset. Lesson: pace Opus-xhigh reviews; check the usage
  meter before a wave once it exists.
- Queued hardening order H1 (from the U3 review): packaged builds must ignore the dev/test CLI overrides
  `CE_CLAUDE_PATH` and `CE_CODEX_PATH` (main strips them from the engine host's env when `app.isPackaged`), and the
  `FAKE_CLAUDE_*` / `FAKE_CODEX_*` env prefixes stay test-only. Both providers today honour the overrides always.
### Phase 0c usage meter — progress
| WO | Status |
|---|---|
| U0 probes verified (read-only) | done 44cac34 |
| U1 usage contracts (reject → fixed → accept) | done 1a9c874 |
| U2 Claude probe (accept) · U2b polish (accept) | done 018a098 · 3e3063c |
| U3 Codex probe (reject: unsafe reset ms → fixed → accept) | done 9e0f2e1 |
| U5 view model (reject: stale dropped → fixed → accept; owner's numbers exact) | done 60801f5 |
| U4a host usage command (accept) | done cdfe345 |
| U4b main usage service (review: accept with notes → focus refresh fix) | done b89e237 — check 2462 |
| U4c IPC/preload + e2e (fix: no startup probe, forced refresh on account change, push proven) | done 988543b — check 2583; e2e 10/10 |
| U6 widget (screenshots to the owner first) | queued for the next writer slot |
| H1 packaged builds ignore CLI overrides (reject: accounts store needed the gated env → fixed → accept) | done b852314 |
| K2b/K2c three-core skills | done 068eb7b · 909cf3e |
- Combined e2e after U2b + 10.4d + U3: 5/5.

### Owner direction on assets and providers (2026-12-06; replaces the side-chat decisions relayed earlier)
1. **Art** defaults to the Artist drawing in code (SVG, canvas drawing, shaders, 3D primitives; simple, clean art).
2. **Sound** defaults to procedural (ZzFX / plinkfx), written by the Sound bot in code.
3. Generated or downloaded assets are optional, never required for a build to finish, offered only when available AND
   approved by the user in the Director's question round, per game: AI images via Codex (only when Codex is signed in);
   AI audio (only when a key is saved; ElevenLabs first, Stability Stable Audio 2.5 fallback, per S5); free internet
   sounds when no audio key is saved — explicit per-game permission, CC0 / public domain only unless the user agrees to
   attribution terms, source URL + licence + author recorded per file, downloaded by the engine (never the game or a
   bot), same type/size checks as uploads before `sounds/`. "No" → procedural.
4. Research spike WO12.S6 (free CC0 sound sources and how the engine fetches them for the bots) — **done**
   (`research/2026-12-06-free-sound-sources.md`; review: accept with notes, Sonnet; the orchestrator applied the
   notes: Mixkit claim softened to unverified, mirroring caveats (strip logos, no endorsement, third-party rights),
   Openverse's "made using Openverse" credit made a requirement, `license_url` treated as optional). Pick: curated
   Kenney + hand-checked OpenGameArt CC0 catalogue, pinned by sha256, downloaded once after approval, matched offline;
   fallback Openverse (cc0/pdm, anonymous, second consent, upstream re-check). Orchestrator decisions for Phase P:
   the fallback is built after the catalogue and starts limited to `wikimedia_audio` (Freesound's API terms bar
   scraping); where the pinned archives are hosted (Kenney's direct URLs re-pinned at curation vs. our own mirror,
   which a private repo can't serve anonymously) is settled in the Phase P order.
5. Codex is the only provider we can test, so media generation is tested through Codex only (image generation). AI
   audio stays built but untested until a key exists.
6. **Every bot role runs on Claude.** Codex only for optional image generation and the usage meter; no Codex bot-run
   provider, no per-role provider setting unless the owner asks. → A1c told to drop `Settings.bots` / `BotProviders`;
   Phase P's "Settings → Bots" dropped; S4 narrowed to Codex sign-in, status and image generation.
7. Order: Claude-only work first (Phase N/W/T/K/R/Q/U, usage-meter wiring and widget, accounts e2e). S4 runs when
   Phase P starts; internet-sound fetching lands with the Sound bot (Phase R/P). Plan updated to match.
- Phase N follow-ups from the direction (after S6 reports): a small additive contract order — SoundSource `internet`
  (sound-source card offers it only with no AI-audio key; allowYouDecide stays; recommended stays `procedural`),
  per-file provenance (source URL, licence, author, retrieved, sha256) on `asset.created` + a project credits file kept
  in exports; the frozen doc's §1.5 `BotProviders` and "a role on codex … fails start with `account`" are void.
- A1a review notes (accept) → carry-forwards: (1) a free question id `card-<topic>` can collide with an engine-built card
  id and fail `QuestionRound` uniqueness — refuse free ids starting `card-` in B2; (2) a `studio` ask during a mystery
  build is accepted by `validate.ts` without a card, so the Director could wait forever — B4 rejects it (or reject now);
  (3) the scribe running cap stays 3 until D3 drops planner/tinker/tuner, then lower it with them; (4) nit: evidence
  `text` allows "" (doc gives only a max).
- A1c review notes (accept) → carry-forwards for Phase R/P: `ipc.ts` ~L246 comment says "Live files" but `ProjectFile`
  accepts `deleted: true` (fix the comment or drop the flag when the handler lands); `settings-store.ts` ~L37 logs
  unrecognised key NAMES — inside `media` a pasted secret used as a key name would be logged (log a count instead);
  `StudioStartBuildRequest.prompt` accepts whitespace-only (trim like `SendMessageRequest`); `ce-api.ts` ~L55
  `setSettings: Partial<Settings>` admits `media`, which the store drops (tighten in Phase P); `utf8Bytes` duplicated
  from brief.ts (export one).
- Burrow spec: the amber "needs you" state now also covers budget pauses (A1b review).
- Owner side thread "Bot style: dots" (2026-12-06): a new dots look for the bots, designed with the owner in its own
  worktree (branch `bot-style-dots`); bots/* and crowd/* are its files until it hands off; the orchestrator reviews and
  merges after the owner signs off.
- U4a review carry-forwards: usage probes still running at host shutdown are abandoned (their CLIs exit on stdin close)
  — register probe children in the PID ledger when it is wired to the host; main must never request usage for the
  `discovery` pseudo-account (dedupe keys on accountId); the host should replace `unavailable.message` with fixed
  per-reason text (U4b).
- 2026-12-06 owner: delegates no longer run at extra-high effort — every new delegate gets `effort: high`.
- Owner side thread "Bot style: dots" moved the bots to a particle-swarm look in Three.js (its branch; merge after
  owner sign-off and review).
- 2026-12-06 ~22:45 UTC: the Claude Work 5-hour limit stopped W1, T1 and the T16/W6 reviews (all Opus/Sonnet high);
  resumed in their own threads at the 5:50 pm ET reset. A T3 restart cancelled B2's verification run; re-run, green.
- Merged since the last table update: B1a 02779c8, B5 44f947f, B9 ee50283, B1b 2a6ee80, W4 260f0fc, C2 1f7897c,
  B8 38b64f9, B2 (see git log; three review rounds — host-only answers/import, edits persist). W0 MCP spike findings
  31ab611. U6a usage widget: reviewed (accept) — awaiting the owner's visual sign-off before merge.
- 2026-12-06 evening — owner: fewer, larger delegates (bundles, one review each), high effort OK, never xhigh.
  Merged since: A1–A1c, B0–B10, C1–C4 (studio is the default; full synthetic studio build test), W0–W9 + W11
  (MCP core, sessions, fs tools, project storage), T1–T12 + T15 + T16 (game-kit runtime + hardened bridge, build,
  lint, strings, canon over strings), H2 (depcruise now enforces every package rule), U4b/U4c (usage wiring), Dots look
  (owner-approved, 3300c4b). Running: D1 (engine mystery deletions) ∥ D2 (desktop legacy). Next: D3 contracts, A4 +
  W10, T13/T14/T17–T24 + WT, U6b, Phase U Dots wiring, then R. U6a usage widget: reviewed, awaiting owner sign-off.
  Known flaky: `kill9.test.ts` under heavy load (passes alone) — harden in a small order.
- Phase N complete (D1 0bffb5b, D2 f65ecb8, D3+A4 e744eb3); usage meter complete (U6a 855999b, U6b b123a6e; owner signed off).
- 2026-12-07 — Phases W and T complete: MCP core + sessions + fs tools + storage (351ae15), build pipeline (4127a6c,
  55ddf7f), real game kit + desktop wiring (1b25411; kit:smoke 9/9 hidden; e2e 11/11). Dots crown merged (7897c66).
  Release checklist in AGENTS.md (kit:install → kit:build → kit:smoke → make). Phase U Dots/Burrow fix round running
  (owner asked for strict UI alignment; automated layout test being added). Next: Phase R design + split, Phase K skills.
- 2026-12-07 — Phase R/Q wave 1–2 merged: S1 spike (80a9939), R1 executor (39eda25), R3 fake CLI v2 + canvas kit
  (06063cb), RK2 + RK1 skills/prompts (0b82c57, e7daf9e), Q1 play server (22b7f72; smoke 43/43 hidden), R2 studio host
  (4f7bf12). Running: Q2 (proof/fuzz/tester/critics) ∥ R5 (desktop studio flow) ∥ U7 (idle wander).
  **Z must:** re-pin the REAL kit manifest (contracts sources changed → `kit:install` + `kit:build --update` in one
  worktree, then delete its tools/game-kit/node_modules); raise the timeout of `studio-kit.test.ts` "verifies the real
  vendored skills" (times out under load; passes alone in 1.2 s); harden `kill9.test.ts` under load.
- 2026-12-07 — Phase R/Q wave 3 merged: U7 idle wander (aaa9c71), Q2 proof of play (da057b5), R5 desktop studio flow
  (5f54ec8; owner signed off the screenshots; check 4046 tests, e2e 13/13 hidden; layout check runs as
  `npm run test-layout`). Running: Z integration (full hidden e2e build, real kit re-pin, L scripts, leftovers).
  Next: L1 live build ($12 hard) → GO/NO-GO report to the owner.
- 2026-12-07 — Z merged (f839ff9), dev StrictMode feed fix + `npm run demo` (62138a6), hard budget cap with per-run
  reservations, worst-case charging and write-ahead start records (e738080; 3 review rounds). **L1 run 1: NO-GO,
  $0.17** (Director only): two good rounds, then 4 brief proposals rejected for provenance marks (`playerRole` "user")
  and you-decide featured ids → the forced turn failed the build. Fix order Z-L1 running (engine stamps provenance,
  you-decide featured from the world, repair loop); then L1 once more per the H46 ladder.
- 2026-12-07 — Z-L1 brief-gate fix merged (e3cef52). **L1 run 2: NO-GO, $0.99** — brief approved first proposal,
  designer + 2 coders + sound + scribe → clean test and play builds; then nobody started proof/tester/Inspector/critics
  (the Director believed the engine would) → forced turn failed the build. A pipeline bug, not a genre limit, so it is
  fixed first (Z-L1b) and L1 reruns before L1b (deviation from the H46 ladder, noted; total live spend $1.16).
- 2026-12-08 — Z-L1b (781a4af) and Z-L1c (7cb751d: tester MCP tool schema, studio CLI quit) merged. L1 run 3: NO-GO
  (~$2, tester crashed: the real CLI dropped all `mcp__ce__*` tools over a top-level-union schema; then the CLI app quit
  on window-all-closed). **L1 run 4: NO-GO at $11.37 (the hard cap held)** — brief first try, clean build, **proof
  passed** (replay 9/9, control lost), fuzz + lore.check passed; the Inspector failed once on an "unconfirmed" relation,
  its reason never reached the Director, it was never re-ordered on new dists, and the Director paid for 9 blind
  rewrites. `build-sim-1` alone cost $7.73 (> the $3 coder limit). Fix order Z-L1d running. Live spend so far ≈ $15.
- 2026-12-08 — Z-L1d merged (c1fc2c3). **L1 run 5 (owner OK'd): NO-GO at $3.19** — per-order cap worked (art order
  failed at its $2 share, a smaller re-order succeeded); clean test + play build, but the engine's check drive never
  re-ran after the clean build landed (only an order settle triggers it) → Director waited → forced turn. Fix order
  Z-L1e (drive on build results, order ends and before Director turns). Live spend so far ≈ $18.
