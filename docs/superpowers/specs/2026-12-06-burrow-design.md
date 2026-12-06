# The Burrow — design (2026-12-06)

Supersedes the Live Build screen of M7 (crew cards + book pane) and the fixed stage pipeline of M3. Owner decisions
are marked **[D]**; my calls are marked **[C]**, each with its reason, and can be overruled.

## 1. Why

Testing M7 surfaced four wants: (a) the build should feel like a living multi-agent studio, as our own
orchestrated workflow does; (b) the customer should talk to the Director and steer; (c) everything that appears should
*type* in, auto-scroll smoothly and show real content (what the Writer and Builder are writing); (d) the stakeholder supplied a real


## 2. Decisions

- **[D] Fully free Director.** No fixed stage order. The Director decides which bots exist, what they do, in what order
  and how many run at once. **The engine guarantees the lore check (Inspector) runs at least once**, and runs again after
  any change made since the last passing check. The Director's system prompt states this rule.

  in character from the dataset (personality, voice, overview) and checked against it.
- **[D] Commit the dataset** to the private repo. It must never be sent to external services (Context7, web search) and
  company names stay out of commit messages.
- **[D] No deadline pressure:** foundations first, then visuals.
- **[C] Bots live inside the app window** (not a desktop overlay) and only on the build ("Burrow") screen and Studio's
  New game. Reason: no focus stealing, no OS-level windows, works in hidden test mode.
- **[C] DOM/SVG + Motion for bots, not Pixi.** There are ≤10 bots, each with text bubbles, hover states and keyboard
  focus. DOM keeps text crisp and accessible. Roaming runs one rAF loop writing transform-only motion values. Pixi stays
  in the game player.

## 3. Bot types [C]

Every bot is an agent run: a Markdown prompt file in the engine (`stages/bots/<type>.md`), its own output schema and a
whitelist of actions. Several bots of one type may exist. The Director names each bot with a short, funny, task-related


| Type | Colour / silhouette | Special actions (only this type) |
|---|---|---|
| **Director** (one, always) | cream body, red-thread scarf, slightly larger | talk to the customer, ask question cards, spawn/retire bots, send work orders, finish |
| **Archivist** | teal, round, little spectacles | `read_dataset(slug \| query)`, the only bot that reads the dataset; returns lore cards (slug + field + text) |
| **Planner** | amber, rounded square, pencil | `place(room / cast / object, tile)`, lays out the board |
| **Scribe** | rose, teardrop, quill | `write(dialogue \| clue \| text)`, all player-facing words |
| **Tinker** | blue, boxy, wrench | `assemble()`, turns the workbench into a Blueprint, runs the player-core tester, fixes structural failures |
| **Inspector** | green, round, magnifier | `check_lore()`, canon check against the dataset + relationship graph; `bounce(order, reason)` sends work back |

More maker types [C] (owner asked for many kinds of agents): **Artist** (violet, palette; `paint(svg prop | token |
room style)`, owns the look of the board and props) and **Tuner** (orange, dial; `tune(difficulty | pacing | clue
spread)`, adjusts balance after critics report). The catalogue is data (`stages/bots/catalogue.json`), so adding a type
means adding a prompt + schema + entry.

### 3.1 Critics (playtesters who argue) [D]

Several critic bots per build. Each plays the finished game **in its own way**, **sees** it through screenshots, then
the critics **argue** and produce harsh, specific findings. One type, **Critic** (charcoal, with a persona badge), with
personas the Director picks from or invents:

| Persona | Plays by… | Hunts for |
|---|---|---|
| Speedrunner | the shortest path; skips dialogue | sequence breaks, accusing too early, trivial wins |
| Completionist | talking to everyone and inspecting everything | dead ends, missing or duplicate clues, unreachable items |
| Lore Pedant | reading every line against the dataset | out-of-character lines, wrong places or relations (backs up the Inspector) |
| Confused Newcomer | guessing; asking "what do I do?" | unclear goals, bad onboarding, unreadable UI |
| Chaos Gremlin | spamming keys, walking into walls, odd orders | crashes, soft-locks, state bugs |
| Grumpy Art Critic | looking only at screenshots | clutter, overlap, contrast, ugly layout, off-style art |
| Accessibility Advocate | keyboard only, reduced motion | focus traps, colour-only cues, tiny text |

**Seeing and playing.** Critics play the real player core through tools, not a summary:
- A per-run MCP server exposes `look`, `move`, `talk`, `inspect`, `notebook`, `accuse` and `screenshot`.
- `screenshot` renders the real Pixi frame offscreen (a hidden, never-shown, offscreen Electron window plus
  `capturePage`; no focus is taken) and returns a PNG the critic views.
- The headless engine CLI falls back to state-only play.
- The exact mechanism is decided by the Phase R research.

**Argument protocol [C]:**
1. **Independent play:** critics play blind to each other, so they don't converge.
2. **Review:** each critic writes findings, and every finding must cite evidence (a screenshot id, a step
   number, a state snapshot). Findings without evidence are dropped.
3. **Debate:** at most 2 rounds. Each critic sees the others' findings and may agree (+1), dispute (with evidence) or
   escalate.
4. **Verdict:** the Director ranks findings by severity × agreement and routes fixes to maker bots as work orders.
   It may waive a finding only with a stated reason that is shown to the customer.

**Guarantee [C]:** like the lore check, the engine requires **at least one playtest round with ≥ 2 critics** on the
current version before `finish`. Any blocker found must be fixed or explicitly waived. Reason: the owner asked that
games are tried before they ship. This can be made optional if cost hurts.

**In the Burrow:** critics gather around a live thumbnail of the game. Each one's screenshots pop up like Polaroids
with scribbled red circles. During the debate their speech bubbles overlap and react (a frown, a thumbs-up on another
critic's point, a little steam puff when escalating). A "grumbles" meter shows open findings draining as fixes land.

**[D] Skills per bot type (studio kit).** Bots may use Agent Skills while building. A curated, pinned set of
game-making skills ships in `studio-kit/skills/`, separate from this repo's own `.claude/skills` (AGENTS.md). Each bot
type has an allowlist, and a run only sees its type's skills; the loading mechanism and candidate list come from
the research report (Phase R). Every skill is read in full before install, pinned, and must not fetch remote
instructions at run time.

## 4. Engine: the orchestrator

**Workbench** (engine state, one per build): the customer prompt and answers, lore cards, the draft blueprint (rooms, cast,
objects, dialogue, clues, solution), the message log, and the order list.

**Director turns.** The Director is called with: its system prompt (rules, bot catalogue, the lore-check rule, budgets),
the workbench summary, and everything that happened since its last turn (order results, customer messages, inspector
reports). It returns one structured **turn**:

```ts
DirectorTurn = {
  say?: string,                                   // shown in chat + speech bubble
  ask?: { questions: Question[] },                // question card; build waits for answers
  spawn?: { type: BotType, name: string }[],
  retire?: BotId[],
  orders?: { id, to: BotId, task: string, refs?: Slug[], dependsOn?: OrderId[] }[],
  finish?: { title: string, pitch: string },      // request to finish (engine may refuse, see below)
}
```

The engine runs orders as a dependency graph, **3 at a time by default [C]**, each one a provider run with the bot type's
prompt, the task note, and the workbench slice its type is allowed to see. When the running set drains (or a customer
message arrives and no question is pending), the Director gets its next turn.

**Guarantees (engine-enforced, not prompt-only):**
0. `finish` is refused until a playtest round (≥ 2 critics, §3.1) has run on the current version and its blockers
   are fixed or waived.
1. `finish` is refused unless an Inspector order has passed against the *current* workbench. On refusal the
   engine itself spawns or reuses an Inspector, runs `check_lore`, and gives the report to the Director.
2. `finish` also requires the Tinker's Blueprint to validate (`Blueprint` zod) and the tester to win the game.
3. Budgets [C]: ≤ 16 Director turns, ≤ 30 orders, crew caps per Crew size (see Scale), per-order timeout as today. Hitting a budget gives
   the Director one final turn whose only option is to finish or fail with a reason.
4. Only the Director assigns work, spawns or retires bots, or finishes. Peers may talk (see Communication) but can't
   order each other around; a peer message that tries to assign work is rejected by the engine.

**Communication [D 2026-12-06].**
- *Shared workbench:* every bot can read all of it, so most "talking" is just reading another bot's work.
- *Open peer channels:* any bot may send a short `ask` or `heads-up` to any other bot, by name or by type
  ("any Artist" → routed to the bot that owns the subject). The engine answers it with a cheap *consult* run of the
  recipient (its own output as memory), with no Director turn.
- *The Director oversees all of it:* every peer message is in its feed and its next-turn summary. It can `mute`
  a bot or a pair, `close` a thread, or set a channel policy. The engine wakes the Director early (an extra turn)
  when peer traffic passes a threshold or a thread is flagged (disagreement, scope conflict, a message that looks like
  work assignment).
- *Hard caps:* 2 back-and-forths per thread, a per-build consult budget, and no consults while a question card is
  pending.

**Scale [D 2026-12-06].**
- *Alive vs running:* bots on screen with a task are separate from bots with a running `claude` process. The default
  crew (Medium) is ≤ 12 alive and ≤ 4 running; Small is 6/2 and Large about 20/8, chosen in Settings (Crew size).
  Queued bots wait visibly.
- *Adaptive throttle:* `rate-limit` provider events lower the running cap; it recovers slowly.
- *Cost meter:* live spend for the build so far.
- *Ownership:* every order declares a write scope (room ids, character slugs, clue ids, art assets). Reads are free.
  Orders with overlapping write scopes never run at the same time (the engine serialises them), and writes merge as
  blueprint patches with conflict detection.
- *Leads:* with ≥ 2 bots of one type, the Director names a lead, who writes a style note on the workbench (voice
  rules, palette, grid) that the others follow. Same-type peers use channels to stay consistent.
- *Many of one type:* any type except the Director can have several instances. Each gets a funny name and a
  visual variant (accessory or hue shift) so instances can be told apart.

**Director memory [C].** Each turn is a fresh CLI run with a compact, engine-built summary (not `--resume`). Reason:
predictable cost, replayable logs, no hidden session state. Revisit if quality suffers.

**Customer chat.** `ce:send-message(buildId, text)` → HostCommand `message`. The message joins the Director's next turn,
and the Director can reply, re-order work, or route a change to a specific bot. After the build finishes, the chat stays
open on that game: new messages start a follow-up run on the same workbench (this ships after the core).

**Live content.** With `--json-schema` the CLI streams the answer as partial tool-input JSON (`input_json_delta`, already
forwarded by our adapter). A tolerant incremental JSON reader extracts string fields as they grow, so a Scribe's
dialogue line or a Tinker's room list types out live, not just a cursor.

**Events (additive):** `bot.spawned {botId, type, name}`, `bot.retired`, `message.sent {from, to, kind: task|result|
bounce|say, text, orderId?}`, `order.started|progress {fieldPath, textDelta}|completed|failed`, `dataset.opened {botId,
slug, field}`, `director.said {text}`, `question.asked` (reuses build.awaiting-answers), `customer.message {text}`,
`lore.check {passed, issues}`. The existing `blueprint.patched`, `usage.updated`, `build.*` events stay.

## 5. Dataset


  `draft/`, old json) is deleted once nothing reads it.
- `@ce/contracts` gets a lenient `DatasetWorld` schema (unknown keys pass through, `""` means unknown). `@ce/world`
  gets `loadDataset(dir)`, `bySlug`, `related(slug, types?)`, `search(text)`, and `summary()` (for prompts).
- Blueprint provenance currently takes `FactId` (`char.x`). Make it additive to accept dataset slugs

- Canon check v2: names and entities must resolve to slugs; character–place, character–event and object–owner claims
  are checked against `relationships`. Contradictions are issues; unknown-but-plausible items are warnings the
  Inspector judges.
- Tests use a tiny synthetic fixture in the same format, never the real data, so test logs never echo it.

## 6. The Burrow (UI)

**New game (Studio).** An empty, calm page. The Director drops in from the top edge (fall → squash on land → settle →
blink, ~700 ms). A small prompt bubble sits beside it. On leave it hops into a hole that irises closed.

**Bots.**
- Idle bots wander slowly (wander + separation + steer away from the board and chat), blink at random intervals,
  and turn their eyes toward the pointer.
- Hover: lift 2 px with a squash/stretch spring and a name tag. Press: a small hop. Click: open the peek panel.
- Working bots walk to the board region they're affecting and show a **work bubble** (≤ 3 lines) where their live output
  types in.
- Spawning: the Director "hatches" a bot (a pop with a little ring burst), then the name tag types in.
- Retiring: the bot waves, shrinks, and falls through a small hole.
- Done: bots gather around the finished board, then curl up asleep (slow breathing, z's).

**Crowds.** Same-type bots huddle in a pod. Idle bots curl into a nap pile instead of wandering, and queued bots pace
with a little clock. Performance target: 12 bots + notes in flight at 60 fps.

**Peer messages.** Small paper planes fly straight from bot to bot along a dashed thread (Director orders stay folded
notes). When the Director mutes a thread, a tiny "shh" puff appears and the plane drops.

**Messages.** A task note folds out of the Director, flies a curved path (≤ 600 ms) to the bot, unfolds, and the task
types into the bot's bubble. Results fly back. At most 3 notes fly at once; the rest queue. A compact **message strip**
(collapsed by default) keeps the full log.

**Director chat.** A pill docked under the Director shows its last line. Click or `/` expands it into a thread (≤ 30%
width, ≤ 50% height) that springs back after 6 s idle while bots work. It never overlaps the board; the board reflows
instead.

**Question card.** The Director holds up a card that flies to centre, with a dimmed (not blocked) backdrop, choice
chips plus free text, and keyboard first. The answer folds into an envelope and flies back. Esc minimises it to the
Director's hand with a badge.

**Dataset drawer** (replaces the book pane). An edge drawer of index cards grouped by type (Characters, Places,
Objects, Events). On `dataset.opened`, the drawer opens if closed, then:
1. It spring-scrolls to the card (custom animated scroll, not a jump).
2. A highlighter stroke wipes across the chosen field (clip-path).
3. The Archivist reaches in, the card lifts out, and it flies to the board or the bot.

The red thread then runs from the card's slot to the board element it became.

**Peek panel.** A right-side sheet for one bot: its task note, its live output (typed, auto-scrolling), the lore cards it
used, and its result. For the Tinker, the blueprint patches show as a small structured diff.

**Board.** Kept from M7, but pieces arrive by type-on: labels type with a caret, tokens stamp in. Threads stay.

**Play.** Breadcrumb `Studio › <game title> › Play`, plus **Back to the Burrow**, which reopens that build's board,
bots (asleep) and chat.

**Shared motion primitives:**
- `<TypeOn>`: an adaptive typing rate that catches up when the stream outruns it, with a caret.
- `useSpringAutoScroll`: follows new content smoothly, pauses when the user scrolls up, and offers a "↓ latest" pill.
- Note flight along an SVG path.
- Hatch, retire, fall and iris transitions.

**Reduced motion:** no roaming (bots sit in a row), typing becomes instant reveal, flights become crossfades.

## 7. Out of scope (for now)
Bots on other screens, sound, multiple worlds' bot themes, follow-up edits after finish (designed for, ships later),
a Codex-driven bot type.
