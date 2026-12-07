import type {
  AccountUsage,
  UsageProvider,
  UsageSnapshot,
  UsageUnavailableReason,
  UsageWindow,
} from "@ce/contracts";

/**
 * Pure view model for the usage meter: a `UsageSnapshot` and `now` in, exactly what the widget draws out.
 * The maths follows T3 Code's client (docs/superpowers/research/2026-12-06-usage-meter.md, "Derived values").
 * No framework, no Node APIs, no clock reads — `now` is always passed in. Only `UsageView` is exported until the
 * widget (U6) consumes the row types (knip rejects unused exports); reach them as `UsageView["providers"][number]`.
 */

type UsageTone = "ok" | "warning" | "error";
type UsagePace = "ahead" | "on" | "under";

type Countdown = { ms: number; text: string };

type UsageSegment = {
  accountId: string;
  label: string;
  leftPercent: number;
  /** Same thresholds as the row's tone, for this account alone. */
  tone: UsageTone;
  resetsIn?: Countdown;
  /** When this account's numbers were read (epoch ms) and a short "as of 12m ago" for the tooltip. */
  checkedAt: number;
  asOfText: string;
  /** Plan weight in effect for this row (1 unless it is a session row with all-known plans). */
  weight: number;
};

type UsageRowView = {
  /** `kind:windowId` for Claude, `kind` for Codex. Unique within a provider. */
  id: string;
  label: string;
  /** Integer 0..100, rounded from the weighted-mean used percent. */
  leftPercent: number;
  tone: UsageTone;
  /** Burn rate against time elapsed (±5 points counts as "on" pace); null without a reset time or window length. */
  pace: UsagePace | null;
  /** Position of the even-pace tick on a "% left" bar: (1 − elapsed) × 100. Null when `pace` is. */
  paceTickPercent: number | null;
  /** Soonest upcoming reset among the contributing accounts ("now" if they have all lapsed). */
  resetsIn: Countdown | null;
  /** First future reset that frees something: "+44% in 1h 20m". */
  recovery: { percent: number; inMs: number; text: string } | null;
  /** One piece per contributing account, in snapshot order. */
  segments: UsageSegment[];
  /** True when any contributing account is showing last-good numbers (stale or failed). */
  stale: boolean;
};

type UsageUnavailableView = {
  accountId: string;
  label: string;
  reason: UsageUnavailableReason;
  message?: string;
  /** True when the account kept its last good numbers (it then also contributes to the pooled rows). */
  stale: boolean;
  checkedAt: number;
  asOfText: string;
};

type UsageProviderView = {
  provider: UsageProvider;
  label: "Claude" | "Codex";
  rows: UsageRowView[];
  /**
   * Accounts whose last refresh failed (signed out, unsupported, failed probe, …). One with no windows is left
   * out of the numbers; one that kept stale windows still pools them and appears here too.
   */
  unavailable: UsageUnavailableView[];
  /** Banked reset credits, summed over contributing accounts; undefined when none reported any. */
  resetCredits?: number;
};

export type UsageView = {
  providers: UsageProviderView[];
  /** The lowest "% left" row across everything, for the compact header pill. */
  worst?: { provider: UsageProvider; rowId: string; leftPercent: number };
};

const MIN_MS = 60_000;

const ERROR_AT_OR_BELOW = 10;
const WARNING_AT_OR_BELOW = 20;
const PACE_BAND = 5;

/**
 * Compact countdown. Rounds to the nearest minute, then shows two units at most:
 * `"now"` (under a minute or already past), `"45m"`, `"1h"`, `"3h 59m"`, `"1d"`, `"5d 7h"`.
 * A zero lower unit is dropped ("1h", not "1h 0m"); minutes are dropped once a day or more remains.
 */
export function formatDuration(ms: number): string {
  const totalMin = Number.isFinite(ms) ? Math.round(ms / MIN_MS) : 0;
  if (totalMin < 1) return "now";
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

/** "as of 12m ago" / "as of just now"; "as of earlier" when there is no usable clock. */
function asOf(checkedAt: number, now: number | null): string {
  if (now === null || !Number.isFinite(checkedAt)) return "as of earlier";
  const age = Math.max(0, now - checkedAt);
  const text = formatDuration(age);
  return text === "now" ? "as of just now" : `as of ${text} ago`;
}

function countdown(ms: number): Countdown {
  const clamped = Math.max(0, ms);
  return { ms: clamped, text: formatDuration(clamped) };
}

/**
 * Session-window weight for a plan slug, matched by prefix on the lowercased slug:
 * contains "20x" or starts with "ultra" → 20; starts with "max" → 5; starts with "pro" → 1.
 * Anything else, or no plan, is unknown (null) — callers then weight every account 1.
 */
export function planWeight(plan: string | undefined): number | null {
  if (plan === undefined) return null;
  const p = plan.toLowerCase();
  if (p.includes("20x") || p.startsWith("ultra")) return 20;
  if (p.startsWith("max")) return 5;
  if (p.startsWith("pro")) return 1;
  return null;
}

/** Neumaier compensated sum, so pooled means do not drift with account count or order. */
function compensatedSum(values: readonly number[]): number {
  let sum = 0;
  let c = 0;
  for (const v of values) {
    const t = sum + v;
    c += Math.abs(sum) >= Math.abs(v) ? sum - t + v : v - t + sum;
    sum = t;
  }
  return sum + c;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** One account's window after the exhausted-weekly override. */
type Member = {
  accountId: string;
  accountLabel: string;
  stale: boolean;
  checkedAt: number;
  plan: string | undefined;
  window: UsageWindow;
  /** 0..100 */
  used: number;
  resetsAt: number | undefined;
};

/**
 * An account whose (unscoped) weekly window is at 100 % cannot run anything, so its session counts as
 * 100 % used and resets when the weekly window does.
 */
function memberFor(a: AccountUsage, w: UsageWindow): Member {
  let used = clamp(w.usedPercent, 0, 100);
  let resetsAt = w.resetsAt;
  if (w.kind === "session") {
    const weeklyWindow = a.windows.find(
      (x) =>
        x.kind === "weekly" &&
        x.modelName === undefined &&
        Number.isFinite(x.usedPercent) &&
        x.usedPercent >= 100,
    );
    if (weeklyWindow) {
      used = 100;
      resetsAt = weeklyWindow.resetsAt;
    }
  }
  return {
    accountId: a.accountId,
    accountLabel: a.label,
    stale: a.stale === true || a.unavailable !== undefined,
    checkedAt: a.checkedAt,
    plan: a.plan,
    window: w,
    used,
    resetsAt,
  };
}

function rowKey(provider: UsageProvider, w: UsageWindow): string {
  return provider === "claude" ? `${w.kind}:${w.id}` : w.kind;
}

const KIND_RANK: Record<UsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 3,
  other: 4,
};

/** session, weekly, per-model weekly (by label), monthly, other (by label). */
function sortRank(w: UsageWindow): number {
  return w.kind === "weekly" && w.modelName !== undefined ? 2 : KIND_RANK[w.kind];
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toneFor(leftPercent: number): UsageTone {
  return leftPercent <= ERROR_AT_OR_BELOW
    ? "error"
    : leftPercent <= WARNING_AT_OR_BELOW
      ? "warning"
      : "ok";
}

/** `now` is null when the caller's clock is unusable: nothing time-relative is shown then. */
function buildRow(id: string, members: Member[], now: number | null): UsageRowView {
  const first = members[0] as Member; // groups are never empty
  const isSession = first.window.kind === "session";
  const known = members.map((m) => planWeight(m.plan));
  const weighted = isSession && known.every((w) => w !== null);
  const weights = members.map((_, i) => (weighted ? (known[i] as number) : 1));
  const totalWeight = compensatedSum(weights);

  const pooledUsed =
    compensatedSum(members.map((m, i) => m.used * (weights[i] as number))) / totalWeight;
  const leftPercent = clamp(Math.round(100 - pooledUsed), 0, 100);
  const tone = toneFor(leftPercent);

  // Elapsed share of the window, weighted like the numbers; members without a reset time or length are skipped.
  const elapsedParts: { elapsed: number; weight: number }[] = [];
  members.forEach((m, i) => {
    const mins = m.window.windowMins;
    if (now === null || m.resetsAt === undefined || mins === undefined || mins <= 0) return;
    const durMs = mins * MIN_MS;
    const elapsed = clamp((durMs - (m.resetsAt - now)) / durMs, 0, 1);
    elapsedParts.push({ elapsed, weight: weights[i] as number });
  });
  let pace: UsagePace | null = null;
  let paceTickPercent: number | null = null;
  if (elapsedParts.length > 0) {
    const w = compensatedSum(elapsedParts.map((p) => p.weight));
    const elapsed = compensatedSum(elapsedParts.map((p) => p.elapsed * p.weight)) / w;
    const diff = pooledUsed - elapsed * 100;
    pace = diff > PACE_BAND ? "ahead" : diff < -PACE_BAND ? "under" : "on";
    paceTickPercent = Math.round((1 - elapsed) * 10_000) / 100;
  }

  const withReset = members
    .map((m, i) => ({ m, weight: weights[i] as number }))
    .filter(
      (x): x is { m: Member & { resetsAt: number }; weight: number } =>
        now !== null && x.m.resetsAt !== undefined,
    );
  const future = withReset
    .filter((x) => now !== null && x.m.resetsAt > now)
    .sort((a, b) => a.m.resetsAt - b.m.resetsAt);
  const soonest = future[0]?.m.resetsAt;
  const resetsIn =
    now === null
      ? null
      : soonest !== undefined
        ? countdown(soonest - now)
        : withReset.length > 0
          ? countdown(0)
          : null;

  // Recovery: each member refills its used share, scaled by its weight; show the first upcoming one worth showing.
  let recovery: UsageRowView["recovery"] = null;
  for (const { m, weight } of future) {
    const percent = Math.round((m.used * weight) / totalWeight);
    if (percent > 0) {
      const inMs = m.resetsAt - (now as number);
      recovery = { percent, inMs, text: `+${percent}% in ${formatDuration(inMs)}` };
      break;
    }
  }

  return {
    id,
    label: first.window.label,
    leftPercent,
    tone,
    pace,
    paceTickPercent,
    resetsIn,
    recovery,
    segments: members.map((m, i) => {
      const segmentLeft = clamp(Math.round(100 - m.used), 0, 100);
      return {
        accountId: m.accountId,
        label: m.accountLabel,
        leftPercent: segmentLeft,
        tone: toneFor(segmentLeft),
        ...(m.resetsAt === undefined || now === null
          ? {}
          : { resetsIn: countdown(m.resetsAt - now) }),
        checkedAt: m.checkedAt,
        asOfText: asOf(m.checkedAt, now),
        weight: weights[i] as number,
      };
    }),
    stale: members.some((m) => m.stale),
  };
}

const PROVIDER_LABEL = { claude: "Claude", codex: "Codex" } as const;

function buildProvider(
  provider: UsageProvider,
  accounts: AccountUsage[],
  now: number | null,
): UsageProviderView {
  const unavailable: UsageUnavailableView[] = [];
  const groups = new Map<string, { sample: UsageWindow; members: Member[] }>();
  let credits: number | undefined;

  for (const a of accounts) {
    if (a.unavailable) {
      unavailable.push({
        accountId: a.accountId,
        label: a.label,
        reason: a.unavailable.reason,
        ...(a.unavailable.message === undefined ? {} : { message: a.unavailable.message }),
        stale: a.stale === true,
        checkedAt: a.checkedAt,
        asOfText: asOf(a.checkedAt, now),
      });
    }
    // Only an account with no windows at all stays out of the numbers; last-good windows still pool.
    if (a.windows.length === 0) continue;
    if (a.resetCredits !== undefined) credits = (credits ?? 0) + a.resetCredits;
    for (const w of a.windows) {
      if (!Number.isFinite(w.usedPercent)) continue;
      const key = rowKey(provider, w);
      const group = groups.get(key) ?? { sample: w, members: [] };
      group.members.push(memberFor(a, w));
      groups.set(key, group);
    }
  }

  const rows = [...groups.entries()]
    .map(([id, g]) => ({ id, sample: g.sample, row: buildRow(id, g.members, now) }))
    .sort(
      (a, b) =>
        sortRank(a.sample) - sortRank(b.sample) ||
        compareStrings(a.row.label, b.row.label) ||
        compareStrings(a.id, b.id),
    )
    .map((x) => x.row);

  return {
    provider,
    label: PROVIDER_LABEL[provider],
    rows,
    unavailable,
    ...(credits === undefined ? {} : { resetCredits: credits }),
  };
}

/**
 * Turn a snapshot into the rows the widget draws. Never throws on empty or odd input: unavailable
 * accounts are listed, and left out of the pooled numbers only when they kept no windows (an account that kept
 * stale windows pools them and marks its rows stale); windows with a non-finite usage are skipped; a non-finite
 * `now` means "no clock" (no pace, tick, countdowns or recovery); duplicate provider entries are merged. A window whose reset time has passed keeps its numbers
 * (the next refresh replaces them) and reads "now".
 */
export function usageView(snapshot: UsageSnapshot, now: number): UsageView {
  const order: UsageProvider[] = [];
  const byProvider = new Map<UsageProvider, AccountUsage[]>();
  for (const entry of snapshot.providers) {
    const list = byProvider.get(entry.provider);
    if (list) list.push(...entry.accounts);
    else {
      order.push(entry.provider);
      byProvider.set(entry.provider, [...entry.accounts]);
    }
  }

  const clock = Number.isFinite(now) ? now : null;
  const providers = order.map((p) => buildProvider(p, byProvider.get(p) ?? [], clock));

  let worst: UsageView["worst"];
  let worstStale = false;
  for (const p of providers) {
    for (const r of p.rows) {
      // On a tie the fresher row wins; otherwise the first in snapshot order.
      if (
        !worst ||
        r.leftPercent < worst.leftPercent ||
        (r.leftPercent === worst.leftPercent && worstStale && !r.stale)
      ) {
        worst = { provider: p.provider, rowId: r.id, leftPercent: r.leftPercent };
        worstStale = r.stale;
      }
    }
  }
  return worst ? { providers, worst } : { providers };
}
