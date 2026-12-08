/**
 * Event sourcing for the Burrow (WO11.B2a4): `reduce(wb, action)` is the only way a `Workbench`
 * changes, and `fold(records)` replays a journal into the same state. Pure: no `node:*`, no timers;
 * inputs are never mutated. Spec §4.1–§4.3, §4.5, §4.7; decisions 1, 3, 4, 5, 10.
 *
 * Conventions this module fixes (the engine shell relies on them):
 * - **seq.** Every action moves `wb.seq` on: to the journal record's `seq` when `meta.seq` is given
 *   (it must grow; ephemeral records in between leave gaps), else by one. `fold` passes each record,
 *   so the engine must reduce with the same record it journals to keep live state and replay equal.
 *   `meta.at` (the record's time) stamps `startedAt` / `endedAt`.
 * - **director.turn** records the `TurnRecord`, drops the first `consumedCustomer` (default 0) messages
 *   from `pendingCustomer` (the ones its summary held; later arrivals stay for the next turn),
 *   and applies what the turn names by id: `say`, `cancel`, `retire`, `mute`, `waive`, `ask`. New bots
 *   and new orders get engine-assigned records, so they arrive as `bot.spawn` / `order.create`.
 *   `finish` arrives as `build.finish` once the gates pass.
 * - **Duplicate work (decision 5).** `order.create` runs `dupGuard` on the work key (a module, else the sorted
 *   folded writes): `attach` keeps the order queued with `attachedTo` (it can't be admitted; the engine settles it
 *   when the target ends); `escalate` (≥ 2 failures on the work) stores the order already `failed` with an
 *   "escalated" reason — the Director sees it as a kept failure in its delta — and doesn't count another failure.
 * - **Bounces per work item.** `failed` and `rejected` endings and failed completions add one to
 *   `failuresByWork[key]`; `canceled` and `interrupted` don't. Every terminal state releases the order's leases;
 *   `input-required` (decision 10) and a retry (`running → admitted`) keep them.
 *
 * Files and records (WO12.B1b, Phase N §2.2; the second section below):
 * - **Commits.** `order.complete` commits its `writes` through `files.ts`, all or nothing: the role's
 *   write roots, READ_ONLY_FOR_BOTS, the order's leased globs, the read set, `refusePath` and the limits. A stale read
 *   set re-runs the order (`order.rerun`, not a failure; the 4th stale commit fails and escalates); any other refusal
 *   fails the order with the refusal's code and message. A commit bumps `wb.version` once and emits `file.written` /
 *   `file.deleted` per path, then `workbench.versioned { paths }`. The committed read set is kept as `reads`.
 * - **Engine writes.** `files.engine` follows the reason → paths table (`ENGINE_WRITE_PATHS`), never touches a path a
 *   live order has leased, and otherwise commits like a bot (versions bump, live readers go stale at their commit).
 *   A refused one throws `IllegalAction`: the engine builds it and must not journal it.
 * - **Records.** `design.set`, `game.write`, `build.result`, `strings.result`, `proof.result`, `fuzz.result` and
 *   `tester.report` store their record and emit its event (`tester.report` has none: `proof.result` carries the run).
 *   A passed proof with a route is also kept as `passedProof` (a re-check replays it, WO12.B6); a fuzz's random wins
 *   become one fuzz `FindingRecord` (`fuzzFindings`), dropped as fixed only when a later fuzz re-ran its seeds
 *   (`replayed`) and none won (Q2).
 *   `gate.result` / `canon.result` store `key`.
 * - **Budgets (WO12.B9b).** `budget.raise` is refused unless the record's origin is "host", then goes through
 *   `applyRaise` into `wb.limits` (a refused raise throws). A `crew.resume` that ends a budget pause (host origin
 *   only) is the player's "continue": the paused limit goes up one step (`continueStep`) into `wb.limits`. The engine's
 *   "Budget limit …" heads-up is display text only.
 * - **Glob leases (WO12.B3a).** `order.admit` resolves the order's write globs with `checkWrites` (its `writes`, else
 *   its spec's, else its module's paths; a refusal throws `IllegalAction` with the reason code) and leases them
 *   (`PathLeaseHeld` when one overlaps another order's glob, folded); the order keeps them as `writes`. `order.start`
 *   requires them held. Every terminal state releases them; a rerun, a retry and `input-required` keep them.
 * - **Roles without write roots** (director, archivist, inspector, tester, critic) complete with a report or a noop.
 * - **Stall progress (WO12.B10).** `appliedWrites` (the stall counter's progress mark) counts a file commit, a
 *   customer's round answers and brief approval, and a completed report of a role without write roots (not a noop):
 *   the rounds, the brief and the proof would otherwise look like three stalled Director turns. A tester's report is
 *   the exception (Q2): its `proof.result` counts instead, and only when the outcome (`<verdict>:<failure>`,
 *   `testerOutcome`) differs from the last tester proof's, so a tester repeating one failure never resets the counter.
 * - **Critic results (Q2).** `critics.result` (engine only) merges the panel's findings (`mergeCriticResult`: the
 *   personas' earlier open findings superseded, new ids, waivers kept), sets `gates.critics` at the dist key, and
 *   emits each new `critic.finding` plus a `critique.summary` of the verified ones with who fixes each.
 *
 * Question rounds and the brief (WO12.B2, Phase N §2.2–§2.3; the checks live in the pure `brief-gate.ts`):
 * - **Rounds.** `questions.ask` appends the round as built (the engine builds cards from its `CardContext`; replay
 *   never rebuilds) → `questions.asked`. The round `answers` variant answers the open round → `questions.answered`.
 * - **Brief.** `brief.propose` records the next version as `proposed` (an older pending proposal becomes
 *   `superseded`) → `brief.proposed`, with a diff against the approved version. `brief.approve` (host origin only)
 *   approves the pending proposal → `brief.approved`; with edits it records a new `by: "customer"` version, approved,
 *   with `editedFields` (each edited field `decided: "user"`), emitted first as `brief.proposed` (so the UI has the
 *   edited text) and then as `brief.approved`. The record comes first; `brief.md` / `game.json` follow through
 *   `files.engine { reason: "brief" }` (Phase W+T A1). Past `MAX_BRIEF_RECORDS` the oldest superseded records go —
 *   never the approved one or the latest proposal; versions keep counting.
 * - **Host only.** The round `answers`, `brief.approve`, `project.import`, `budget.raise` and `finding.waive` (the
 *   customer's waiver, the only way to waive a fuzz win: R2) — a bot never decides for the user.
 * - **Remix.** `project.import` is the first action after `build.start`: the parent's files (paths and limits checked
 *   like engine writes; never `src/ce/**`, `dist/**`, `brief.md` or `game.json`, which the engine re-makes; all
 *   stamped with one version ≥ 1), its approved brief (`roundsAtApproval: 0`), design and `game.json`, and
 *   `wb.importedFrom`. After any approval a proposal is checked against the approved brief plus the rounds answered
 *   after that version was proposed (`roundsAt`); a customer's edits outrank answers given before the approval.
 * Every refusal throws `IllegalAction`: the engine must not journal it.
 */
import {
  type BriefRecord,
  BriefRecord as BriefRecordSchema,
  BuildFailReason,
  briefDiff,
  CREDITS_FILES,
  DesignMeta,
  FILE_LIMITS,
  foldKey,
  GameJson,
  globCovers,
  type OrderId,
  type OrderState,
  ProjectRef,
  ProvenanceList,
  READ_ONLY_FOR_BOTS,
  ROLE_WRITE_ROOTS,
} from "@ce/contracts";
import {
  answerProblems,
  approvedBrief,
  canApprove,
  canPropose,
  mergeEdits,
  orderGateProblem,
  roundProblems,
} from "./brief-gate";
import { applyRaise, budgetLimits, continueStep } from "./budgets";
import {
  applyEngineWrites,
  type CommitResult,
  checkCommit,
  checkRole,
  type FileChange,
  type FileRefusal,
  type FileTable,
  MAX_STALE_PATHS,
  MAX_WRITES,
} from "./files";
import {
  type CriticsDetail,
  FUZZ_PERSONA,
  fuzzFindings,
  mergeCriticResult,
  testerOutcome,
} from "./gates";
import { checkCompletion, dupGuard, transition, workKey } from "./order-machine";
import {
  acquire as acquireGlobs,
  checkWrites,
  heldBy,
  release as releaseGlobs,
} from "./paths-leases";
import type {
  BotRecord,
  BurrowAction,
  EventBody,
  FileRecord,
  FileWrite,
  JournalOrigin,
  JournalRecord,
  OrderRecord,
  Workbench,
} from "./types";
import { designProblems } from "./validate";
import { emptyWorkbench } from "./workbench";

/** An action that doesn't fit the workbench: unknown ids, a non-growing seq, a double finish… */
export class IllegalAction extends Error {
  constructor(
    readonly action: BurrowAction["t"] | "journal",
    detail: string,
  ) {
    super(`illegal ${action}: ${detail}`);
    this.name = "IllegalAction";
  }
}

const clip = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

/** A mutable shallow copy of the input workbench plus the events of one action. */
interface Draft {
  wb: Workbench;
  events: EventBody[];
  at: number | undefined;
  /** Who journaled the action (absent = the engine; B10 passes it for host commands). */
  origin: JournalOrigin | undefined;
}

function orderOf(d: Draft, id: OrderId, t: BurrowAction["t"]): OrderRecord {
  const o = d.wb.orders[id];
  if (!o) throw new IllegalAction(t, `there is no order ${id}`);
  return o;
}

function putOrder(d: Draft, o: OrderRecord): OrderRecord {
  d.wb.orders = { ...d.wb.orders, [o.id]: o };
  return o;
}

function putBot(d: Draft, b: BotRecord): void {
  d.wb.bots = { ...d.wb.bots, [b.id]: b };
}

const queuedEvent = (o: OrderRecord): EventBody => ({
  type: "order.queued",
  orderId: o.id,
  botId: o.botId,
  ...(o.waitReason !== undefined ? { waitReason: o.waitReason } : {}),
});

type Ending = Exclude<OrderState, "queued" | "admitted" | "running" | "input-required">;

/**
 * Moves `o` (with `extra` merged in) to a terminal state: releases its leases, stamps `endedAt`,
 * counts a bounce on its work for `failed`/`rejected` (unless `counts` is false), emits the ending event
 * (`completed` emits its own).
 */
function end(
  d: Draft,
  o: OrderRecord,
  to: Ending,
  reason?: string,
  extra: Partial<OrderRecord> = {},
  counts = true,
): OrderRecord {
  const { waitReason: _w, ...rest } = transition(o, to);
  const next: OrderRecord = {
    ...rest,
    ...extra,
    ...(reason !== undefined ? { reason } : {}),
    ...(d.at !== undefined ? { endedAt: d.at } : {}),
    endedSeq: d.wb.seq,
  };
  putOrder(d, next);
  d.wb.leases = releaseGlobs(d.wb.leases, o.id);
  if (counts && (to === "failed" || to === "rejected")) bounceWork(d, o);
  const why = clip(reason ?? to, 500);
  if (to === "failed") d.events.push({ type: "order.failed", orderId: o.id, reason: why });
  else if (to === "rejected") d.events.push({ type: "order.rejected", orderId: o.id, reason: why });
  else if (to === "canceled") d.events.push({ type: "order.canceled", orderId: o.id });
  else if (to === "interrupted") d.events.push({ type: "order.interrupted", orderId: o.id });
  return next;
}

function directorTurn(d: Draft, a: Extract<BurrowAction, { t: "director.turn" }>): void {
  const seq = d.wb.seq;
  if (a.costUsd !== undefined && a.costUsd > 0) d.wb.costUsd += a.costUsd;
  if (d.wb.directorShareUsd !== undefined) {
    const { directorShareUsd: _s, ...rest } = d.wb;
    d.wb = rest;
  }
  d.wb.turns = [
    ...d.wb.turns,
    {
      n: d.wb.turns.length + 1,
      seq,
      forced: a.forced,
      appliedWritesBefore: d.wb.appliedWrites,
      rejections: a.rejections,
      ...(d.wb.brief?.approved === undefined ? { briefPhase: true as const } : {}),
      ...(Object.values(d.wb.orders).some(
        (o) => o.state === "queued" || o.state === "admitted" || o.state === "running",
      )
        ? { busy: true as const }
        : {}),
    },
  ];
  // Only what the turn's summary contained: a message that arrived mid-turn stays for the next one.
  d.wb.pendingCustomer = d.wb.pendingCustomer.slice(Math.max(0, a.consumedCustomer ?? 0));
  const t = a.turn;
  if (t.say !== undefined) d.events.push({ type: "director.said", text: clip(t.say, 600) });
  for (const id of t.cancel ?? []) {
    end(d, orderOf(d, id, a.t), "canceled", "canceled by the Director");
  }
  for (const id of t.retire ?? []) retire(d, id, a.t);
  if (t.mute?.length) d.wb.mutes = [...d.wb.mutes, ...t.mute];
  if (t.waive?.length) {
    // Only the customer waives a fuzz win (§2.4): a Director turn may not, whatever validate let through.
    const fuzz = t.waive.find((w) =>
      d.wb.findings.some((f) => f.id === w.findingId && f.persona === FUZZ_PERSONA),
    );
    if (fuzz && d.origin !== "host") {
      throw new IllegalAction(
        a.t,
        `not-host: only the customer waives fuzz finding ${fuzz.findingId}`,
      );
    }
    d.wb.waivers = [...d.wb.waivers, ...t.waive];
  }
}

function retire(d: Draft, id: string, t: BurrowAction["t"], reason?: string): void {
  const b = d.wb.bots[id];
  if (!b?.alive) throw new IllegalAction(t, `bot ${id} is not a live bot`);
  putBot(d, { ...b, alive: false });
  d.events.push({
    type: "bot.retired",
    botId: id,
    ...(reason !== undefined ? { reason: clip(reason, 200) } : {}),
  });
}

function createOrder(d: Draft, a: Extract<BurrowAction, { t: "order.create" }>): void {
  const given = a.order;
  if (d.wb.orders[given.id]) throw new IllegalAction(a.t, `order ${given.id} already exists`);
  if (given.state !== "queued") {
    throw new IllegalAction(a.t, `order ${given.id} must be created queued, not ${given.state}`);
  }
  // The brief gate (§2.3) holds for every origin: engine orders never pass through validate (WO12.B4-fix).
  const gate = orderGateProblem(d.wb, given.botType);
  if (gate) refuseIf(a.t, [gate]);
  // The duplicate key is the work key (module, else sorted folded writes).
  const guard = dupGuard(d.wb, given);
  const o = putOrder(d, {
    ...given,
    createdSeq: d.wb.seq,
    ...(guard.kind === "attach" ? { attachedTo: guard.to } : {}),
  });
  const bot = d.wb.bots[o.botId];
  if (bot) putBot(d, { ...bot, ordersIssued: bot.ordersIssued + 1 });
  d.events.push(queuedEvent(o));
  if (guard.kind === "escalate") {
    end(
      d,
      o,
      "failed",
      `escalated: work ${workKey(d.wb, o) ?? o.id} has failed ${guard.failures} times; re-plan it instead of retrying`,
      {},
      false, // refused, not run: the escalation itself is not another failure
    );
  }
}

function startOrder(d: Draft, a: Extract<BurrowAction, { t: "order.start" }>): void {
  const o = orderOf(d, a.orderId, a.t);
  if (!Number.isInteger(a.attempt) || a.attempt < Math.max(1, o.attempt)) {
    throw new IllegalAction(a.t, `attempt ${a.attempt} of ${o.id} is below ${o.attempt} or 1`);
  }
  const held = heldBy(d.wb.leases, o.id);
  const missing = (o.writes ?? []).find((g) => !held.includes(g));
  if (missing !== undefined) {
    throw new IllegalAction(a.t, `order ${o.id} doesn't hold the lease on ${missing}`);
  }
  const { waitReason: _w, ...rest } = transition(o, "running");
  const { budgetUsd: _b, ...fresh } = rest;
  putOrder(d, {
    ...fresh,
    attempt: a.attempt,
    ...(o.startedAt === undefined && d.at !== undefined ? { startedAt: d.at } : {}),
    ...(a.budgetUsd !== undefined ? { budgetUsd: a.budgetUsd } : {}),
  });
  d.events.push({ type: "order.started", orderId: o.id, attempt: a.attempt });
}

/** Gates whose failure the loop guard follows (Z-L1d), and the round id prefix of its question to the customer. */
export const GATE_LOOP_ASK = "gate-loop-";

/**
 * The loop guard's record (Z-L1d): `gate` failed (`passed` false) on the current test dist, or passed. A failure on a
 * dist not seen yet extends the streak of the same gate; another gate's failure starts a new one; a pass ends it.
 */
function noteGate(d: Draft, gate: string, passed: boolean, reason: string): void {
  const dist = d.wb.build?.test?.dist?.key;
  const cur = d.wb.gateStreak;
  if (passed) {
    if (cur?.gate === gate) {
      const { gateStreak: _g, ...rest } = d.wb;
      d.wb = rest;
    }
    return;
  }
  if (dist === undefined) return;
  if (cur?.gate === gate) {
    if (cur.dists.includes(dist)) return;
    d.wb.gateStreak = { ...cur, reason, dists: [...cur.dists, dist].slice(-8) };
    return;
  }
  d.wb.gateStreak = { gate, reason, dists: [dist] };
}

function gateResult(d: Draft, a: Extract<BurrowAction, { t: "gate.result" }>): void {
  if (a.gate === "inspector") {
    const detail = a.detail as { summary?: unknown } | undefined;
    noteGate(
      d,
      "inspector",
      a.passed,
      typeof detail?.summary === "string" ? detail.summary : "the Inspector failed the text",
    );
  }
  d.wb.gates = {
    ...d.wb.gates,
    [a.gate]: {
      gate: a.gate,
      atVersion: a.atVersion,
      passed: a.passed,
      ...(a.detail !== undefined ? { detail: a.detail } : {}),
      ...(a.key !== undefined ? { key: a.key } : {}),
    },
  };
}

function canonResult(d: Draft, a: Extract<BurrowAction, { t: "canon.result" }>): void {
  const { errors, warnings } = a.report;
  noteGate(
    d,
    "canon",
    errors.length === 0,
    errors
      .map((e) => `${e.code} @ ${e.path}: ${e.message}`)
      .join("; ")
      .slice(0, 300),
  );
  d.wb.canon = {
    atVersion: a.atVersion,
    ...(a.key !== undefined ? { key: a.key } : {}),
    // When the report arrived, so an Inspector ordered before it can't pass it (WO12.B7a-fix).
    seq: d.wb.seq,
    report: a.report,
  };
  d.events.push({
    type: "lore.check",
    version: a.atVersion,
    passed: errors.length === 0,
    errors: errors.length,
    warnings: warnings.length,
    issues: [...errors, ...warnings].slice(0, 50).map((i) => ({
      issueId: i.issueId,
      severity: i.severity,
      code: clip(i.code, 40),
      message: clip(i.message, 300),
    })),
  });
}

function buildEnd(d: Draft, a: Extract<BurrowAction, { t: "build.finish" | "build.fail" }>): void {
  if (d.wb.status !== "running") {
    throw new IllegalAction(a.t, `the build has already ${d.wb.status}`);
  }
  if (a.t === "build.finish") {
    // `build.completed` needs the saved game's id: the engine shell emits it after writing the game.
    d.wb.status = "finished";
    return;
  }
  d.wb.status = "failed";
  const known = BuildFailReason.safeParse(a.reason);
  d.events.push(
    known.success
      ? { type: "build.failed", reason: known.data }
      : { type: "build.failed", reason: "exited", detail: clip(a.reason, 2000) },
  );
}

function apply(d: Draft, a: Exclude<BurrowAction, { t: "build.start" }>): void {
  if (applyStudio(d, a)) return;
  switch (a.t) {
    case "customer.message":
      // Queued for the next Director turn; never an answer to an open card, never cancels orders.
      d.wb.pendingCustomer = [...d.wb.pendingCustomer, a.text];
      d.events.push({ type: "customer.message", text: clip(a.text, 2000) });
      return;
    case "director.turn":
      directorTurn(d, a);
      return;
    case "director.failed": {
      // The wake/retry policy lives in the engine; the journal keeps the reason (and the spend, Z-fix2).
      if (a.costUsd !== undefined && a.costUsd > 0) d.wb.costUsd += a.costUsd;
      const { directorShareUsd: _s, ...rest } = d.wb;
      d.wb = rest;
      return;
    }
    case "director.start":
      d.wb = { ...d.wb, directorShareUsd: a.budgetUsd };
      return;
    case "order.cost": {
      // Settles a run whose order already ended (Z-fix3): its share is no longer held.
      const { budgetUsd: _b, ...o } = paidFor(d, orderOf(d, a.orderId, a.t), a.costUsd);
      putOrder(d, o);
      return;
    }
    case "bot.spawn": {
      const b = a.bot;
      if (d.wb.bots[b.id]) throw new IllegalAction(a.t, `bot ${b.id} already exists`);
      putBot(d, b);
      d.events.push({
        type: "bot.spawned",
        botId: b.id,
        botType: b.type,
        name: b.name,
        lead: b.lead,
        variant: b.variant % 8,
      });
      return;
    }
    case "bot.retire":
      retire(d, a.botId, a.t, a.reason);
      return;
    case "order.create":
      createOrder(d, a);
      return;
    case "order.admit": {
      const o = orderOf(d, a.orderId, a.t);
      if (o.attachedTo !== undefined) {
        throw new IllegalAction(a.t, `order ${o.id} is attached to ${o.attachedTo}`);
      }
      const { waitReason: _w, ...rest } = transition(o, "admitted");
      admit(d, rest, a.t);
      d.events.push({ type: "order.admitted", orderId: o.id });
      return;
    }
    case "order.start":
      startOrder(d, a);
      return;
    case "order.wait": {
      const o = orderOf(d, a.orderId, a.t);
      if (o.state !== "queued" && o.state !== "admitted") {
        throw new IllegalAction(a.t, `order ${o.id} is ${o.state}, not waiting`);
      }
      if (o.waitReason === a.reason) return;
      const next = putOrder(d, { ...o, waitReason: a.reason });
      if (next.state === "queued") d.events.push(queuedEvent(next));
      return;
    }
    case "order.complete":
      complete(d, a);
      return;
    case "order.end": {
      const paid = paidFor(d, orderOf(d, a.orderId, a.t), a.costUsd);
      const o = a.settled ? unheld(paid) : paid;
      if (a.to === "input-required") {
        // Decision 10: a bot needs input. Not terminal; the lease stays with the order.
        putOrder(d, {
          ...transition(o, a.to),
          ...(a.reason !== undefined ? { reason: a.reason } : {}),
        });
        return;
      }
      end(d, o, a.to, a.reason);
      return;
    }
    case "order.retry": {
      const o = unheld(paidFor(d, orderOf(d, a.orderId, a.t), a.costUsd));
      putOrder(d, { ...transition(o, "admitted"), attempt: o.attempt + 1 });
      if (a.kind === "watchdog") {
        d.events.push({ type: "order.stalled", orderId: o.id, attempt: o.attempt });
      }
      d.events.push({ type: "order.retrying", orderId: o.id, kind: a.kind, delayMs: a.delayMs });
      return;
    }
    case "order.requeue": {
      const o = orderOf(d, a.orderId, a.t);
      const {
        endedAt: _e,
        waitReason: _w,
        reason: _why,
        ...rest
      } = transition(o, "queued", "requeue");
      d.events.push(queuedEvent(putOrder(d, rest)));
      return;
    }
    case "gate.result":
      gateResult(d, a);
      return;
    case "canon.result":
      canonResult(d, a);
      return;
    case "message":
      d.wb.messages = [...d.wb.messages, { ...a.msg, seq: d.wb.seq }];
      d.events.push({ type: "message.sent", ...a.msg, text: clip(a.msg.text, 2000) });
      return;
    case "crew.pause":
      d.wb.crew = {
        paused: {
          reason: a.reason,
          ...(a.resumesAt !== undefined ? { resumesAt: a.resumesAt } : {}),
          waits: (d.wb.crew.paused?.waits ?? 0) + 1,
        },
      };
      d.events.push({
        type: "crew.paused",
        reason: a.reason,
        ...(a.resumesAt !== undefined ? { resumesAt: a.resumesAt } : {}),
      });
      return;
    case "crew.resume": {
      const paused = d.wb.crew.paused;
      if (!paused) throw new IllegalAction(a.t, "the crew is not paused");
      // Only the customer continues past a budget pause: the engine journals the command with origin "host" (B10).
      if (paused.reason === "budget" && d.origin !== "host") {
        throw new IllegalAction(a.t, "not-host: only the customer continues past a budget pause");
      }
      // Resuming a budget pause is the player's "continue": the limit it is about goes up one step (WO12.B9b).
      const step = paused.reason === "budget" ? continueStep(d.wb) : undefined;
      if (step) d.wb.limits = step.limits;
      d.wb.crew = {};
      d.events.push({ type: "crew.resumed" });
      return;
    }
    case "build.finish":
    case "build.fail":
      buildEnd(d, a);
      return;
  }
}

// ── files and records (WO12.B1b) ───────────────────────────────────────────────────────────────────────────

/** A stale read set re-runs an order at most this many times; the next stale commit fails and escalates. */
export const MAX_RERUNS = 3;

const LIVE_STATES: readonly OrderState[] = ["admitted", "running", "input-required"];

/** One more failure on the order's work key (order-machine's `workKey`, the one `dupGuard` reads). */
function bounceWork(d: Draft, o: OrderRecord): void {
  const key = workKey(d.wb, o);
  if (key === undefined) return;
  const failures = d.wb.failuresByWork ?? {};
  d.wb.failuresByWork = { ...failures, [key]: (failures[key] ?? 0) + 1 };
}

const why = (r: FileRefusal): string => `${r.code}: ${r.message}`;

/** `file.written` / `file.deleted` per change, then `workbench.versioned` with the paths (≤ 20). */
function emitChanges(d: Draft, changes: readonly FileChange[], botId?: string): void {
  for (const c of changes) {
    const who = { by: c.entry.by, ...(botId !== undefined ? { botId } : {}) };
    if (c.entry.deleted) {
      d.events.push({ type: "file.deleted", path: c.path, ...who, version: c.entry.version });
    } else {
      d.events.push({
        type: "file.written",
        path: c.path,
        ...who,
        bytes: c.entry.bytes,
        hash: c.entry.hash,
        version: c.entry.version,
        created: c.created,
      });
    }
  }
  if (changes.length > 0) {
    d.events.push({
      type: "workbench.versioned",
      version: d.wb.version,
      paths: changes.slice(0, 20).map((c) => c.path),
    });
  }
}

/**
 * Back to `admitted` (lease kept) to run again on fresh files; past `MAX_RERUNS` the order fails and escalates
 * instead (a counted failure on its work key).
 */
function rerun(d: Draft, o: OrderRecord, stalePaths: readonly string[]): void {
  const reruns = o.reruns ?? 0;
  if (reruns >= MAX_RERUNS) {
    const moved = stalePaths.slice(0, 3).join(", ");
    end(
      d,
      o,
      "failed",
      `escalated: files this order read changed ${reruns + 1} times before it could commit (${moved}); re-plan the work instead of retrying`,
    );
    return;
  }
  // The stale run's memo key goes with it: the re-run records the key it is computed with (§8 B8 review).
  const { waitReason: _w, memoKey: _m, ...rest } = transition(o, "admitted");
  putOrder(d, { ...rest, reruns: reruns + 1 });
  d.events.push({
    type: "order.rerun",
    orderId: o.id,
    stalePaths: stalePaths.slice(0, MAX_STALE_PATHS),
  });
}

/** Admission: resolve the order's write globs (§2.1) and lease them (its read set is recorded at commit). */
function admit(d: Draft, o: OrderRecord, t: BurrowAction["t"]): void {
  const module = o.module ?? o.spec.module;
  const writes = o.writes ?? o.spec.writes;
  const w = checkWrites(
    o.botType,
    { ...(writes !== undefined ? { writes } : {}), ...(module !== undefined ? { module } : {}) },
    d.wb,
  );
  if (!w.ok) throw new IllegalAction(t, `order ${o.id}: ${w.code}: ${w.message}`);
  d.wb.leases = acquireGlobs(d.wb.leases, o.id, w.globs);
  putOrder(d, {
    ...o,
    ...(w.globs.length > 0 ? { writes: w.globs } : {}),
    ...(w.module !== undefined ? { module: w.module } : {}),
  });
}

/** The role has write roots of its own: such an order must change something or say why not. */
function makesFiles(o: OrderRecord): boolean {
  const roots: Readonly<Partial<Record<string, readonly string[]>>> = ROLE_WRITE_ROOTS;
  return (roots[o.botType]?.length ?? 0) > 0;
}

/** The order's run settled (Z-fix3): it holds no share of the hard cap any more. */
function unheld(o: OrderRecord): OrderRecord {
  if (o.budgetUsd === undefined) return o;
  const { budgetUsd: _b, ...rest } = o;
  return rest;
}

/** A run that never completed still spent (Z-fix): its cost counts toward the build's and the order's. */
function paidFor(d: Draft, o: OrderRecord, costUsd: number | undefined): OrderRecord {
  if (costUsd === undefined || !(costUsd > 0)) return o;
  d.wb.costUsd += costUsd;
  return { ...o, costUsd: o.costUsd + costUsd };
}

function complete(d: Draft, a: Extract<BurrowAction, { t: "order.complete" }>): void {
  const o = orderOf(d, a.orderId, a.t);
  transition(o, "completed"); // legality first: a late result of an ended run throws, applies nothing
  d.wb.costUsd += a.costUsd;
  const paid: OrderRecord = {
    ...unheld(o),
    costUsd: o.costUsd + a.costUsd,
    ...(a.memoKey !== undefined ? { memoKey: a.memoKey } : {}),
  };
  const writes = a.writes ?? [];
  const reads = a.reads ?? [];
  if (makesFiles(paid) && !checkCompletion(writes.length, a.noop).ok) {
    end(d, paid, "failed", "empty-without-noop: the run changed nothing and gave no noop reason");
    return;
  }
  if (writes.length === 0 && !makesFiles(paid) && a.report === undefined && a.noop === undefined) {
    end(d, paid, "failed", "empty-without-report: the run gave no report and no noop reason");
    return;
  }
  const role = checkRole(paid.botType, writes);
  const r: CommitResult = role
    ? { ok: false, refusal: role }
    : checkCommit({
        files: d.wb.files ?? {},
        version: d.wb.version,
        writes,
        reads,
        leases: paid.writes ?? [],
        by: paid.id,
      });
  if (!r.ok) {
    if (r.refusal.code === "stale") rerun(d, paid, r.refusal.stalePaths);
    else end(d, paid, "failed", why(r.refusal));
    return;
  }
  d.wb.files = r.files;
  d.wb.version = r.version;
  // Progress for the stall counter: a file change, or the report of a role that makes none (a tester's verdict, an
  // Inspector's ruling); a noop is neither (WO12.B10).
  // A tester's report is not progress by itself: its proof is, when the outcome changed (`proof.result`, Q2).
  const reported =
    !makesFiles(paid) &&
    paid.botType !== "tester" &&
    a.report !== undefined &&
    a.noop === undefined;
  if (r.changes.length > 0 || reported) d.wb.appliedWrites += 1;
  end(d, paid, "completed", undefined, {
    reads: [...reads],
    ...(a.report !== undefined ? { report: a.report } : {}),
    ...(a.noop !== undefined ? { noop: a.noop } : {}),
  });
  emitChanges(d, r.changes, paid.botId);
  d.events.push({
    type: "order.completed",
    orderId: o.id,
    version: d.wb.version,
    ...(a.noop !== undefined ? { noop: clip(a.noop, 300) } : {}),
  });
}

type EngineReason = Extract<BurrowAction, { t: "files.engine" }>["reason"];

/**
 * Where each `files.engine` reason may write (Phase W+T A1, narrowed in WO12.B9b). Besides these, `template` may
 * create (never overwrite or delete) bot-writable paths under `TEMPLATE_CREATES` (`src/**`: never `design.md` or
 * `assets/**`), and only in a new game: after a `project.import` the remix keeps the parent's code, so a template
 * write outside `src/ce/**` is refused. The credits files are ENGINE_OWNED (A4). W11 and T24 build their actions
 * to fit it. @public
 */
export const ENGINE_WRITE_PATHS: Readonly<Record<EngineReason, readonly string[]>> = {
  brief: ["brief.md", "game.json"],
  template: ["src/ce/**"],
  world: ["src/ce/world-data.ts"],
  lore: ["lore/**"],
  credits: CREDITS_FILES,
};

/** Where a `template` write may create bot-writable files (create-only, never in a remix). @public */
export const TEMPLATE_CREATES = "src/**";

const coversSafe = (g: string, p: string): boolean => {
  try {
    return globCovers(g, p);
  } catch {
    return false;
  }
};

/** Why `files.engine` may not write `w`, or null. `applyEngineWrites` then checks paths, duplicates and limits. */
function engineWriteRefusal(d: Draft, reason: EngineReason, w: FileWrite): string | null {
  const p = w.path;
  if (!ENGINE_WRITE_PATHS[reason].some((g) => coversSafe(g, p))) {
    const botWritable = !READ_ONLY_FOR_BOTS.some((g) => coversSafe(g, p));
    if (reason !== "template" || !botWritable || !coversSafe(TEMPLATE_CREATES, p)) {
      return `a ${reason} write may not touch "${p}"`;
    }
    if (d.wb.importedFrom !== undefined) {
      return `a remix keeps its parent's code: a template may not create "${p}"`;
    }
    if ("deleted" in w) return `a template may not delete "${p}"`;
    const cur = d.wb.files?.[foldKey(p)];
    if (cur && !cur.deleted) return `a template may not overwrite "${p}"`;
  }
  if (reason === "brief" && "deleted" in w) return `a brief write may not delete "${p}"`;
  const leased =
    (d.wb.leases.held ?? []).some((l) => coversSafe(l.glob, p)) ||
    Object.values(d.wb.orders).some(
      (o) => LIVE_STATES.includes(o.state) && (o.writes ?? []).some((g) => coversSafe(g, p)),
    );
  return leased ? `"${p}" is leased by a live order` : null;
}

function filesEngine(d: Draft, a: Extract<BurrowAction, { t: "files.engine" }>): void {
  for (const w of a.files) {
    const refusal = engineWriteRefusal(d, a.reason, w);
    if (refusal) throw new IllegalAction(a.t, refusal);
  }
  const r = applyEngineWrites({ files: d.wb.files ?? {}, version: d.wb.version, writes: a.files });
  if (!r.ok) throw new IllegalAction(a.t, why(r.refusal));
  d.wb.files = r.files;
  d.wb.version = r.version;
  emitChanges(d, r.changes);
}

// ── question rounds and the brief (WO12.B2) ─────────────────────────────────────────────────────

/** `wb.brief` keeps at most this many records (the journal keeps all of them). */
export const MAX_BRIEF_RECORDS = 20;
/** `BriefRecord.version`'s upper bound. */
const MAX_BRIEF_VERSION = 9999;

type BriefState = NonNullable<Workbench["brief"]>;

function refuseIf(
  t: BurrowAction["t"],
  reasons: readonly { code: string; message: string }[],
): void {
  if (reasons.length > 0) {
    throw new IllegalAction(t, reasons.map((r) => `${r.code}: ${r.message}`).join("; "));
  }
}

/** The record's time as ISO (the epoch when absent or out of range, so replay stays equal and never throws). */
function isoAt(d: Draft): string {
  const t = d.at;
  return new Date(
    t !== undefined && Number.isFinite(t) && Math.abs(t) <= 8.64e15 ? t : 0,
  ).toISOString();
}

function nextBriefVersion(t: BurrowAction["t"], b: BriefState | undefined): number {
  const v = b?.nextVersion ?? 1;
  if (v > MAX_BRIEF_VERSION)
    throw new IllegalAction(t, `brief versions stop at ${MAX_BRIEF_VERSION}`);
  return v;
}

const supersedeIf =
  (pred: (r: BriefRecord) => boolean) =>
  (r: BriefRecord): BriefRecord =>
    pred(r) ? { ...r, status: "superseded" } : r;

/**
 * Past `MAX_BRIEF_RECORDS`, drops the oldest `superseded` records — never the approved one, the newest record, or the
 * latest Director/engine proposal (the one a customer edit came from).
 */
function compactBrief(b: BriefState): BriefState {
  let excess = b.records.length - MAX_BRIEF_RECORDS;
  if (excess <= 0) return b;
  const newest = (rs: readonly BriefRecord[]) => rs.reduce((m, r) => Math.max(m, r.version), 0);
  const keep = new Set([newest(b.records), newest(b.records.filter((r) => r.by !== "customer"))]);
  if (b.approved !== undefined) keep.add(b.approved);
  const drop = new Set<number>();
  for (const r of [...b.records].sort((x, y) => x.version - y.version)) {
    if (excess === 0) break;
    if (r.status === "superseded" && !keep.has(r.version)) {
      drop.add(r.version);
      excess -= 1;
    }
  }
  const roundsAt = Object.fromEntries(
    Object.entries(b.roundsAt ?? {}).filter(([v]) => !drop.has(Number(v))),
  );
  return {
    ...b,
    records: b.records.filter((r) => !drop.has(r.version)),
    ...(b.roundsAt !== undefined ? { roundsAt } : {}),
  };
}

function askRound(d: Draft, a: Extract<BurrowAction, { t: "questions.ask" }>): void {
  refuseIf(a.t, roundProblems(d.wb, a.round));
  d.wb.questions = { rounds: [...(d.wb.questions?.rounds ?? []), a.round] };
  d.events.push({ type: "questions.asked", round: a.round.n, questions: a.round.questions });
}

/** Only the customer answers a round or imports a parent (B2-fix): a bot could otherwise decide for the user. */
function requireHost(d: Draft, t: BurrowAction["t"], what: string): void {
  if (d.origin !== "host")
    throw new IllegalAction(t, `not-host: only the customer ${what} (host origin)`);
}

/** The highest answered round's number: what `roundsAt` and `editsAt` store (later rounds' answers count again). */
function answeredRounds(wb: Workbench): number {
  return (wb.questions?.rounds ?? []).reduce(
    (m, r) => (r.answers !== undefined ? Math.max(m, r.n) : m),
    0,
  );
}

function answerRound(d: Draft, a: Extract<BurrowAction, { t: "answers"; round: number }>): void {
  requireHost(d, a.t, "answers a question round");
  refuseIf(a.t, answerProblems(d.wb, a.round, a.answers));
  d.wb.questions = {
    rounds: (d.wb.questions?.rounds ?? []).map((r) =>
      r.n === a.round ? { ...r, answers: [...a.answers] } : r,
    ),
  };
  d.events.push({ type: "questions.answered", round: a.round, answers: [...a.answers] });
}

function proposeBrief(d: Draft, a: Extract<BurrowAction, { t: "brief.propose" }>): void {
  refuseIf(a.t, canPropose(d.wb, a.brief, a.worldSlugs));
  const cur = d.wb.brief;
  const version = nextBriefVersion(a.t, cur);
  const record: BriefRecord = {
    version,
    brief: a.brief,
    status: "proposed",
    by: a.by,
    at: isoAt(d),
  };
  const approved = approvedBrief(d.wb);
  d.wb.brief = compactBrief({
    ...cur,
    records: [...(cur?.records ?? []).map(supersedeIf((r) => r.status === "proposed")), record],
    nextVersion: version + 1,
    roundsAt: { ...cur?.roundsAt, [version]: answeredRounds(d.wb) },
  });
  d.events.push({
    type: "brief.proposed",
    record,
    ...(approved ? { diff: briefDiff(approved, record) } : {}),
  });
}

function approveBrief(d: Draft, a: Extract<BurrowAction, { t: "brief.approve" }>): void {
  refuseIf(a.t, canApprove(d.wb, a.version, a.edits, d.origin));
  const cur = d.wb.brief as BriefState; // canApprove found the pending proposal
  const proposal = cur.records.find((r) => r.version === a.version) as BriefRecord;
  const wasApproved = (r: BriefRecord) => r.status === "approved";
  // Rounds answered after the proposal was made (while it waited) still count for the next proposal.
  const proposedAt = cur.roundsAt?.[a.version] ?? 0;
  if (a.edits === undefined) {
    const { editsAt: _e, ...rest } = cur;
    d.wb.brief = {
      ...rest,
      approved: a.version,
      roundsAtApproval: proposedAt,
      records: cur.records.map((r) =>
        r.version === a.version ? { ...r, status: "approved" } : supersedeIf(wasApproved)(r),
      ),
    };
    d.events.push({ type: "brief.approved", version: a.version, editedFields: [] });
    return;
  }
  const { brief, editedFields } = mergeEdits(proposal.brief, a.edits);
  const version = nextBriefVersion(a.t, cur);
  const record: BriefRecord = {
    version,
    brief,
    status: "approved",
    by: "customer",
    at: isoAt(d),
    editedFields,
  };
  d.wb.brief = compactBrief({
    approved: version,
    roundsAt: { ...cur.roundsAt, [version]: proposedAt },
    roundsAtApproval: proposedAt,
    editsAt: answeredRounds(d.wb),
    records: [
      ...cur.records.map(supersedeIf((r) => wasApproved(r) || r.version === a.version)),
      record,
    ],
    nextVersion: version + 1,
  });
  // `brief.approved` names the edited fields only: the edited record goes out first as a proposal (C1/C3 review).
  d.events.push({
    type: "brief.proposed",
    record: { ...record, status: "proposed" },
    diff: briefDiff(proposal, record),
  });
  d.events.push({ type: "brief.approved", version, editedFields });
}

const designUpdated = (design: DesignMeta): EventBody => ({
  type: "design.updated",
  modules: design.modules.map((m) => ({ id: m.id, owner: m.owner, paths: [...m.paths] })),
});

/** Nothing has happened in the build yet: a remix imports before anything else. */
function untouched(wb: Workbench): boolean {
  return (
    wb.version === 0 &&
    Object.keys(wb.gates).length === 0 &&
    wb.canon === undefined &&
    wb.findings.length === 0 &&
    wb.waivers.length === 0 &&
    wb.design === undefined &&
    wb.game === undefined &&
    wb.build === undefined &&
    wb.strings === undefined &&
    wb.proof === undefined &&
    wb.fuzz === undefined &&
    wb.testerReports === undefined &&
    wb.messages.length === 0 &&
    Object.keys(wb.files ?? {}).length === 0 &&
    wb.questions === undefined &&
    wb.brief === undefined &&
    wb.importedFrom === undefined &&
    wb.provenance === undefined &&
    Object.keys(wb.orders).length === 0 &&
    wb.turns.length === 0
  );
}

/**
 * Engine-owned files a remix never copies: the engine re-seeds the kit (`src/ce/**`), rebuilds `dist/`, and
 * re-renders `brief.md` / `game.json` from the imported records through `files.engine`. Lore (rendered from cards
 * the import doesn't carry) is kept.
 */
const NOT_IMPORTED: readonly string[] = ["src/ce/**", "dist/**", "brief.md", "game.json"];

/**
 * The parent's files go through the engine-write checks (`refusePath` against the files so far, limits, folded
 * duplicates) in commit-sized chunks, then all take one version (≥ 1) so a later delete is visible to readers.
 */
function importFiles(d: Draft, a: Extract<BurrowAction, { t: "project.import" }>): void {
  if (a.files.length > FILE_LIMITS.files) {
    throw new IllegalAction(
      a.t,
      `too-many-files: a project has at most ${FILE_LIMITS.files} files`,
    );
  }
  const seen = new Map<string, string>();
  for (const f of a.files) {
    if ("deleted" in f)
      throw new IllegalAction(a.t, `an import carries no deletions ("${f.path}")`);
    if (NOT_IMPORTED.some((g) => coversSafe(g, f.path))) {
      throw new IllegalAction(
        a.t,
        `engine-owned: "${f.path}" is re-made by the engine, never imported`,
      );
    }
    const key = foldKey(f.path);
    const first = seen.get(key);
    if (first !== undefined) {
      throw new IllegalAction(
        a.t,
        `folded-duplicate: "${f.path}" and "${first}" are the same file`,
      );
    }
    seen.set(key, f.path);
  }
  let files: FileTable = {};
  let version = 0;
  for (let i = 0; i < a.files.length; i += MAX_WRITES) {
    const r = applyEngineWrites({ files, version, writes: a.files.slice(i, i + MAX_WRITES) });
    if (!r.ok) throw new IllegalAction(a.t, why(r.refusal));
    files = r.files;
    version = r.version;
  }
  if (a.files.length === 0) return;
  const stamp = d.wb.version + 1;
  const table: Record<string, FileRecord> = {};
  const changes: FileChange[] = [];
  for (const [key, rec] of Object.entries(files)) {
    const { path, ...entry } = { ...rec, version: stamp };
    table[key] = { path, ...entry };
    changes.push({ path, entry, created: true });
  }
  d.wb.files = table;
  d.wb.version = stamp;
  emitChanges(d, changes);
}

/** The parent's provenance records (A4): valid, one per file, each naming an imported file by path and hash. */
function importedProvenance(a: Extract<BurrowAction, { t: "project.import" }>) {
  if (a.provenance === undefined) return [];
  const list = ProvenanceList.safeParse(a.provenance);
  if (!list.success) throw new IllegalAction(a.t, "the parent's provenance is not valid");
  const hashes = new Map(a.files.map((f) => [foldKey(f.path), "hash" in f ? f.hash : undefined]));
  for (const p of list.data) {
    if (hashes.get(foldKey(p.path)) !== p.sha256) {
      throw new IllegalAction(
        a.t,
        `provenance for "${p.path}" names no imported file with its hash`,
      );
    }
  }
  return list.data;
}

function importProject(d: Draft, a: Extract<BurrowAction, { t: "project.import" }>): void {
  requireHost(d, a.t, "remixes a game");
  if (!untouched(d.wb)) {
    throw new IllegalAction(a.t, "a remix imports its parent first, right after build.start");
  }
  const from = ProjectRef.safeParse(a.from);
  const brief = BriefRecordSchema.safeParse(a.brief);
  const game = GameJson.safeParse(a.game);
  const design = a.design === undefined ? undefined : DesignMeta.safeParse(a.design);
  if (!from.success) throw new IllegalAction(a.t, "the parent is not a project reference");
  if (!brief.success) throw new IllegalAction(a.t, "the parent's brief record is not valid");
  if (brief.data.status !== "approved") {
    throw new IllegalAction(a.t, "the parent's brief must be its approved one");
  }
  if (!game.success) throw new IllegalAction(a.t, "the parent's game.json is not valid");
  if (design && !design.success) throw new IllegalAction(a.t, "the parent's design is not valid");
  const provenance = importedProvenance(a);
  importFiles(d, a);
  d.wb.importedFrom = from.data;
  if (provenance.length > 0) d.wb.provenance = provenance;
  d.wb.game = game.data;
  d.events.push({ type: "game.updated", game: game.data });
  if (design?.success) {
    d.wb.design = design.data;
    d.events.push(designUpdated(design.data));
  }
  const rec = brief.data;
  d.wb.brief = {
    records: [rec],
    approved: rec.version,
    nextVersion: rec.version + 1,
    roundsAtApproval: 0,
  };
  d.events.push({ type: "brief.proposed", record: { ...rec, status: "proposed" } });
  d.events.push({
    type: "brief.approved",
    version: rec.version,
    editedFields: rec.editedFields ?? [],
  });
}

/** The file and record actions; true when `a` was one (handled here). */
function applyStudio(d: Draft, a: Exclude<BurrowAction, { t: "build.start" }>): boolean {
  switch (a.t) {
    case "questions.ask":
      askRound(d, a);
      // The engine put the loop to the customer (Z-L1d): it asks once per streak.
      if (d.wb.gateStreak && a.round.questions.some((q) => q.id.startsWith(GATE_LOOP_ASK))) {
        d.wb.gateStreak = { ...d.wb.gateStreak, asked: true };
      }
      return true;
    case "answers":
      answerRound(d, a);
      d.wb.appliedWrites += 1; // the customer moved: progress for the stall counter (WO12.B10)
      return true;
    case "brief.propose":
      proposeBrief(d, a);
      return true;
    case "brief.approve":
      approveBrief(d, a);
      d.wb.appliedWrites += 1;
      return true;
    case "project.import":
      importProject(d, a);
      return true;
    case "order.rerun": {
      const o = orderOf(d, a.orderId, a.t);
      if (o.state !== "running") {
        throw new IllegalAction(a.t, `order ${o.id} is ${o.state}, not running`);
      }
      if (a.stalePaths.length === 0) throw new IllegalAction(a.t, "it names no stale paths");
      rerun(d, o, a.stalePaths);
      return true;
    }
    case "files.engine":
      filesEngine(d, a);
      return true;
    case "design.set": {
      if (a.orderId !== undefined) orderOf(d, a.orderId, a.t);
      // Physics must fit the approved brief's engine pins; module and check paths must pass refusePath (WO12.B4-fix).
      const brief = approvedBrief(d.wb)?.brief;
      if (brief) refuseIf(a.t, designProblems(a.design, brief));
      d.wb.design = a.design;
      d.events.push(designUpdated(a.design));
      return true;
    }
    case "game.write":
      d.wb.game = a.game;
      d.events.push({ type: "game.updated", game: a.game });
      return true;
    case "build.result": {
      const { mode } = a.result;
      if (mode !== "export") d.wb.build = { ...d.wb.build, [mode]: a.result };
      d.events.push({ type: "build.result", result: a.result });
      return true;
    }
    case "strings.result": {
      d.wb.strings = {
        key: a.report.key,
        extracted: a.report,
        ...(a.capturedHash !== undefined ? { capturedHash: a.capturedHash } : {}),
      };
      const text = d.wb.proof?.capturedText;
      const captured =
        a.capturedHash !== undefined && text?.hash === a.capturedHash ? text.entries : 0;
      d.events.push({
        type: "strings.checked",
        key: a.report.key,
        extracted: a.report.strings.length,
        captured,
      });
      return true;
    }
    case "proof.result": {
      d.wb.proof = a.result;
      if (a.result.key === d.wb.build?.test?.dist?.key) {
        noteGate(
          d,
          "proof",
          a.result.passed,
          `the proof did not pass (verdict ${a.result.verdict})`,
        );
      }
      // The last passed route survives a failed re-check: the next re-check replays it (WO12.B6, Q2's
      // `lastPassedRoute`).
      if (a.result.passed && a.result.route) d.wb.passedProof = a.result;
      // A tester's proof is progress only when its outcome changed (Q2, N §8 B10 note).
      if (a.result.testerOrder !== undefined) {
        const outcome = testerOutcome(a.result);
        if (outcome !== d.wb.testerOutcome) d.wb.appliedWrites += 1;
        d.wb.testerOutcome = outcome;
      }
      d.events.push({ type: "proof.result", result: a.result });
      return true;
    }
    case "critics.result": {
      if (d.origin === "host") throw new IllegalAction(a.t, "the engine records critic results");
      const m = mergeCriticResult(d.wb, a);
      d.wb.findings = m.findings;
      const detail: CriticsDetail = {
        panel: a.panel,
        personas: [...new Set([...(a.personas ?? []), ...a.findings.map((f) => f.persona)])],
        findings: m.added.length,
        verified: m.added.filter((f) => f.status === "verified").length,
      };
      d.wb.gates = {
        ...d.wb.gates,
        critics: {
          gate: "critics",
          atVersion: d.wb.version,
          passed: m.passed,
          detail,
          key: a.key,
        },
      };
      for (const f of m.added) d.events.push({ type: "critic.finding", finding: f });
      if (m.critique.length > 0) {
        d.events.push({ type: "critique.summary", critique: { items: m.critique } });
      }
      return true;
    }
    case "fuzz.result": {
      d.wb.fuzz = a.result;
      // A random win is a fuzz finding that blocks `finish` until fixed or waived (§2.4, WO12.B6).
      const before = d.wb.findings;
      const findings = fuzzFindings(d.wb, a.result, a.replayed ?? []);
      if (findings !== d.wb.findings) d.wb.findings = findings;
      d.events.push({ type: "fuzz.result", result: a.result });
      // The customer's waiver card needs the finding's real id (R5-fix): announce a fuzz finding when it is added and
      // when it is dropped (fixed), like the critics' findings.
      if (findings !== before) {
        const was = new Map(before.map((f) => [f.id, f]));
        for (const f of findings) {
          const old = was.get(f.id);
          if (!old || old.status !== f.status)
            d.events.push({ type: "critic.finding", finding: f });
        }
      }
      return true;
    }
    case "tester.report":
      orderOf(d, a.orderId, a.t);
      d.wb.testerReports = { ...d.wb.testerReports, [a.orderId]: a.report };
      return true;
    case "finding.waive":
      waiveFinding(d, a);
      return true;
    case "budget.raise": {
      if (d.origin !== "host") {
        throw new IllegalAction(a.t, "only the customer raises a budget (host origin)");
      }
      const { t: _t, ...raise } = a;
      const r = applyRaise(budgetLimits(d.wb), raise);
      if (!r.ok) throw new IllegalAction(a.t, r.reason);
      d.wb.limits = r.limits;
      return true;
    }
    default:
      return false;
  }
}

/**
 * The customer's waiver (host origin only, R2): the one way to waive a fuzz win. The finding must be known, not about
 * lore (only the content fix clears one) and not already waived. Recorded like a Director waiver (`wb.waivers`); no
 * event (the contract adds none): the gates and the ledger read the waiver.
 */
function waiveFinding(d: Draft, a: Extract<BurrowAction, { t: "finding.waive" }>): void {
  if (d.origin !== "host") throw new IllegalAction(a.t, "not-host: only the customer waives here");
  const f = d.wb.findings.find((x) => x.id === a.findingId);
  if (!f) throw new IllegalAction(a.t, `finding ${a.findingId} is unknown`);
  if (f.status !== "verified") {
    throw new IllegalAction(
      a.t,
      `finding ${f.id} is ${f.status}, not open: only an open finding is waived`,
    );
  }
  if (f.category === "lore") {
    throw new IllegalAction(a.t, `finding ${f.id} is about lore; lore can't be waived`);
  }
  if (d.wb.waivers.some((w) => w.findingId === f.id)) {
    throw new IllegalAction(a.t, `finding ${f.id} is already waived`);
  }
  const reason = a.reason.trim();
  if (reason === "" || reason.length > 300) {
    throw new IllegalAction(a.t, "a waiver needs a reason of 1 to 300 characters");
  }
  d.wb.waivers = [...d.wb.waivers, { findingId: f.id, reason }];
}

function start(
  a: Extract<BurrowAction, { t: "build.start" }>,
  seq = 1,
): { wb: Workbench; events: EventBody[] } {
  return {
    wb: { ...emptyWorkbench(a.buildId, a.prompt, a.config), seq },
    events: [{ type: "build.started", prompt: a.prompt }],
  };
}

/**
 * Applies one action. Returns the next workbench (a new object; `wb` and `a` are never mutated) and
 * the §4.9 events it implies, in order. Throws `IllegalAction`, `IllegalTransition` or `PathLeaseHeld`
 * when the action doesn't fit the state (the engine must not journal such an action).
 * `meta` is the journal record's `seq`, `at` and `origin` (see the module notes; `fold` passes the record).
 */
export function reduce(
  wb: Workbench,
  a: BurrowAction,
  meta: { seq?: number; at?: number; origin?: JournalOrigin } = {},
): { wb: Workbench; events: EventBody[] } {
  if (a.t === "build.start") return start(a, meta.seq);
  const seq = meta.seq ?? wb.seq + 1;
  if (seq <= wb.seq) throw new IllegalAction(a.t, `seq ${seq} does not follow ${wb.seq}`);
  const d: Draft = { wb: { ...wb, seq }, events: [], at: meta.at, origin: meta.origin };
  apply(d, a);
  return { wb: d.wb, events: d.events };
}

/**
 * Replays a journal: every action record in order (ephemeral records are skipped), starting from its
 * `build.start`. Deep-equals the live state when the engine reduced each action with its record.
 */
export function fold(records: readonly JournalRecord[]): Workbench {
  let wb: Workbench | undefined;
  for (const r of records) {
    if (!("a" in r)) continue;
    if (wb === undefined && r.a.t !== "build.start") {
      throw new IllegalAction("journal", `it starts with ${r.a.t}, not build.start`);
    }
    if (wb !== undefined && r.a.t === "build.start") {
      throw new IllegalAction("journal", `a second build.start at seq ${r.seq}`);
    }
    wb = r.a.t === "build.start" ? start(r.a, r.seq).wb : reduce(wb as Workbench, r.a, r).wb;
  }
  if (wb === undefined) throw new IllegalAction("journal", "it has no build.start");
  return wb;
}
