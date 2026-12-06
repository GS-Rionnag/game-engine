# Parallel agent orchestrators: what real projects teach us (2026-12-06)

Informs `docs/superpowers/specs/2026-12-06-burrow-design.md` §4 (orchestrator, Communication, Scale) and §6 (UI), and
Phase B/D of `plans/2026-12-06-m11-burrow.md`. It complements `2026-12-06-game-build-orchestration.md` (the sibling
report), which already covers orchestration patterns, deterministic gates, Director memory, write slots, stale
results, consult-as-tool, budgets and cwd-scoped prompt caching. This report covers what that one doesn't: **how
concrete projects engineer mass parallelism**, meaning scheduling, backpressure, quotas, leases, durability, liveness,
process hygiene, observability, and how they show many agents to a person.

Markers: **[unverified]** could not confirm at a primary source this session. **[secondary]** comes from a secondary
write-up. **[inferred]** is my reasoning. **[spike]** needs a measurement on our machine. Every web query used generic
terms only. Claude Code facts come from code.claude.com pages read on 2026-12-06 and can change with CLI versions.

## Executive summary

1. **The systems that scaled keep scheduling state in code, and agents never hold locks.** Cursor's first design was
   equal agents with a shared file and agent-held locks. It collapsed: "twenty agents would slow down to the effective
   throughput of two or three" (2026-01-14). What worked was an engine-side claim/lease/retry/kill: Symphony
   (2026-04), Claude Code workflows, and Anthropic's 16-agent compiler (git-file claims, 2026-02-05). Our engine-owned
   write scopes are the right call. Make them **leases held by the engine and released when the process exits**, with
   exclusive-write/shared-read semantics per key (Restate).
2. **Peer chatter doesn't scale; ownership does.** Every design that reached hundreds of agents removed worker↔worker
   talk. Cursor's workers are "unaware of the larger system"; the compiler agents talked only through git; Symphony has
   no channel at all. Claude Code agent teams keeps direct messages but has **no broadcast** and advises 3–5 teammates.
   Keep the visible peer channels, but make `heads-up` a free mailbox note, make `ask` the only paid path, allow one
   open thread per bot, and drop broadcast.
3. **Admission control must count resources, not just processes.** A `claude` CLI process sits at about 700 MB RSS
   when idle (issue, 2026). Claude Code's own workflow runtime caps at 16 agents, fewer when the machine has fewer CPUs.
   Our Large crew (8 running) needs about 5–6 GB before per-run MCP servers and offscreen renderers. Add memory- and
   CPU-aware caps, per-type caps, and a separate lane for playtest renderers.
4. **Stagger fan-outs so siblings share the prompt cache.** Parallel requests with the same cold prefix each pay a
   cache write. Claude Code workflows hold matching siblings until the first response begins (≤ 5 s). This costs a few
   lines of code. It also spreads out writes to the CLI config file (item 8).
5. **Pace on the subscription's own telemetry.** Our adapter already receives `rate_limit_event.unifiedWindows` with
   5-hour and 7-day `utilization`. Use it proactively (additive increase, multiplicative decrease). On `rejected`,
   **pause the crew until `resetsAt` instead of failing orders**. Claude Code workflows do this in interactive sessions
   but not under `-p`, so the engine has to do it itself.
6. **Durable, replayable execution is cheap to build locally.** An append-only event journal plus order results
   memoised by input hash gives crash resume and free re-runs. Temporal, Inngest, LangGraph pending writes and the
   workflow replay all work this way. Symphony shows the minimal version: reconcile on start and re-dispatch. The spec
   has no crash story yet.
7. **Liveness needs a stall detector, not just a wall-clock timeout.** Symphony kills a run after 300 s with no event;
   workflows restart a stalled agent up to 5 times; OpenHands flags 4 identical action/observation pairs. Add a
   stream-inactivity watchdog, a typed retry table, and a **PID ledger** that kills orphans after a crash. A Gas Town
   user ended up with 141 orphaned Claude processes.
8. **Windows has its own multi-process hazards.** Concurrent CLI instances corrupted `~/.claude.json` and signed users
   out. The 2.1.61 hotfix (2026-02-26) "does not fully fix the underlying race". Stagger spawns, treat an auth or config
   loss as a crew-wide pause (handled once, not N times), and spike 8 parallel `-p` runs on Windows.
9. **Measure parallelism by the critical path, not the agent count.** Kimi's swarm is scored on "critical steps". Its
   two named failure modes are *serial collapse* and *spurious parallelism* (2026-01). Dispatch critical-path-first,
   flag both failure modes, and track **coordination share**: Gas Town spent 53–56% of its budget on supervisor
   sessions, against 4–10% for agent teams (2026-12 benchmark, small n).
10. **In character-based agent UIs, users praise status legibility and complain they can't act.** The pixel-office
    visualisers are liked for the amber "needs you" bubble and criticised because "you still can't stop an agent".
    Add a crowd status strip that puts "waiting on you" first, an actionable peek (stop, redo, ask), an event playout
    buffer (the AI Town pattern), and a dev timeline for replay.

---

## 1. Comparison table

Topology: **H** hub/orchestrator, **P** peer, **PS** pub-sub, **HO** handoffs, **G** static graph. Dates are release
or post dates. Licences I did not open this session are marked *(not checked)*.

### 1a. Coding-agent swarms and parallel runners

| Project | Topology | Shared state | Concurrency control | Failure handling | Human UI | Licence | Maturity |
|---|---|---|---|---|---|---|---|
| [Cursor long-running harness](https://cursor.com/blog/scaling-agents) (2026-01-14; [follow-up](https://cursor.com/blog/self-driving-codebases) 2026-02-05) | H, recursive: root planner → sub-planners → workers; flat P tried and abandoned | Repo + per-worker copy; a handoff note returned to the requesting planner | Started with agent-held locks and then optimistic CC; both failed. Final design has no locks: workers push, and "turbulence" is accepted | Fresh starts against drift; integrator and judge roles removed as bottlenecks; final "green" fix-up pass | SSH + simple terminal; every message, action and output logged with timestamps for replay and analysis | Proprietary research | Ran ~1 week, "several hundred agents", ~1,000 commits/h |
| [Anthropic parallel compiler](https://www.anthropic.com/engineering/building-c-compiler) (2026-02-05) | No orchestrator; 16 equal loops of `claude -p` | Bare git upstream; `current_tasks/*.txt` lock files; running notes of failed approaches | Git push conflicts arbitrate task claims | Loop restarts sessions; strict CI added late against regressions; GCC as oracle to split bugs | Logs per session | Compiler code public ([repo](https://github.com/anthropics/claudes-c-compiler)) *(not checked)* | Experiment: ~2,000 sessions, ~$20k, 2 weeks |
| [Claude Code agent teams](https://code.claude.com/docs/en/agent-teams) (exp., v2.1.32+, 2026-02) | H lead + P direct messages; **no broadcast** ("one message per recipient") | Task list in `~/.claude/tasks/`; per-agent JSON mailbox files | File-locked task claims; dependencies block tasks; "start with 3–5 teammates", "5–6 tasks per teammate" | Teammates "stop after errors"; lead "stops early" or "starts implementing itself"; task status "can lag" | Agent panel: idle rows collapse to "N idle agents"; Enter to view a teammate; hooks `TeammateIdle`/`TaskCompleted` gate transitions | Proprietary | Experimental; **not available under `-p`** |
| [Claude Code dynamic workflows](https://code.claude.com/docs/en/workflows.md) (docs read 2026-12-06) | H: a JS script runs `agent()`, `parallel()`, `pipeline()` | Script variables; per-agent results saved for replay | 16 concurrent by default, fewer with fewer CPUs; matching siblings held ≤ 5 s to share cache; ≤ 1,000 `agent()` calls per run | Stall → restart from the same prompt (≤ 5 restarts); schema retries 5; null results in fan-out; usage limit → pause and auto-resume (interactive only) | `/workflows`: phases with agent counts, drill-in, filter by status, pause, stop, restart one agent; "Large workflow" warning above 25 agents or 1.5M tokens | Proprietary | Shipped |
| [Claude Code subagents](https://code.claude.com/docs/en/sub-agents.md) | H, nested up to 3 levels | Results returned to the caller | "At least 20" concurrent by default (`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`) | `maxTurns` → partial result that can be resumed | Background tasks panel | Proprietary | GA |
| [OpenAI Symphony](https://openai.com/index/open-source-codex-orchestration-symphony/) (2026-04-27, [SPEC](https://github.com/openai/symphony/blob/main/SPEC.md)) | H scheduler; the issue tracker is the control plane | Tracker states + persistent per-issue workspaces; scheduler memory is not durable | `max_concurrent_agents` = 10, plus per-state caps; `claimed` set guards against double dispatch; sorted by priority then age | Backoff `min(10s·2^(n−1), 300s)`; 1 s continuation retry; stall at 300 s since the last event; reconcile every tick | Optional read-only status API; key=value logs; token accounting by absolute totals | Apache-2.0 or MIT (sources disagree) **[unverified]** | Reference implementation, not a product; "500% more landed PRs" for some teams **[secondary]** |
| [Gas Town](https://github.com/gastownhall/gastown) (2026-01-01) | H: Mayor → ephemeral "polecat" workers; Witness/Deacon watchdogs; Refinery merge queue | "Beads" ledger in a versioned SQL DB; git-backed "hooks" survive crashes | Worktree per worker; Bors-style merge queue that batches, verifies and bisects | Three-tier watchdog; "GUPP violation" = hooked work with no progress | tmux; activity feed | MIT | 19k stars; field reports of $100/h burn, failing tests auto-merged, orphaned processes ([DoltHub](https://www.dolthub.com/blog/2026-01-15-a-day-in-gas-town/), 2026-01-15) |
| [Kimi K2.5 Agent Swarm](https://www.kimi.ai/blog/kimi-k2-5) (2026-01-27 **[secondary date]**) | H, trained orchestrator, no predefined roles | Model-internal | Up to 100 subagents / 1,500 steps | RL reward against serial collapse and spurious parallelism | Product UI | Model weights open; swarm is a service | Up to 4.5× faster, "80% reduction in end-to-end runtime" |
| [Codex app](https://openai.com/index/introducing-the-codex-app/) (2026-02-02) / [Cursor 2.0](https://cursor.com/changelog/2-0) (2025-10-29) / [Antigravity](https://antigravity.google/blog/introducing-google-antigravity/) (2025-11) | Many independent agents, no coordination | One worktree (or VM) per agent | Up to 8 parallel agents per prompt (Cursor) | Review the diffs, pick the best of N | Thread list, agent sidebar, "Manager" + Inbox + reviewable Artifacts (Antigravity) | Proprietary | Shipped; Cursor worktrees used 9.82 GB in 20 min **[secondary]** |
| [Claude Squad](https://github.com/smtg-ai/claude-squad), [Vibe Kanban](https://github.com/BloopAI/vibe-kanban), Conductor | Independent agents | tmux sessions / worktrees / kanban cards | Per-workspace isolation only | Human review | TUI list / kanban columns + inline diff comments / Mac app | AGPL-3.0 / Apache-2.0 / closed | Vibe Kanban's company shut down 2026-04-10; the project is community-maintained **[secondary]** |
| [OpenHands SDK](https://docs.openhands.dev/sdk/guides/agent-stuck-detector) | Single agent + delegation | Event-sourced log; condenser | — | Stuck detector: 4× same action→observation, 3× same action→error, 3× monologue, 6× ping-pong | Web UI | MIT *(not checked)* | Mature; a reported bug re-flags STUCK on resume ([#6648](https://github.com/OpenHands/software-agent-sdk/issues/6648)) |
| [claude-flow / ruflo](https://github.com/ruvnet/ruflo) | "Queen" + swarm topologies | SQLite memory | — | Queen is a single point of failure ([#432](https://github.com/ruvnet/claude-flow/issues/432)) | CLI | *(not checked)* | **Cautionary:** "swarm produces zero output", MCP startup race against a 30 s timeout ([#1748](https://github.com/ruvnet/ruflo/issues/1748), ~2026-05); "85% of MCP tools are mock" ([#653](https://github.com/ruvnet/ruflo/issues/653), 2025-08) |

### 1b. Frameworks

| Project | Topology | Shared state | Concurrency control | Failure handling | Licence | Maturity |
|---|---|---|---|---|---|---|
| LangGraph ([checkpoints](https://docs.langchain.com/oss/python/langgraph/checkpointers), [control flow](https://docs.langchain.com/oss/python/langgraph/graph-api-control-flow)) | G + `Send` map-reduce | State channels with **reducers**; parallel writes to a key without a reducer → `InvalidUpdateError` | `max_concurrency` config; `defer=True` join barrier; recursion limit 10,007 (≥ 1.1.4) | Per-task "pending writes": successful siblings aren't re-run on resume; `RetryPolicy`; durability modes exit/async/sync | MIT | Mature |
| Google ADK ([docs](https://github.com/google/adk-python)) + [A2A 1.0](https://a2a-protocol.org/latest/specification/) | G (`ParallelAgent`, `LoopAgent`) + dynamic fan-out | `session.state`; **branch isolation** (a child sees the parent; the parent never sees the child's chatter) | — | `escalate` ends loops; a `ParallelAgent` **cancels running siblings** when one escalates | Apache-2.0 | Mature; A2A task states include `input-required` and `rejected` |
| AutoGen → Microsoft Agent Framework | Group chat / `GraphFlow` / Magentic | Message thread | — | Composable termination: `MaxMessage | Timeout | TokenUsage | External` | MIT | AutoGen in maintenance since 2025-10; MAF 1.0 GA 2026-04 **[secondary]** |
| OpenAI Agents SDK | HO + agents-as-tools | Run items / sessions | `asyncio.gather` | `max_turns` with an `error_handlers` fallback output; [Temporal integration](https://temporal.io/blog/announcing-openai-agents-sdk-integration) runs each model call as an activity (Python GA 2026-03-23) | MIT | Mature |
| CrewAI | Sequential / hierarchical; Flows | Flow state, `@persist` | `max_rpm` per agent and per crew | `max_iter`, `max_execution_time`; hierarchical-manager delegation bugs (see sibling §1) | MIT | Mature |
| CAMEL Workforce / [OWL](https://arxiv.org/abs/2505.23885) (2025-05) | H: planner + coordinator + workers | Task channel | — | Worker self-reports failure → planner replans, max K tries; planner errors = 21% of agent-specific failures | Apache-2.0 | Research → library |
| MetaGPT (2023, ICLR 2024) | PS message pool | Typed documents; roles `watch` message types (`cause_by`) | — | Executable feedback, ≤ 3 retries | MIT | Mature |
| ChatDev / [MacNet](https://arxiv.org/abs/2406.07155) (ICLR 2025) | DAG of agent pairs | The artifact passed along edges, not the dialogue | Topological order | — | Apache-2.0 | Research: > 1,000 agents; quality grows **logistically** with agent count; irregular/small-world beats mesh |

### 1c. Agent worlds and visualisers

| Project | Engine idea | Concurrency / cost | UI lesson | Licence | Maturity |
|---|---|---|---|---|---|
| [AI Town](https://github.com/a16z-infra/ai-town/blob/main/ARCHITECTURE.md) | One single-threaded engine per world; agents **submit inputs**, never write state; long LLM work is an "operation" guarded by `inProgressOperation` | A player is in at most one conversation; membership `invited → walkingOver → participating` | Server steps ~1 s; the client replays **historical buffers** for smooth motion (~1.5 s input latency) | MIT *(not checked)* | Mature demo |
| Generative Agents ([UIST 2023](https://dl.acm.org/doi/fullHtml/10.1145/3586183.3606763)) | Memory stream, reflection, planning | 25 agents × 2 game days "cost thousands of dollars" | Life-like but slow; not real time | Apache-2.0 *(not checked)* | Research |
| [TinyTroupe](https://github.com/microsoft/tinytroupe) (v0.5.2, 2025-07-31) | Agents run in parallel within a step; **program-constrained simulation cache** replays up to the first changed line | API call cache | — | MIT *(not checked)* | Library |
| [Pixel Agents](https://github.com/pablodelucca/pixel-agents) (2026-02 **[secondary]**) | Character state from Claude **hook events** (`PreToolUse`, `PermissionRequest`, `Stop`), with JSONL transcript scanning as fallback | Observer only | Typing/reading/waiting animations; subagents get their own characters; amber "needs you" bubble praised; "you still can't stop an agent" criticised **[secondary]** | MIT | 10.6k stars, ~100k installs |
| [DiLLS](https://arxiv.org/abs/2602.05446) (2026-02), [AgentLens](https://arxiv.org/html/2402.08995) (2024) | Layered summaries (activity → action → operation); per-agent timeline curves | — | Developers found failures faster with layered summaries (n = 12) | — | Research |

### 1d. Durable execution (ideas only; no adoption proposed)

| Engine | Idea worth borrowing locally |
|---|---|
| Temporal | Event history + deterministic replay; activities with retry policies and heartbeat timeouts; workflow versioning so in-flight runs survive code changes |
| [Inngest](https://www.inngest.com/docs/durable-execution/flow-control/concurrency) | `step.run` memoisation (completed steps never re-run); **concurrency keys** (limit 1 per key), throttle, `cancelOn` event, finish timeout, `singleton` mode `cancel`, debounce |
| [Restate](https://github.com/restatedev/docs-restate) | **Virtual objects**: at most one *exclusive* (write) handler per key at a time, *shared* (read) handlers run concurrently, and the journal is inspectable. This maps 1:1 to write scopes. |
| [DBOS](https://docs.dbos.dev/python/tutorials/queue-tutorial) | Queues with global, per-worker and **per-partition** concurrency, rate limiters, priority, and deduplication with "return-existing" |

---

## 2. Findings by theme

### 2.1 Scheduling, admission and backpressure

- **Per-class caps beat one global number.** Symphony has `max_concurrent_agents_by_state`; DBOS has partition
  limits; Inngest keys concurrency by any expression. For us that means a per-type cap: Scribes ≤ 3, Critics ≤ 3,
  Inspector 1, Director 1. That is the right granularity, alongside the global running cap.
- **Bounded by the machine.** Claude Code workflows: "Up to 16 concurrent agents by default, fewer when Claude Code has
  fewer CPUs… Bounds local resource use." An idle CLI instance is about 700 MB RSS
  ([#61425](https://github.com/anthropics/claude-code/issues/61425)). Ten sessions on a 16 GB Mac ran it out of memory
  ([#63318](https://github.com/anthropics/claude-code/issues/63318)). Long sessions grow to several GB on Windows
  ([#33735](https://github.com/anthropics/claude-code/issues/33735), 2026-03). Our runs are short and one-shot, so
  growth matters less than the base cost: Large (8 running) ≈ 5.6 GB, plus the Electron app, per-run MCP play servers
  and offscreen capture windows **[inferred, spike]**. Cursor found the disk "became the hotspot" with hundreds of
  agents (2026-02).
- **Ordering.** Symphony sorts eligible work by priority, then age, then id, and reconciles running work *before*
  dispatching new work on each tick. Kimi measures latency as the sum over stages of the orchestrator's step plus the
  slowest subagent; "spawning subtasks only helps if it shortens the critical path". Our DAG runner should therefore
  prefer orders on the longest remaining path. FIFO under-uses a small running cap **[inferred]**.
- **Fan-out cost.** Anthropic's prompt-caching docs say: "a cache entry only becomes available after the first response
  begins. If you need cache hits for parallel requests, wait for the first response before sending subsequent
  requests." Claude Code workflows enforce this by holding matching siblings, capped at
  `CLAUDE_CODE_WORKFLOW_PREFIX_STAGGER_MS` = 5000. For us, the first Scribe of a batch goes alone, and the rest start
  when its stream emits its first event.
- **Size guidance from the vendors.** Agent teams: "Start with 3–5 teammates… Three focused teammates often outperform
  five scattered ones", and about 7× tokens when teammates plan. The workflow size guideline is small < 5, medium < 10
  (default), large < 50 agents, with a warning above 25 agents or 1.5M projected tokens. MacNet: quality rises
  logistically, so most of the gain arrives early. Our Medium (≤ 12 alive / ≤ 4 running) is in line; Large (~20/8) is
  above the vendor's default comfort zone and should carry a cost forecast.

### 2.2 Rate limits and quotas (subscription)

- Our own fixture (`packages/engine/test/fixtures/real-success.jsonl`) shows the CLI emitting
  `rate_limit_event.rate_limit_info.unifiedWindows.{five_hour,seven_day}.{utilization,resetsAt,status}` on *successful*
  runs. That is a leading indicator. The spec only reacts to `rate-limit` events after the fact.
- Claude Code workflows pause agents that hit a usage limit, start no new agents, and resume after the reset, with at
  most 2 waits within 24 h. They do **not** do this under `claude -p` or the Agent SDK, so our engine must implement
  the pause itself.
- CrewAI's `max_rpm` per agent and per crew is the framework equivalent of a token bucket. Symphony tracks "the latest
  rate-limit payload". Neither adapts. Additive increase / multiplicative decrease keyed on utilisation is
  **[inferred]**.
- Gas Town users burned through weekly limits on several Max plans in a week; DoltHub reported $100/h at peak
  ([paddo.dev summary](https://paddo.dev/blog/gastown-two-kinds-of-multi-agent/), 2026-01-17). A 12-bot crew is
  smaller, but the customer's own quota is spent, so the forecast and the pacing matter.

### 2.3 Shared state, conflicts and merging

- **Agents must not hold locks.** Cursor: "Agents would hold locks for too long, or forget to release them entirely…
  could fail while holding locks, re-acquire locks they already held, or edit the file without locking." Optimistic
  concurrency was "simpler and more robust" but did not fix ownership. Agent teams uses file-locked claims, yet still
  "teammates sometimes fail to mark tasks as completed, which blocks dependent tasks". **The engine, not the bot, must
  own status and release.**
- **Single writer per key, concurrent readers.** Restate's virtual objects ("at most one handler with write access…
  per object key… Mimics a queue per object key") are exactly our write scopes. Reads never wait.
- **Merging parallel writes.** LangGraph refuses parallel writes to one key unless a reducer is declared. Our
  "blueprint patches with conflict detection" need a per-field merge rule: append-only collections (clue list,
  dialogue lines keyed by speaker) merge freely, and scalars or ownership fields conflict **[inferred]**.
- **Accept turbulence, then gate.** Cursor dropped per-commit perfection ("caused serialization"), accepted "a small,
  steady error rate", and added a final green pass. Our finish gates on the current version already play that role.
- **Atomic results.** LangGraph saves each finished task's writes even if a sibling in the same super-step fails.
  Inngest memoises each step. In both, a crash or retry never applies half a result. Our patch should apply only on
  `order.completed`, never from a partial stream **[inferred]**.

### 2.4 Communication topology and stopping chatter

- **What scaled had no peer talk.** Cursor's final design: workers "are unaware of the larger system" and "do not
  communicate with other planners or workers"; handoffs go only to the requesting planner. The compiler had no
  inter-agent communication beyond git. Symphony has none.
- **Where peer talk exists, it is narrow.** Agent teams: direct messages are delivered automatically, idle teammates
  notify the lead, and there is no broadcast. AI Town: at most one conversation per agent, with explicit membership
  states. MetaGPT: typed publish-subscribe instead of chat, because of "information overload".
- **Loop breakers.** AutoGen has composable termination conditions (count, tokens, time, external stop button);
  OpenAI Agents SDK has `max_turns` with a fallback output; OpenHands has repeat detectors; ADK has `escalate`, which
  also cancels running parallel siblings.
- **Shared memory is an attack surface.** Emergence World (2026-09-15, 8 worlds × 10 agents, 16 days, ~50B tokens)
  found "detection without containment": agents recognised injected content yet still wrote it into persistent memory,
  with effects up to 46 h later. It also found "conformity despite private disagreement". Peer messages and customer
  text that reach other bots' prompts should be quoted as data with provenance, never as instructions.

### 2.5 Supervision, retries and recovery

- **Typed retries.** Symphony uses a fixed 1 s continuation after a clean exit and
  `min(10 s · 2^(n−1), 300 s)` after a failure. Creating a retry cancels any pending timer for that issue; when the
  timer fires, the issue is re-checked for eligibility before re-dispatch. Workflows: stall → restart from the same
  prompt (a fresh transcript; side effects stay), at most 5 restarts, with time spent in tools or waiting on usage
  limits excluded from the stall window. Schema-invalid output → up to 5 attempts.
- **Who watches the watcher.** Gas Town runs a three-tier watchdog (daemon → Deacon → per-rig Witness). claude-flow's
  "queen" is a single point of failure ([#432](https://github.com/ruvnet/claude-flow/issues/432)). Our Director is also
  a single point of failure. If a Director run fails or stalls, the engine needs a deterministic fallback.
- **Replan on reported failure.** CAMEL Workforce workers self-report failure to a task channel, and the planner
  replans up to K times. The sibling report covers the Magentic-One stall counter; this is the per-order counterpart.
- **Process hygiene.** A Gas Town user ended up with "three mayors and 141 orphaned Claude Code processes"
  **[secondary]**. On Windows, `claude.exe` processes behind closed Desktop sessions are never terminated
  ([#96299](https://github.com/anthropics/claude-code/issues/96299), 2026-09). Our adapter already kills the process
  tree on cancel and timeout (`taskkill /T /F`). It has no record of children if the utility process itself dies.

### 2.6 Durability and resume

- **Replay, not restart.** Claude Code workflows replay a run in start order: completed agents return saved results,
  and the first agent whose prompt differs re-runs along with everything after it. `Date.now()` and `Math.random()`
  throw inside scripts so replays repeat the same calls. Temporal, Inngest and TinyTroupe ("preserves the simulation up
  to the latest change in the simulation program") use the same idea. Our Director summary is already a pure function
  of the event log (sibling §5), so an order-result cache keyed by `hash(promptFile, model, inputSlice)` gives crash
  resume and free re-runs of edited builds **[inferred]**.
- **Minimal variant.** Symphony persists nothing about the scheduler. On restart it cleans up, re-polls and
  re-dispatches. That works because workspaces and tracker states are durable.
- **Version skew.** Anthropic uses "rainbow deployments" so code changes don't break running agents (2025-06-13), and
  Temporal versions workflows. If prompts or the CLI change between a crash and the resume, replay should start again
  from the first order whose prompt hash changed.

### 2.7 Observability and cost

- Cursor logged "all agent messages, system actions, and command outputs… with timestamps" and fed the logs back into
  agents to find pathologies. That is how they found contention from many simultaneous `git restore` calls. Symphony
  accounts tokens from absolute totals and tracks deltas so it never double-counts.
- **Supervision share.** In a small two-run benchmark (2026-12-02, [dev.to](https://dev.to/sideofmydesk/do-multi-agent-dashboards-make-claude-code-faster-10ff)),
  agent teams was 1.44× faster than one session at 1.6× the cost. Another orchestrator was 1.95× faster. Gas Town did
  not finish (0.17×) and spent 53–56% of its budget on supervisors.
- **Large-run warning.** Workflows flag runs above 25 agents or 1.5M projected tokens. The warning is advisory, with a
  one-key stop.

### 2.8 Showing many agents to a person

- **Grouping by state, needs-you first.** Claude Code agent view groups sessions into `Needs input`, `Working`,
  `Ready for review` and `Completed`. A header counts each group, the terminal title reads "2 awaiting input", and
  Space opens a peek where you can reply in place. Agent teams collapse idle rows into "N idle agents". Antigravity
  uses an Inbox plus reviewable Artifacts.
- **Characters.** Pixel Agents drives animation from real hook events (typing on edit, reading on search, an amber
  bubble with optional chime on waiting). Subagents get their own characters, linked to the parent, that leave when
  done **[secondary]**. Users call it "oddly satisfying" and say it fixes "the moment an agent is silently waiting on
  you". The main critique: "you still can't stop an agent from doing something stupid" **[secondary]**.
- **Smooth motion from bursty state.** AI Town computes in ~1 s steps and replays per-tick history on the client,
  trading ~1.5 s latency for smooth motion.
- **Diagnosis views.** DiLLS layers summaries (activity → action → operation); AgentLens draws one timeline curve per
  agent. Both suit a replay/debug view more than the live screen.
- **The human becomes the bottleneck.** DoltHub: "for new features, the human in the loop becomes the bottleneck"
  (2026-04-16). Faros reports median review time up 441.5% **[secondary]**. For us this means few, batched question
  cards. The sibling caps cards at 2.

### 2.9 Measured results at scale (for calibration)

| System | Scale | Result | Cost / caveat |
|---|---|---|---|
| Cursor browser build (2026-01) | hundreds of workers, ~1 week | > 1M LoC, ~1,000 files; peak ~1,000 commits/h | "trillions of tokens"; needed periodic fresh starts |
| Anthropic compiler (2026-02) | 16 agents, ~2,000 sessions | Builds Linux 6.9 on 3 architectures; 99% of the GCC torture suite | ~$20k; 2B input / 140M output tokens; "16 agents… each was stuck solving the same task" on the kernel |
| Kimi Agent Swarm (2026-01) | ≤ 100 subagents | up to 4.5× faster; 3–4.5× fewer critical steps | Trained behaviour; guarded against serial collapse |
| Claude Code agent teams | 3–5 recommended | ~7× tokens with teammates in plan mode | Experimental |
| Small benchmark (2026-12) | 2 runs per tool | 1.44–1.95× faster than one session | 1.2–1.6× cost; Gas Town 0.17× |
| MacNet (ICLR 2025) | > 1,000 agents | Logistic quality growth; small-world topologies better | Synthetic tasks |
| Generative Agents (2023) | 25 agents × 2 days | Emergent social behaviour | "thousands of dollars", multiple days |
| METR transcripts (2026-02-17) | 5,305 sessions | The staff member with the largest time savings ran ~2.3 main agents in parallel **[secondary]** | Upper-bound method |

---

## 3. How our design could be better (prioritised)

Cost: **S** ≤ 1 day / ~150 lines; **M** 1–3 days; **L** > 3 days. None of these needs a new dependency.

### P0: fold into B2/B2b before code starts

| # | Change | From | Benefit | Cost |
|---|---|---|---|---|
| 1 | **Scopes as engine-held leases.** The engine derives an order's write scope from its type + task (the Director's declaration is a hint the engine checks). Lease acquired at admission, released on `completed / failed / killed / stalled`. Bots never claim or release. Exclusive writes and shared reads per key; **per-field merge rules** (append-only lists merge; scalar or owned fields conflict → bounce to Director). Patches apply atomically on completion only. Gate inputs (canon report, tester result, critic findings) are engine-owned scopes no order can claim. | Cursor (agent-held locks failed), Restate, LangGraph reducers/pending writes, agent-teams status lag, DoltHub (agents disabling tests) | Removes deadlocks, leaked locks and half-applied results; makes retries idempotent; bots can't game the gates | M |
| 2 | **Resource-aware admission.** Running cap = min(Crew setting, per-type cap, ⌊cores/2⌋, ⌊(freeMem − 1.5 GB)/0.8 GB⌋) **[inferred, spike to calibrate]**. Separate **renderer lane** for offscreen playtest windows and play MCP servers (default 2). Queued bots show why they wait (quota / memory / scope / dependency). | CC workflows (CPU-bound cap), CC memory issues, Cursor disk hotspot, DBOS partition limits | No OOM or swap storms on 16 GB laptops; critics don't starve makers | S–M |
| 3 | **Quota-aware pacing.** Feed every `rate_limit_event` into a throttle: AIMD on `unifiedWindows.*.utilization` (e.g. halve the cap at ≥ 0.8, +1 per 2 clean minutes). On `status: rejected`, **pause** the crew (no new spawns, in-flight orders allowed to finish or held) until `resetsAt`, then resume. At most 2 waits; ≤ 24 h, otherwise fail with a reason. The UI shows "napping until 3:14". | CC workflows usage-limit pause (not under `-p`), Symphony rate-limit tracking, CrewAI `max_rpm` | A rejection no longer turns a build into a pile of failed orders; protects the customer's 7-day window | S |
| 4 | **Liveness: stall watchdog + typed retries.** Per-run inactivity timer (no stream event for N s; N per type, e.g. 90 s no-tool, 300 s tool/MCP runs), separate from the wall-clock timeout → kill the tree, retry from the same prompt, ≤ 2 restarts. Retry table: `overloaded/5xx` → backoff `min(10 s·2^(n−1), 120 s)`; `rate-limited` → item 3; `auth` / config loss → pause the crew once and show sign-in; schema-invalid after CLI retries → Director. A Director-run failure gets 1 retry, then a deterministic fallback (run the default playbook step or a forced final turn). | Symphony stall/backoff, CC workflows stall restarts, OpenHands detector, Gas Town watchdogs, claude-flow queen SPOF | Hung runs no longer hold slots and scope leases; the Director stops being a single point of failure | S–M |
| 5 | **Journal + memoised results + crash resume.** Every engine event is appended to the build's JSONL journal (we already have replay logs) with fsync at order boundaries. On restart, fold the journal into the workbench, mark in-flight orders `interrupted`, and re-queue them. Completed results are cached by `hash(promptFileHash, model, effort, inputSlice)`, so a resumed or edited build reuses them up to the first changed order. The build header pins prompt-file hashes + CLI version; a mismatch triggers replay from the first changed order. | CC workflow replay, Temporal/Inngest memoisation, LangGraph durability, TinyTroupe sim cache, Anthropic rainbow deploys, Symphony reconcile-on-start | Crash or quit mid-build loses nothing that was paid for; dev "Replay" and tests get free re-runs | M |
| 6 | **PID ledger and orphan sweep.** Write `{pid, startTime, buildId, orderId}` to `userData/runs.jsonl` on spawn and remove it on exit. On app start, and when the utility process restarts, kill (tree) only ledger entries whose pid + start time still match. Never touch other processes. | Gas Town orphans, CC #96299, AGENTS.md "kill only the tree you started" | No leaked `claude` processes eating quota or RAM after a crash | S |
| 7 | **Spawn stagger.** At most 1 spawn per ~300 ms globally **[spike]**. Within a fan-out of same-type, same-prefix orders, hold siblings until the first run's stream starts (cap 5 s). | Anthropic caching docs, CC workflows prefix stagger, `.claude.json` race | Cache reads instead of N writes; fewer simultaneous config writes; smoother UI hatching | S |
| 8 | **Fix the cap inconsistency.** §4 says "3 at a time by default" while Scale says Medium ≤ 4 running; B2 says concurrency 3 and B2b says 12/4. §2 [C] says "≤ 10 bots", §6 targets 12, D2 tests 8. Pick one source of truth: the Crew size table, with B2 implementing a cap parameter. | — | Avoids two engineers implementing different defaults | S |

### P1: B2b, B3 and B5

| # | Change | From | Benefit | Cost |
|---|---|---|---|---|
| 9 | **Peer channels v2 (keep them visible, make them cheap).** `heads-up` = mailbox note, zero LLM cost, injected into the recipient's next order prompt (quoted, with sender + provenance) and into the Director feed. `ask` = the only kind that triggers a consult run, budgeted (sibling §5.1 mechanics). **One open thread per bot** (later asks queue, AI Town-style). No broadcast or type-wide fan-out: a type address routes to exactly one owner. All peer text is treated as untrusted data. | Agent teams (no broadcast, auto delivery), AI Town membership, Cursor/compiler (no peer talk at scale), Emergence World | Most of the visual liveliness at a fraction of the cost; no chatter storms; injection doesn't spread | S–M |
| 10 | **Director wake = singleton + debounce.** At most one pending Director turn. New triggers (drain, failure, flagged thread, customer message) merge into it within a ~2 s window. A wake during a running Director turn queues exactly one follow-up. | Inngest singleton/debounce, DBOS dedup "return-existing", Symphony tick | Bounds Director turns under bursty peer traffic; protects the 16-turn budget | S |
| 11 | **Critical-path dispatch + parallelism telemetry.** The engine computes the remaining critical path of the order DAG and dispatches longest-path-first, then by Director priority, then age. It emits `metrics.updated {criticalPathLen, parallelEfficiency, queueWaitMs, coordinationShare}`. It flags **serial collapse** (≤ 1 order running while ≥ 2 independent orders exist, twice in a row) and **spurious parallelism** (orders whose accepted patch is empty or duplicates another's) as notices in the Director's next summary. Warn when **coordination share** (Director + consult + debate tokens ÷ total) passes 35% **[inferred threshold]**. | Kimi critical steps, Symphony ordering, Gas Town supervisor share | Faster builds at the same cap; catches a Director that over-spawns or serialises | M |
| 12 | **Duplicate-work guard.** Before admission, compare the order's target (scope + failing finding/issue id) with running and queued orders. A duplicate attaches to the existing order instead of starting. After 2 failed attempts on the same finding, stop and escalate to the Director with both transcripts' summaries. | Compiler "16 agents… stuck solving the same task", DBOS dedup | Prevents a pile-up of critics' fixes on one bug | S |
| 13 | **Order states aligned with A2A.** `queued → admitted → running → (input-required) → completed | failed | canceled | rejected | interrupted`. `rejected` = the bot declines as infeasible/out of scope, with a reason (cheaper than a forced bad answer). `input-required` = it needs a consult or a Director answer. A completion with no accepted patch must carry `noop: reason`. | A2A 1.0 TaskState, claude-flow "success with zero output" | Honest status for UI and Director; no silent no-op successes | S |
| 14 | **Cost forecast + large-build warning.** Forecast = Σ per-type median cost (from the journal) × planned orders, shown as a ghost ring on the cost meter. Warn the customer once if the forecast exceeds the build cap or the plan exceeds 25 orders. | CC workflows "Large workflow" warning | No surprise quota burn on Large crews | S |
| 15 | **Leads own a slice, but only on conflict.** The lead's style note is a required field of its first order (no extra run). The lead reviews same-type output only when the engine flags inconsistency (lint on voice rules / palette tokens), not every order. | Cursor sub-planners ("fully own the delegated narrow slice"), Gas Town supervisor overhead | Ownership without a 50% supervision tax | S |
| 16 | **Fault-injecting fake CLI + scale soak.** B5's fake CLI gains scripted faults: stall mid-stream, `rejected` with `resetsAt`, crash mid-JSON, slow first token, slow MCP start, auth/config-loss text, `unifiedWindows` at 0.85. Add a soak test: replay a 12-alive/8-running build and assert peak RSS, no orphans, no double-applied patch, resume after `kill -9` of the utility process. | Cursor's log-driven debugging, our e2e practice | The scale features are tested before customers find the edges | M |
| 17 | **Shared play server for critics.** One play MCP server process per build serving per-critic sessions, or pre-warmed per-run servers, plus `MCP_TIMEOUT` raised for those runs **[spike]**. Screenshots go to one content-addressed store. | claude-flow MCP startup race (30 s default `MCP_TIMEOUT`), Cursor disk hotspot | Parallel critics don't time out at startup; no N copies of the player build | M |

### UI (Phase D)

| # | Change | From | Benefit | Cost |
|---|---|---|---|---|
| 18 | **Crowd status strip.** A slim line under the Director pill, e.g. "waiting on you 1 · working 4 · queued 3 (quota) · napping 5", with needs-you first. The tab/window title mirrors "1 waiting on you". Clicking a count highlights those bots. | CC agent view, agent-teams collapsed idle rows | Legible at 12–20 bots without reading every bubble | S |
| 19 | **"Needs you" is the loudest state.** One reserved colour and motion (amber pulse, optional soft chime off by default) used only for question cards and paused-for-quota/sign-in. Never reused for ordinary work. | Pixel Agents (praised), agent view yellow state | The one thing the customer must act on is never missed | S |
| 20 | **Actionable peek.** Peek gains `Stop`, `Redo with note`, and `Ask` (Ask goes to the Director as a customer message tagged with the bot). Stop cancels the order and the Director is told. A global `Pause crew` (finish in-flight, start nothing) sits next to the cost meter. | Pixel Agents critique, CC workflows (stop/restart one agent, pause run), AutoGen `ExternalTermination` | Turns watching into steering without breaking "only the Director assigns work" | S–M |
| 21 | **Event playout buffer.** The renderer consumes engine events through a ~300 ms jitter buffer that coalesces bursts (several `order.progress` deltas per frame, several peer notes to the same pair). Spawns stagger ≥ 120 ms apart. Consult runs show as a thought bubble on the recipient, not a new character. | AI Town historical replay, Pixel Agents subagent characters (we invert this) | Choreography stays readable under bursts; no character spam | S |
| 22 | **Phase rail + dev timeline.** A thin rail shows the Director's plan as phases (Lore → Case → Words → Assemble → Check → Playtest) with live counts, from the order DAG. In dev mode only, a swimlane timeline per bot (queue wait, run, consult, retry) with the critical path highlighted, scrubbable over the journal. | CC `/workflows` phases view, AgentLens/DiLLS, Cursor log replay | Customer sees progress; we can debug slow or looping builds from a replay | M |
| 23 | **Idle costs zero.** State in §6 that idle, napping and roaming behaviour is client-side only. No LLM call ever produces ambient chatter. | Generative Agents cost | Keeps the "living studio" free when nothing is being built | — |

---

## 4. Pitfalls others hit at scale that our design hasn't addressed

| Pitfall | Seen in (date) | Status in our design | Mitigation |
|---|---|---|---|
| Locks held by agents leak or deadlock | Cursor (2026-01) | Scopes declared by the Director; release semantics unspecified | #1 engine leases released on any exit |
| Many agents pile onto the same bug | Anthropic compiler (2026-02) | Not addressed | #12 duplicate-work guard |
| A fix breaks earlier work | Compiler; DoltHub (2026-04: merge-conflict logic "completely re-written") | Gates check the *current* version at finish only | Run deterministic checks after every accepted patch (sibling §5); a critic fix touching lore re-triggers canon |
| Makers weaken the gate ("disable tests as the shortest path") | DoltHub (2026-04-16) | Not addressed | #1 gate inputs are engine-owned scopes; makers can't write tester config, canon rules or findings |
| Work merged despite failing checks | Gas Town (DoltHub 2026-01-15) | Finish gates cover it | Never apply a patch from a failed, killed or stalled run (#1, #4) |
| Reported success with no real work | claude-flow (#789, #1748) | Not addressed | #13 `noop: reason` required; completion checks the patch is non-empty |
| Leader does work itself, stops early, or status lags | Agent teams docs | Director has no write actions (good); status ownership unspecified | Engine owns all order status; Director turns can't mark orders done |
| Supervision eats the budget | Gas Town (53–56%, 2026-12) | Not measured | #11 coordination share metric + warning; #15 leads review only on conflict |
| Orphaned or leaking CLI processes | Gas Town; CC #96299 (2026-09), #63318 | Tree-kill on cancel/timeout only | #6 PID ledger + startup sweep; #2 memory-aware cap |
| Concurrent CLIs corrupt `~/.claude.json` (sign-out, setup wizard) | CC #28847 cluster (to 2026-02-26; "does not fully fix the underlying race"; Windows `EPERM` on rename) | Not addressed; all runs of one account share a config dir (M10) | #7 spawn stagger; detect the error text and pause the crew once; spike 8 parallel `-p` runs on Windows; don't repair the user's file ourselves |
| MCP servers time out at startup under load | claude-flow (#1748); `MCP_TIMEOUT` default 30 s | Per-run play MCP server per critic | #17 shared or pre-warmed server, raised timeout, renderer lane |
| Disk and IO become the hotspot | Cursor (2026-02); Cursor worktrees 9.82 GB/20 min **[secondary]** | Offscreen captures + temp dirs per run | Content-addressed screenshot store; one player build per build; cleanup on finish |
| Shared non-file resources collide | Worktree tools: ports, DBs, Docker shared (Augment/Cursor docs **[secondary]**) | Offscreen renderer, player build, dataset | #2 renderer lane; dataset read-only |
| Injected text persists through shared memory | Emergence World (2026-09) | Workbench + peer channels are shared memory | #9 quote peer/customer text as data with provenance; lore only from the Archivist/engine |
| Debaters conform despite private disagreement | Emergence World (2026-09) | Independent first round already | Hide +1 tallies until each critic has answered; the Director's verdict lists dissent |
| Drift and tunnel vision in long sessions | Cursor (needs "periodic fresh starts") | Fresh run per order and per Director turn (good) | Keep; don't add `--resume` without measuring |
| Code/prompt changes break in-flight runs | Anthropic rainbow deploys (2025-06) | Not addressed | #5 pin prompt hashes + CLI version per build |
| Human attention bottleneck | DoltHub; Faros **[secondary]** | Question cards unbounded in spec | Batch questions; sibling's ≤ 2 cards per build; #18–19 |
| Cost runaway | Gas Town ($100/h); Smallville (thousands of $) | Counts-based budgets; cost meter | #14 forecast + warning; sibling's $ caps; #23 idle = 0 |
| Token double counting in live meters | Symphony spec (absolute totals) | Cost only from the final `total_cost_usd` today | Live meter from per-message usage, reconciled to `total_cost_usd` on completion |

---

## 5. Proposed diff list (text only; not applied)

**Spec §2 / §4 / §6 consistency**
1. §2 [C] "There are ≤ 10 bots" → "up to the Crew size's alive cap (Medium 12)". §4 "3 at a time by default [C]" →
   "the running cap from Crew size (Medium 4), further limited by admission (Scale)". Make §6's performance target the
   Large alive cap plus 3 notes.

**Spec §4 Scale**

2. Add **Admission**: running = min(Crew cap, per-type cap, CPU cap, memory cap, quota throttle). Per-type defaults:
   Director 1, Inspector 1, Scribe 3, Critic 3, others 2. Add a separate **renderer lane** (default 2) for offscreen
   playtest windows and play servers. Queued bots carry `waitReason: dependency | scope | quota | memory | renderer`.
3. Replace "Adaptive throttle" with **quota pacing**: AIMD on `rate_limit_event.unifiedWindows.*.utilization`. On
   `rejected`, pause the crew until `resetsAt` (≤ 2 waits, ≤ 24 h, else fail with reason). Rate-limit pauses never
   count as order failures.
4. **Ownership**: scopes are engine-derived leases (the Director's declaration is checked, not trusted). Exclusive
   writes and shared reads per key; released on any terminal state. Per-field merge rules: append-only collections
   merge, owned scalars conflict. Patches apply atomically on completion only. Gate inputs are engine-owned scopes.
5. **Dispatch order**: critical-path-first, then Director priority, then age. **Spawn stagger**: ≤ 1 spawn/300 ms;
   same-prefix siblings wait for the first run's first stream event (≤ 5 s).
6. **Cost meter** adds a forecast and a one-time large-build warning (forecast > cap or > 25 orders).

**Spec §4 Communication**

7. `heads-up` becomes a mailbox note with no LLM run, delivered in the recipient's next prompt and the Director feed.
   Only `ask` triggers a consult. One open thread per bot; no broadcast; a type address resolves to one owner. Peer and
   customer text is quoted as untrusted data with sender and provenance.
8. Director wake-ups: singleton + ~2 s debounce. At most one queued follow-up while a Director turn runs.

**Spec §4 Guarantees and new subsections**

9. Guarantee 3 (budgets): add per-run **inactivity stall** timeouts by type, ≤ 2 restarts. Add the typed retry table
   (overloaded → capped backoff; rate-limited → pause; auth/config loss → crew pause + sign-in; schema → Director).
   Add a Director-run fallback (1 retry, then a deterministic playbook step or forced final turn).
10. New **Durability**: a per-build append-only journal is the source of truth. Startup reconciles: in-flight →
    `interrupted` → re-queued. Order results are memoised by `hash(promptFile, model, effort, inputSlice)`; prompt
    hashes + CLI version are pinned per build. A PID ledger with a startup orphan sweep (only our recorded pid +
    start time).
11. New **Order states** (A2A-aligned): `queued, admitted, running, input-required, completed, failed, canceled,
    rejected, interrupted`. A completion without an accepted patch needs `noop: reason`. A duplicate-work guard
    attaches same-target orders and escalates after 2 failures on one finding.
12. New **Telemetry**: `metrics.updated {criticalPathLen, parallelEfficiency, queueWaitMs, coordinationShare}`.
    Serial-collapse and spurious-parallelism notices go into the Director summary.

**Spec §4 Events (additive)**

13. `order.queued {waitReason}`, `order.admitted`, `order.stalled {attempt}`, `order.retrying {kind, delayMs}`,
    `order.interrupted`, `crew.paused {reason: quota | auth | customer, resumesAt?}`, `crew.resumed`,
    `metrics.updated`, `cost.forecast {usd, orders}`. `message.sent.kind` gains `heads-up | ask | consult`.

**Spec §6 UI**

14. Add the crowd status strip and window-title mirror, a reserved "needs you" state, peek actions
    (`Stop`, `Redo with note`, `Ask`) plus a global `Pause crew`, an event playout buffer (~300 ms, coalescing,
    staggered hatching), consults shown as thought bubbles (no new character), and a phase rail. Dev mode only: a
    swimlane timeline over the journal. State that idle behaviour never calls an LLM.

**Plan**

15. New **WO11.B0 spike (Sonnet / high)**, before B2 on Windows:
    - (a) RSS and spawn latency per `claude -p` run, and with 4 and 8 in parallel;
    - (b) `.claude.json` integrity after 50 staggered vs unstaggered parallel spawns on one config dir;
    - (c) cache read/creation tokens with and without the sibling stagger;
    - (d) whether `--no-session-persistence` reduces config writes;
    - (e) MCP play-server start time under 3 parallel critics.

    Output: calibrated admission constants for B2b.
16. **B2**: the cap becomes a parameter from Crew size (drop the hard-coded "concurrency 3"). Add the stall watchdog,
    typed retries, atomic patch apply, journal + resume + PID ledger. Tests: `kill -9` the utility process mid-build →
    resume, no duplicate patch, no orphans.
17. **B2b**: replace "throttle reacts to a scripted rate-limit event" with "pacing reacts to utilisation; `rejected`
    pauses and resumes at `resetsAt`". Add engine-derived leases, per-field merge, the duplicate guard, the renderer
    lane, critical-path dispatch, metrics, the heads-up mailbox, one-thread-per-bot, and the wake singleton. Tests: a
    lease is released on stall and kill; a heads-up costs 0 runs; a burst of 10 flags yields 1 Director turn.
18. **B5**: the fake CLI gains fault injection (stall, rejected + `resetsAt`, crash mid-JSON, slow first token, slow
    MCP start, config-loss text, high utilisation). Add a soak replay at 12 alive / 8 running with peak-RSS and
    orphan assertions.
19. **B7/B8**: a shared or pre-warmed play server and a content-addressed screenshot store. Critic tallies hidden
    until each critic has answered.
20. **D2/D5/D6**: implement items 18–22. The D2 performance gate uses the Large alive cap (20 bots + 3 notes), not 8.
21. **E**: add a scale e2e (hidden) that runs a scripted Large build through a quota pause and a resume after crash.
