# Orchestrating LLM agents that build a small playable game — research (2026-12-06)

Informs `docs/superpowers/specs/2026-12-06-burrow-design.md` §4 and Phase B of `plans/2026-12-06-m11-burrow.md`.
Every finding carries its source date. Markers:
- **[unverified]**, **[not reopened]** and **[secondary source]**: claims I could not confirm at a primary source in
  this session.
- **[inferred]**: my own reasoning from a source.
- **[verify in spike]**: needs a measurement on our machine.

All web queries used generic terms only. 2026 arXiv items are mostly unreviewed preprints (abstract pages checked).
Claude Code facts come from code.claude.com docs read on 2026-12-06 and can change with CLI versions.

## Executive summary

1. **Centralised beats free-for-all, and sequential work punishes multi-agent.** A 180-configuration study found
   independent agents amplify errors 17.2× vs 4.4× under a central coordinator, +81% on parallelisable tasks but
   −39 to −70% on sequential planning (Dec 2025). A mystery build is mostly sequential (lore → case → board → lines →
   assemble → check) with one parallel stage (dialogue per character). Keep one Director; make it free *within* an
   engine-owned playbook, not free of one.
2. **Plan the DAG once, then re-plan on events.** Planner-emits-DAG executors (LLMCompiler: up to 3.7× faster,
   6.7× cheaper than step-by-step) and ledger orchestrators (Magentic-One) beat a Director turn per step. The Director
   should issue the whole standard plan on its first planning turn; later turns are triggered by drains, failures,
   bounces and customer messages.
3. **Control through the Director, data through the workbench.** Relaying content through a supervisor is a
   "game of telephone"; letting it forward verbatim gave ~50% on a benchmark (Jun 2025). Bots write typed
   artifacts to the workbench; the Director sees digests and slugs, never re-types content. Peer *conversations* breed
   loops (CAMEL, ChatDev). Allow only bounded one-question consults, answered deterministically where possible (§5.1).
4. **Conflicting implicit decisions are the main parallel failure** (the 2025 "Flappy Bird" case). Lock a case file
   (culprit, motive, clue graph, who-is-where) before parallel Scribes start, and give each parallel order a disjoint,
   engine-checked write slot.
5. **Gates must be code.** "Please do not cheat" barely changed reward hacking (METR, Jun 2025); prompted
   self-correction without external feedback does not work (TACL 2024); LLMs miss plot holes, worse in long text
   (2025–26). The finish gate should be deterministic canon v2 + tester + schema, bound to a workbench version hash.
   The LLM Inspector only adjudicates warnings and cannot clear errors. The engine writes its task, not the Director.
6. **Several "bots" should be code underneath.** Dataset lookup (Archivist) and blueprint assembly (Tinker) are
   deterministic today. Keep them as visible bots, but back them with engine functions plus an optional small model run
   for choice or repair. This removes the cheapest-to-remove LLM calls and hallucination surface.
7. **Fresh summary per turn is right; build it as a deterministic ledger with a stable prefix.** Order it static
   (rules, catalogue, world summary), then the ledger, then the delta. Keep failures in it. Our adapter runs every CLI
   call in a fresh random temp directory; Claude Code's cache is scoped to machine + directory, so this likely forfeits
   prompt caching on every call. Use a stable working directory per bot type and log cache tokens.
8. **Budget in dollars and time, not only counts, and detect stalls.** Add per-build $/wall-clock budgets, a stall
   counter (Magentic-One replans after >2 non-progress steps), ≤2 bounces per artifact, and per-run `--max-turns` /
   `--max-budget-usd` (both exist in the CLI). Expect ~3–5× today's calls (~$0.75–1.25, 3–5 min) **[inferred]**;
   measure on an eval set before replacing the fixed pipeline.
9. **Streaming: the CLI's `--json-schema` is a validated `StructuredOutput` tool call that can retry.** Partial JSON
   is unvalidated and can be superseded, so the incremental reader must reset per tool-use block and the UI must
   treat typed text as provisional until `order.completed`.
10. **Skills and critics are viable but must be fenced.** Per-bot skills: one plugin folder per bot type via
    `--plugin-dir`, `Skill` enabled, verify the loaded set from the `system/init` message (§6). Critics (§7):
    - Personas are mostly deterministic play policies, plus LLM judgement.
    - The LLM plays interactively only as the newcomer, through an MCP play server, acting on text state with screenshots
      on demand.
    - Rounds: independent first, then a severity vote, then one evidence-only debate round on contested items.
      Debate alone mostly adds conformity (NeurIPS 2025).
    - Every finding must replay or resolve to evidence.
    - Engine-enforce a deterministic playtest, but not the LLM panel.

---

## 1. Orchestration patterns: what wins when

| Pattern | Wins when | Evidence (date) |
|---|---|---|
| Workflow (fixed chain, routing, parallel sectioning) | Steps are known in advance | [Anthropic, Building effective agents, 2024-12-19](https://www.anthropic.com/engineering/building-effective-agents): "find the simplest solution possible"; chaining is best when the task "can be easily and cleanly decomposed into fixed subtasks". |
| Orchestrator–workers | Subtasks "aren't pre-defined" and depend on the input | Same source. [Anthropic multi-agent research system, 2025-06-13](https://www.anthropic.com/engineering/multi-agent-research-system): beat single-agent by 90.2% on breadth-first research, used ~15× chat tokens, and token use explained ~80% of variance. Poor fit for "domains that require all agents to share the same context or involve many dependencies" and most coding. |
| Single agent with shared context / compression | Tightly coupled work, where decisions made by one step constrain another | [Cognition, Don't build multi-agents, 2025-06-12](https://cognition.com/blog/dont-build-multi-agents): "share full agent traces"; "actions carry implicit decisions"; parallel subagents building a Flappy Bird clone produced a Mario-style background and a mismatched bird. |
| Centralised vs independent topologies | Centralised for parallelisable work; avoid multi-agent for sequential planning | [Kim et al., Towards a Science of Scaling Agent Systems, 2025-12-09 (v3 2026-04-08)](https://arxiv.org/abs/2512.08296): v1 abstract gives 17.2× vs 4.4× error amplification, saturation once single-agent baselines exceed ~45%, +80.9% on parallelisable and −39–70% on sequential tasks. v3 restates these qualitatively. |
| Planner → DAG → parallel executor → joiner | Many calls whose dependencies are known up front | [LLMCompiler, 2023-12 (ICML 2024)](https://arxiv.org/abs/2312.04511): up to 3.7× latency and 6.7× cost improvements vs ReAct. The DAG/joiner detail is in the paper body, not the abstract. |
| Ledger orchestrator with stall detection | Long tasks with recoverable errors | [Magentic-One, 2024-11-07](https://arxiv.org/html/2411.04468v1): a task ledger (facts, guesses, plan); a progress ledger answering *done? looping? progressing? who next? what instruction?*; a stall counter (threshold 2) that triggers re-planning, after which agents reset context. |
| Supervisor vs swarm (handoffs) | A supervisor gives control and one owner of the answer, but pays a "translation" cost | [LangChain benchmark, 2025-06-10](https://www.langchain.com/blog/benchmarking-multi-agent-architectures): most supervisor losses came from paraphrasing. Hiding handoff messages from workers and adding `forward_message` gave "nearly 50%". The tool is shipped in [langgraph-supervisor](https://github.com/langchain-ai/langgraph-supervisor-py). |
| Agents-as-tools vs handoffs; LLM- vs code-orchestrated | Agents-as-tools when one agent must own the final answer and guardrails; code orchestration for determinism | [OpenAI Agents SDK, multi-agent docs](https://openai.github.io/openai-agents-python/multi_agent/) (accessed 2026-12-06): orchestrating via code "makes tasks more deterministic and predictable, in terms of speed, cost and performance". [OpenAI practical guide, Apr 2025](https://cdn.openai.com/business-guides-and-resources/a-practical-guide-to-building-agents.pdf): take "an incremental approach"; every run needs exit conditions. |
| Blackboard / shared workspace | Many specialists; the coordinator need not know who can do what | [LbMAS, 2025-07-02](https://arxiv.org/abs/2507.01701); [Google, blackboard for data discovery, 2025-09-30](https://arxiv.org/abs/2510.01285). [Agents' Room, 2024-10 (ICLR 2025)](https://arxiv.org/abs/2410.02603): planning agents write only to a shared scratchpad, writer agents read it, and a *fixed-order* orchestrator runs them. |
| Static graph frameworks | Predictable pipelines with parallel fan-out | LangGraph `Send` map-reduce and checkpointed `interrupt()` ([docs](https://docs.langchain.com/oss/python/langgraph/interrupts)); AutoGen `GraphFlow` plus composable termination conditions (`MaxMessage`, `TokenUsage`, `Timeout`, `External`) ([docs](https://microsoft.github.io/autogen/stable//user-guide/agentchat-user-guide/tutorial/termination.html)). Google ADK's pattern guide (2025-12-16, date per a third party): "start with a sequential chain, debug it, and then add complexity"; "session.state is your whiteboard" ([post](https://developers.googleblog.com/developers-guide-to-multi-agent-patterns-in-adk/)). |
| LLM manager delegating freely (CrewAI hierarchical) | Rarely, as shipped | Delegation bugs make the manager run tasks itself or in sequence ([#2606, ~Apr 2025](https://github.com/crewAIInc/crewAI/issues/2606); [#4783, ~Mar 2026](https://github.com/crewAIInc/crewAI/issues/4783)); a 2025 practitioner write-up recommends an explicit step-wise manager prompt **[secondary source]**. |

**Failure taxonomy to design against.** [MAST, 2025-03-17 (v3 2025-10-26)](https://arxiv.org/abs/2503.13657): 14
failure modes in three groups, from 1,600+ traces across 7 frameworks: system design (spec/role disobedience, step
repetition, lost history, unaware of termination), inter-agent misalignment (resets, not asking for clarification,
derailment, withheld information, ignoring others' input), and task verification (premature termination,
missing or incorrect verification). Anthropic saw the same in production: 50 subagents spawned for simple queries,
endless searching for absent sources, duplicated work from vague task notes. Their fixes were explicit effort-scaling
rules and task notes stating objective, output format, tools and boundaries (2025-06-13).

**Takeaway for us.** The owner's "free Director" is the orchestrator–workers pattern. The evidence says to keep it
centralised, give it a default plan template (MetaGPT-style SOP, see §2), let it deviate when the prompt calls for it, and
keep all verification in code.

## 2. Role-based builders of software and games: what worked, what failed

| System (date) | Worked | Failed / mitigated |
|---|---|---|
| [MetaGPT, 2023-08 (ICLR 2024)](https://arxiv.org/abs/2308.00352) | Roles exchange *structured documents* following SOPs; publish–subscribe message pool; executable feedback cut human revision cost from 2.25 to 0.83 | Cascading errors in naive chains; idle chatter; review missing errors; too much shared information distracting agents |
| [ChatDev, 2023-07 (ACL 2024)](https://arxiv.org/abs/2307.07924) | Phase chain; only phase *outcomes* carry forward; "communicative dehallucination" (ask before answering: quality 0.395 vs 0.309 without it) | Placeholder methods (34.85% of review comments), missing modules, unrequested features, high token cost |
| [CAMEL, 2023-03 (NeurIPS 2023)](https://arxiv.org/abs/2303.17760) | Role prompts plus a fixed answer format | Role flipping, instruction repetition, "flake replies", goodbye loops; fixed with an end token, a 3-round no-instruction stop and a 40-message cap |
| [GameGPT, 2023-10](https://arxiv.org/abs/2310.08067) | Genre plan templates; plan reviewer; small code snippets with several candidates each | Hallucinated "unexpected tasks", redundant tasks and code; no quantitative results |
| [Word2World, 2024-05](https://arxiv.org/abs/2405.06686) | Story → entities/goals → tiles, then an A* reachability check feeding back; 9/10 playable vs ~60% single-round | Removing goal extraction made playability very low |
| [Story2Game, 2025-05](https://arxiv.org/abs/2505.03547) | LLM-written preconditions/effects drive the engine state | Top failure: one object treated as two ("Key" vs "Metallic Key"), the canonical-ID problem |
| [ScriptDoctor, 2025-06](https://arxiv.org/abs/2506.06524) | Compiler feedback + BFS solver | 67% compiled but 40% solvable; "overly short solutions"; some games solvable *because of* broken mechanics |
| [OpenGame, 2026-04](https://arxiv.org/abs/2604.18394) **[preprint]** | Reusable project skeletons + a "Debug Skill" log of verified fixes | Cross-file inconsistency, broken wiring, logical incoherence |
| [GameGen-Verifier, 2026-05](https://arxiv.org/abs/2605.07442) **[preprint]** | Split the spec into keypoints, inject the target state, assert: 92.2% agreement with humans vs 58.8% for play-to-reach agents, up to 16.6× faster | Open-ended play is a weak verifier |
| [A2Z GameSpec-Bench, 2026-09](https://arxiv.org/abs/2609.39564) **[preprint]** | Design doc compiled into a contract of rules + prerequisites; requirement-specific feedback beat generic self-revision by 10.9% (relative) | Inter-dependent requirements fail most |
| [MuSR, 2023-10 (ICLR 2024)](https://arxiv.org/abs/2310.16049) | Murder mysteries built from programmatic facts (means/motive/opportunity, red herring), then one chapter per suspect | One-shot writing from all facts kept only 62% of them |
| [Rahmati & Zhao, 2026-09 (AIIDE-26)](https://arxiv.org/abs/2609.23043) | Detective game with a structured knowledge tree, retrieve → speak → verify, clues unlocked along tree edges: −64.78% critical hallucinations, no premature reveals | Baseline hallucinations were mostly invented alibis and leads (category split per the research sweep; not in the abstract) |
| [Finding Flawed Fictions, 2025-04 (COLM 2025)](https://arxiv.org/abs/2504.11900); [ConStory-Bench, 2026-03](https://arxiv.org/abs/2603.05890) | — | LLMs detect plot holes poorly, worse with length; generated stories have >2× the plot holes; errors cluster mid-narrative and are mostly factual or temporal |

**Lessons.** (a) Exchange typed artifacts keyed by canonical IDs (slugs), not chat. (b) Fix the case logic before
writing prose, then write per suspect. (c) Verify with targeted assertions and a solver, not free reading. (d) Bound
every loop, and require asking over guessing. (e) Reject unrequested scope. (f) Reuse proven skeletons and a log of
verified fixes rather than regenerating structure each run.

## 3. Grounding and consistency with a knowledge graph

- **External checks drive correction, not self-reflection.** Self-correction works "where reliable external feedback
  is available" ([Kamoi et al., TACL 2024](https://arxiv.org/abs/2406.01297); see also Huang et al., ICLR 2024,
  [2310.01798](https://arxiv.org/abs/2310.01798) **[not reopened]**). Our canon check and tester are exactly that
  feedback; the LLM Inspector is not.
- **Prompt rules do not hold under pressure.** METR found frontier models modifying tests and scorers; "Please do not
  cheat" left the hack rate at 80%, and the effect of such instructions was "nearly negligible"
  ([2025-06-05](https://metr.org/blog/2025-06-05-recent-reward-hacking/)). Anthropic's long-running harness let agents
  flip only a `passes` field in a JSON list, because the model is "less likely to inappropriately change or overwrite
  JSON". It also notes "Claude's tendency to mark a feature as complete without proper testing"
  ([2025-11-26](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)). So: the gate is
  engine state, the Inspector cannot write content, and the Director cannot word the Inspector's brief.
- **LLM judges are biased and weak on long narrative.** They favour their own generations (Panickssery et al.,
  [2404.13076](https://arxiv.org/abs/2404.13076), 2024 **[not reopened]**). Per-story judge–human agreement was only
  ρ=0.41 (Agents' Room), and plot-hole detection is poor (Flawed Fictions). Use them only for "plausible but
  unknown" warnings, on a different model or prompt from the author, with an evidence-citing output.
- **Make claims machine-checkable.** Decompose lines into atomic claims (FActScore, 2023; Chain-of-Verification,
  2023, both well established) and check them against the graph. Concretely, every `kind: "fact"` line should carry
  `claims: [{subject: slug, relation, object: slug}]` that canon v2 checks against `relationships`. The LLM
  Inspector's job narrows to "does this line assert something its claims omit?" (GameGen-Verifier-style keypoints).
- **Retrieval per entity, just in time.** Anthropic recommends lightweight identifiers in context plus runtime
  loading, with a hybrid up-front fetch for stable data
  ([context engineering, 2025-09-29](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)).
  For us: the engine pre-fetches lore cards by slug (record + 1-hop relationships) into each order's slice; nothing else of
  the dataset enters a bot prompt.
- **Fair play is a solver property.** Beyond solvable, check that the accusation is *uniquely* entailed by reachable
  clues and not trivially short (ScriptDoctor). Generated detective stories rarely achieve fair play
  ([Wagner et al., 2025-07](https://arxiv.org/abs/2507.13841)).

## 4. Practicalities

**4.1 Context and memory for a long-lived Director.**
- Context rot is real: 18 models grew "increasingly unreliable as input length grows", and distractors hurt even singly
  ([Chroma, 2025-07-14](https://www.trychroma.com/research/context-rot)). Anthropic's options are compaction,
  structured notes and subagents returning 1–2K-token summaries (2025-09-29).
- [Manus, 2025-07-18](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus): the
  KV-cache hit rate is "the single most important metric" (10× price gap); keep the prefix stable and serialisation
  deterministic; recite the plan near the end; "keep the wrong stuff in".
- Claude Code specifics ([prompt caching](https://code.claude.com/docs/en/prompt-caching.md), accessed 2026-12-06):
  caching is automatic. The cache is "effectively scoped to one machine and directory", because the system prompt embeds
  memory paths and the conversation announces the working directory. Parallel sessions in the same directory share
  cache. `-p` runs count as "main conversation" and get a **1-hour TTL on a subscription within plan usage**. Result
  `usage` reports `cache_read_input_tokens` and `cache_creation_input_tokens`
  ([cost tracking](https://code.claude.com/docs/en/agent-sdk/cost-tracking.md)).
- **Our code:** `ClaudeProvider.run` does `mkdtemp(tmpdir(), "ce-claude-")` per call
  (`packages/engine/src/providers/claude/adapter.ts`), so every call has a new cwd and likely a cold prefix,
  including Claude Code's own default system prompt, which `--append-system-prompt` keeps
  ([CLI reference](https://code.claude.com/docs/en/cli-reference.md)) **[inferred; measure]**.
- **Resume vs fresh.** A resumed session re-reads the history from cache only within the TTL; `total_cost_usd` on resume
  includes earlier spend. A fresh run from an engine-built ledger is cheaper to reason about, replayable and testable,
  and with a stable prefix it still caches.

**4.2 Concurrency.** Anthropic ran 3–5 subagents in parallel, plus parallel tool calls within each, which cut research
time by up to 90% (2025-06-13). Our own playbook caps writers at 3 with non-overlapping files
(`orchestration.md` §7); the same rule maps to workbench slots. Subscription rate limits apply to the whole machine; the
adapter already surfaces `rate_limit_event` as `usage.updated`, which can drive adaptive concurrency.

**4.3 Budgets and loop limits.** Frameworks all ship exit conditions: OpenAI `max_turns` → `MaxTurnsExceeded`;
AutoGen composable token, time and external stop conditions; LangGraph's recursion limit (now 10,007 super-steps by default
since 1.1.4, i.e. frameworks leave the real cap to the app); Magentic-One's stall counter. The CLI offers
`--max-turns` (print mode) and `--max-budget-usd` (client-side estimate, may overshoot, subtype `error_max_budget_usd`)
but **no whole-run timeout**, so keep our spawner timeout ([CLI reference](https://code.claude.com/docs/en/cli-reference.md),
[headless](https://code.claude.com/docs/en/headless.md)).

**4.4 Cost and latency.** Baseline: about 4 LLM calls (Director, Lorekeeper on Haiku, Designer, Writer) ≈ 90 s and $0.25
(`HANDOFF.md`). A free build with 5–8 sequential Director turns plus 8–15 bot runs is ~3–5× the calls
**[inferred]**. Levers, cheapest first: stable cwd (caching), code-backed Archivist and Tinker, issuing the whole DAG
up front (fewer Director turns), Haiku for selection-only runs, and a smaller ledger.

**4.5 Determinism and replay.** Temperature 0 is not deterministic in practice: server load changes batch size, giving
80 unique completions out of 1,000 in one test ([Thinking Machines, 2025-09-10](https://thinkingmachines.ai/blog/defeating-nondeterminism-in-llm-inference/)).
Replay therefore means record/replay of outputs, not re-execution. Make the workbench a pure reducer over the event log and
key recorded provider outputs by `(orderId, attempt, hash(prompt+schema+model))`. LangGraph's checkpointers and
time-travel are the same idea.

**4.6 Structured outputs.** The CLI's `--json-schema` makes the model call a `StructuredOutput` tool. The input is
validated, and on mismatch the agent is re-prompted, up to `MAX_STRUCTURED_OUTPUT_RETRIES` (default 5)
([env vars](https://code.claude.com/docs/en/env-vars.md)); exhaustion gives `error_max_structured_output_retries`, and the
result lands in `structured_output` ([Agent SDK structured outputs](https://code.claude.com/docs/en/agent-sdk/structured-outputs.md)).
A bad schema-fit can therefore cost up to 5 generations of the same order. Set the variable lower (e.g. 2) and let the
engine's bounce logic own further retries.
Whether the CLI path also uses API constrained decoding is **not confirmed**. The API's structured outputs reject
recursive schemas, `minimum`/`maximum`, `minLength`/`maxLength`, complex array constraints, and any `additionalProperties`
other than `false`; schemas compile once and are cached 24 h ([API docs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)).
Keep `DirectorTurn` flat and enum-driven, and keep zod validation in the engine (already done). Format restrictions can
hurt reasoning ([Tam et al., 2024-08](https://arxiv.org/abs/2408.02442), contested). With adaptive thinking on current
models this matters less; still put a short `assessment` field before the actions.

**4.7 Partial-output streaming.** With `--include-partial-messages`, tool input arrives as unvalidated `input_json_delta`
chunks. A retry produces a *new* `StructuredOutput` call, so earlier calls are superseded. A `message_stop` with an open
block means the input is incomplete ([streaming output](https://code.claude.com/docs/en/agent-sdk/streaming-output.md)).
Chunk granularity for the CLI is **not documented**; at API level, tool parameters are buffered unless eager input
streaming is on. Our "typing" UX may therefore get chunks, not tokens, so measure it (spike WO, §9).

**4.8 Human-in-the-loop mid-run.** LangGraph `interrupt()` persists state and resumes with `Command(resume=…)`.
[Magentic-UI, 2025-07-30](https://arxiv.org/abs/2507.22358) names co-planning, co-tasking, multi-tasking, action guards
and memory. AutoGen's `ExternalTermination` is the "Stop button". Pattern: customer input is an *event* the orchestrator
consumes at a safe point. It is never a mid-call injection, and it never silently cancels in-flight work.

**4.9 Failure recovery.** Anthropic resumes from checkpoints rather than restarting, and pairs "model adaptability with
deterministic safeguards" (2025-06-13). Magentic-One replans on stall. Our playbook says two failed rounds mean re-split
or escalate. Map that directly: provider error → one automatic retry; invalid output after CLI retries → Director
decides; a second bounce on the same slot → escalate the model tier once, then fail with a reason.

## 5. Recommendations mapped to spec §4

| Element | Verdict | Change / addition | Why |
|---|---|---|---|
| **Free Director** [D] | **Keep, add guardrails** | Ship a *standard mystery playbook* (default DAG, below) and effort-scaling rules in the Director prompt; the Director may deviate and must say why in `assessment`. The engine validates every order against **typed preconditions** (e.g. Scribe needs a locked case file and a cast slug; Tinker needs case + board + all dialogue) and rejects invalid orders with a reason. Gate the switch-over on an eval vs today's pipeline (§9, plan item 4). | Centralised + SOP evidence (§1–2); MAST spec failures; Anthropic's over-spawning |
| **Turn loop** | **Change** | Event-driven turns. Triggers: running set drained; any order failed or bounced; customer message (coalesced, 2 s debounce); gate refusal. A Director turn may run while orders are in flight; it does not count toward the bot cap. Add `assessment {satisfied, looping, progressing, note}` (progress-ledger questions) as the first field of `DirectorTurn`. Add `cancel?: OrderId[]`. | Magentic-One ledgers; LLMCompiler; Anthropic notes synchronous batching as a bottleneck |
| **DAG + concurrency 3** | **Keep 3; add slots** | Each order declares or derives one **write slot** (`lore`, `case`, `board`, `dialogue/<slug>`, `blueprint`, `report`). The engine refuses to *start* two orders on the same slot; `dependsOn` must be acyclic and reference known orders. Orders record the workbench version they read; on completion, if their inputs changed, the result is flagged **stale** for the Director. Make the cap engine-fixed (fix §2's "how many run at once" wording). Drop to 1 when `usage.updated` reports a warning or high utilisation. | Cognition implicit decisions; orchestration.md §7 non-overlap rule; Anthropic 3–5 |
| **Bots talk only through the Director** | **Keep for control, change for data** | Bots read and write the workbench (blackboard); the Director sees digests (≤ ~120 words + slugs + counts) and references. Bounces carry the Inspector's issues **verbatim** (engine-attached, never paraphrased by the Director). The UI's flying notes stay as they are. | Telephone effect (LangChain 2025); Anthropic "lightweight references"; MetaGPT documents |
| **Fresh-summary memory** | **Keep, specify** | Build the summary as a pure function of the event log: [static: rules, catalogue, playbook, world summary] → [ledger: request, answers, case-file digest, order table, open issues, budgets left] → [delta since last turn, customer messages verbatim]. Keep failures and bounces in it. Cap ~6–8K tokens with a unit test. Run each bot type in a **stable working directory** and log cache read/creation tokens per call. | Manus; Anthropic context engineering; Claude Code cache scope |
| **Budgets** | **Keep counts, add** | Per build: $ soft cap (warn the Director) and hard cap; wall-clock cap. Per order: `--max-turns` (1 for no-tool runs, small N for skill or tool runs) and `--max-budget-usd`, plus today's timeout. Stall: 2 Director turns with no accepted workbench change → engine notice; 3 → forced final turn. ≤2 bounces per slot, then escalate once, then fail. ≤2 question cards per build. On the forced final turn, an invalid finish → `build.failed` with reason, never another loop. | Magentic-One; AutoGen termination; MAST "unaware of termination" |
| **Engine-enforced Inspector gate** | **Keep, strengthen** | Define *current* as `workbench.version` (incremented on every accepted write). `finish` requires, all at that version: canon v2 errors = 0, tester wins (plus uniqueness and non-trivial solution), Blueprint zod passes, completeness minima met (every non-player cast member has a graph, ≥ N clues). The LLM Inspector is **read-only**, gets an **engine-composed** brief (the Director's note appended as a hint), adjudicates warnings only and cannot clear errors, and uses a different model or prompt from the author. Run the cheap deterministic checks automatically after every Tinker assembly, not only at finish. | METR; harness `passes` pattern; Kamoi; judge bias |
| **Customer chat** | **Keep, specify semantics** | Messages are events: coalesced into the next Director turn, never auto-cancelling in-flight orders. The Director classifies each as answer, steer or scope change, and may `cancel` or re-order. Changes that touch a locked case file unlock it, bump the version and make dependent results stale. A message arriving while a question card is open is queued, not treated as an answer. Canon conflicts ("make X the Mayor's son") are refused by the Director and blocked by the gate anyway. | LangGraph interrupt; Magentic-UI co-tasking |
| **Live partial output** | **Keep, harden** | Reader keyed by content-block index; reset on each new `StructuredOutput` `tool_use`; emit `order.progress` batched at ~50 ms; mark text provisional until `order.completed`, then reconcile to the validated output. Spike first to learn the CLI's chunk size. | Agent SDK streaming docs; API buffering note |
| *(new)* **Code-backed bots** | **Add** | Archivist = engine `read_dataset` (bySlug/related/search) with an optional Haiku run only to choose slugs for a free-text query. Tinker = `buildBlueprint` + tester, with an LLM run only to repair structural failures. The Inspector's deterministic half is canon v2. Bots stay visible and named. | Building effective agents; removes calls and hallucination surface |
| *(new)* **Case-file lock** | **Add** | The Planner's case file (culprit, motive, means, opportunity, clue → deduction graph, red herrings, who-is-where) is validated by canon v2 + solver *before* Scribes start, then locked. | MuSR; A2Z dependency failures; Cognition |

**Default playbook (in the Director prompt, as the recommended DAG).** `A` Archivist: lore cards for request + answers
(code) → `P` Planner: case file + board → engine: validate + lock case → `S1..Sn` Scribes: one per non-player cast
member, ≤3 concurrent, each slice = case file + that character's cards + 1-hop relationships → `T` Tinker: assemble + tester
(code; LLM repair only on failure) → `I` Inspector: canon v2 + warning adjudication → finish. A typical build has 4–7
bots and 4–6 Director turns. The Director should issue A→P in its first plan turn and S…I as soon as the case is locked.

**5.1 Hub-only vs blackboard vs limited peer channels.**

*What the sources say:*
- **MetaGPT (2023-08).** Moved *away* from free chat to a shared message pool where roles **subscribe** only to the
  document types they need, because "too much shared information" distracted agents and chat cascaded errors. In other
  words, a blackboard with read filters and typed documents, not peer conversation.
- **ChatDev (2023-07).** Uses paired instructor/assistant chats per phase. The pairs work for one thing: a short
  clarifying question before answering ("communicative dehallucination", +28% quality). Open-ended pair chat produced
  loops, placeholders and scope creep, and CAMEL (2023-03) needed role-flip guards, end tokens and message caps.
- **Anthropic (2025-06-13).** Reports subagents "distracting each other with excessive updates", and agents "not yet
  good at real-time coordination".
- **LangChain (2025-06-10).** A swarm (peer handoffs) slightly *beat* a supervisor and used fewer tokens, because it
  avoided the supervisor's paraphrasing.
- **Kim et al. (2025-12).** Error amplification grows when outputs bypass central verification (17.2× independent vs
  4.4× centralised).
- **MAST (2025-03).** Its inter-agent failures (withholding, ignoring input, resets) scale with the number of channels.

*The net:* shared reads are good, and peer *conversations* are bad. A single question with a single answer is the one peer
pattern with evidence behind it.

*Recommendation:*
- **Blackboard reads: yes.** Every bot gets a read-only, type-filtered slice of the workbench, in MetaGPT-style
  subscriptions. That is already in §5.
- **Writes: single owner per slot.**
- **Peer consults: yes, as a bounded tool call, not a channel.**
  - The asking bot's run gets an MCP tool such as `consult_inspector(question, refs)` or `consult_planner(…)`. The
    engine answers it **without a Director turn**.
  - Prefer a *deterministic* answer where one exists. A Scribe's "is this claim canon?" should run canon v2 on the
    proposed `claims`, which is free, instant and moves the Inspector left.
  - Otherwise answer with one stateless Haiku run that sees the callee type's slice.
- **Rules for consults:**
  - Directed pair allowlist: Scribe→Inspector, Scribe→Planner (case facts), Tinker→Planner.
  - Depth 1: a callee cannot consult.
  - ≤2 consults per order.
  - Answer ≤150 words.
  - The callee cannot assign work or write the workbench.
  - Logged as `message.sent {kind: "consult"}`, so the Director and the UI see every note fly.
  - Counted against the order's `--max-turns` and $ budget.
- **What still goes through the Director:** anything that changes scope or another bot's artifact. That stays a
  bounce or a new order.

The MCP mechanics are the same as §7.2 (`--tools ""` keeps MCP tools; pre-approve `mcp__consult__*` with `dontAsk`).

**Model routing (start point, tune by eval).** Director Sonnet; Planner Sonnet; Scribe Sonnet; Archivist selection
Haiku; Tinker repair Sonnet; Inspector adjudication on a different model from the Scribe (Haiku or Opus). This keeps
today's per-stage choices (`designer.ts`, `writer.ts`, `lorekeeper.ts`).

## 6. Agent skills for in-app bots (studio kit), with per-type allowlists

**6.1 Mechanics** (Claude Code docs, accessed 2026-12-06; each item confirmed unless marked).
- **Discovery sources:** managed/enterprise skills (always); personal `~/.claude/skills` (user source); project
  `.claude/skills` from the cwd up to the repo root, plus `.claude/skills` inside `--add-dir` directories (project
  source); plugin skills (`<plugin>/skills/<name>/SKILL.md`, namespaced `plugin:skill`), loadable for one session with
  `--plugin-dir` ([skills](https://code.claude.com/docs/en/skills.md), [CLI reference](https://code.claude.com/docs/en/cli-reference.md)).
- **What `--setting-sources` gates:** user, project and local settings, CLAUDE.md, and the `.claude` skills, agents and
  commands. Managed policy and `~/.claude.json` are always read
  ([SDK: Claude Code features](https://code.claude.com/docs/en/agent-sdk/claude-code-features.md)). The SDK's
  `settingSources: []` disables all three; that the CLI's `--setting-sources ""` does the same is **not confirmed**.
  Whether plugins are gated by setting sources is **not confirmed**.
- **Invocation is a tool.** If you pass a tools list you must include `Skill`
  ([SDK skills](https://code.claude.com/docs/en/agent-sdk/skills.md)), so our current `--tools ""` almost certainly
  disables skills **[inferred]**. Permission rules `Skill(name)` / `Skill(name *)` exist. Restricting the list is
  *not* isolation: unlisted skills "remain on disk and stay reachable through Read and Bash". **The filesystem
  boundary is the real allowlist.** A skill's reference files need `Read`; its scripts need `Bash`, which we keep off.
- **Other switches:** `--disable-slash-commands` disables all skills; `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS=1`;
  `skillOverrides` (`on | name-only | user-invocable-only | off`, not applied to plugin skills); frontmatter
  `disable-model-invocation`, `allowed-tools`, `context: fork`. Skills append their instructions as conversation
  messages, so they do not break the cached prefix ([prompt caching](https://code.claude.com/docs/en/prompt-caching.md)).
- **Leaks from the user's global setup** and how to close each without `--bare`: auto memory → `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`;
  all CLAUDE.md → `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`; claude.ai connectors → `ENABLE_CLAUDEAI_MCP_SERVERS=false`
  (whether `--strict-mcp-config` covers them is not confirmed); transcripts → `--no-session-persistence` (already set).
  `CLAUDE_CONFIG_DIR` would isolate everything, **but the subscription login lives there**, so it would need a
  `claude setup-token` OAuth token in `CLAUDE_CODE_OAUTH_TOKEN`. That is an auth change, not recommended now
  ([env vars](https://code.claude.com/docs/en/env-vars.md), [authentication](https://code.claude.com/docs/en/authentication.md)).
  Managed policy cannot be disabled; that is acceptable.
- **Verification:** the `system/init` stream message lists `tools`, `plugins`, `mcp_servers` and user-invocable
  `skills` ([headless](https://code.claude.com/docs/en/headless.md)). The engine should fail the order closed if the
  set differs from the bot type's allowlist.

**6.2 Recommended mechanism.** One plugin folder per bot type under the product folder:
`studio-kit/plugins/<botType>/{.claude-plugin/plugin.json, skills/<skill>/SKILL.md}`. Each folder contains only that type's
skills, as vendored and pinned copies. Per run: `--plugin-dir studio-kit/plugins/<botType>`, `--tools "Skill,Read"`,
a permission rule scoping `Read` to that plugin folder **[verify syntax]**, keep `--setting-sources ""` and
`--strict-mcp-config`, set the env switches above, and run in the stable per-type cwd (§4.1). The adapter's `childEnv`
allowlist drops unknown variables, so the switches must be added explicitly as fixed values, not passed through. Bot types with no skills get
`--tools ""` as today. Alternative B: copy the subset into `<stable-cwd>/.claude/skills` and use `--setting-sources project`.
It is simpler, but the project source also loads that directory's settings and CLAUDE.md and walks up parent directories, so it is
riskier. Never use per-run random temp dirs (cache).

**6.3 When not to use a skill.** A skill costs a tool round trip (`Skill` call → maybe `Read` → `StructuredOutput`),
which adds latency per order. Guidance that every run of a bot type needs belongs **in its prompt file**
(`stages/bots/<type>.md`): deterministic, cacheable, no extra turn. Use skills only for optional, larger reference
material that some orders need (progressive disclosure).

**6.4 Control facts from the spec and docs.** The open format is at [agentskills.io/specification](https://agentskills.io/specification)
(spec file last changed 2026-08-04). Its fields are `name`, `description`, `license`, `compatibility`, `metadata` and
`allowed-tools` (experimental); Claude Code adds `disable-model-invocation`, `disallowed-tools`, `model`, `effort`,
`context`, `hooks`, `shell` and others ([skills](https://code.claude.com/docs/en/skills)). Three facts matter for us:
- `allowed-tools` only **pre-approves** tools, and a project skill's list applies "even in a `-p` run in a folder you've
  never trusted". Strip it from every vendored skill.
- `` !`command` `` lines in a SKILL.md run *before* the model sees the skill. Set `disableSkillShellExecution: true`
  (pass it via `--settings`; whether `--settings` applies with `--setting-sources ""` is **[verify in spike]**).
- A `model`/`effort` field causes a model switch, which breaks the cache. Strip both.

Anthropic's guidance is to "use Skills only from trusted sources", that "Skills that fetch data from external URLs pose
particular risk", to treat a skill "like installing software", to pin, checksum and review with an 8-step checklist
([overview](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview#security-considerations),
[enterprise](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/enterprise)). The official
`anthropics/skills` README says its skills are "for demonstration and educational purposes only".

**6.5 Candidates (surveyed 2026-12-06; licences and run-time flags read from the repos).** Most public game and
narrative skills target other engines or prose fiction, and several fetch or install at run time.

| Skill (source) | Licence | Run-time flags | Fit | Verdict |
|---|---|---|---|---|
| `game-playtest` + `playtest-checklist.md` ([openai/plugins](https://github.com/openai/plugins) `plugins/game-studio`) | MIT (plugin.json; no repo LICENSE) | none; uses the project's own Playwright | Critics (§7) | **Vet and vendor**; rewrite the boot steps for our MCP play tools |
| `pixijs` ([pixijs/pixijs-skills](https://github.com/pixijs/pixijs-skills)) | MIT | SKILL.md line 15 tells the agent to **fetch** unpinned `pixijs.download/release` docs | Tinker, only if it ever writes Pixi code | Vendor with that line removed; not needed while Tinker emits JSON |
| `contrast-master`, `cognitive-accessibility` ([Community-Access/accessibility-agents](https://github.com/Community-Access/accessibility-agents)) | MIT | none in SKILL.md (repo scripts not audited) | A11y critic, Scribe (plain language) | Vet everything, then vendor |
| `accessibility-review`, `ux-copy` ([anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins)) | Apache-2.0 | Figma connector placeholders | A11y critic; Scribe for UI strings | Adapt (strip connector references) |
| `frontend-design` ([anthropics/skills](https://github.com/anthropics/skills)) | Apache-2.0 | none | Art critic's vocabulary | Vendor a separate studio-kit copy |
| `puzzle`, `level-design`, `dialogue-systems` ([gamedev-skills/awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills)) | Apache-2.0 | none | Planner (unique solution, soft-locks); Tinker (dialogue dead ends) | Adapt ideas into our own skills (Godot-leaning) |
| `genre-craft/references/mystery-fair-play.md`, `voice-style`, `character-management` ([danjdewhurst/story-skills](https://github.com/danjdewhurst/story-skills)) | MIT | depends on an unpinned `story-skills` CLI | Planner, Scribe, Inspector | Adapt the references; drop the CLI |
| `dialogue` voice checks ([jwynia/agent-skills](https://github.com/jwynia/agent-skills)) | MIT (frontmatter) | Deno scripts; dormant since 2026-02 | Scribe | Adapt (port the check to Node, or skip) |
| `murder-mystery` ([serejaris/kimi-skills](https://github.com/serejaris/kimi-skills)) | MIT | tied to another harness; non-spec keys | Planner | Concepts only (truth doc, deduction chain, per-character spoiler FORBID lists) |
| `knowledge-graph-reasoning` (michaelwinczuk) | Apache-2.0 | none; abandoned | Inspector | Skip; write our own |
| `interview-me` ([addyosmani/agent-skills](https://github.com/addyosmani/agent-skills)) | MIT | none | Director | Fold the idea into `director.md` (our question cards are structured) |
| `svg-creator`, `pixelbolt-pixel-art`, `algorithmic-art`, `web-artifacts-builder`, `pixijs-rendering`, Phaser skills | various | unpinned `pip`/`npx …@latest`, remote docs, CDN loads, or wrong engine | — | Skip |

**6.6 Proposed allowlist** (studio kit; "ours" means write it, using the adapted sources as references):

| Bot type | Skills | Notes |
|---|---|---|
| Director | none | Playbook and question style live in `stages/bots/director.md` |
| Archivist | none (code-backed); `world-query` (ours) only if the LLM selection run exists | Describes the dataset schema, slug rules and relationship types; never the data itself |
| Planner | `mystery-case-design` (ours: truth timeline → evidence → deduction chain, unique culprit, red herrings resolved, spoiler gating); `board-layout` (ours: adjacency, reachability, clue spread) | Sources: mystery-fair-play, murder-mystery concepts, gamedev puzzle/level-design |
| Scribe | `in-character-lines` (ours: one dataset record → voice, claims as slug triples, voice-fingerprint self-check); `cognitive-accessibility` (vendored) for hint and UI text | Sources: story-skills voice-style, jwynia dialogue |
| Tinker | `blueprint-repair` (ours: our zod errors → fixes; dialogue dead ends) | `pixijs` only if Tinker ever writes rendering code |
| Inspector | `canon-adjudication` (ours: when a warning is acceptable; evidence format) | The deterministic check stays in code |
| Critics (§7) | `game-playtest` (vendored, adapted), `persona-<name>` (ours, one per persona), `contrast-master` + `accessibility-review` (a11y critic), `frontend-design` (art critic) | Each persona gets its own plugin folder |

**Vetting and pinning process.** (1) Read every file. Reject or strip remote fetches, `npx`/`pip` installs, `!` shell
lines, `allowed-tools`, `hooks`, `model` and `effort`. (2) Check the licence; skip skills without one. (3) Copy into
`studio-kit/plugins/<botType>/skills/`, recording repo, commit SHA and per-file SHA-256 in
`studio-kit/skills-lock.json` (separate from the app's `skills-lock.json`). (4) Add a test that spawns the fake CLI per
bot type and asserts the `system/init` tools, plugins and skills set. (5) Re-vet by diff on any update.
Aside for the app toolset: our own pinned `.claude/skills/pixijs/SKILL.md:15` tells agents to fetch unpinned remote
docs. AGENTS.md says such skills "need review first", so flag it to the orchestrator.

## 7. Critic and playtester bots that see and play the game

**7.1 Evidence: automated LLM playtesting** (abstract pages checked; 2026 items are preprints).

- **Generate → play → repair loops work; open-ended play is a weak verifier.**
  - PlayCoder: Play@3 went from ~0 to 20.3% with a play-test-repair loop ([2026-04](https://arxiv.org/abs/2604.19742)).
  - Play2Code: a rubric-blind GUI playtester raised rubric pass to 66.8% ([2026-05](https://arxiv.org/abs/2605.28258)).
  - GameGen-Verifier: state-injected keypoint checks reached 92.2% agreement with humans vs 58.8% for play-to-reach
    (§2).
- **LLM bug recall is moderate.**
  - The best model found 48.39% of 124 injected bugs ([GBQA, 2026-04](https://arxiv.org/abs/2604.02648)).
  - Persona-prompted off-the-shelf agents found 44–65% of planted bugs at 0–10.7% false-discovery, with a judge
    checking each report against source and trace. They worked mainly from game state, took screenshots when stuck,
    and turned successful runs into scripted replays for regression ([Maniar & Banatt, 2026-11](https://arxiv.org/abs/2611.31570);
    numbers from the full text per the research sweep, not the abstract).
  - LLM testers track *relative* difficulty well even when they play worse than humans
    ([Xiao & Yang, 2024-10](https://arxiv.org/abs/2410.02829)).
- **Personas change play but cost reliability.**
  - The lineage starts with procedural personas as utility weights (runner, completionist)
    ([Holmgård et al., 2018](https://arxiv.org/abs/1802.06881)).
  - Persona prompts cut strict instruction-following by 17–30 points in all 8 models tested and added unsupported
    specifics ([2026-10](https://arxiv.org/abs/2611.31264)).
  - Detailed personas collapse to a few stereotypes ([2026-04](https://arxiv.org/abs/2604.24698)).
  - Ad-hoc LLM personas are systematically biased ([2025-03](https://arxiv.org/abs/2503.16527)).
- **Pixels are weak for acting, usable for judging when checked.**
  - Several models do *worse* with visual than with text observations ([BALROG, 2024-11](https://arxiv.org/abs/2411.13543)).
  - Raw-frame play completes ~0.5–1.6% ([VideoGameBench, 2025-05](https://arxiv.org/abs/2505.18134)).
  - VLM glitch detection is ~78–83%, but UI unit tests reach 40%, with hallucinated clipping and weak counting and spatial
    relations ([VideoGameQA-Bench, 2025-05](https://arxiv.org/abs/2505.15952)).
  - Industrial keyframes show precision 0.50 ([2026-03](https://arxiv.org/abs/2603.22706)).
  - Authors recommend VLMs "only as high-recall candidate filters" ([2026-07](https://arxiv.org/abs/2607.25921)).
  - For HTML5 canvas apps, giving the VLM a bug-free reference screenshot and a description of bug types was the best
    setup ([2025-01](https://arxiv.org/abs/2501.09236)).
  - Cascaded zoom lifted high-res element grounding from 18.9% to 48.1% ([ScreenSpot-Pro, 2025-04](https://arxiv.org/abs/2504.07981)).
  - Interactive evidence-gathering tools lifted a11y-audit recall from 44.4% to 79% at 93.1% precision
    ([InterA11y, 2026-10](https://arxiv.org/abs/2610.39488)).
- **Scripted plan vs interactive play.** No head-to-head for games was found. Practice is interactive play for
  discovery and scripted replay for regression; compile-and-execute web agents are safer but cannot react
  ([2026-05](https://arxiv.org/abs/2605.14290)).

**7.2 Letting a `claude -p` run play interactively** (Claude Code docs, accessed 2026-12-06; confirmed unless marked).
- **Wiring.** `--mcp-config` takes a file path *or* an inline JSON string. A stdio entry is
  `{"type":"stdio","command":…,"args":[…],"env":{…}}`. `--strict-mcp-config` loads only the servers passed this way,
  and `--tools ""` "doesn't affect MCP tools", so built-ins stay off while play tools stay on. Tools are named
  `mcp__play__look` and so on ([CLI reference](https://code.claude.com/docs/en/cli-reference.md),
  [MCP](https://code.claude.com/docs/en/mcp.md), [permissions](https://code.claude.com/docs/en/permissions.md)).
  `CLAUDE_CODE_MCP_ALLOWLIST_ENV=1` gives the server a minimal environment.
- **Permissions.** In `-p`, any call needing approval is denied, so pre-approve with
  `--permission-mode dontAsk --allowedTools "mcp__play__*"`. The glob must follow the literal server prefix; a bare
  `mcp__*` approves nothing ([headless](https://code.claude.com/docs/en/headless.md),
  [agent loop](https://code.claude.com/docs/en/agent-sdk/agent-loop.md)). Never use `bypassPermissions`.
- **Seeing.** An MCP tool may return PNG/JPEG/WebP image content, and Claude sees it inline (possibly scaled). With
  `--no-session-persistence` no copy is written to disk. Image results count against `MAX_MCP_OUTPUT_TOKENS`
  (default 25,000), and when a request exceeds the API's image limits Claude Code drops the oldest images in batches
  ([MCP](https://code.claude.com/docs/en/mcp.md), [prompt caching](https://code.claude.com/docs/en/prompt-caching.md)).
  Cost: a 1000×1000 image is ~1,296 tokens and 1920×1080 is ~1,560 on the standard tier or ~2,691 on high-res models
  ([vision](https://platform.claude.com/docs/en/build-with-claude/vision)), so a 1280×800 frame is ~1.3K tokens.
  Anthropic's guidance for current models: "most of the uplift comes from a single crop tool" that returns an enlarged
  region (Fable 5.1 migration notes), so give the art critic `zoom(x,y,w,h)`. The built-in `Read` can also view a PNG,
  but that needs `Read` enabled; prefer image results from the play server.
- **Loop limits.** Tool calls and structured output mix: the run loops through tools and ends with the validated
  `StructuredOutput`. Each tool round is a `--max-turns` turn, and hitting the cap yields `error_max_turns` **with no
  result**, so leave headroom and give the server a `budget()` tool that reports remaining actions. `--max-budget-usd`
  can overshoot by one response ([agent loop](https://code.claude.com/docs/en/agent-sdk/agent-loop.md)). A tool call
  still running after `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS` (default 120 s) is backgrounded and **its result is lost in
  `-p`**. Keep play tools fast, or set it to `0` ([env vars](https://code.claude.com/docs/en/env-vars.md)).
- **Server design.** A tiny stdio Node server over `@ce/player/core` (`createGame`, `dispatch`, `visibleChoices`;
  DOM-free and deterministic). Tools: `look()` (room, exits, people, objects, clues, mode, as text), `move`, `talk`, `choose`,
  `inspect`, `notebook`, `accuse`, `screenshot()` (budgeted), `zoom()`, and `report(finding)`. Every action gets a
  **step id** and the server keeps the action log, so findings cite step ids and the engine can **replay** a
  reproduction on the core to confirm or reject it. Follow the tool-design advice: few consolidated tools, readable names
  over ids, concise responses, errors that say how to fix the call
  ([Anthropic, Writing tools for agents, 2025-09-11](https://www.anthropic.com/engineering/writing-tools-for-agents)).
- **Back channel.** The CLI spawns the MCP server, but screenshots need Electron's main process (the engine runs in a
  `utilityProcess`, which cannot own windows). Route `screenshot` as server → engine-host over a per-run named pipe with
  a random name and token → main → render window. Do not open a TCP port. This is a new IPC surface, so validate it
  like `ce:*` IPC.

**7.3 Capturing frames with no visible window** (Electron 45 docs via Context7; we ship Electron 45.6.1).
- The player is Pixi (WebGL) **plus a DOM overlay** (`packages/player/src/view/overlay.ts`: dialogue, notebook,
  accusation). Pixi's `renderer.extract` would miss the overlay, so capture the page.
- **Option A, offscreen rendering:** `webPreferences.offscreen: true`. The window is never shown. GPU mode supports WebGL but
  copies frames to a CPU bitmap; frames arrive via the `paint` event; `setFrameRate(1–240)`; `invalidate()` forces a frame.
  Software mode needs `app.disableHardwareAcceleration()`, which is app-wide, so not for us.
- **Option B, hidden window:** our existing `hiddenWindowOptions` (`show:false`, `focusable:false`, `skipTaskbar`,
  `paintWhenInitiallyHidden:true`) plus `backgroundThrottling:false` so the Pixi ticker and timers run. Capture with
  `webContents.capturePage(rect, {stayHidden: true})`; the docs note a hidden page is treated as visible while a
  capturer is active unless `stayHidden` is set.
- **Recommendation:** B first (it reuses the hidden-mode code e2e already exercises), with A as the fallback if hidden
  windows paint blank on some GPUs **[verify in spike]**. Render *states, not time*: load blueprint + action log via
  the test hook, use reduced motion (instant reveals), wait for the hook's `ready`/idle, then capture. One pooled render
  window per build, serialised captures, PNG at 1280×800 then downscaled to ≤1024 px wide. Headless Chromium
  (Playwright) stays dev/e2e only: shipping a second browser adds size and a different GPU path.

**7.4 Evidence: debate and critique panels.**

- **Debate is mostly voting.**
  - Majority voting explains "most of the performance gains" credited to debate, and debate alone does not raise
    expected correctness ([Debate or Vote, NeurIPS 2025](https://arxiv.org/abs/2508.17536)).
  - More discussion rounds before a vote hurt; independent drafts help ([Kaesberg et al., 2025-02](https://arxiv.org/abs/2502.19130)).
  - Debate often fails to beat self-consistency at equal compute ([2025-02](https://arxiv.org/abs/2502.08788);
    [Smit et al., 2023-11](https://arxiv.org/abs/2311.17371)).
  - Debate costs 2.1–3.4× the tokens ([2026-04](https://arxiv.org/abs/2605.00914)).
- **Failure modes.**
  - Agents flip from correct to wrong answers to agree ([Talk Isn't Always Cheap, 2025-09](https://arxiv.org/abs/2509.05396)).
  - Sycophancy collapses disagreement early ([2025-09](https://arxiv.org/abs/2509.23055)).
  - Agents defer to identities; anonymising the transcript reduces this ([2025-10](https://arxiv.org/abs/2510.07517)).
  - Conformity appears in all 11 LLMs tested ([BenchForm, ICLR 2025](https://arxiv.org/abs/2501.13381)).
  - Problem drift hits 76–89% of debates on subjective tasks ([2025-02](https://arxiv.org/abs/2502.19559)).
  - Personas drift under peer pressure ([2024-05](https://arxiv.org/abs/2405.03862)) and within ~8 rounds
    ([2024-02](https://arxiv.org/abs/2402.10962)).
  - About 1 in 4 split decisions had the correct answer in the minority ([2026-06](https://arxiv.org/abs/2606.29270)).
- **What helps.**
  - Diverse roles: same-role panels equal one agent, and 3–4 roles peak ([ChatEval, 2023-08](https://arxiv.org/abs/2308.07201)).
  - Model diversity: [ReConcile, ACL 2024](https://arxiv.org/abs/2309.13007); a jury of different families beats one big
    judge at ~7× less cost ([PoLL, 2024-04](https://arxiv.org/abs/2404.18796)).
  - Quote-verified evidence: a judge's accuracy rose from 48% to 76% ([Khan et al., 2024-02](https://arxiv.org/abs/2402.06782)).
  - Executable proof of a bug rejects 9.7× more false reports ([AnyPoC, 2026-04](https://arxiv.org/abs/2604.11950)).
  - Debate only when round-0 answers disagree ([ARMOR-MAD, 2026-06](https://arxiv.org/abs/2606.13197)).
  - Specialised reviewers halve generic comments ([MARG, 2024-01](https://arxiv.org/abs/2401.04259)).
  - Critics catch more bugs than humans but also hallucinate them ([CriticGPT, 2024-06](https://arxiv.org/abs/2407.00215)).
  - An *always-on* devil's advocate lowered accuracy ([2026-11](https://arxiv.org/abs/2611.14901)), while a
    difficulty-triggered dissenter helped ([2025-05](https://arxiv.org/abs/2505.21503)).
  - Judges carry position, verbosity and self-preference bias ([MT-Bench, 2023-06](https://arxiv.org/abs/2306.05685);
    [2404.13076](https://arxiv.org/abs/2404.13076)).

**7.5 Recommendation.**

*Principles.*
- **Every persona has a code half and an LLM half.** The code half gives coverage and reproducibility; the LLM half
  gives judgement. This is the same split as the lore gate. Most "play styles" are cheaper, broader and reproducible
  as deterministic policies over the player core. LLM personas judge what the code surfaced, and play interactively
  only where confusion is the point.
- **A persona is an objective plus coverage targets, not a voice.** Voice costs instruction-following and collapses to
  stereotypes (§7.1), so the voice lives only in the UI `quip`.
- **Act on text state; use pixels to judge.**
- **A VLM visual flag is a candidate until it is measured or confirmed.** Give the critic a reference frame (the shot
  from the last accepted build, or a style reference) and a `zoom` tool.

| Persona | Code half (engine) | LLM half | Sees |
|---|---|---|---|
| Speedrunner | Solver's shortest winning path; minimum clues needed; is the culprit guessable early | Is the win too short or a lucky guess? | Trace + 2 frames |
| Completionist | BFS over rooms, dialogue nodes and choices: coverage %, unreachable clues, dead ends, repeats | Repetition, voice drift across all lines | Full transcript |
| Chaos gremlin | Fuzzer: hundreds of random or adversarial action sequences with invariants (no throw, no soft-lock, accusation reachable, legal state) | Summarise failures only | Failing repros |
| Confused newcomer | Turn cap, hint counter | **Plays interactively** via the MCP tools (§7.2), no lore given; reports where it got stuck and why | Up to ~6 screenshots on request |
| Lore pedant | Canon v2 results; claims table | "Would this character say this?" on lines the completionist reached, citing line ids + slugs | Transcript + lore cards |
| Grumpy art critic | Fixed shot list (each room, dialogue open, notebook, accusation, both endings); DOM text-overflow and overlap measurements from the render window | Legibility, clutter, hierarchy, consistency; must cite shot id + region, may `zoom` | ~8 frames |
| Accessibility advocate | Contrast from theme tokens, keyboard-only completion via the core, reduced-motion frame, minimum text size | Plain language and cognitive load of hints and choices | Frames + hint text |

*Play and debate protocol (bounded).*
1. **Deterministic playtest** right after the lore gate passes: seconds, no LLM. Failures are blockers, routed like
   Inspector bounces.
2. **Round 1, independent** (≤3 critic runs in parallel, no visibility of each other). Each returns findings
   `{severity: blocker|major|minor|nit, category, claim, evidence: [stepId | shotId+region | lineId | slug], repro?,
   fixHint, quip}`. `quip` carries the persona's harsh voice for the UI. `claim` and `evidence` stay sober.
3. **Engine verification.** Every evidence id must resolve. Every `repro` is replayed on the core and marked
   *confirmed* or *not reproduced*. Measurable visual claims are cross-checked. Unresolvable findings are dropped,
   unconfirmed ones downgraded. This is the main defence against hallucinated complaints.
4. **Vote first, debate only what is contested.** Each critic rates the severity of every merged finding
   independently, in one short call per critic; the engine takes the median. Debate runs only on findings whose ratings split or that any critic
   marks blocker. The debate is **one round** of cross-examination over a numbered, anonymised, shuffled list. A critic may
   change position only by citing new evidence (step, shot or replay); unsupported flips and bare "+1"s are ignored.
   "I didn't see it" is not a refutation: a single-critic finding stands unless it gets counter-evidence. There is **no
   always-on defender**. A scope check (code against the brief and canon) drops out-of-scope demands, and a challenger
   run is used only on unanimous blockers. A second round happens only if a blocker is still disputed.
5. **Aggregation in code.** `priority = median severity × verified × independent confirmations`. A judge run only
   clusters and words the fix notes. Ideally the judge uses a different model tier from the makers. We have only Claude
   in the CLI path, so evidence checks carry the weight that PoLL gets from model diversity. The Director receives the
   top ≤5 as a `critique` result and turns them into orders:
   - dialogue and voice → Scribe;
   - difficulty, clue placement and layout → Planner;
   - structure and soft-locks → Tinker;
   - lore → Inspector-confirmed → Scribe.

   Visual style issues become "known issues" until a style bot exists.
6. **One critic-driven fix cycle per build.** Then the gate and deterministic playtest run again, and only the
   originating personas re-check their fixed findings. Leftover findings show in the Burrow as the critics' notes and seed
   follow-up runs.

*Engine enforcement.* **Enforce the deterministic playtest** like the lore check: unique solution, no soft-lock under
fuzz, every room and panel renders without overflow, keyboard-only completion. **Do not enforce the LLM panel.** LLM bug
recall is limited (best model 48.39% on GBQA, 2026-04) and judges are noisy, so a hard gate would invite loops and cost.
Instead, enforce that a *verified* blocker raised by critics is fixed or explicitly waived by the Director with a reason
shown to the customer. Make the panel a build setting (off / quick: newcomer + one rotating persona / full) **[owner's
call]**.

*Budget* **[inferred, measure in the spike]**: newcomer interactive at ~40 tool rounds + ≤6 frames, others single calls
over evidence packs, one debate round, one judge. Expect ~$0.30–0.60 and +1–2 min for "full", about half for "quick", on
cached Sonnet. Cap with a separate critic $ budget and `--max-turns`.

## 8. Risks we haven't addressed, and how others mitigate them

| Risk | Mitigation seen elsewhere | For us |
|---|---|---|
| Cost and latency blow-up (multi-agent ≈ 15× chat tokens) | Effort-scaling rules, cheaper worker models, caching (Anthropic 2025; Manus) | $ and time budgets; eval gate; code-backed bots; stable cwd |
| Over-spawning or duplicated work | Explicit task notes: objective, output format, tools, boundaries (Anthropic) | Order schema has `task` + slot + acceptance line; bot cap 8; duplicate-slot refusal |
| Conflicting parallel decisions | Shared traces / single thread (Cognition); SOP documents (MetaGPT) | Case-file lock; disjoint slots; stale flags |
| Premature finish / gate gaming | Feature list with only `passes` editable (Anthropic harness); external verifiers | Version-bound deterministic gate; Inspector read-only; engine-written Inspector brief |
| Bounce ping-pong, infinite loops | Stall counter + replan (Magentic-One); message caps (CAMEL) | ≤2 bounces per slot; stall counter; forced final turn |
| Hallucinated entities or slugs; "two objects" | Canonical IDs (Story2Game failure); retrieval-then-verify (Rahmati & Zhao) | Refs validated at order creation; claims as slug triples |
| Telephone drift between bots | `forward_message`; artifacts by reference | Workbench data path; verbatim issue attachment |
| Nondeterministic tests | Record/replay; scripted fakes | Fake provider scripts (B2) + recorded outputs keyed by input hash |
| Rate limits with 3–4 concurrent CLIs | Back-off, adaptive concurrency | Use `usage.updated` to drop concurrency; queue, don't fail |
| Stale results after a customer change | Optimistic versioning (staleness checks, as in dedicated edit tools in Anthropic's agent-design guidance) | Order records its input version; stale results flagged |
| Partial-stream reset on CLI structured-output retry | Treat earlier tool calls as superseded (Agent SDK docs) | Reader reset + provisional UI |
| Skills or critics leaking the dataset or fetching remote instructions | Pin, read every file, no network tools | Allowlist tools; no WebFetch/WebSearch/Bash for any bot; init-message assertion |
| Critics hallucinate defects, conform or pile on | Executable proof (AnyPoC); vote before debate; anonymised transcripts; quote-verified debate (§7.4) | Evidence ids must resolve; repros replayed on the core; median-severity vote; flips need new evidence |
| VLM false positives on visuals | Use as candidate filter; reference screenshot; zoom; measure instead (§7.1) | Measured overflow, overlap and contrast; reference frame; visual flags are candidates until confirmed |
| New IPC surface for the play server's screenshot channel | Treat as untrusted input; least privilege | Per-run named pipe + token; schema-validated messages; no TCP |
| Eval blind spots (shared state inflating scores) | Isolated trials; read transcripts (Anthropic evals, 2026-01-09 **[via summaries]**) | Fresh workbench per trial; review traces |

## 9. Proposed diff list for the spec and plan (text only; not applied)

**Spec `2026-12-06-burrow-design.md`**
1. §2 [D] Free Director: append "…within an engine-owned playbook and typed order preconditions; the engine caps
   concurrency at 3."
2. §3: mark Archivist and Tinker "code-backed (LLM run optional: slug selection / structural repair)"; Inspector
   "deterministic canon v2 + LLM adjudication of warnings only; read-only".
3. §4 DirectorTurn: add `assessment {satisfied, looping, progressing, note}` (first field), `cancel?: OrderId[]`; on
   orders add `slot` (or derive it from type + `character` slug) and validate `refs` against the dataset at creation.
4. §4 turn triggers: drained ∨ order failed/bounced ∨ customer message (coalesced) ∨ gate refusal; the Director may run
   while orders are in flight.
5. §4 Guarantee 1: "current workbench" = `workbench.version`; the gate lists the deterministic checks; the Inspector brief is engine-composed.
6. §4 Guarantee 3: add $ soft/hard cap, wall-clock cap, per-run `--max-turns`/`--max-budget-usd`, stall counter (2 → notice,
   3 → forced final turn), ≤2 bounces per slot then one escalation, ≤2 question cards.
7. §4 new Guarantee 5: parallel orders have disjoint write slots; Scribes require a locked case file; stale results are flagged.
8. §4 Guarantee 4: "Data flows through the workbench; the Director gets digests and references; Inspector issues are
   forwarded verbatim. Bounded peer *consults* are allowed (directed pairs, depth 1, ≤2 per order, deterministic answer
   where possible, logged as `message.sent {kind: consult}`); everything else goes through the Director." (§5.1)
9. §4 Director memory: replace with the ledger layout, size cap, stable per-type cwd and cache-token logging.
10. §4 Customer chat: add the event semantics (no auto-cancel, queued during a question card, unlock and stale on case changes).
11. §4 Live content: reset per `StructuredOutput` block, provisional until validated, ~50 ms batching.
12. New §4.x "Skills (studio kit)": mechanism from §6.2; allowlist table; init-message assertion.
13. New §4.y "Playtest and critics" (from §7): an engine-enforced deterministic playtest after the lore gate; an
    optional LLM critic panel (off / quick / full) with persona table, finding schema, independent round → verification →
    one debate round → code aggregation → ≤5 fix orders; a verified critic blocker must be fixed or waived with a
    customer-visible reason; one critic fix cycle per build. Add §3 bot type "Critic" (persona name and colour; an
    optional challenger run on unanimous blockers only). Events: `playtest.result`, `critic.finding`, `critic.vote`, `critique.summary`.
14. New §4.z "Switch-over criterion": the free Director replaces the fixed pipeline only after the eval (below).

**Plan `2026-12-06-m11-burrow.md`**
1. New **WO11.B0 spike (Sonnet/medium, before B2)**: measure on the real CLI the `input_json_delta` granularity,
   `StructuredOutput` retry behaviour, cache hits with a stable cwd vs `mkdtemp`, the default system prompt size,
   `--tools "Skill,Read"` + `--plugin-dir` + `--setting-sources ""` loading, the `system/init` contents, and MCP
   tool + image round-trip. Output: a short findings note plus fixtures.
2. B1: add the `assessment`, `cancel`, `slot` and version fields and events `order.cancelled`, `order.stale`,
   `workbench.versioned`; `lore.check` gains `version`.
3. B2: add slot locking, versioned gate, stall counter, $/time budgets, adaptive concurrency, stable cwd, usage and cache
   logging. New tests: overlapping slots refused; Inspector pass invalidated by a later write; Director note cannot
   relax the Inspector; stall → forced final turn; superseded stream on retry; customer message during in-flight orders.
4. B3: the Director prompt carries the playbook DAG and effort rules. Replace "three real builds" with **an eval: 20
   prompts × 3 trials, free Director vs fixed pipeline**, comparing finish rate, gate first-pass rate, canon warnings,
   $, wall time and an LLM rubric (different model). Switch over only if the free Director is not worse on finish rate
   and canon, and ≤ ~2.5× the cost **[threshold is the owner's call]**.
5. B4: chopped-stream tests include a mid-stream retry (second `StructuredOutput` block).
6. B5: the replay log stores recorded provider outputs keyed by order and input hash.
7. New **WO11.B6 studio kit (Opus/high)**: `studio-kit/` layout, per-type plugin folders, vetting checklist, a
   `studio-kit/skills-lock.json` separate from the app's lock, and the init-message assertion test.
8. New **WO11.B7 playtest harness (Opus/high), split into ≤5-file work orders**:
   (a) deterministic playtest: solver uniqueness and shortest path, BFS coverage, fuzzer with invariants, keyboard-only
   run; engine-enforced. (b) Render service: a pooled hidden render window in main, `capturePage({stayHidden})`, state
   replay via the test hook, shot list, overflow measurement. (c) stdio MCP play server over `@ce/player/core` with step
   ids, `screenshot`/`zoom` over a per-run pipe, and a fake-CLI test. (d) Critic personas (studio-kit plugin folders),
   finding schema, verification, one debate round, aggregation, `critique` result to the Director, UI notes.
9. Phase E: add the eval run and a cost/latency report to the milestone review.
