# Orchestration playbook

How Character Engine gets built: one **orchestrator** (the main Claude session, which keeps the full context and makes
judgement calls) and many small **worker** agents that each do one narrow task.

## 1. Roles

**Orchestrator — never writes product code.** It:
- turns plan tasks into small, self-contained work orders;
- picks the model, effort level, and skills for each work order;
- dispatches workers (in parallel only when their files don't overlap);
- runs the quality gates on what comes back, sends it to a reviewer, and decides: accept, send back, or re-split;
- commits accepted work, keeps the plan's checkboxes and the progress log current;
- talks to the human and makes design/taste calls.

**Workers — do exactly one work order.** They get everything they need in the prompt and touch only the listed
files. They report back briefly with evidence. They never redesign, never widen scope, never edit contracts they
weren't told to edit.

**Reviewers — fresh agents that did not write the code.** They check one task's diff against its work order and the
spec. Told to skip style nits.

## 2. Model routing

All current models have a 1M-token window and 128K output, so the limit is **attention, not capacity**: a worker that
reads half the repo does worse work. Size tasks so a worker uses a small fraction of its window (§4).

| Model | Effort | Use for | Examples here |
|---|---|---|---|
| **Haiku 5.5** | low–medium | Mechanical, fully specified, low-judgement work; reading and summarizing | Copy verbatim quotes into fixtures, generate config from an exact spec, run checks and summarize failures, inventory files |
| **Sonnet 5.5** | medium (default) / high (tricky) | Standard implementation with a clear interface and given tests — most TDD tasks | Zod schemas, stream parser, PixiJS renderer, React screens, XState machine (high) |
| **Opus 5.5** | high / xhigh | Security-sensitive or cross-platform-tricky code, contract design, reviews, debugging after two failed attempts, visual/creative direction | Electron security shell, process-tree spawning/cancel on Windows, per-task reviews, design system |
| **Fable 5.2** | high | Rare and expensive: milestone-end whole-branch review, a bug nobody else can crack | End of each milestone |

Rules:
- Start at the cheapest tier that can do the task well; escalate one tier after a failed attempt, not before.
- The reviewer is never weaker than the implementer, and never the same agent.
- Every agent runs Claude through the user's subscription, so cost = plan usage. Prefer Sonnet/Haiku for volume.

## 3. Skills per kind of work

Workers are told which skills to load; they load only those.

| Work | Skills |
|---|---|
| Any code task | `test-driven-development`, `verification-before-completion` |
| Something failing / flaky | `systematic-debugging` |
| PixiJS (player, live canvas) | `pixijs` |
| UI screens and components | `shadcn`, `frontend-design`, `emil-design-eng` |
| Animation and motion | `animate`, `choreograph`, `motion`, `apple-design` |
| Motion review / jank | `review-animations`, `find-animation-opportunities`, `animation-performance` |
| Visual verification of the running app | `playwright-cli` (attach to the dev app on port 9222) |
| Library API questions | Context7 MCP (always before using an unfamiliar or recently changed API) |

Skills planned for later phases, to vet and add when that phase starts: Storybook 11 skills (M7), react-doctor (M3),
Vercel `web-design-guidelines` as a UI review pass (M7), a project skill for Electron security/IPC rules (after M0).

## 4. Sizing a work order

A work order is **one deliverable a reviewer could accept or reject on its own**:
- touches **≤ 5 files**, roughly **≤ 300 lines** of change;
- names every file to create or modify, the exact interfaces it consumes and produces, the tests (names and
  assertions), the commands that prove it, and the skills to load;
- needs **no exploration** beyond the files it names plus `AGENTS.md` and the referenced contracts;
- fits comfortably in a fraction of the worker's context (aim: the worker never needs more than ~100K tokens).

If a plan task is bigger than that, the orchestrator splits it before dispatching.

## 5. Work-order template

```
ROLE: You are implementing one small task in the Character Engine repo. Do only this task.
READ FIRST: AGENTS.md, <spec section>, <contract files>
SKILLS: <list>
GOAL: <one sentence>
FILES: create <...>; modify <...>; do not touch anything else
INTERFACES: consumes <exact signatures>; produces <exact signatures>
TESTS: <names + assertions>
DONE WHEN: <commands> pass; paste their output
REPORT (≤ 200 words): what changed (files), command output summary, anything you were unsure about
RULES: no new dependencies unless listed; no edits to contracts unless listed; don't commit
```

Work-order rules (always apply): - Never open a visible app window or steal focus: the owner may be in a fullscreen game. Agents verify the app only with `npm run dev:hidden` (CDP on 9222) or `npm run e2e` (hidden). Never `taskkill` all electron.exe — kill only the process tree you started.


## 6. Loop per work order

1. Orchestrator dispatches the worker (git worktree isolation when running in parallel).
2. Worker implements with TDD and reports with evidence.
3. Orchestrator runs `npm run check` (and `npm run e2e` when relevant) itself — trusts output, not claims.
4. A fresh reviewer checks the diff against the work order and the spec.
5. Accept → orchestrator commits and ticks the plan. Reject → one targeted fix order (same or next-tier model).
   Two failed rounds → orchestrator re-splits or escalates.

## 7. Parallelism

- At most **3 writers** at once, each in its own worktree, with **non-overlapping files**.
- Contracts (`packages/contracts`) are written first and then **frozen**; changes go through the orchestrator.
- Merge one branch at a time; rerun gates after each merge.

## 8. Milestone close

- Whole-branch review (Fable 5.2, high), optionally a second opinion from Codex `/review` (dev-time only).
- Update `docs/superpowers/progress.md`, commit, and show the human screenshots or a short screen recording.
