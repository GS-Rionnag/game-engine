# The Burrow — design (2026-12-06, rev. 2 after research)

Supersedes the Live Build screen of M7 (crew cards + book pane) and the fixed stage pipeline of M3. Owner decisions
are marked **[D]**; my calls are marked **[C]** with a reason, and can be overruled. Research behind rev. 2:
`docs/superpowers/research/2026-12-06-game-build-orchestration.md` (**R1**) and `…/2026-12-06-parallel-orchestrators.md`
(**R2**). Section numbers like R1 §7.5 point into them.

## 1. Why

Testing M7 surfaced four wants: (a) the build should feel like a living multi-agent studio, as our own
orchestrated workflow does; (b) the customer should talk to the Director and steer; (c) everything that appears should
*type* in, auto-scroll smoothly and show real content (what the Writer and Builder are writing); (d) the stakeholder supplied a real
dataset (`quillbarrow`) that must be the only source of truth.

## 2. Decisions

- **[D] Free Director, engine-owned rules.** No fixed stage order. The Director decides which bots exist, what they do,
  in what order and how many run. It starts from a **default playbook** (§4.2) and may deviate with a stated reason.
  The engine validates every order against typed preconditions and enforces the finish gates (§4.4). **The lore check
  runs at least once per build**, and the Director's prompt states this rule.
- **[D] Switch-over by eval.** The free Director replaces today's fixed pipeline only after an eval (20 prompts × 3
  runs, both systems). It must be no worse on finish rate and canon, and cost ≤ ~2.5× today.
- **[D] Dataset only.** `quillbarrow` replaces the book-based pack. The book pane is retired. Dialogue is written
  in character from the dataset and checked against it.
- **[D] Commit the dataset** to the private repo. It is never sent to external services and company names stay out of
  commit messages.
- **[D] No deadline pressure:** foundations first, then visuals.
- **[C] Bots live inside the app window**, on the Burrow screen and Studio's New game only. Reason: no focus stealing,
  no OS-level windows, works in hidden test mode.
- **[C] DOM/SVG + Motion for bots, not Pixi.** Up to the Large crew's ~20 bots with text bubbles, hover states and
  keyboard focus. DOM keeps text crisp and accessible. One rAF loop writes transform-only values. Pixi stays in the
  game player.
- **[C] Idle costs nothing.** Roaming, napping and ambient behaviour are client-side only. No LLM call ever produces
  ambient chatter (R2 #23).

## 3. Bot types

Every bot type has a prompt file (`stages/bots/<type>.md`), an output schema, a whitelist of actions and a studio-kit
plugin folder (§4.8). The catalogue is data (`stages/bots/catalogue.json`): adding a type means a prompt, a schema and an
entry. Several bots of one type may exist (§4.6). The Director names each bot with a short, funny, task-related name
("Pip Hollyworth, Clue Sniffer"), ≤ 32 chars and unique.

**[C] Code-backed bots (R1 §5).** Where a job is deterministic, code does it and the LLM only chooses or repairs. The
bot stays a visible, named character either way, which means fewer calls and fewer invented facts.

| Type | Look | Special actions (only this type) | Backed by |
|---|---|---|---|
| **Director** (one) | cream, red-thread scarf, larger | talk to the customer, question cards, spawn/retire, orders, cancel, finish | LLM |
| **Archivist** | teal, round, spectacles | `read_dataset(slug \| query)`, the only reader of the dataset; returns lore cards | code (`bySlug`/`related`/`search`); optional Haiku run only to choose slugs for a free-text need |
| **Planner** | amber, rounded square, pencil | writes the **case file** (culprit, motive, means, opportunity, clue → deduction graph, red herrings, who-is-where) and the board | LLM; the case is validated by canon v2 + solver, then **locked** |
| **Scribe** | rose, teardrop, quill | `write(dialogue \| clue \| text)` for all player-facing words; claims as slug triples | LLM |
| **Artist** | violet, palette | `paint(svg prop \| token \| room style)` | LLM |
| **Tinker** | blue, boxy, wrench | `assemble()` → Blueprint + tester | code (`buildBlueprint` + tester); LLM only to repair structural failures |
| **Tuner** | orange, dial | `tune(difficulty \| pacing \| clue spread)`, usually after critics | LLM |
| **Inspector** | green, round, magnifier | `check_lore()`; `bounce(order, issues)` | code canon v2; LLM **only adjudicates warnings**, read-only, can't clear errors |
| **Critic** | charcoal + persona badge | play, screenshot, zoom, file findings, vote, cross-examine | code playtest half + LLM judgement half (§3.1) |

### 3.1 Critics: playtesters who see the game and argue [D]

The Director picks personas from the table (or invents one) for each build. **A persona is an objective plus
coverage targets.** Its harsh voice lives only in each finding's `quip`, shown in the bot's bubble. Claims and evidence
stay sober (R1 §7.5).

| Persona | Code half (engine) | LLM half | Sees |
|---|---|---|---|
| Speedrunner | the solver's shortest win; minimum clues needed | is the win too short or a lucky guess? | trace + 2 frames |
| Completionist | BFS over rooms, dialogue and choices: coverage, unreachable clues, dead ends | repetition, voice drift | full transcript |
| Chaos Gremlin | fuzzer: hundreds of random/adversarial sequences with invariants (no throw, no soft-lock) | summarises failures | failing repros |
| Confused Newcomer | turn cap, hint counter | **plays live** through the play tools, no lore given; reports where it got stuck | ≤ 6 screenshots on request |
| Lore Pedant | canon v2 results, claims table | "would this character say this?" citing line ids + slugs | transcript + lore cards |
| Grumpy Art Critic | fixed shot list (every room, dialogue, notebook, accusation, both endings), plus measured overflow and overlap | legibility, clutter, hierarchy; cites shot id + region, may `zoom` | ~8 frames + a reference frame |
| Accessibility Advocate | contrast from tokens, keyboard-only completion, reduced-motion frame, min text size | plain language, cognitive load | frames + hint text |

**Seeing and playing.**
- A stdio MCP play server per build sits over `@ce/player/core` (`look`, `move`, `talk`, `inspect`, `notebook`,
  `accuse`, `screenshot`, `zoom`) and serves per-critic sessions.
- Screenshots come from a pooled **hidden render window** in main (`capturePage`), which is never shown or focused.
- Screenshots go to a content-addressed store, one player build per build.
- Visual claims are *candidates* until measured or confirmed.
- The headless engine CLI is state-only.

**Protocol [D: vote, then cross-examine]:**
1. **Deterministic playtest** right after the lore gate passes: seconds, no LLM. Failures are blockers, routed like
   bounces. **Engine-enforced.**
2. **Round 1, independent:** ≤ 3 critic runs in parallel, blind to each other. Each finding is
   `{severity: blocker|major|minor|nit, category, claim, evidence: [stepId | shotId+region | lineId | slug], repro?,
   fixHint, quip}`.
3. **Engine verification:** every evidence id must resolve, and every repro is replayed on the core. Unresolvable findings are
   dropped and unconfirmed ones downgraded.
4. **Vote, then cross-examine:** each critic rates every merged finding's severity in one short call; the engine
   takes the median.
   - Only split or blocker findings go to **one round** of cross-examination over an anonymised, shuffled list.
   - A critic changes position only by citing new evidence; bare "+1"s are ignored.
   - Tallies stay hidden until everyone has answered, and dissent is listed.
   - A second round happens only if a blocker is still disputed.
5. **Aggregation in code:** `priority = median severity × verified × independent confirmations`. A judge run only clusters
   and words them. The top ≤ 5 go to the Director as a `critique`. Routing: dialogue → Scribe; difficulty, clues and
   layout → Planner / Tuner; structure → Tinker; lore → Inspector-confirmed → Scribe; visuals → Artist.
6. **One critic fix cycle per build:** then the gates and the deterministic playtest re-run, and only the originating personas
   re-check their own findings. Leftovers show as the critics' notes and seed follow-ups.

**Panel setting [D]:** Settings → Critics: **Full (default)**, Quick (newcomer + one rotating persona) or Off. The
deterministic playtest always runs. A *verified* blocker from critics must be fixed or waived by the Director with a
reason shown to the customer. Expect about +$0.30–0.60 and +1–2 min for Full (to be measured).

**In the Burrow:**
- Critics gather around a live thumbnail of the game, and their screenshots pop up like Polaroids with red circles.
- Quips fill their bubbles; votes and cross-examination show as overlapping bubbles with reactions (frown, thumbs-up,
  a steam puff on escalation).
- A "grumbles" meter drains as fixes land.

## 4. Engine: the orchestrator

### 4.1 Workbench and versions
- One workbench per build holds:
  - the prompt and answers;
  - lore cards;
  - the case file;
  - board, dialogue, clues and art;
  - the draft Blueprint;
  - the message log;
  - orders;
  - gate results.
- `workbench.version` goes up on every accepted write.
- Every order records the version it read. If its inputs changed by the time it completes, the result is flagged
  **stale** for the Director.
- Patches apply atomically on completion only. A failed, killed or stalled run never applies anything.

### 4.2 Director turns and the playbook
- **Default playbook** (recommended DAG in the Director prompt, R1 §5):
  1. Archivist: lore cards for the request.
  2. Planner: case file + board.
  3. Engine: validate + lock the case.
  4. Scribes: one per non-player cast member (≤ 3 at once), each seeing the case file, that character's cards and its 1-hop
     relationships.
  5. Artist.
  6. Tinker: assemble + tester.
  7. Inspector.
  8. Deterministic playtest.
  9. Critics.
  10. Fixes.
  11. Finish.

  Effort-scaling rules keep typical builds to 4–7 maker bots and 4–6 Director turns. The Director issues the whole
  plan early and re-plans on events.
- **Turn triggers:** the running set drains, an order fails / bounces / goes stale, a customer message arrives
  (coalesced), a gate refusal, or a flagged peer thread.
- **Wake rules:** at most one pending Director turn, with a ~2 s debounce. A wake during a running turn queues exactly
  one follow-up. Director turns may run while orders are in flight and don't count against the bot cap.
- **Turn shape:**

```ts
DirectorTurn = {
  assessment: { satisfied: boolean, progressing: boolean, looping: boolean, note: string }, // first field
  say?: string,
  ask?: { questions: Question[] },                 // ≤ 2 question cards per build
  spawn?: { type: BotType, name: string, lead?: boolean }[],
  retire?: BotId[],
  orders?: { id, to: BotId, task: string, slot?: Slot, refs?: Slug[], dependsOn?: OrderId[], priority?: number }[],
  cancel?: OrderId[],
  mute?: { thread?: ThreadId, bot?: BotId, pair?: [BotId, BotId] }[],
  finish?: { title: string, pitch: string },
}
```

- **Order validation:** the engine checks typed preconditions (e.g. a Scribe needs a locked case file and a cast slug;
  the Tinker needs case + board + all dialogue), that `refs` exist in the dataset, and that `dependsOn` is acyclic and
  known. Invalid orders are rejected with a reason.
- **Order states (A2A-aligned):** `queued → admitted → running → (input-required) → completed | failed | canceled |
  rejected | interrupted`. `rejected` means the bot declined the task as out of scope, with a reason. A completion
  without an accepted patch must carry `noop: reason`. A duplicate-work guard attaches same-target orders, and escalates
  after 2 failures on one finding.
- **Director memory [C]:** a fresh run each turn. The summary is a pure function of the journal, in a fixed order so it
  caches:
  - static: rules, catalogue, playbook, world summary;
  - ledger: request, answers, case digest, order table, open issues, budgets left;
  - delta since the last turn, with customer messages verbatim.

  Failures and bounces are kept. Cap ~6–8K tokens, unit-tested. Content reaches the Director as digests + references;
  Inspector issues are forwarded **verbatim** (never paraphrased).
- **Director failure:** 1 retry, then a deterministic fallback (the next playbook step, or a forced final turn).

### 4.3 Scheduling and scale [D: Medium 12 alive / 4 running]
- **Crew size** (Settings) is the single source of truth: Small 6 alive / 2 running, **Medium 12 / 4 (default)**, Large ~20 / 8.
- **Admission:** running = min(crew cap, per-type cap, CPU cap, memory cap, quota throttle).
  - Per-type defaults: Director 1, Inspector 1, Scribe 3, Critic 3, others 2.
  - Each `claude` process uses ~700 MB, so the memory cap is `⌊(free − 1.5 GB) / 0.8 GB⌋`, calibrated in the B0 spike.
  - A separate **renderer lane** (default 2) handles render windows and play servers.
  - Queued orders carry `waitReason: dependency | scope | quota | memory | renderer`.
- **Dispatch order:** critical path first, then Director priority, then age.
- **Spawn stagger:** ≤ 1 spawn / ~300 ms. Same-prefix siblings wait for the first run's first stream event (≤ 5 s) so
  they share the prompt cache.
- **Ownership = engine-held leases.**
  - Each order has one write slot (`lore`, `case`, `board`, `dialogue/<slug>`, `art/<id>`, `blueprint`, `report`, …). The
    engine derives it; the Director's hint is only checked.
  - Exclusive write, shared read. Released on any terminal state.
  - Per-field merge rules: append-only lists merge; owned scalars conflict and bounce to the Director.
  - Gate inputs (canon report, tester result, critic findings, tester config) are engine-owned; no order can claim them.
- **Leads:** with ≥ 2 bots of one type, the Director marks a lead. Its style note (voice rules / palette / grid) is a
  required field of its first order. The lead reviews same-type output only when the engine flags an inconsistency.
- **Many of one type:** every type except the Director. Each copy gets a funny name and a visual variant.
- **Telemetry:** `metrics.updated {criticalPathLen, parallelEfficiency, queueWaitMs, coordinationShare}`.
  - Serial collapse (≤ 1 running while ≥ 2 independent orders exist) and spurious parallelism (empty or duplicate
    patches) appear as notices in the Director summary.
  - Warn when coordination (Director + consults + debate) passes ~35% of tokens.

### 4.4 Guarantees (code, not prompt rules)
`finish` is accepted only when **all hold at the current `workbench.version`**:
1. **Canon v2: 0 errors.** The Inspector has run at least once and adjudicated the warnings. Its brief is composed by the engine
   (the Director's note is only a hint), and it is read-only.
2. **Blueprint** zod passes and the **tester** wins: unique solution, non-trivial, plus completeness minima (every
   non-player cast member has dialogue, ≥ N clues).
3. **Deterministic playtest** passes: no soft-lock under fuzz, every room and panel renders without overflow,
   keyboard-only completion.
4. **Critic blockers** that were verified are fixed or waived (with a reason shown to the customer), unless the panel is Off.

The cheap deterministic checks also run after every Tinker assembly, not only at finish. A critic fix that touches
lore re-triggers canon. On refusal, the engine itself schedules the missing check and tells the Director why.

**Lore authority [C, 2026-12-06].** The Director plans with lore but never rules on it.
- **What the Director knows:**
  - a compact world map in its static prompt (`datasetSummary`: every entity with a one-liner);
  - the locked case digest;
  - the slugs of the lore cards in play.

  That is enough to plan and to notice when something smells off, but not the full dataset.
- **Hard contradictions never wait for the Director.** Canon v2 runs on every accepted write: claims are slug triples
  checked against the dataset. Errors bounce automatically to the authoring bot with the issues verbatim.
- **When the Director suspects something** (tone, a soft contradiction, a critic's lore complaint), it can:
  - make a free `lookup` (deterministic Archivist query, no LLM run) to check a fact itself;
  - or order the Inspector to rule on it.

  Then it routes the fix or accepts the Inspector's ruling.
- **The Director can't overrule lore.** Canon errors have no waiver. The Inspector's adjudication of warnings stands,
  and the Director's note to it is only a hint. The Director can waive only critic findings that aren't lore, with a
  reason shown to the customer.

### 4.5 Budgets, liveness, quota
- **Per build:**
  - ≤ 16 Director turns, ≤ 30 orders;
  - a $ soft cap (warns the Director) and a hard cap;
  - a wall-clock cap;
  - ≤ 2 bounces per slot, then one escalation, then fail;
  - ≤ 2 question cards.
- **Stall counter:** 2 Director turns with no accepted write → notice; 3 → forced final turn. An invalid finish on the
  forced final turn → `build.failed` with reason, never another loop.
- **Per run:** `--max-turns` (1 for no-tool runs, small N for skill or tool runs), `--max-budget-usd`, the wall-clock
  timeout, and an **inactivity watchdog** (no stream event for N s by type, e.g. 90 s / 300 s). After the watchdog
  fires, kill the tree and retry (≤ 2).
- **Typed retries:** overloaded/5xx → capped backoff; rate-limited → quota pause; auth/config loss → pause the crew once +
  sign-in prompt; schema-invalid after the CLI's own retries → Director.
- **Quota pacing:** AIMD on `rate_limit_event.unifiedWindows.*.utilization` (halve at ≥ 0.8, +1 per 2 clean minutes).
  On `rejected`, **pause the crew** until `resetsAt` (≤ 2 waits, ≤ 24 h, else fail with a reason). Quota pauses never count as failures.
- **Cost meter:** live from per-message usage, reconciled to `total_cost_usd` on completion. Includes a **forecast**
  (per-type median cost × planned orders) and a one-time warning if the forecast passes the cap or > 25 orders.

### 4.6 Communication [D: open, but cheap]
- **The workbench is the data path.** Every bot reads its type-filtered slice. Most "talking" is just reading.
- **Any bot may message any bot,** by name or by type. A type address resolves to exactly **one** owner (the bot owning
  the subject). There is no broadcast.
  - `heads-up`: a **mailbox note, no LLM run**. It's delivered in the recipient's next order prompt, quoted as untrusted data
    with sender + provenance, and in the Director's feed.
  - `ask`: the only kind that costs a run. It's a **consult tool** in the asker's run (MCP `consult(to, question, refs)`),
    answered without a Director turn: deterministically where possible (a Scribe's "is this claim canon?" → canon v2 on
    the claims), otherwise by one stateless Haiku run over the callee's slice.
  - Consult rules: depth 1 (a callee can't consult), ≤ 2 consults per order, answers ≤ 150 words, one open thread per
    bot (later asks queue), and the callee can't assign work or write.
- **The Director oversees everything.** All peer traffic is in its feed and summary. It can `mute` a bot, a pair or a thread,
  and is woken early on flags (disagreement, scope conflict, an apparent work assignment, a traffic threshold).
- Only the Director assigns work, spawns or retires bots, or finishes. A peer message that tries to assign work is
  rejected by the engine. Anything that changes scope or another bot's artifact becomes a bounce or a new order.

### 4.7 Customer chat, live content, durability
- **Customer chat:** `ce:send-message(buildId, text)` → HostCommand `message`.
  - Messages coalesce into the next Director turn and never auto-cancel in-flight orders.
  - The Director classifies each one as answer, steer or scope change, and may `cancel` or re-order.
  - Changes that touch a locked case file unlock it, bump the version and make dependent results stale.
  - A message sent while a question card is open is queued, not taken as the answer.
  - Canon-breaking requests are refused (and the gate blocks them anyway).
  - After finish, chat on that game starts a follow-up run (ships after the core).
- **Live content:** a tolerant incremental JSON reader over `input_json_delta`.
  - It's keyed by content block and resets on each new `StructuredOutput` attempt (the CLI retries invalid output).
  - It emits `order.progress {fieldPath, textDelta}` batched at ~50 ms.
  - Typed text is provisional until `order.completed`, then reconciled to the validated output.
- **Durability:**
  - The per-build append-only journal (events + results) is the source of truth.
  - On restart, in-flight orders become `interrupted` and are re-queued.
  - Results are memoised by `hash(promptFile, model, effort, inputSlice)`. Prompt-file hashes + CLI version are pinned per build; a
    mismatch replays from the first changed order.
  - A **PID ledger** (`userData/runs.jsonl`: pid, start time, build, order) drives a startup sweep that kills only our
    own recorded, still-matching process trees.
- **Stable working dirs:** each bot type runs in a stable per-type cwd (not `mkdtemp`), so the prompt cache can hit.
  Cache read/creation tokens are logged per call.

### 4.8 Skills: studio kit [D]
- **Layout:** one plugin folder per bot type, `studio-kit/plugins/<botType>/{.claude-plugin/plugin.json, skills/…}`,
  holding vendored and pinned copies. `studio-kit/skills-lock.json` is separate from the app's own lock. Never in `.claude/skills`.
- **Per run:** `--plugin-dir studio-kit/plugins/<botType>`, `--tools "Skill,Read"` (`Read` scoped to that folder),
  `--setting-sources ""`, `--strict-mcp-config`, skill shell execution disabled. Bot types with no skills get `--tools ""`.
  A test asserts that the `system/init` set of tools, plugins and skills matches the allowlist exactly.
- **What goes where:** rules every run needs go in the prompt file. Skills hold only optional, larger reference material.
- **Allowlist (R1 §6.6):**

  | Bot type | Skills |
  |---|---|
  | Director | none |
  | Archivist | `world-query` (ours, only if the selection run exists) |
  | Planner | `mystery-case-design`, `board-layout` (ours) |
  | Scribe | `in-character-lines` (ours), `cognitive-accessibility` (vendored) |
  | Tinker | `blueprint-repair` (ours) |
  | Inspector | `canon-adjudication` (ours) |
  | Critics | `game-playtest` (vendored, adapted), `persona-<name>` (ours), `contrast-master` + `accessibility-review` (a11y), `frontend-design` (art) |
  | Artist, Tuner | to be chosen when their prompts are written |
- **Vetting:**
  1. Read every file.
  2. Strip remote fetches, `npx`/`pip` installs, `` !`cmd` `` lines, `allowed-tools`, `hooks`, `model` and `effort`.
  3. Require a licence.
  4. Record the repo, commit SHA and per-file SHA-256.
  5. Re-vet by diff on update.

### 4.9 Events (additive)
- **Bots:** `bot.spawned {botId, type, name, lead?, variant}`, `bot.retired`.
- **Messages:** `message.sent {from, to, kind: task|result|bounce|say|heads-up|ask|consult, text, orderId?, threadId?}`,
  `director.said`, `customer.message`, `question.asked` (reuses `build.awaiting-answers`).
- **Orders:**
  - lifecycle: `order.queued {waitReason}`, `order.admitted`, `order.started`, `order.progress {fieldPath, textDelta}`;
  - endings: `order.completed {noop?}`, `order.failed`, `order.rejected`, `order.canceled`, `order.interrupted`, `order.stale`;
  - recovery: `order.stalled {attempt}`, `order.retrying {kind, delayMs}`.
- **Workbench and checks:** `workbench.versioned`, `dataset.opened {botId, slug, field}`, `lore.check {version, passed, issues}`,
  `playtest.result`, `critic.finding`, `critic.vote`, `critique.summary`.
- **Crew and cost:** `crew.paused {reason: quota|auth|customer, resumesAt?}`, `crew.resumed`, `metrics.updated`, `cost.forecast`.
- The existing `blueprint.patched`, `usage.updated` and `build.*` events stay.

## 5. Dataset
- Committed at `worlds/quillbarrow/data/*.json` + `README.md`, byte-for-byte (done, WO11.A1). The old book-based pack
  (`extract/`, `sources/`, `draft/`, old json) is deleted once nothing reads it.
- `@ce/contracts` `DatasetWorld` (lenient) and `@ce/world` `loadDataset`, `bySlug`, `ofType`, `related`, `search`,
  `datasetSummary` exist (WO11.A1). Slugs equal `data.id`. Reference fields are `string | string[]`; `""` means unknown.
- Blueprint provenance accepts dataset slugs (additive); fixtures are updated.
- **Canon v2:**
  - Names and entities must resolve to slugs.
  - Claims are slug triples checked against `relationships`: character–place, character–event, object–owner, and so on.
  - Contradictions are errors. Unknown-but-plausible items are warnings, adjudicated by the Inspector.
- Tests use the synthetic fixture, never the real data.

## 6. The Burrow (UI)

**New game (Studio).** An empty, calm page. The Director drops in from the top edge (fall → squash on land → settle →
blink, ~700 ms). A small prompt bubble sits beside it. On leave it hops into a hole that irises closed.

**Bots.**
- Idle bots wander slowly (wander + separation + steer away from the board and chat), blink at random intervals and
  turn their eyes toward the pointer.
- Hover: lift 2 px with a squash/stretch spring and a name tag. Press: a small hop. Click: open the peek panel.
- Working bots walk to the board region they affect and show a **work bubble** (≤ 3 lines) where their live output types in.
- Spawning: the Director "hatches" a bot (a pop with a ring burst), then its name tag types in.
- Retiring: the bot waves, shrinks and falls through a small hole.
- Done: bots gather around the finished board, then curl up asleep.

**Crowds.** Same-type bots huddle in a pod. Idle bots form a nap pile. Queued bots pace with a little clock and show
their wait reason (quota, memory, waiting on Pip…). **Performance gate: Large crew (20 bots) + 3 notes at 60 fps.**

**Crowd status strip.** A slim line under the Director pill: "waiting on you 1 · working 4 · queued 3 (quota) ·
napping 5", needs-you first. The window title mirrors "1 waiting on you". Clicking a count highlights those bots.

**"Needs you" state.** One reserved colour and motion (amber pulse; optional soft chime, off by default), used only for
question cards and quota, sign-in or budget pauses (budget added 2026-12-06, M12 Phase N §2.5: caps pause the crew
with continue / raise / stop, never fail the build). Never reused for ordinary work.

**Phase rail.** A thin rail shows the plan as phases (Lore → Case → Words → Art → Assemble → Check → Playtest) with live
counts from the order DAG.

**Messages.**
- Director orders are folded notes flying a curved path (≤ 600 ms). They unfold, and the task types into the bot's bubble.
  Results fly back.
- Peer `ask`s are paper planes along a dashed thread; a consult answer appears as a thought bubble on the recipient (no
  new character). `heads-up`s are small envelopes dropped at the recipient's feet.
- A muted thread gets a "shh" puff and the plane drops.
- At most 3 notes fly at once. A compact **message strip** (collapsed by default) keeps the full log.

**Event playout buffer.** The renderer consumes events through a ~300 ms jitter buffer that coalesces bursts (several
`order.progress` deltas per frame, several notes to the same pair). Hatching is staggered ≥ 120 ms apart.

**Director chat.** A pill docked under the Director shows its last line. Click or `/` expands it into a thread (≤ 30%
width, ≤ 50% height) that springs back after 6 s idle while bots work. It never overlaps the board; the board reflows.

**Question card.** The Director holds up a card that flies to centre, with a dimmed (not blocked) backdrop, choice chips plus
free text, keyboard first. The answer folds into an envelope and flies back. Esc minimises it to the Director's hand
with a needs-you badge.

**Dataset drawer** (replaces the book pane). An edge drawer of index cards grouped by type (Characters, Places,
Objects, Events). On `dataset.opened`:
1. The drawer opens if closed and spring-scrolls to the card.
2. A highlighter stroke wipes across the chosen field.
3. The Archivist lifts the card out and it flies to the board or bot, trailing the red thread.

**Peek panel.** A right-side sheet for one bot: its task note, live output (typed, provisional until done, auto-scrolling),
the lore cards used, and its result. For the Tinker, the patches show as a structured diff.
- Actions: **Stop**, **Redo with note**, and **Ask** (goes to the Director as a customer message tagged with that bot).
- **Pause crew** (finish in-flight work, start nothing new) sits beside the cost meter.

**Board.** Kept from M7, but pieces arrive by type-on: labels type with a caret, tokens stamp in. Threads stay.

**Play.** Breadcrumb `Studio › <game title> › Play`, plus **Back to the Burrow**, which reopens that build's board,
sleeping bots, critics' notes and chat.

**Dev only.** A swimlane timeline per bot (queue wait, run, consult, retry) with the critical path highlighted,
scrubbable over the journal.

**Shared motion primitives:**
- `<TypeOn>`: adaptive rate that catches up when the stream outruns it; caret.
- `useSpringAutoScroll`: follows new content; pauses when the user scrolls up; "↓ latest" pill.
- Note / plane flight along an SVG path.
- Hatch, retire, fall and iris transitions.

**Reduced motion:** no roaming (bots sit in rows), typing becomes instant reveal, and flights become crossfades.

## 7. Out of scope (for now)
Bots on other screens, sound beyond the optional chime, per-world bot themes, follow-up edits after finish (designed
for, ships later), a Codex-driven bot type, more than one LLM vendor for judge diversity.
