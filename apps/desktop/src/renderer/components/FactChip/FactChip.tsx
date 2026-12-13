import { motion } from "motion/react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { type Citation, chapterLabel } from "../QuoteCard";
import { useMotionReduced } from "../Toast/use-motion-reduced";
import { type FactKind, factKind, KIND_LABEL } from "./fact-kind";
import { ErrorIcon, KindIcon, ResolvedIcon, WarningIcon } from "./icons";

/**
 * new = just selected (thread wash, the numeral lands) · settled = default · warning = canon issue ·
 * error = id not in the world pack (DESIGN.md "missing") · resolved = the issue was fixed.
 */
export type FactChipState = "new" | "settled" | "warning" | "error" | "resolved";

interface FactChipQuote {
  text: string;
  chapter: number;
  chapterTitle?: string;
  citation?: Citation;
}

export interface FactChipProps {
  /** Fact id (`char.pell`); the kind is read from its prefix unless `kind` is given. */
  id: string;
  name: string;
  kind?: FactKind;
  /** Footnote numeral; matches the quote's superscript and the thread's knot. */
  footnote?: number;
  state?: FactChipState;
  /** The line in the book, revealed on hover or focus. */
  quote?: FactChipQuote;
  /** Plain words for a warning or error: what is wrong and how it shows. */
  note?: string;
  onSelect?: () => void;
  className?: string;
}

const BORDER: Record<FactChipState, string> = {
  new: "border-thread/45",
  settled: "border-line-soft hover:border-line",
  warning: "border-warning",
  error: "border-danger",
  resolved: "border-line-soft hover:border-line",
};

const STATE_WORDS: Record<FactChipState, string | null> = {
  new: "just chosen",
  settled: null,
  warning: "canon issue",
  error: "not in the world pack",
  resolved: "issue resolved",
};

/** Hover waits a beat so passing the pointer over a row of chips doesn't flash quotes; focus opens at once. */
const HOVER_DELAY_MS = 300;
const SPRING_SETTLE = { type: "spring", visualDuration: 0.45, bounce: 0.15 } as const;

/**
 * A compact reference to a world fact (DESIGN.md 5): numeral disc, kind icon, name. Hover or focus reveals the
 * quoted line it rests on. Used in the notebook, issue cards, the world explorer and dialogue "From the book".
 */
export function FactChip({
  id,
  name,
  kind,
  footnote,
  state = "settled",
  quote,
  note,
  onSelect,
  className = "",
}: FactChipProps) {
  const reduced = useMotionReduced();
  const tipId = useId();
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pointerFocus = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);

  const resolvedKind = kind ?? factKind(id);
  const tipNote = note ?? (state === "error" ? "This fact isn't in the world pack." : undefined);
  const hasTip = quote !== undefined || tipNote !== undefined;
  const where = quote
    ? `${chapterLabel(quote.chapter, quote.citation)}${quote.chapterTitle ? `, ${quote.chapterTitle}` : ""}`
    : "";
  const srName = [
    footnote !== undefined ? `footnote ${footnote}` : null,
    resolvedKind ? KIND_LABEL[resolvedKind].toLowerCase() : null,
    STATE_WORDS[state],
  ]
    .filter(Boolean)
    .join(", ");

  const show = (delay: number) => {
    clearTimeout(timer.current);
    if (!hasTip) return;
    if (delay === 0) setOpen(true);
    else timer.current = setTimeout(() => setOpen(true), delay);
  };
  const hide = () => {
    clearTimeout(timer.current);
    setOpen(false);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && open) {
      e.stopPropagation();
      hide();
    }
  };

  // The chip lands once when it arrives as "new" (spring.settle, from .94); reduced motion skips the scale.
  const [landing] = useState(state === "new" && !reduced);

  return (
    <span
      className={`relative inline-flex ${className}`}
      onPointerEnter={() => show(HOVER_DELAY_MS)}
      onPointerLeave={hide}
    >
      <motion.button
        type="button"
        data-fact-chip={id}
        data-state={state}
        aria-describedby={hasTip ? tipId : undefined}
        onClick={onSelect}
        onPointerDown={() => {
          pointerFocus.current = true;
        }}
        onFocus={() => {
          // Keyboard focus opens at once; a click's focus leaves it to the hover delay.
          if (!pointerFocus.current) show(0);
          pointerFocus.current = false;
        }}
        onBlur={hide}
        onKeyDown={onKeyDown}
        initial={landing ? { opacity: 0, scale: 0.94 } : false}
        animate={{ opacity: 1, scale: 1 }}
        transition={SPRING_SETTLE}
        className={`relative inline-flex h-7 items-center gap-1.5 rounded-sm border bg-surface pr-2 font-ui text-ui-sm text-text transition-[border-color,scale] duration-120 ease-out-strong active:scale-[.97] ${
          footnote === undefined ? "pl-2" : "pl-1.5"
        } ${BORDER[state]}`}
      >
        <span
          aria-hidden
          className={`pointer-events-none absolute inset-0 rounded-[5px] bg-thread-wash transition-opacity duration-600 ease-out-strong ${
            state === "new" ? "opacity-100" : "opacity-0"
          }`}
        />
        {footnote !== undefined ? (
          <span
            aria-hidden
            className="relative inline-grid size-[15px] shrink-0 place-items-center rounded-full bg-thread font-semibold text-[9.5px] leading-none text-on-accent tabular-nums"
          >
            {footnote}
          </span>
        ) : null}
        <span className="relative text-muted">
          <KindIcon kind={resolvedKind} />
        </span>
        <span className="relative font-medium leading-none whitespace-nowrap">{name}</span>
        {state === "warning" ? <WarningIcon className="relative text-warning" /> : null}
        {state === "error" ? <ErrorIcon className="relative text-danger" /> : null}
        {state === "resolved" ? <ResolvedIcon className="relative text-success" /> : null}
        {srName ? <span className="sr-only"> ({srName})</span> : null}
      </motion.button>
      {hasTip ? (
        // Screen readers get the same words as the popover, always present, as the chip's description.
        <span id={tipId} className="sr-only">
          {[quote ? `${quote.text} ${where}.` : null, tipNote].filter(Boolean).join(" ")}
        </span>
      ) : null}
      {hasTip ? (
        // The visual popover (aria-hidden: the description above carries its words).
        // pb-2 bridges the gap to the chip so the pointer can move onto the quote (WCAG 1.4.13: hoverable).
        <span
          aria-hidden
          data-open={open}
          data-testid="fact-chip-quote"
          className="absolute bottom-full left-1/2 z-20 w-max max-w-[280px] -translate-x-1/2 origin-bottom pb-2 opacity-0 transition-[opacity,translate,scale,visibility] duration-150 ease-out-strong not-data-[open=true]:pointer-events-none not-data-[open=true]:invisible translate-y-1 scale-97 data-[open=true]:translate-y-0 data-[open=true]:scale-100 data-[open=true]:opacity-100 data-[open=true]:duration-180 motion-reduce:translate-y-0 motion-reduce:scale-100"
        >
          <span className="block rounded-md border border-line-soft bg-surface-raised px-3 py-2.5 text-left shadow-3">
            {quote ? (
              <>
                <span className="block font-text text-[14px] leading-[1.4] text-text italic">
                  {quote.text}
                </span>
                <span className="mt-1 block font-ui text-ui-sm text-muted">{where}</span>
              </>
            ) : null}
            {tipNote ? (
              <span
                className={`flex items-start gap-1.5 font-ui text-ui-sm ${quote ? "mt-2" : ""} ${
                  state === "error"
                    ? "text-danger"
                    : state === "warning"
                      ? "text-warning"
                      : "text-muted"
                }`}
              >
                {state === "error" ? <ErrorIcon className="mt-px" /> : null}
                {state === "warning" ? <WarningIcon className="mt-px" /> : null}
                {tipNote}
              </span>
            ) : null}
          </span>
        </span>
      ) : null}
    </span>
  );
}
