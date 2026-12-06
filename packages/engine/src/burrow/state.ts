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
 * - **Duplicate work (decision 5).** `order.create` runs `dupGuard`: `attach` keeps the order queued
 *   with `attachedTo` (it can't be admitted; the engine settles it when the target ends);
 *   `escalate` (≥ 2 failures on the slot) stores the order already `failed` with an "escalated"
 *   reason — the Director sees it as a kept failure in its delta — and doesn't count another failure.
 * - **Bounces per slot.** `failed` and `rejected` endings and failed completions (conflict, empty
 *   without noop) add one to `failuresBySlot[slot]`; `canceled` and `interrupted` don't.
 * - **Leases.** `order.admit` acquires (throws `LeaseHeld` if another order holds the slot) and
 *   re-resolves the order's read set; every terminal state releases; `input-required` keeps it
 *   (decision 10); a retry (`running → admitted`) keeps it.
 * - **Stale (decision 4).** A content write marks live orders that read the slot at an older version
 *   `stale` (`order.stale` once); a completion whose inputs moved is still applied and flagged.
 */
import { BuildFailReason, type OrderId, type OrderState, type Slot } from "@ce/contracts";
import { checkCompletion, dupGuard, transition } from "./order-machine";
import { acquire, releaseAll, resolveReads } from "./slots";
import type {
  BotRecord,
  BurrowAction,
  EventBody,
  JournalRecord,
  OrderRecord,
  Workbench,
} from "./types";
import { applyPatch, emptyWorkbench, isStaleAtCompletion, staleDependents } from "./workbench";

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

function bounce(d: Draft, slot: Slot | null): void {
  if (slot === null) return;
  d.wb.failuresBySlot = { ...d.wb.failuresBySlot, [slot]: (d.wb.failuresBySlot[slot] ?? 0) + 1 };
}

const queuedEvent = (o: OrderRecord): EventBody => ({
  type: "order.queued",
  orderId: o.id,
  botId: o.botId,
  ...(o.slot !== null ? { slot: o.slot } : {}),
  ...(o.waitReason !== undefined ? { waitReason: o.waitReason } : {}),
});

type Ending = Exclude<OrderState, "queued" | "admitted" | "running" | "input-required">;

/**
 * Moves `o` (with `extra` merged in) to a terminal state: releases its lease, stamps `endedAt`,
 * counts a bounce for `failed`/`rejected` (unless `counts` is false), emits the ending event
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
  };
  putOrder(d, next);
  d.wb.leases = releaseAll(d.wb.leases, o.id);
  if (counts && (to === "failed" || to === "rejected")) bounce(d, o.slot);
  const why = clip(reason ?? to, 500);
  if (to === "failed") d.events.push({ type: "order.failed", orderId: o.id, reason: why });
  else if (to === "rejected") d.events.push({ type: "order.rejected", orderId: o.id, reason: why });
  else if (to === "canceled") d.events.push({ type: "order.canceled", orderId: o.id });
  else if (to === "interrupted") d.events.push({ type: "order.interrupted", orderId: o.id });
  return next;
}

function markStale(d: Draft, id: OrderId): void {
  const o = d.wb.orders[id];
  if (!o || o.stale) return;
  putOrder(d, { ...o, stale: true });
  d.events.push({ type: "order.stale", orderId: id, version: d.wb.version });
}

function complete(d: Draft, a: Extract<BurrowAction, { t: "order.complete" }>): void {
  const o = orderOf(d, a.orderId, a.t);
  transition(o, "completed"); // legality first: a late result of an ended run throws, applies nothing
  d.wb.costUsd += a.costUsd;
  const paid: OrderRecord = {
    ...o,
    costUsd: o.costUsd + a.costUsd,
    ...(a.memoKey !== undefined ? { memoKey: a.memoKey } : {}),
  };
  const check = checkCompletion(a.patch, a.noop);
  if (!check.ok) {
    end(d, paid, "failed", `${check.reason}: the run changed nothing and gave no noop reason`);
    return;
  }
  const stale = isStaleAtCompletion(d.wb, paid);
  const before = d.wb.version;
  const patch = a.patch && a.patch.ops.length > 0 ? a.patch : undefined;
  if (patch) {
    const r = applyPatch(d.wb, paid, patch);
    if (!r.ok) {
      end(d, paid, "failed", `patch conflict: ${r.conflict.reason}`);
      return;
    }
    d.wb = r.wb;
  }
  end(d, paid, "completed", undefined, {
    ...(a.noop !== undefined ? { noop: a.noop } : {}),
    ...(stale ? { stale: true } : {}),
  });
  if (patch && d.wb.version !== before) {
    d.events.push({ type: "workbench.versioned", version: d.wb.version, slot: patch.slot });
  }
  d.events.push({
    type: "order.completed",
    orderId: o.id,
    version: d.wb.version,
    ...(a.noop !== undefined ? { noop: clip(a.noop, 300) } : {}),
  });
  if (stale && !o.stale) {
    d.events.push({ type: "order.stale", orderId: o.id, version: d.wb.version });
  }
  if (patch) for (const id of staleDependents(d.wb, patch.slot)) markStale(d, id);
}

function directorTurn(d: Draft, a: Extract<BurrowAction, { t: "director.turn" }>): void {
  const seq = d.wb.seq;
  d.wb.turns = [
    ...d.wb.turns,
    {
      n: d.wb.turns.length + 1,
      seq,
      forced: a.forced,
      appliedWritesBefore: d.wb.appliedWrites,
      rejections: a.rejections,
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
  if (t.waive?.length) d.wb.waivers = [...d.wb.waivers, ...t.waive];
  // Legacy (mystery) questions only: a studio round has no legacy card (B2 adds `questions.ask`; D1e drops this).
  const legacyQuestions = t.ask?.questions ?? [];
  if (legacyQuestions.length > 0) {
    d.wb.questionCards = { used: d.wb.questionCards.used + 1, open: true };
    d.events.push({ type: "build.awaiting-answers", questions: legacyQuestions });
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
  const guard = dupGuard(d.wb, given.slot);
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
      `escalated: slot ${o.slot} has failed ${guard.failures} times; re-plan it instead of retrying`,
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
  if (o.slot !== null && !Object.hasOwn(a.readVersions, o.slot)) {
    throw new IllegalAction(a.t, `read versions of ${o.id} must include its write slot ${o.slot}`);
  }
  if (o.slot !== null && d.wb.leases.writers[o.slot] !== o.id) {
    throw new IllegalAction(a.t, `order ${o.id} doesn't hold the lease on ${o.slot}`);
  }
  const { waitReason: _w, stale: _s, ...rest } = transition(o, "running");
  putOrder(d, {
    ...rest,
    attempt: a.attempt,
    readVersions: { ...a.readVersions },
    ...(o.startedAt === undefined && d.at !== undefined ? { startedAt: d.at } : {}),
  });
  d.events.push({ type: "order.started", orderId: o.id, attempt: a.attempt });
}

const isTestResult = (x: unknown): x is { ok: boolean; reasons: string[] } =>
  typeof x === "object" &&
  x !== null &&
  typeof (x as { ok?: unknown }).ok === "boolean" &&
  Array.isArray((x as { reasons?: unknown }).reasons);

const isPlaytestResult = (x: unknown): x is NonNullable<Workbench["playtest"]>["result"] =>
  typeof x === "object" &&
  x !== null &&
  typeof (x as { passed?: unknown }).passed === "boolean" &&
  Array.isArray((x as { failures?: unknown }).failures);

function gateResult(d: Draft, a: Extract<BurrowAction, { t: "gate.result" }>): void {
  d.wb.gates = {
    ...d.wb.gates,
    [a.gate]: {
      gate: a.gate,
      atVersion: a.atVersion,
      passed: a.passed,
      ...(a.detail !== undefined ? { detail: a.detail } : {}),
    },
  };
  if (a.gate === "tester" && isTestResult(a.detail)) {
    d.wb.tester = { atVersion: a.atVersion, result: a.detail };
    d.events.push({
      type: "test.result",
      ok: a.passed,
      details: clip(a.detail.reasons.join("\n"), 2000),
      check: "tester",
    });
  } else if (a.gate === "playtest" && isPlaytestResult(a.detail)) {
    d.wb.playtest = { atVersion: a.atVersion, result: a.detail };
    d.events.push({ type: "playtest.result", version: a.atVersion, result: a.detail });
  }
}

function canonResult(d: Draft, a: Extract<BurrowAction, { t: "canon.result" }>): void {
  const { errors, warnings } = a.report;
  d.wb.canon = { atVersion: a.atVersion, report: a.report };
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

/**
 * Engine-only lock toggle. Locking keeps the version (decision 3: no content changed). Unlocking a
 * locked slot is a content change (spec §4.7): the version moves on, the slot is stamped with it and
 * `by: "engine"`, and live orders that read the slot become stale. A no-op when the state is unchanged.
 */
function slotLock(d: Draft, a: Extract<BurrowAction, { t: "slot.lock" }>): void {
  const cur = d.wb.slots[a.slot];
  if (!cur) throw new IllegalAction(a.t, `there is no slot ${a.slot}`);
  if ((cur.locked === true) === a.locked) return;
  if (a.locked) {
    d.wb.slots = { ...d.wb.slots, [a.slot]: { ...cur, locked: true } };
    return;
  }
  const { locked: _l, ...rest } = cur;
  d.wb.version += 1;
  d.wb.slots = { ...d.wb.slots, [a.slot]: { ...rest, version: d.wb.version, by: "engine" } };
  d.events.push({ type: "workbench.versioned", version: d.wb.version, slot: a.slot });
  for (const id of staleDependents(d.wb, a.slot)) markStale(d, id);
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
  switch (a.t) {
    case "answers": {
      if ("round" in a) return; // studio answers: ignored until B2 applies them
      const ids = new Set(a.answers.map((x) => x.questionId));
      d.wb.request = {
        ...d.wb.request,
        answers: [...d.wb.request.answers.filter((x) => !ids.has(x.questionId)), ...a.answers],
      };
      d.wb.questionCards = { ...d.wb.questionCards, open: false };
      return;
    }
    case "customer.message":
      // Queued for the next Director turn; never an answer to an open card, never cancels orders.
      d.wb.pendingCustomer = [...d.wb.pendingCustomer, a.text];
      d.events.push({ type: "customer.message", text: clip(a.text, 2000) });
      return;
    case "director.turn":
      directorTurn(d, a);
      return;
    case "director.failed":
      return; // the wake/retry policy lives in the engine; the journal keeps the reason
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
      d.wb.leases = acquire(d.wb.leases, o.slot, o.id);
      putOrder(d, { ...rest, reads: resolveReads(o.botType, d.wb) });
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
      const o = orderOf(d, a.orderId, a.t);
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
      const o = orderOf(d, a.orderId, a.t);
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
        readVersions: _r,
        endedAt: _e,
        stale: _s,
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
    case "slot.lock":
      slotLock(d, a);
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
    case "crew.resume":
      if (!d.wb.crew.paused) throw new IllegalAction(a.t, "the crew is not paused");
      d.wb.crew = {};
      d.events.push({ type: "crew.resumed" });
      return;
    case "build.finish":
    case "build.fail":
      buildEnd(d, a);
      return;
  }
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
 * the §4.9 events it implies, in order. Throws `IllegalAction`, `IllegalTransition` or `LeaseHeld`
 * when the action doesn't fit the state (the engine must not journal such an action).
 * `meta` is the journal record's `seq` and `at` (see the module notes).
 */
export function reduce(
  wb: Workbench,
  a: BurrowAction,
  meta: { seq?: number; at?: number } = {},
): { wb: Workbench; events: EventBody[] } {
  if (a.t === "build.start") return start(a, meta.seq);
  const seq = meta.seq ?? wb.seq + 1;
  if (seq <= wb.seq) throw new IllegalAction(a.t, `seq ${seq} does not follow ${wb.seq}`);
  const d: Draft = { wb: { ...wb, seq }, events: [], at: meta.at };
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
