import type { UsageRefreshRequest, UsageSnapshot } from "@ce/contracts";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usageView } from "../../lib/usage-model";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { TRACK, UsageBar, UsagePanel } from "./UsagePopover";
import { pillAriaLabel } from "./usage-labels";
import { useUsage } from "./use-usage";

const EASE_OUT_STRONG = [0.23, 1, 0.32, 1] as const;
/** Enter 240 ms (ui token), exit 150 ms (exit token); `custom` = close instantly (Esc, reduced motion). */
const POPOVER_VARIANTS = {
  hidden: { opacity: 0, scale: 0.97, y: -4 },
  shown: { opacity: 1, scale: 1, y: 0 },
  gone: (instantExit: boolean) =>
    instantExit
      ? { opacity: 0, transition: { duration: 0 } }
      : { opacity: 0, scale: 0.98, transition: { duration: 0.15, ease: EASE_OUT_STRONG } },
};
/** Countdowns in the open popover re-read the clock this often (display only; the API is never polled). */
const CLOCK_MS = 30_000;

/** `fixed` (stories) wins; otherwise the wall clock, re-read on every snapshot and every 30 s while open. */
function useNow(fixed: number | undefined, open: boolean, snapshot: UsageSnapshot | null): number {
  const [now, setNow] = useState(() => fixed ?? Date.now());
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new snapshot is the cue to re-read the clock
  useEffect(() => {
    if (fixed !== undefined) return;
    setNow(Date.now());
    if (!open) return;
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [fixed, open, snapshot]);
  return fixed ?? now;
}

export interface UsagePillProps {
  /** Null while the first snapshot is on its way. */
  snapshot: UsageSnapshot | null;
  refreshing?: boolean;
  onRefresh?: (request?: UsageRefreshRequest) => void;
  /** Called each time the popover opens (the meter asks main for fresh numbers then). */
  onOpen?: () => void;
  /** Fixed clock (stories, tests). Omit for the wall clock. */
  now?: number;
  /** Stories: start with the popover open. */
  defaultOpen?: boolean;
}

/**
 * The header's usage pill (WO12.U6a): the worst row's "% left" with a tiny bar in its tone. Click or Enter opens
 * the popover anchored under it; Esc, a click outside, or tabbing away closes it, and Esc hands focus back.
 */
export function UsagePill({
  snapshot,
  refreshing = false,
  onRefresh = () => {},
  onOpen,
  now: fixedNow,
  defaultOpen = false,
}: UsagePillProps) {
  const [open, setOpen] = useState(defaultOpen);
  // Opened from the keyboard: appear at once (no entrance for keyboard-driven actions).
  const [instant, setInstant] = useState(false);
  // Closed from the keyboard: vanish at once. Read by the exiting popover through AnimatePresence's `custom`.
  const [instantExit, setInstantExit] = useState(false);
  const reduced = useMotionReduced();
  const now = useNow(fixedNow, open, snapshot);
  const view = useMemo(() => (snapshot ? usageView(snapshot, now) : null), [snapshot, now]);
  const wrap = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const worst = view?.worst;
  const worstRow = worst
    ? view?.providers
        .find((p) => p.provider === worst.provider)
        ?.rows.find((r) => r.id === worst.rowId)
    : undefined;

  // Focus moves into the popover when it opens (defaultOpen in stories stays put).
  const openedByUser = useRef(false);
  useLayoutEffect(() => {
    if (open && openedByUser.current) panel.current?.focus({ preventScroll: true });
    openedByUser.current = false;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Ours alone: Esc must not also close Settings behind the popover.
      e.preventDefault();
      e.stopPropagation();
      // A keyboard close is instant, however the popover was opened.
      setInstantExit(true);
      setOpen(false);
      pill.current?.focus({ preventScroll: true });
    };
    // Tabbing out of the pill + popover closes it; focus has already gone where the user sent it.
    const onFocusOut = (e: FocusEvent) => {
      const next = e.relatedTarget as Node | null;
      if (next && !wrap.current?.contains(next)) setOpen(false);
    };
    const el = wrap.current;
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    el?.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
      el?.removeEventListener("focusout", onFocusOut);
    };
  }, [open]);

  const still = reduced || instant;
  const exitStill = reduced || instantExit;

  const tone = worstRow?.tone ?? "ok";
  return (
    <div ref={wrap} className="relative">
      <button
        ref={pill}
        type="button"
        data-testid="usage-pill"
        data-tone={worst ? tone : undefined}
        aria-label={pillAriaLabel(view)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={(e) => {
          if (open) return setOpen(false);
          openedByUser.current = true;
          setInstant(e.detail === 0);
          setInstantExit(false);
          setOpen(true);
          onOpen?.();
        }}
        className={`inline-flex h-7 select-none items-center gap-2 rounded-md border px-2.5 text-ui-sm transition-[transform,background-color,border-color,color] duration-120 ease-out-strong active:scale-[.97] ${
          open
            ? "border-transparent bg-accent-wash text-muted"
            : "border-line-soft bg-surface text-muted hover:border-line hover:bg-surface-raised hover:text-text"
        }`}
      >
        {worst ? (
          <>
            <UsageBar leftPercent={worst.leftPercent} tone={tone} size="pill" className="w-7" />
            <span aria-hidden className="flex items-baseline gap-1">
              <span
                className={`font-medium tabular-nums ${tone === "error" ? "text-danger" : "text-text"}`}
              >
                {worst.leftPercent}%
              </span>
              <span>left</span>
            </span>
          </>
        ) : (
          <>
            <span
              aria-hidden
              className="block h-1 w-7 rounded-full"
              style={{ background: TRACK }}
            />
            <span aria-hidden>Usage</span>
          </>
        )}
      </button>
      <AnimatePresence custom={exitStill}>
        {open && (
          <motion.div
            key="usage-popover"
            className="absolute top-[calc(100%+8px)] right-0 z-40 origin-top-right"
            custom={exitStill}
            variants={POPOVER_VARIANTS}
            initial={still ? false : "hidden"}
            animate="shown"
            exit="gone"
            transition={{ duration: still ? 0 : 0.24, ease: EASE_OUT_STRONG }}
          >
            <UsagePanel
              ref={panel}
              id={panelId}
              view={view}
              refreshing={refreshing}
              onRefresh={onRefresh}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** The pill wired to `window.ce.usage`: subscribe, then get; get again on every open; refresh throttled by main. */
export function UsageMeter() {
  const { snapshot, refreshing, refresh, reload } = useUsage(window.ce.usage);
  return (
    <UsagePill snapshot={snapshot} refreshing={refreshing} onRefresh={refresh} onOpen={reload} />
  );
}
