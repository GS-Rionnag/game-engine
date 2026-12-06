/**
 * Burrow scheduler (WO11.B2d1). Pure and deterministic: given the workbench, a clock reading and a
 * resource snapshot it decides which queued orders to admit (acquire their write lease), which one
 * admitted order to start now, and why every other order waits. It never reads a clock, a timer or
 * the OS; the engine feeds it `now`, `res`, the quota `throttle` and the same-prefix state.
 *
 * Admission (design §4.3) = min(crew running cap, per-type cap, CPU cap, memory cap, quota throttle),
 * plus a renderer lane for critics. Dispatch order: critical path first, then Director priority,
 * then age. Spawn stagger: at most one start per call, and none within 300 ms of `lastSpawnAt`.
 *
 * Wait-reason mapping:
 *  - throttle, crew paused (quota / auth / customer) → "quota"
 *  - crew running cap, per-type cap, CPU cap → "crew" (the crew is simply full)
 *  - memory cap → "memory"
 *  - renderer lane full → "renderer"
 *  - same-prefix hold → internal reason "prefix", reported as "dependency": the order waits on the
 *    leader's first stream event (a prompt-cache dependency), not on a write slot.
 *
 * Studio (`config.studio`, WO12.B3b): a queued order whose dependencies are done is first resolved with
 * `checkWrites` (the shared `resolveOrderWrites`): refused → `Schedule.refused` (the engine fails it once; never
 * admitted, never a wait); its globs overlapping a held lease, or one taken earlier in this call → "scope"; else
 * admitted. So `order.admit` never sees an order it would throw on. Mystery builds take the slot path unchanged.
 */
import {
  type BotType,
  type OrderId,
  type PathGlob,
  PER_TYPE_RUNNING_CAPS,
  type Slot,
  TERMINAL_ORDER_STATES,
  type WaitReason,
} from "@ce/contracts";
import {
  CREW_CAPS,
  MCP_EXTRA_MB,
  MEM_PER_RUN_MB,
  memoryCap,
  SAME_PREFIX_HOLD_MS,
  SPAWN_STAGGER_MS,
} from "./constants";
import { canAcquire, resolveOrderWrites } from "./paths-leases";
import type { OrderRecord, PathLease, PathLeases, ResourceSnapshot, Workbench } from "./types";

/** Orders that may run in the renderer lane (critics: render windows and play servers) at once. */
export const RENDERER_LANE_CAP = 2;

/** Rank of an order whose spec carries no `priority` (the contract's range is 0–9). */
const DEFAULT_PRIORITY = 5;

/**
 * The first run of a prompt-cache prefix, as tracked by the engine.
 * @public
 */
export interface PrefixLeader {
  leader: OrderId;
  startedAt: number;
  /** Set when the leader's first stream event arrived; releases the hold. */
  firstEventAt?: number;
}

export interface SchedulerInput {
  wb: Workbench;
  now: number;
  res: ResourceSnapshot;
  /** Max running orders the quota allows (`Infinity` = unthrottled; 0 = none). */
  throttle: number;
  /** Prompt-cache prefix key → its leader. */
  prefix: Readonly<Record<string, PrefixLeader>>;
  /** When the last order was spawned; `undefined` / `-Infinity` = never. */
  lastSpawnAt?: number;
  /** Orders whose run also starts an MCP server (750 MB instead of 600). */
  mcpOrders: ReadonlySet<OrderId>;
}

export interface Schedule {
  /** Queued orders to admit now, best-ranked first (the engine journals `order.admit` for each). */
  admit: OrderId[];
  /** At most one order to spawn now, honouring the stagger. Always an admitted (or just admitted) order. */
  start: OrderId[];
  /** Why every other queued order, and every admitted order that cannot start, is held. */
  waits: Record<OrderId, WaitReason>;
  /**
   * Studio only (absent when empty): queued orders whose writes `checkWrites` refuses → the reason (`code: message`).
   * They are neither admitted nor waiting: the engine fails each once (`order.end failed`), so a refusal never throws
   * at `order.admit` and never retries.
   */
  refused?: Record<OrderId, string>;
  /** The earliest time anything could change on its own (stagger end, hold expiry, pause end). */
  wakeAt?: number;
}

/** A wait reason, or the internal same-prefix hold (reported as "dependency"). */
type Block = WaitReason | "prefix";

/** The holder of `slot`'s write lease, if any. Local copy: `slots.ts` is written by another work order. */
export function slotHeld(wb: Workbench, slot: Slot): OrderId | undefined {
  return wb.leases.writers[slot];
}

const isTerminal = (o: OrderRecord): boolean => TERMINAL_ORDER_STATES.includes(o.state);

/**
 * Per live (non-terminal) order: the length of the longest chain of live orders that depend on it,
 * itself included. A leaf is 1. Finished dependents don't count; unknown ids and cycles are tolerated
 * (a cycle edge counts 0). `Math.max(...Object.values(cp))` is the build's critical-path length.
 */
export function criticalPath(wb: Workbench): Record<OrderId, number> {
  const live = Object.values(wb.orders)
    .filter((o) => !isTerminal(o))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const dependents = new Map<OrderId, OrderId[]>();
  for (const o of live) {
    for (const dep of o.spec.dependsOn ?? []) {
      const list = dependents.get(dep);
      if (list) list.push(o.id);
      else dependents.set(dep, [o.id]);
    }
  }
  const out: Record<OrderId, number> = {};
  const visiting = new Set<OrderId>();
  const depth = (id: OrderId): number => {
    const known = out[id];
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let best = 0;
    for (const d of dependents.get(id) ?? []) best = Math.max(best, depth(d));
    visiting.delete(id);
    out[id] = best + 1;
    return best + 1;
  };
  for (const o of live) depth(o.id);
  return out;
}

/** Cap before the quota throttle: crew running cap, ⌊cpus/2⌋ (at least 1), and the memory cap. */
function perRunMb(i: SchedulerInput, orderId?: OrderId): number {
  return orderId !== undefined && i.mcpOrders.has(orderId)
    ? MEM_PER_RUN_MB + MCP_EXTRA_MB
    : MEM_PER_RUN_MB;
}

/** Crew running cap and ⌊cpus/2⌋ (at least 1): the limits that wait as "crew". */
function nonMemoryCap(i: SchedulerInput): number {
  return Math.min(CREW_CAPS[i.wb.config.crew].running, Math.max(1, Math.floor(i.res.cpus / 2)));
}

function machineCap(i: SchedulerInput, orderId?: OrderId): number {
  return Math.min(nonMemoryCap(i), memoryCap(i.res.freeMemMb, perRunMb(i, orderId)));
}

/**
 * How many orders may run at once: min(crew running cap, ⌊cpus/2⌋, memory cap, throttle). With an
 * `orderId` in `mcpOrders` the memory cap uses 750 MB per run. The memory cap treats the snapshot's
 * free memory as the whole budget (conservative: it already shrinks as runs consume memory).
 * `⌊cpus/2⌋` is floored at 1 so a one-CPU machine still runs.
 */
export function runCap(i: SchedulerInput, orderId?: OrderId): number {
  return Math.min(machineCap(i, orderId), i.throttle);
}

interface Counts {
  total: number;
  byType: Partial<Record<BotType, number>>;
  renderer: number;
}

const emptyCounts = (): Counts => ({ total: 0, byType: {}, renderer: 0 });

function add(c: Counts, o: OrderRecord): void {
  c.total += 1;
  c.byType[o.botType] = (c.byType[o.botType] ?? 0) + 1;
  if (o.botType === "critic") c.renderer += 1;
}

/** First capacity limit `o` would break given the orders already `c`-counted, if any. */
function capacityBlock(i: SchedulerInput, o: OrderRecord, c: Counts): WaitReason | undefined {
  if (c.total >= i.throttle) return "quota";
  if (c.total >= nonMemoryCap(i)) return "crew";
  if (c.total >= memoryCap(i.res.freeMemMb, perRunMb(i, o.id))) return "memory";
  if (o.botType === "critic" && c.renderer >= RENDERER_LANE_CAP) return "renderer";
  if ((c.byType[o.botType] ?? 0) >= PER_TYPE_RUNNING_CAPS[o.botType]) return "crew";
  return undefined;
}

/** Dependency first, then age: critical path (longest first), priority (highest first), `queuedAt`. */
function ranker(cp: Record<OrderId, number>): (a: OrderRecord, b: OrderRecord) => number {
  return (a, b) =>
    (cp[b.id] ?? 0) - (cp[a.id] ?? 0) ||
    (b.spec.priority ?? DEFAULT_PRIORITY) - (a.spec.priority ?? DEFAULT_PRIORITY) ||
    a.queuedAt - b.queuedAt ||
    a.createdSeq - b.createdSeq ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function schedule(i: SchedulerInput): Schedule {
  const { wb, now } = i;
  const orders = Object.values(wb.orders);
  const cp = criticalPath(wb);
  const candidates = orders
    .filter((o) => o.state === "queued" || o.state === "admitted")
    .sort(ranker(cp));
  const waits: Record<OrderId, WaitReason> = {};

  // A paused crew starts and admits nothing, whatever the reason.
  const paused = wb.crew.paused;
  if (paused) {
    for (const o of candidates) waits[o.id] = "quota";
    return {
      admit: [],
      start: [],
      waits,
      ...(paused.resumesAt !== undefined ? { wakeAt: paused.resumesAt } : {}),
    };
  }

  // `occ` = running + admitted (what admission competes for); `run` = running only (what a start needs).
  const occ = emptyCounts();
  const run = emptyCounts();
  for (const o of orders) {
    if (o.state === "running") {
      add(run, o);
      add(occ, o);
    } else if (o.state === "admitted") {
      add(occ, o);
    }
  }

  const admit: OrderId[] = [];
  /** Startable orders, best-ranked first. */
  const ready: OrderRecord[] = [];
  /** Slots leased by orders admitted earlier in this very call. */
  const leasedNow = new Map<Slot, OrderId>();
  /** Studio: path globs leased by orders admitted earlier in this very call. */
  const globsNow: PathLease[] = [];
  /** Studio: queued orders `checkWrites` refuses (see `Schedule.refused`). */
  const refused: Record<OrderId, string> = {};
  const studio = wb.config.studio === true;
  /** Prefix keys whose leader is being admitted/started in this call (no `prefix` entry yet). */
  const leadersNow = new Set<string>();
  const wake: number[] = [];

  /** The same-prefix hold: a live leader of this prefix has not shown its first event yet. */
  const prefixHeld = (o: OrderRecord): boolean => {
    if (leadersNow.has(o.prefixKey)) return true;
    const p = i.prefix[o.prefixKey];
    if (!p || p.leader === o.id || p.firstEventAt !== undefined) return false;
    const leaderOrder = wb.orders[p.leader];
    if (leaderOrder && isTerminal(leaderOrder)) return false;
    const expires = p.startedAt + SAME_PREFIX_HOLD_MS;
    if (now >= expires) return false;
    wake.push(expires);
    return true;
  };

  for (const o of candidates) {
    const admitted = o.state === "admitted";
    let block: Block | undefined;
    let wanted: readonly PathGlob[] = [];

    if (!admitted) {
      const deps = o.spec.dependsOn ?? [];
      if (deps.some((d) => wb.orders[d]?.state !== "completed")) block = "dependency";
      else {
        if (studio) {
          // `order.admit` throws on a refused or blocked order, so decide here, before anything is journaled.
          const w = resolveOrderWrites(o, wb);
          if (!w.ok) {
            refused[o.id] = `${w.code}: ${w.message}`;
            continue;
          }
          wanted = w.globs;
          const taken: Partial<PathLeases> = { held: [...(wb.leases.held ?? []), ...globsNow] };
          if (!canAcquire(taken, o.id, wanted)) block = "scope";
        }
        if (!block && o.slot !== null) {
          const holder = slotHeld(wb, o.slot) ?? leasedNow.get(o.slot);
          if (holder !== undefined && holder !== o.id) block = "scope";
        }
      }
    }
    if (!block && prefixHeld(o)) block = "prefix";
    // A queued order competes for admission slots; an admitted one only needs room to run.
    block ??= capacityBlock(i, o, admitted ? run : occ);

    if (block) {
      waits[o.id] = block === "prefix" ? "dependency" : block;
      continue;
    }
    if (!admitted) {
      admit.push(o.id);
      add(occ, o);
      if (o.slot !== null) leasedNow.set(o.slot, o.id);
      for (const glob of wanted) globsNow.push({ glob, order: o.id });
    }
    ready.push(o);
    if (i.prefix[o.prefixKey] === undefined) leadersNow.add(o.prefixKey);
  }

  const start: OrderId[] = [];
  const first = ready[0];
  if (first) {
    const staggerEnd = (i.lastSpawnAt ?? Number.NEGATIVE_INFINITY) + SPAWN_STAGGER_MS;
    if (now >= staggerEnd) {
      start.push(first.id);
      if (ready.length > 1) wake.push(now + SPAWN_STAGGER_MS);
    } else {
      wake.push(staggerEnd);
    }
  }

  return {
    admit,
    start,
    waits,
    ...(Object.keys(refused).length > 0 ? { refused } : {}),
    ...(wake.length > 0 ? { wakeAt: Math.min(...wake) } : {}),
  };
}
