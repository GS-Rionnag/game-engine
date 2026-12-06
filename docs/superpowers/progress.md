# Progress log

Orchestrator-maintained. Plan: `docs/superpowers/plans/2026-12-05-m0-m1-foundation.md`. Playbook: `orchestration.md`.

## M0–M1 dispatch table

| # | Work order (plan task) | Model / effort | Skills | Depends on | Status |
|---|---|---|---|---|---|
| 1 | Workspace root + quality gates (T1) | Sonnet / medium | TDD, verification | — | done |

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

- UX issues from the live run (next wave): stage cards show raw streamed JSON; "New clue" toast overlaps the dialogue box; default white scrollbar in notebook; room renders small in the frame; some clue text clips; adjacent token labels overlap.
- Still open from M2: World explorer screen (T6); Director options constrained to world ids (T7).
- M7: tokens/theme done (localStorage persistence; swap to settings IPC in T7). Carry-forward: BrowserWindow.backgroundColor per theme to avoid flash; existing screens use neutral-* until T7.
- M7 T4A done. Wiring notes: PromptInput maxLength must come from contracts (2000, not 1000); knip needs src/**/*.stories.tsx as desktop entry once screens consume components.


- 2026-12-06 M7 DONE (Red Thread, light + dark): crew cards, cue lights, book pane with footnoted quotes, pencil→ink board with paced red threads, inspectable finished board + Play button, themed game (dialogue with real book quote, notebook, accuse, spoiler-free lose), in-app Motion setting (System/Full/Reduced), hidden test mode (CE_HIDDEN; agents never show/focus windows). 881 unit, 106 storybook, 10 e2e. Demo shots: docs/demo/2026-12-06/.

