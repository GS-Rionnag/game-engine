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
 *
 * Studio builds (`config.studio`, WO12.B1b, Phase N §2.2; the "studio" section below). A mystery build ignores every
 * studio action and completes orders by patch exactly as before.
 * - **Commits.** `order.complete` without a patch commits its `writes` through `files.ts`, all or nothing: the role's
 *   write roots, READ_ONLY_FOR_BOTS, the order's leased globs, the read set, `refusePath` and the limits. A stale read
 *   set re-runs the order (`order.rerun`, not a failure; the 4th stale commit fails and escalates); any other refusal
 *   fails the order with the refusal's code and message. A commit bumps `wb.version` once and emits `file.written` /
 *   `file.deleted` per path, then `workbench.versioned { paths }`. The committed read set is kept as `readSet`.
 * - **Engine writes.** `files.engine` follows the reason → paths table (`ENGINE_WRITE_PATHS`), never touches a path a
 *   live order has leased, and otherwise commits like a bot (versions bump, live readers go stale at their commit).
 *   A refused one throws `IllegalAction`: the engine builds it and must not journal it.
 * - **Records.** `design.set`, `game.write`, `build.result`, `strings.result`, `proof.result`, `fuzz.result` and
 *   `tester.report` store their record and emit its event (`tester.report` has none: `proof.result` carries the run).
 *   `gate.result` / `canon.result` store `key`.
 * - **Host-only.** `budget.raise` is refused unless the record's origin is "host".
 */
import {
  BuildFailReason,
  foldKey,
  globCovers,
  type OrderId,
  type OrderState,
  READ_ONLY_FOR_BOTS,
  ROLE_WRITE_ROOTS,
  type Slot,
} from "@ce/contracts";
import {
  applyEngineWrites,
  type CommitResult,
  checkCommit,
  checkRole,
  type FileChange,
  type FileRefusal,
  MAX_STALE_PATHS,
} from "./files";
import { checkCompletion, dupGuard, transition } from "./order-machine";
import { acquire, releaseAll, resolveReads } from "./slots";
import type {
  BotRecord,
  BurrowAction,
  EventBody,
  FileWrite,
  JournalOrigin,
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
  if (counts && (to === "failed" || to === "rejected")) {
    bounce(d, o.slot);
    if (d.wb.config.studio) bounceWork(d, o);
  }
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
  if (d.wb.config.studio && a.patch === undefined) {
    studioComplete(d, a);
    return;
  }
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
      ...(a.key !== undefined ? { key: a.key } : {}),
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
  d.wb.canon = {
    atVersion: a.atVersion,
    ...(a.key !== undefined ? { key: a.key } : {}),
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
  if (d.wb.config.studio && applyStudio(d, a)) return;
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

// ── studio (WO12.B1b) ───────────────────────────────────────────────────────────────────────────

/** A stale read set re-runs an order at most this many times; the next stale commit fails and escalates. */
export const MAX_RERUNS = 3;

const LIVE_STATES: readonly OrderState[] = ["admitted", "running", "input-required"];

/** The duplicate-work key (§2.2): the module id, else the sorted folded writes; none for orders that write nothing. */
function workKey(o: OrderRecord): string | undefined {
  if (o.module !== undefined) return o.module;
  if (!o.writes?.length) return undefined;
  return o.writes.map(foldKey).sort().join(",");
}

function bounceWork(d: Draft, o: OrderRecord): void {
  const key = workKey(o);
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
  const { stale: _s, waitReason: _w, ...rest } = transition(o, "admitted");
  putOrder(d, { ...rest, reruns: reruns + 1 });
  d.events.push({
    type: "order.rerun",
    orderId: o.id,
    stalePaths: stalePaths.slice(0, MAX_STALE_PATHS),
  });
}

/** The role has write roots of its own: such an order must change something or say why not. */
function makesFiles(o: OrderRecord): boolean {
  const roots: Readonly<Partial<Record<string, readonly string[]>>> = ROLE_WRITE_ROOTS;
  return (roots[o.botType]?.length ?? 0) > 0;
}

function studioComplete(d: Draft, a: Extract<BurrowAction, { t: "order.complete" }>): void {
  const o = orderOf(d, a.orderId, a.t);
  transition(o, "completed"); // legality first: a late result of an ended run throws, applies nothing
  d.wb.costUsd += a.costUsd;
  const paid: OrderRecord = {
    ...o,
    costUsd: o.costUsd + a.costUsd,
    ...(a.memoKey !== undefined ? { memoKey: a.memoKey } : {}),
  };
  const writes = a.writes ?? [];
  const reads = a.reads ?? [];
  if (writes.length === 0 && makesFiles(paid) && !checkCompletion(undefined, a.noop).ok) {
    end(d, paid, "failed", "empty-without-noop: the run changed nothing and gave no noop reason");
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
  if (r.changes.length > 0) d.wb.appliedWrites += 1;
  end(d, paid, "completed", undefined, {
    readSet: [...reads],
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
 * Where each `files.engine` reason may write (Phase W+T A1). Besides these, `template` may create (never overwrite
 * or delete) paths outside ENGINE_OWNED that bots may write. The credits files join ENGINE_OWNED at A4. W11 and T24
 * build their actions to fit it. @public
 */
export const ENGINE_WRITE_PATHS: Readonly<Record<EngineReason, readonly string[]>> = {
  brief: ["brief.md", "game.json"],
  template: ["src/ce/**"],
  world: ["src/ce/**"],
  lore: ["lore/**"],
  credits: ["assets/CREDITS.json", "sounds/CREDITS.json"],
};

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
    if (reason !== "template" || !botWritable) return `a ${reason} write may not touch "${p}"`;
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

/**
 * The studio actions; true when `a` was one (handled here). B2 adds `answers` (studio), `questions.ask`,
 * `brief.propose`, `brief.approve` and `project.import`; until then they fall through and stay ignored.
 */
function applyStudio(d: Draft, a: Exclude<BurrowAction, { t: "build.start" }>): boolean {
  switch (a.t) {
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
    case "design.set":
      if (a.orderId !== undefined) orderOf(d, a.orderId, a.t);
      d.wb.design = a.design;
      d.events.push({
        type: "design.updated",
        modules: a.design.modules.map((m) => ({ id: m.id, owner: m.owner, paths: [...m.paths] })),
      });
      return true;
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
    case "proof.result":
      d.wb.proof = a.result;
      d.events.push({ type: "proof.result", result: a.result });
      return true;
    case "fuzz.result":
      d.wb.fuzz = a.result;
      d.events.push({ type: "fuzz.result", result: a.result });
      return true;
    case "tester.report":
      orderOf(d, a.orderId, a.t);
      d.wb.testerReports = { ...d.wb.testerReports, [a.orderId]: a.report };
      return true;
    case "budget.raise":
      if (d.origin !== "host") {
        throw new IllegalAction(a.t, "only the customer raises a budget (host origin)");
      }
      // TODO(B9): apply B9's pure `applyRaise` (each value strictly above the current one, at least one given).
      // B9 had not merged when B1b landed: a host raise is accepted and changes nothing yet.
      return true;
    default:
      return false;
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
