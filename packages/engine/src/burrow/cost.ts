/**
 * Burrow cost forecast and telemetry (WO11.B2d2). Pure: every function reads a `Workbench` (and the
 * time it is handed) and returns plain data; nothing is stored here.
 *
 * The cost meter itself (live from per-message usage, reconciled to `total_cost_usd`) lives in the
 * engine: it adds to `OrderRecord.costUsd` and `Workbench.costUsd`. This module reads those numbers.
 */
import { type MakerBotType, type ModuleId, TERMINAL_ORDER_STATES } from "@ce/contracts";
import { CREW_CAPS } from "./constants";
import { canAcquire, resolveOrderWrites } from "./paths-leases";
import { criticalPath } from "./scheduler";
import type { OrderRecord, PathLease, Workbench } from "./types";

/** The forecast warns once the build has more than this many orders. */
const FORECAST_ORDER_WARN = 25;
/** Coordination (Director + consults + debate) above this share of spend gets a notice. */
const COORDINATION_WARN_SHARE = 0.35;
/** Spurious-parallelism notice needs at least this many empty or duplicate results. */
const SPURIOUS_MIN = 2;
/** The coordination notice waits for this much spend, so a first Director turn can't trip it. */
const COORDINATION_MIN_USD = 0.25;

const isLive = (o: OrderRecord): boolean => !TERMINAL_ORDER_STATES.includes(o.state);

// ── Forecast ────────────────────────────────────────────────────────────────────────────────────

export interface Forecast {
  /** Spent so far plus the median cost of every order still to run. */
  usd: number;
  /** Orders in the build so far (every state); the `cost.forecast` event's `orders`. */
  orders: number;
  /** Show the warning now. True at most once if the caller feeds `warned` back (see `forecast`). */
  warn: boolean;
}

/**
 * Forecast the build's total cost: `wb.costUsd` (spent) + Σ over non-terminal orders of the median
 * cost of that order's bot type. A type with no median counts as the mean of the known medians (0
 * when there are none). A running order is counted whole, which overstates a little: the forecast
 * leans high rather than low.
 *
 * "Warn once" is a pure function of state: the caller stores `warned` (false at build start), passes
 * it back, and sets `warned ||= result.warn`. `warn` is true only while `warned` is false and either
 * the forecast passes `config.softCapUsd` or the build has more than 25 orders.
 */
export function forecast(
  wb: Workbench,
  medians: Partial<Record<MakerBotType, number>>,
  warned = false,
): Forecast {
  const known = Object.values(medians).filter((m): m is number => typeof m === "number" && m >= 0);
  const fallback = known.length === 0 ? 0 : known.reduce((a, b) => a + b, 0) / known.length;
  const all = Object.values(wb.orders);
  let usd = wb.costUsd;
  for (const o of all) if (isLive(o)) usd += medians[o.botType] ?? fallback;
  const orders = all.length;
  const over = usd > wb.config.softCapUsd || orders > FORECAST_ORDER_WARN;
  return { usd, orders, warn: over && !warned };
}

/** Spend of one role on one design module (WO12.B3b: replaces the slot as the attribution key). */
export interface CostLine {
  role: MakerBotType;
  /** The design module the orders built; absent for orders without one (designer, builder, critics, mystery). */
  module?: ModuleId;
  orders: number;
  usd: number;
}

/**
 * Where the orders' own spend went, by role and module: one line per (role, module), biggest spend first (ties by
 * role, then module). Coordination spend that no order owns is not here (see `coordinationShare`).
 */
export function costLines(wb: Workbench): CostLine[] {
  const lines = new Map<string, CostLine>();
  for (const o of Object.values(wb.orders)) {
    const module = o.module ?? o.spec.module;
    const key = `${o.botType}\u0000${module ?? ""}`;
    const line = lines.get(key) ?? {
      role: o.botType,
      ...(module !== undefined ? { module } : {}),
      orders: 0,
      usd: 0,
    };
    line.orders += 1;
    line.usd += o.costUsd;
    lines.set(key, line);
  }
  return [...lines.values()].sort(
    (a, b) =>
      b.usd - a.usd ||
      a.role.localeCompare(b.role) ||
      (a.module ?? "").localeCompare(b.module ?? ""),
  );
}

// ── Telemetry ───────────────────────────────────────────────────────────────────────────────────

/** The payload of `metrics.updated` (the engine adds `type`, `buildId`, `seq`, `at`). */
export interface Metrics {
  /** Longest chain of live orders (the critical path); 0 when none are live. */
  criticalPathLen: number;
  /** Speedup over one bot (bot-time ÷ elapsed) divided by the crew's running cap, 0–1. */
  parallelEfficiency: number;
  /** Mean ms an order sat queued before it started (still-queued orders count up to `now`). */
  queueWaitMs: number;
  /** Share of spend that no order owns, 0–1. See `coordinationShare`. */
  coordinationShare: number;
}

/**
 * Share of the build's spend on coordination: Director turns, consults and debate. Those runs belong
 * to no order, so with no token counts on the workbench this uses cost: the part of `wb.costUsd`
 * that the orders' own `costUsd` don't account for, over `wb.costUsd`. 0 when nothing is spent (or
 * the orders already account for all of it, e.g. before the total is reconciled).
 */
export function coordinationShare(wb: Workbench): number {
  if (wb.costUsd <= 0) return 0;
  const ordered = Object.values(wb.orders).reduce((sum, o) => sum + o.costUsd, 0);
  return clamp01((wb.costUsd - ordered) / wb.costUsd);
}

export function metrics(wb: Workbench, now: number): Metrics {
  const orders = Object.values(wb.orders);
  const cp = Object.values(criticalPath(wb));

  const started = orders.filter((o) => o.startedAt !== undefined);
  let efficiency = 0;
  if (started.length > 0) {
    const first = Math.min(...started.map((o) => o.startedAt ?? now));
    const span = now - first;
    const work = started.reduce(
      (sum, o) => sum + Math.max(0, (o.endedAt ?? now) - (o.startedAt ?? now)),
      0,
    );
    if (span > 0) efficiency = clamp01(work / span / CREW_CAPS[wb.config.crew].running);
  }

  const waits = orders.flatMap((o) => {
    if (o.startedAt !== undefined) return [Math.max(0, o.startedAt - o.queuedAt)];
    return isLive(o) ? [Math.max(0, now - o.queuedAt)] : [];
  });
  const queueWaitMs = waits.length === 0 ? 0 : waits.reduce((a, b) => a + b, 0) / waits.length;

  return {
    criticalPathLen: cp.length === 0 ? 0 : Math.max(...cp),
    parallelEfficiency: efficiency,
    queueWaitMs,
    coordinationShare: coordinationShare(wb),
  };
}

/**
 * Plain-language notices for the Director summary, in fixed order:
 *  1. serial collapse: ≤ 1 order running while ≥ 2 independent orders exist. Independent = running,
 *     or queued/admitted with every dependency completed and a write slot nobody else holds or is
 *     also waiting for (studio: write globs `checkWrites` allows that overlap no held lease or earlier
 *     independent order). Skipped while the crew is paused, or when the crew can only run one at a time.
 *  2. spurious parallelism: ≥ 2 completed orders that changed nothing (`noop`) or rode on another
 *     order's result (`attachedTo`, the duplicate-work guard).
 *  3. coordination share over 35% of spend (once at least one order completed and $0.25 is spent).
 */
export function notices(wb: Workbench): string[] {
  const out: string[] = [];
  const orders = Object.values(wb.orders);

  if (!wb.crew.paused && CREW_CAPS[wb.config.crew].running >= 2) {
    const running = orders.filter((o) => o.state === "running").length;
    if (running <= 1) {
      const slots = new Set<string>();
      const taken: PathLease[] = [];
      let independent = running;
      for (const o of orders) {
        if (o.state !== "queued" && o.state !== "admitted") continue;
        const ready = (o.spec.dependsOn ?? []).every((d) => {
          const dep = wb.orders[d];
          return dep === undefined || dep.state === "completed";
        });
        if (!ready) continue;
        if (wb.config.studio) {
          // Studio: independent = its write globs are allowed and overlap no held lease or earlier independent order.
          const w = resolveOrderWrites(o, wb);
          if (
            !w.ok ||
            !canAcquire({ held: [...(wb.leases.held ?? []), ...taken] }, o.id, w.globs)
          ) {
            continue;
          }
          for (const glob of w.globs) taken.push({ glob, order: o.id });
        } else if (o.slot !== null) {
          const holder = wb.leases.writers[o.slot];
          if ((holder !== undefined && holder !== o.id) || slots.has(o.slot)) continue;
          slots.add(o.slot);
        }
        independent++;
      }
      if (independent >= 2) {
        out.push(
          `${running === 0 ? "Nothing is" : "Only one order is"} running although ${independent} independent orders could run side by side.`,
        );
      }
    }
  }

  const spurious = orders.filter(
    (o) => o.state === "completed" && (o.noop !== undefined || o.attachedTo !== undefined),
  ).length;
  if (spurious >= SPURIOUS_MIN) {
    out.push(
      `${spurious} orders finished without adding anything new (empty or duplicate results); parallel work isn't paying off here.`,
    );
  }

  const share = coordinationShare(wb);
  const anyDone = orders.some((o) => o.state === "completed");
  if (anyDone && wb.costUsd >= COORDINATION_MIN_USD && share > COORDINATION_WARN_SHARE) {
    out.push(
      `Coordination takes ${Math.round(share * 100)}% of the spend (Director turns, consults, debate); more of it should go into the work itself.`,
    );
  }
  return out;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}
