/**
 * The Burrow's order loop (WO11.B2b5): admission, starts, bot runs and their outcomes. The engine shell
 * (`engine.ts`) owns the journal, the Director and the build's ending; this module owns everything a
 * bot run touches. All time comes from the injected `Clock`; every state change goes through the
 * host's `commit` (journal → `reduce` → events), so the journal folds to the live state.
 *
 * - **pump:** settle orders attached to an ended target (decision 5), quota `tick`, then
 *   `scheduler.schedule` over a view of the workbench in which retries still in their backoff count as
 *   running (they hold capacity but can't start) and attached orders don't exist. Journals
 *   `order.admit`, changed `order.wait` reasons, and starts at most one order (the stagger). Arms one
 *   timer at the schedule's `wakeAt`.
 * - **A run:** `order.start` (attempt, read versions), the memo (a hit completes without a run), then,
 *   once the journal is flushed (write-ahead), the executor with the watchdog, PID ledger, progress and
 *   usage hooks. Progress and usage are journaled as `ephemeral` records.
 * - **Outcomes:** `done` → `order.complete`, then `checks.afterWrite` when the version moved; an
 *   Inspector's completion → `gate.result inspector` at the version its run read. `declined` →
 *   `order.end rejected`; `needs-input` → `order.end input-required` and a Director wake.
 * - **Errors** (`retry.classify`): retry → `order.retry` and a backoff timer; pause → the order is
 *   interrupted and re-queued (a pause is never a failure or an attempt), `crew.pause`, and for quota a
 *   resume timer at the reset (`quota.onRateEvent` enforces ≤ 2 waits and ≤ 24 h); to-director and
 *   fail → `order.end failed` (the failure wakes the Director); `not-installed` fails the build.
 * - The running set draining wakes the Director.
 * - **Executor profile** (WO11.B4-1, `executor.profile?(type)`): `usesTools` picks the watchdog idle
 *   (`WATCHDOG_IDLE_MS.tools` vs `.noTools`); `usesMcp` puts the type's live orders into the
 *   scheduler's `mcpOrders` (the MCP memory term). Without a profile: critics and Inspectors use
 *   tools, nothing uses MCP.
 * - **Rate events** (`onRateLimit`): a non-rejected reading goes to `quota.onRateEvent` (utilization
 *   ≥ 0.8 halves the throttle, AIMD); a `rejected` one is left to the run's error, which pauses the
 *   crew as before (so a rejection is never counted twice).
 * - **Dataset glow:** an Archivist completion whose patch appends lore `cards` emits one ephemeral
 *   `dataset.opened` per card id that is a dataset slug.
 */
import {
  type BotId,
  DatasetSlug,
  type MakerBotType,
  type OrderId,
  type OrderState,
} from "@ce/contracts";
import type { ChecksRunner } from "./checks-runner";
import { CREW_CAPS, START_WINDOW_MS, WATCHDOG_IDLE_MS } from "./constants";
import { mailFor } from "./mailbox";
import { memoKey, type ResultMemo } from "./memo";
import { isTerminal } from "./order-machine";
import type { PidLedger } from "./pid-ledger";
import { initialQuota, onRateEvent, type QuotaState, tick } from "./quota";
import type { ResourceProbe } from "./resources";
import { classify, WatchdogError } from "./retry";
import { type PrefixLeader, schedule } from "./scheduler";
import type {
  BotExecutor,
  BotRunOutcome,
  BurrowAction,
  Clock,
  EventBody,
  OrderRecord,
  Patch,
  Workbench,
} from "./types";
import { createWatchdog, type Watchdog } from "./watchdog";
import { sliceFor } from "./workbench";

/** What the loop needs from the engine shell. */
export interface LoopHost {
  executor: BotExecutor;
  clock: Clock;
  resources: ResourceProbe;
  memo: ResultMemo;
  pidLedger: Pick<PidLedger, "record" | "remove">;
  checks: Pick<ChecksRunner, "afterWrite">;
  /** The live workbench. */
  wb(): Workbench;
  /** The build is running and not ending. */
  live(): boolean;
  /** Journal → reduce → events. `false` when the action doesn't fit the state (nothing journaled). */
  commit(a: BurrowAction): boolean;
  /** Journals an unsynced `ephemeral` record and emits its event. */
  ephemeral(body: EventBody): void;
  /** Resolves once every record journaled so far is written. */
  flushed(): Promise<void>;
  /** Runs `fn` after every earlier step queued here (the loop's critical section). */
  serial(fn: () => Promise<void> | void): Promise<void>;
  /** A Director wake trigger. */
  trigger(reason: string): void;
  /** Ends the build as failed. */
  fail(reason: string): void;
  /** Asks for a full engine tick (budgets, pump, Director) soon. */
  kick(): void;
}

export interface OrderLoop {
  pump(): void;
  /** Aborts the runs of orders that ended (canceled by the Director or the engine). */
  afterCommit(): void;
  /** Arms the quota resume timer (also used on resume). */
  armResume(at: number): void;
  /** Aborts every run and cancels every timer. */
  stop(): void;
}

interface Run {
  ctl: AbortController;
  /** `Workbench.version` when the run started: what it read. */
  startVersion: number;
  watchdog?: Watchdog;
  pid?: number;
  hung: boolean;
}

/** Inspector verdicts that pass the lore (case-insensitive). */
const PASSING = new Set(["pass", "passed", "approve", "approved", "ok"]);
const NO_MCP: ReadonlySet<OrderId> = new Set();
const NO_PROFILE = { usesTools: false, usesMcp: false } as const;
const LIVE_STATES: readonly OrderState[] = ["queued", "admitted", "running"];

const clip = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const noop = (): void => {};

const isAbort = (e: unknown): boolean =>
  typeof e === "object" && e !== null && (e as { name?: unknown }).name === "AbortError";

const errorKind = (e: unknown): unknown =>
  typeof e === "object" && e !== null ? (e as { kind?: unknown }).kind : undefined;

/** The dataset slugs an Archivist's patch appends as lore cards (deduped, in order). */
function cardSlugs(patch: Patch | undefined): string[] {
  if (patch?.slot !== "lore") return [];
  const out = new Set<string>();
  for (const op of patch.ops) {
    if (op.op !== "append" || op.field !== "cards") continue;
    for (const item of op.items) if (DatasetSlug.safeParse(item?.id).success) out.add(item.id);
  }
  return [...out];
}

/** The `gate.result inspector` an Inspector completion implies, at the version its run read. */
function inspectorGate(wb: Workbench, id: OrderId, atVersion: number): BurrowAction {
  const entry = wb.slots.report;
  const report = entry?.by === id ? entry.value : undefined;
  const verdict = report?.verdict;
  const passed =
    verdict === true || (typeof verdict === "string" && PASSING.has(verdict.trim().toLowerCase()));
  const detail: Record<string, unknown> = { orderId: id };
  if (!report) detail.note = "the Inspector wrote no report";
  else for (const k of ["verdict", "summary", "issues"]) if (k in report) detail[k] = report[k];
  return { t: "gate.result", gate: "inspector", atVersion, passed, detail };
}

export function createOrderLoop(host: LoopHost): OrderLoop {
  const { clock } = host;
  const runs = new Map<OrderId, Run>();
  /** Retries in their backoff: order → earliest start. */
  const notBefore = new Map<OrderId, number>();
  const retryTimers = new Map<OrderId, () => void>();
  const prefix: Record<string, PrefixLeader> = {};
  /** Heads-ups already delivered, per bot (journal seq). */
  const mailSeen = new Map<BotId, number>();
  let lastSpawnAt: number | undefined;
  let quota: QuotaState | undefined;
  let pumping = false;
  let cancelWake: (() => void) | undefined;
  let cancelResume: (() => void) | undefined;

  const cap = (wb: Workbench): number => CREW_CAPS[wb.config.crew].running;

  /** The executor's profile of `type`, else the default rule (critics and Inspectors use tools). */
  function profileOf(type: MakerBotType): { usesTools: boolean; usesMcp: boolean } {
    const p = host.executor.profile?.(type);
    if (p) return p;
    return type === "critic" || type === "inspector"
      ? { usesTools: true, usesMcp: false }
      : NO_PROFILE;
  }

  /** Live orders whose runs also start an MCP server (the scheduler's 750 MB term). */
  function mcpOrders(wb: Workbench): ReadonlySet<OrderId> {
    if (!host.executor.profile) return NO_MCP;
    const ids = new Set<OrderId>();
    for (const o of Object.values(wb.orders)) {
      if (LIVE_STATES.includes(o.state) && profileOf(o.botType).usesMcp) ids.add(o.id);
    }
    return ids.size === 0 ? NO_MCP : ids;
  }

  /** The scheduler's view: backoff retries look running, attached orders are left out. */
  function view(wb: Workbench): Workbench {
    if (notBefore.size === 0 && !Object.values(wb.orders).some((o) => o.attachedTo)) return wb;
    const orders: Workbench["orders"] = {};
    for (const o of Object.values(wb.orders)) {
      if (o.attachedTo !== undefined && o.state === "queued") continue;
      orders[o.id] = notBefore.has(o.id) && o.state === "admitted" ? { ...o, state: "running" } : o;
    }
    return { ...wb, orders };
  }

  /** Orders attached to a target that ended are settled: the target's result stands for them. */
  function settleAttached(): void {
    const wb = host.wb();
    for (const o of Object.values(wb.orders)) {
      const target = o.attachedTo === undefined ? undefined : wb.orders[o.attachedTo];
      if (o.state !== "queued" || !target || !isTerminal(target.state)) continue;
      host.commit({
        t: "order.end",
        orderId: o.id,
        to: "canceled",
        reason: `attached to ${target.id}, which ended ${target.state}`,
      });
    }
  }

  function arm(wakeAt: number | undefined, now: number): void {
    cancelWake?.();
    cancelWake = undefined;
    if (wakeAt !== undefined && wakeAt > now) cancelWake = clock.setTimer(wakeAt - now, host.kick);
  }

  function pump(): void {
    if (pumping || !host.live()) return;
    pumping = true;
    try {
      settleAttached();
      const now = clock.now();
      const wb = host.wb();
      quota = tick(quota ?? initialQuota(cap(wb)), now, cap(wb));
      const s = schedule({
        wb: view(wb),
        now,
        res: host.resources.snapshot(),
        throttle: quota.throttle,
        prefix,
        ...(lastSpawnAt !== undefined ? { lastSpawnAt } : {}),
        mcpOrders: mcpOrders(wb),
      });
      for (const id of s.admit) host.commit({ t: "order.admit", orderId: id });
      for (const [id, reason] of Object.entries(s.waits)) {
        const o = host.wb().orders[id];
        if (!o || o.waitReason === reason) continue;
        if (o.state === "queued" || o.state === "admitted") {
          host.commit({ t: "order.wait", orderId: id, reason });
        }
      }
      for (const id of s.start) launch(id);
      arm(s.wakeAt, now);
    } finally {
      pumping = false;
    }
  }

  function launch(id: OrderId): void {
    const wb = host.wb();
    const o = wb.orders[id];
    if (o?.state !== "admitted") return;
    const readVersions: Record<string, number> = {};
    for (const s of [...o.reads, ...(o.slot !== null ? [o.slot] : [])]) {
      readVersions[s] = wb.slots[s]?.version ?? 0;
    }
    const attempt = Math.max(1, o.attempt);
    if (!host.commit({ t: "order.start", orderId: id, attempt, readVersions })) return;
    const now = clock.now();
    lastSpawnAt = now;
    const p = prefix[o.prefixKey];
    const leaderDone = p !== undefined && isTerminal(host.wb().orders[p.leader]?.state ?? "failed");
    if (!p || (p.firstEventAt === undefined && leaderDone)) {
      prefix[o.prefixKey] = { leader: id, startedAt: now };
    }
    const run: Run = { ctl: new AbortController(), startVersion: host.wb().version, hung: false };
    runs.set(id, run);
    void execute(id, run);
  }

  async function execute(id: OrderId, run: Run): Promise<void> {
    const wb = host.wb();
    const o = wb.orders[id] as OrderRecord;
    let outcome: BotRunOutcome | undefined;
    let error: unknown;
    let key: string | undefined;
    let fresh = false;
    try {
      const bot = wb.bots[o.botId];
      if (!bot) throw new Error(`there is no bot ${o.botId}`);
      const slice = sliceFor(wb, o);
      const mail = mailFor(wb, bot.id, mailSeen.get(bot.id) ?? 0);
      mailSeen.set(bot.id, wb.seq);
      key = memoKey({
        promptFileHash: wb.config.pins.promptHashes[o.botType] ?? "",
        model: wb.config.pins.cliVersion,
        effort: o.botType,
        inputSlice: { spec: o.spec, slice, mail },
      });
      const hit = await host.memo.get(key).catch(() => undefined);
      if (hit?.kind === "done") {
        outcome = { ...hit, costUsd: 0 };
      } else {
        await host.flushed(); // write-ahead: `order.start` is on disk before the process exists
        if (run.ctl.signal.aborted)
          throw Object.assign(new Error("aborted"), { name: "AbortError" });
        const tools = profileOf(o.botType).usesTools;
        run.watchdog = createWatchdog(
          clock,
          {
            startWindowMs: START_WINDOW_MS,
            idleMs: tools ? WATCHDOG_IDLE_MS.tools : WATCHDOG_IDLE_MS.noTools,
          },
          () => {
            run.hung = true;
            run.ctl.abort(new WatchdogError());
          },
        );
        fresh = true;
        outcome = await host.executor.run({
          order: o,
          bot,
          slice,
          mail,
          signal: run.ctl.signal,
          onActivity: () => {
            run.watchdog?.touch();
            const p = prefix[o.prefixKey];
            if (p?.leader === id && p.firstEventAt === undefined) {
              p.firstEventAt = clock.now();
              host.kick(); // releases the same-prefix hold
            }
          },
          // Recorded at once with the spawn time; the ledger fills in the OS start time itself.
          onSpawn: (pid, spawnedAt) => {
            run.pid = pid;
            host.pidLedger.record({ pid, spawnedAt, buildId: wb.buildId, orderId: id }).catch(noop);
          },
          onProgress: (fieldPath, textDelta) => {
            if (!runs.has(id) || !host.live()) return;
            host.ephemeral({
              type: "order.progress",
              orderId: id,
              fieldPath: clip(fieldPath, 200),
              textDelta: clip(textDelta, 4000),
            });
          },
          onRateLimit: (e) => {
            // A rejection reaches the engine as the run's error (and pauses there): never twice.
            if (!runs.has(id) || !host.live() || e.status === "rejected") return;
            const w = host.wb();
            const before = quota?.throttle;
            quota = onRateEvent(quota ?? initialQuota(cap(w)), e, clock.now(), cap(w)).q;
            if (quota.throttle !== before) host.kick();
          },
          onUsage: (u) => {
            if (!runs.has(id) || !host.live()) return;
            host.ephemeral({
              type: "usage.updated",
              status: "ok",
              ...(u.costUsd !== undefined ? { costUsd: Math.max(0, u.costUsd) } : {}),
              ...(u.cacheReadTokens !== undefined ? { cacheReadTokens: u.cacheReadTokens } : {}),
              ...(u.cacheCreationTokens !== undefined
                ? { cacheCreationTokens: u.cacheCreationTokens }
                : {}),
            });
          },
        });
      }
    } catch (e) {
      error = e;
    }
    run.watchdog?.stop();
    if (run.pid !== undefined) host.pidLedger.remove(run.pid).catch(noop);
    await host.serial(() =>
      settle(id, run, outcome, run.hung ? new WatchdogError() : error, fresh ? key : undefined),
    );
  }

  async function settle(
    id: OrderId,
    run: Run,
    outcome: BotRunOutcome | undefined,
    error: unknown,
    putKey: string | undefined,
  ): Promise<void> {
    if (runs.get(id) === run) runs.delete(id);
    const o = host.wb().orders[id];
    if (!host.live() || !o || o.state !== "running") return; // ended meanwhile (canceled)
    if (outcome) await onOutcome(o, run, outcome, putKey);
    else onError(o, error);
    host.kick();
    const drained = !Object.values(host.wb().orders).some((x) => LIVE_STATES.includes(x.state));
    if (drained && host.live()) host.trigger("drain");
  }

  async function onOutcome(
    o: OrderRecord,
    run: Run,
    outcome: BotRunOutcome,
    putKey: string | undefined,
  ): Promise<void> {
    if (outcome.kind === "declined") {
      host.commit({ t: "order.end", orderId: o.id, to: "rejected", reason: outcome.reason });
      return;
    }
    if (outcome.kind === "needs-input") {
      host.commit({
        t: "order.end",
        orderId: o.id,
        to: "input-required",
        reason: outcome.question,
      });
      host.trigger("input-required");
      return;
    }
    const before = host.wb().version;
    const ok = host.commit({
      t: "order.complete",
      orderId: o.id,
      ...(outcome.patch !== undefined ? { patch: outcome.patch } : {}),
      ...(outcome.noop !== undefined ? { noop: outcome.noop } : {}),
      costUsd: outcome.costUsd,
      ...(o.memoKey === undefined && putKey !== undefined ? { memoKey: putKey } : {}),
    });
    const after = host.wb();
    if (!ok || after.orders[o.id]?.state !== "completed") return;
    if (putKey !== undefined) host.memo.put(putKey, outcome).catch(noop);
    if (o.botType === "inspector") host.commit(inspectorGate(after, o.id, run.startVersion));
    if (o.botType === "archivist") {
      for (const slug of cardSlugs(outcome.patch)) {
        host.ephemeral({ type: "dataset.opened", botId: o.botId, slug });
      }
    }
    if (outcome.patch && after.version !== before) {
      const actions = await host.checks.afterWrite(after, outcome.patch.slot, o.id);
      for (const a of actions) {
        if (!host.live()) return;
        host.commit(a);
      }
    }
  }

  function onError(o: OrderRecord, error: unknown): void {
    if (isAbort(error)) {
      // Nobody but the engine aborts a run; a run whose order is still live was cut by a stop.
      host.commit({ t: "order.end", orderId: o.id, to: "canceled", reason: "the run was stopped" });
      return;
    }
    const now = clock.now();
    const d = classify(error, Math.max(1, o.attempt));
    switch (d.action) {
      case "retry": {
        if (!host.commit({ t: "order.retry", orderId: o.id, kind: d.kind, delayMs: d.delayMs })) {
          return;
        }
        if (d.delayMs > 0) {
          notBefore.set(o.id, now + d.delayMs);
          retryTimers.get(o.id)?.();
          retryTimers.set(
            o.id,
            clock.setTimer(d.delayMs, () => {
              notBefore.delete(o.id);
              retryTimers.delete(o.id);
              host.kick();
            }),
          );
        }
        return;
      }
      case "pause": {
        const wb = host.wb();
        let resumesAt: number | undefined;
        if (d.reason === "quota") {
          const r = onRateEvent(
            quota ?? initialQuota(cap(wb)),
            {
              status: "rejected",
              ...(d.resumesAt !== undefined ? { resetsAtMs: d.resumesAt } : {}),
            },
            now,
            cap(wb),
          );
          quota = r.q;
          if (r.fail !== undefined || r.pauseUntil === undefined) {
            host.fail(r.fail ?? "rate-limited");
            return;
          }
          resumesAt = r.pauseUntil;
        }
        const why = d.reason === "quota" ? "the usage limit was hit" : "Claude Code is signed out";
        host.commit({ t: "order.end", orderId: o.id, to: "interrupted", reason: `paused: ${why}` });
        host.commit({ t: "order.requeue", orderId: o.id });
        host.commit({
          t: "crew.pause",
          reason: d.reason,
          ...(resumesAt !== undefined ? { resumesAt } : {}),
        });
        if (resumesAt !== undefined) armResume(resumesAt);
        return;
      }
      case "to-director":
        host.commit({ t: "order.end", orderId: o.id, to: "failed", reason: d.reason });
        return;
      case "fail":
        if (errorKind(error) === "not-installed") {
          host.fail("not-installed");
          return;
        }
        host.commit({ t: "order.end", orderId: o.id, to: "failed", reason: d.reason });
        return;
    }
  }

  function armResume(at: number): void {
    cancelResume?.();
    cancelResume = clock.setTimer(Math.max(0, at - clock.now()), () => {
      cancelResume = undefined;
      if (host.live() && host.wb().crew.paused?.reason === "quota") {
        host.commit({ t: "crew.resume" });
      }
      host.kick();
    });
  }

  function afterCommit(): void {
    if (runs.size === 0) return;
    const wb = host.wb();
    for (const [id, run] of runs) {
      const st = wb.orders[id]?.state;
      if (st !== undefined && st !== "running" && isTerminal(st) && !run.ctl.signal.aborted) {
        run.ctl.abort();
      }
    }
  }

  function stop(): void {
    for (const run of runs.values()) {
      run.watchdog?.stop();
      if (!run.ctl.signal.aborted) run.ctl.abort();
    }
    for (const cancel of retryTimers.values()) cancel();
    retryTimers.clear();
    notBefore.clear();
    cancelWake?.();
    cancelResume?.();
    cancelWake = undefined;
    cancelResume = undefined;
  }

  return { pump, afterCommit, armResume, stop };
}
