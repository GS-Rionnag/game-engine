import type { AccountUsage as AccountUsageData, UsageRefreshRequest } from "@ce/contracts";
import { useEffect, useMemo, useState } from "react";
import type { CeApi } from "../../../../shared/ce-api";
import { PaceArrow, UsageBar, WorkingMark } from "../../../components/Usage/UsagePopover";
import {
  oldestAsOf,
  reasonWords,
  resetsText,
  rowAriaLabel,
} from "../../../components/Usage/usage-labels";
import { useUsage } from "../../../components/Usage/use-usage";
import { usageView } from "../../../lib/usage-model";

export type UsageApi = CeApi["usage"];

/** Stands in when the app has no usage bridge (stories, tests): never answers, never pushes. */
const NO_USAGE: UsageApi = {
  get: () => Promise.reject(new Error("No usage bridge")),
  refresh: () => Promise.reject(new Error("No usage bridge")),
  onChange: () => () => {},
};

/** Countdowns re-read the clock this often (display only; the usage API is never polled). */
const CLOCK_MS = 60_000;

/**
 * Settings → Accounts' view of the shared usage subscription: one `get` + one subscription for the whole section
 * (the same `useUsage` the header pill uses), no polling. Main pushes every change and throttles refreshes.
 */
export function useAccountsUsage(given: UsageApi | undefined, fixedNow: number | undefined) {
  const [api] = useState<UsageApi>(() => given ?? window.ce?.usage ?? NO_USAGE);
  const { snapshot, refreshing, refresh } = useUsage(api);
  const [clock, setClock] = useState(() => Date.now());
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new snapshot is the cue to re-read the clock
  useEffect(() => {
    if (fixedNow !== undefined) return;
    setClock(Date.now());
    const timer = window.setInterval(() => {
      if (!document.hidden) setClock(Date.now());
    }, CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [fixedNow, snapshot]);

  const accounts = useMemo(() => {
    const byKey = new Map<string, AccountUsageData>();
    for (const entry of snapshot?.providers ?? []) {
      for (const a of entry.accounts) byKey.set(`${a.provider}:${a.accountId}`, a);
    }
    return byKey;
  }, [snapshot]);

  return {
    now: fixedNow ?? clock,
    refreshing,
    refresh: (request: UsageRefreshRequest) => refresh(request),
    /** This account's usage, or undefined until the snapshot knows it. */
    forAccount: (provider: AccountUsageData["provider"], accountId: string) =>
      accounts.get(`${provider}:${accountId}`),
  };
}

export interface AccountUsageProps {
  data: AccountUsageData;
  now: number;
  /** A refresh is running (the retry button says so instead of swallowing the click). */
  refreshing: boolean;
  onRetry: () => void;
}

/**
 * One account's own windows on its card (WO12.U6b): "% left" bars with reset times and the even-pace tick, the
 * per-model weekly rows where they exist, and a plain-word note when the numbers are stale or unavailable. Same bars
 * and wording as the header popover. Signed out / CLI missing say nothing here (the card already says so).
 */
export function AccountUsagePanel({ data, now, refreshing, onRetry }: AccountUsageProps) {
  // One account, so the model's "pooled" rows are exactly this account's own numbers.
  const view = useMemo(
    () =>
      usageView(
        { providers: [{ provider: data.provider, accounts: [data] }], generatedAt: now },
        now,
      ),
    [data, now],
  );
  const provider = view.providers[0];
  const note = provider?.unavailable[0];
  if (!provider) return null;
  const hasRows = provider.rows.length > 0;
  if (!hasRows && (!note || note.reason === "signed-out" || note.reason === "not-installed")) {
    return null;
  }

  const words = note ? reasonWords(provider.provider, note.reason) : null;
  const retry = note !== undefined && (note.reason === "probe-failed" || note.reason === "offline");
  return (
    <section
      aria-label="Usage"
      data-testid="account-usage"
      className="m-0 mt-3 pl-[21px] text-ui-sm"
    >
      {hasRows && (
        <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-x-6 gap-y-3 p-0">
          {provider.rows.map((row) => {
            const resets = resetsText(row);
            const asOf = row.stale ? oldestAsOf(row) : null;
            return (
              <li
                key={row.id}
                data-testid={`account-usage-${row.id}`}
                data-tone={row.tone}
                className="min-w-0"
              >
                {/* Real text for screen readers; the recovery hint is a popover-only extra. */}
                <span className="sr-only" data-testid="account-usage-sentence">
                  {rowAriaLabel(provider.label, { ...row, recovery: null })}
                </span>
                <div aria-hidden className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-medium text-text">{row.label}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    {row.leftPercent > 0 && <PaceArrow pace={row.pace} />}
                    <span
                      className={`font-medium tabular-nums ${row.tone === "error" ? "text-danger" : "text-text"}`}
                    >
                      {row.leftPercent}%
                    </span>
                    <span className="text-muted">left</span>
                  </span>
                </div>
                <UsageBar
                  leftPercent={row.leftPercent}
                  tone={row.tone}
                  tickPercent={row.paceTickPercent}
                  className="mt-1.5"
                />
                {(resets || asOf) && (
                  <div aria-hidden className="mt-1.5 truncate text-micro text-muted">
                    {resets}
                    {asOf && `${resets ? " · " : ""}${asOf}`}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {note && words && (
        <p
          data-testid="account-usage-note"
          data-reason={note.reason}
          className={`m-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 ${hasRows ? "mt-2.5" : ""}`}
        >
          <span>
            <span className="font-medium text-text">
              {hasRows ? "Couldn't refresh usage" : words.title}
            </span>
            <span className="text-muted">
              {" · "}
              {hasRows ? "Showing the last numbers read." : words.hint}
            </span>
          </span>
          {retry && (
            <button
              type="button"
              data-testid="account-usage-retry"
              aria-busy={refreshing || undefined}
              aria-disabled={refreshing || undefined}
              onClick={() => {
                if (!refreshing) onRetry();
              }}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-sm px-1 font-medium text-accent transition-[transform,color] duration-120 ease-out-strong active:scale-[.97] aria-busy:cursor-progress aria-busy:text-muted"
            >
              {refreshing && <WorkingMark />}
              {refreshing ? "Checking" : "Try again"}
            </button>
          )}
        </p>
      )}
    </section>
  );
}
