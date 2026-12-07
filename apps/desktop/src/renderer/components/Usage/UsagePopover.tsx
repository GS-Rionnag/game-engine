import type { UsageRefreshRequest } from "@ce/contracts";
import { type CSSProperties, forwardRef, useEffect, useId, useRef } from "react";
import type { UsageView } from "../../lib/usage-model";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import {
  oldestAsOf,
  paceTitle,
  reasonWords,
  resetsText,
  rowAriaLabel,
  type UsageProviderView,
  type UsageRowView,
  type UsageUnavailableView,
} from "./usage-labels";

type Tone = UsageRowView["tone"];

/**
 * Tone colours. Never the amber standby / "needs you" hue (reserved, burrow spec): low numbers go toward the
 * orange-red danger instead, softened for "warning". Plenty left reads in the calm accent.
 */
export const TONE_FILL: Record<Tone, string> = {
  ok: "var(--ce-accent)",
  warning: "color-mix(in oklab, var(--ce-danger) 72%, var(--ce-surface-raised))",
  error: "var(--ce-danger)",
};

interface UsageBarProps {
  leftPercent: number;
  tone: Tone;
  /** Even-pace tick position on the "% left" scale; omitted on compact bars. */
  tickPercent?: number | null;
  size?: "row" | "mini" | "pill";
  className?: string;
}

/**
 * Tracks are a wash of the text colour, so they read on the glass sheet in both themes (board-well sat at ~1.2:1
 * on dark glass). A spent row tints its own bar so "nothing left" still reads at a glance; the pill and the
 * per-account mini bars keep the plain track (a full pink track under a 0 % segment read as an error banner).
 */
export const TRACK = "color-mix(in oklab, var(--ce-text) 13%, transparent)";
const ERROR_TRACK = "color-mix(in oklab, var(--ce-danger) 26%, transparent)";

const BAR_SIZE = { row: "h-[5px]", mini: "h-[3px]", pill: "h-1" } as const;

/**
 * A "% left" bar. The fill is a scaleX on a full-width layer (compositor-only), so a new number glides on change
 * and never animates on mount. The even-pace tick cuts through the fill with a surface-coloured gap.
 */
export function UsageBar({
  leftPercent,
  tone,
  tickPercent,
  size = "row",
  className = "",
}: UsageBarProps) {
  const reduced = useMotionReduced();
  const tick = tickPercent ?? null;
  const tinted = size === "row" && tone === "error";
  return (
    <span aria-hidden className={`relative block ${BAR_SIZE[size]} ${className}`}>
      <span
        data-track={tinted ? "danger" : "plain"}
        className="absolute inset-0 overflow-hidden rounded-full"
        style={{ background: tinted ? ERROR_TRACK : TRACK }}
      >
        <span
          className={`absolute inset-0 origin-left rounded-full ${
            reduced
              ? ""
              : "transition-[transform,background-color] duration-[400ms] ease-out-strong"
          }`}
          style={{ transform: `scaleX(${leftPercent / 100})`, background: TONE_FILL[tone] }}
        />
      </span>
      {tick !== null && (
        <span
          data-testid="usage-pace-tick"
          className="absolute top-1/2 h-[11px] w-[2px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-text/55 shadow-[0_0_0_1.5px_var(--ce-surface-raised)]"
          style={{ left: `clamp(1px, ${tick}%, calc(100% - 1px))` }}
        />
      )}
    </span>
  );
}

export function PaceArrow({ pace }: { pace: UsageRowView["pace"] }) {
  if (pace !== "ahead" && pace !== "under") return null;
  const ahead = pace === "ahead";
  return (
    <span
      aria-hidden
      title={paceTitle(pace)}
      data-testid={`usage-pace-${pace}`}
      className={`inline-flex size-4 items-center justify-center ${ahead ? "text-text" : "text-muted"}`}
    >
      <svg aria-hidden viewBox="0 0 12 12" className="size-3" fill="none">
        <path
          d={ahead ? "M3.5 8.5 8.5 3.5M4.5 3.5h4v4" : "M3.5 3.5 8.5 8.5M8.5 4.5v4h-4"}
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

function Segments({ row }: { row: UsageRowView }) {
  if (row.segments.length < 2) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-x-3.5 gap-y-1.5" aria-label="By account">
      {row.segments.map((s) => {
        return (
          <li
            key={s.accountId}
            data-tone={s.tone}
            title={`${s.label}: ${s.leftPercent}% left${s.resetsIn ? `, resets in ${s.resetsIn.text}` : ""} (${s.asOfText})`}
            className="flex min-w-0 items-center gap-1.5 text-micro text-muted"
          >
            <span className="max-w-[9rem] truncate">{s.label}</span>
            <UsageBar leftPercent={s.leftPercent} tone={s.tone} size="mini" className="w-6" />
            <span className="tabular-nums text-text">{s.leftPercent}%</span>
            <span className="sr-only"> left</span>
          </li>
        );
      })}
    </ul>
  );
}

function Row({ provider, row }: { provider: UsageProviderView; row: UsageRowView }) {
  const resets = resetsText(row);
  const asOf = row.stale ? oldestAsOf(row) : null;
  const tick = row.paceTickPercent;
  return (
    <li
      data-testid={`usage-row-${provider.provider}-${row.id}`}
      data-tone={row.tone}
      className="py-2"
    >
      {/* The row in one sentence for screen readers (real text, so browse mode reads it); the visuals are hidden. */}
      <span className="sr-only" data-testid="usage-row-sentence">
        {rowAriaLabel(provider.label, row)}
        {tick !== null && row.leftPercent > 0
          ? ` Even pace: ${Math.round(tick)} percent left by now.`
          : ""}
      </span>
      <div aria-hidden className="flex items-baseline justify-between gap-3">
        <span className="truncate text-ui-sm font-medium text-text">{row.label}</span>
        <span className="flex shrink-0 items-center gap-1">
          {/* Nothing left to pace: a spent row shows no arrow. */}
          {row.leftPercent > 0 && <PaceArrow pace={row.pace} />}
          <span
            className={`text-ui-sm font-medium tabular-nums ${row.tone === "error" ? "text-danger" : "text-text"}`}
          >
            {row.leftPercent}%
          </span>
          <span className="text-ui-sm text-muted">left</span>
        </span>
      </div>
      <UsageBar
        leftPercent={row.leftPercent}
        tone={row.tone}
        tickPercent={tick}
        className="mt-1.5"
      />
      <div aria-hidden className="mt-1.5 flex items-baseline justify-between gap-3 text-micro">
        <span className="text-muted">
          {resets}
          {asOf && (
            <span className="text-muted">
              {resets ? " · " : ""}
              {asOf}
            </span>
          )}
        </span>
        {row.recovery && (
          <span className="tabular-nums text-muted" title="Comes back at the next reset">
            {row.recovery.text}
          </span>
        )}
      </div>
      <Segments row={row} />
    </li>
  );
}

function Unavailable({
  provider,
  item,
  refreshing,
  onRetry,
}: {
  provider: UsageProviderView;
  item: UsageUnavailableView;
  refreshing: boolean;
  onRetry: (request: UsageRefreshRequest) => void;
}) {
  const words = reasonWords(provider.provider, item.reason);
  const title = item.stale ? "Couldn't refresh" : words.title;
  const hint = item.stale ? `Showing the last numbers read, ${item.asOfText}.` : words.hint;
  const retry = item.reason === "probe-failed" || item.reason === "offline";
  return (
    <li
      data-testid={`usage-unavailable-${provider.provider}-${item.accountId}`}
      data-reason={item.reason}
      className="my-1 flex items-start justify-between gap-3 rounded-md border border-dashed border-line px-2.5 py-2"
    >
      <span className="min-w-0">
        <span className="block truncate text-ui-sm text-text">
          <span className="font-medium">{item.label}</span>
          <span className="text-muted"> · {title}</span>
        </span>
        <span className="mt-0.5 block text-micro leading-[1.35] text-muted">{hint}</span>
      </span>
      {retry && (
        // While any refresh runs the button says so (and stays focusable) instead of swallowing the click.
        <button
          type="button"
          data-testid="usage-retry"
          aria-busy={refreshing || undefined}
          aria-disabled={refreshing || undefined}
          onClick={() => {
            if (!refreshing) onRetry({ provider: provider.provider, accountId: item.accountId });
          }}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-sm px-1 text-ui-sm font-medium text-accent transition-[transform,color] duration-120 ease-out-strong active:scale-[.97] aria-busy:cursor-progress aria-busy:text-muted"
        >
          {refreshing && <WorkingMark />}
          {refreshing ? "Checking" : "Try again"}
        </button>
      )}
    </li>
  );
}

function ProviderSection({
  provider,
  refreshing,
  onRetry,
}: {
  provider: UsageProviderView;
  refreshing: boolean;
  onRetry: (request: UsageRefreshRequest) => void;
}) {
  const headingId = `${useId()}-heading`;
  const credits = provider.resetCredits;
  return (
    <section aria-labelledby={headingId} className="px-4 py-2.5">
      <div className="flex items-center justify-between gap-3 pb-0.5">
        <h3
          id={headingId}
          className="text-micro font-semibold uppercase tracking-[0.08em] text-muted"
        >
          {provider.label}
        </h3>
        {credits !== undefined && credits > 0 && (
          <span
            data-testid={`usage-credits-${provider.provider}`}
            title="Banked rate-limit resets you can spend"
            className="inline-flex items-center gap-1 rounded-xs bg-accent-wash px-1.5 py-[3px] text-micro font-medium text-accent tabular-nums"
          >
            {credits} {credits === 1 ? "reset" : "resets"} banked
          </span>
        )}
      </div>
      {provider.rows.length > 0 && (
        <ul className="divide-y divide-line-soft">
          {provider.rows.map((r) => (
            <Row key={r.id} provider={provider} row={r} />
          ))}
        </ul>
      )}
      {provider.unavailable.length > 0 && (
        <ul className={provider.rows.length > 0 ? "mt-1" : ""}>
          {provider.unavailable.map((u) => (
            <Unavailable
              key={u.accountId}
              provider={provider}
              item={u}
              refreshing={refreshing}
              onRetry={onRetry}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Three static dots at rising opacity (as in Button): "working" without a looping animation. */
export function WorkingMark() {
  return (
    <span aria-hidden className="inline-flex gap-[3px]">
      <i className="size-[3px] rounded-full bg-current opacity-40" />
      <i className="size-[3px] rounded-full bg-current opacity-70" />
      <i className="size-[3px] rounded-full bg-current" />
    </span>
  );
}

function RefreshIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none">
      <path
        d="M13 8a5 5 0 1 1-1.46-3.54M13 2.5v3h-3"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Refresh: main throttles it (30 s per account). Each press turns the arrow once (one-shot, never a looping
 * spinner — DESIGN.md 1.3); while main is still probing the arrow rests dimmed and the button is busy.
 */
function RefreshButton({ refreshing, onRefresh }: { refreshing: boolean; onRefresh: () => void }) {
  const icon = useRef<HTMLSpanElement>(null);
  const reduced = useMotionReduced();
  const wasRefreshing = useRef(refreshing);
  useEffect(() => {
    if (refreshing && !wasRefreshing.current && !reduced) {
      icon.current?.animate([{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }], {
        duration: 700,
        easing: "cubic-bezier(0.77,0,0.175,1)",
      });
    }
    wasRefreshing.current = refreshing;
  }, [refreshing, reduced]);
  return (
    <button
      type="button"
      data-testid="usage-refresh"
      aria-label={refreshing ? "Refreshing usage" : "Refresh usage"}
      aria-busy={refreshing || undefined}
      title="Refresh"
      onClick={() => {
        if (!refreshing) onRefresh();
      }}
      className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-ui-sm text-muted transition-[transform,background-color,color] duration-120 ease-out-strong hover:bg-accent-wash hover:text-accent active:scale-[.97] aria-busy:cursor-progress"
    >
      <span
        ref={icon}
        className={`inline-flex transition-opacity duration-180 ${refreshing ? "opacity-50" : ""}`}
      >
        <RefreshIcon />
      </span>
      <span>{refreshing ? "Checking" : "Refresh"}</span>
    </button>
  );
}

export interface UsagePanelProps {
  view: UsageView | null;
  refreshing: boolean;
  onRefresh: (request?: UsageRefreshRequest) => void;
  id?: string;
  className?: string;
  style?: CSSProperties;
}

/** The popover's content: one section per provider, then empty / loading words when there is nothing to show. */
export const UsagePanel = forwardRef<HTMLDivElement, UsagePanelProps>(function UsagePanel(
  { view, refreshing, onRefresh, id, className = "", style },
  ref,
) {
  const titleId = useId();
  const providers = (view?.providers ?? []).filter(
    (p) => p.rows.length > 0 || p.unavailable.length > 0,
  );
  return (
    <div
      ref={ref}
      id={id}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-testid="usage-popover"
      style={style}
      className={`w-[340px] max-w-[calc(100vw-24px)] overflow-hidden rounded-lg border border-line-soft bg-[var(--ce-glass)] shadow-3 outline-none backdrop-blur-[18px] dark:border-transparent dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),var(--ce-shadow-3)] ${className}`}
    >
      <div className="flex items-center justify-between gap-3 border-b border-line-soft py-1.5 pr-2 pl-4">
        <h2 id={titleId} className="text-ui font-medium text-text">
          Usage
        </h2>
        <RefreshButton refreshing={refreshing} onRefresh={() => onRefresh()} />
      </div>
      <div className="max-h-[min(560px,calc(100vh-96px))] overflow-y-auto overscroll-contain py-1">
        {providers.length > 0 ? (
          <div className="divide-y divide-line-soft">
            {providers.map((p) => (
              <ProviderSection
                key={p.provider}
                provider={p}
                refreshing={refreshing}
                onRetry={onRefresh}
              />
            ))}
          </div>
        ) : (
          <div className="px-4 py-5" data-testid="usage-empty">
            <p className="text-ui-sm font-medium text-text">
              {view ? "No usage to show yet" : "Reading usage…"}
            </p>
            <p className="mt-1 text-micro leading-[1.4] text-muted">
              {view
                ? "Numbers appear here once a Claude or Codex subscription account is signed in."
                : "This takes a second or two."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
});
