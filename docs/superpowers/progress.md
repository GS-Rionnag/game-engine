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
| 7 | Electron secure shell + engine host (T7) | Opus / high | TDD, verification | 3b, 5 | todo |
| 8 | Skeleton screen + sandboxed player frame (T8) | Sonnet / medium | shadcn, playwright-cli, verification | 6, 7 | todo |
| 9 | E2E + agent guardrails (T9) | Sonnet / medium | TDD, playwright-cli, verification | 8 | todo |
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
