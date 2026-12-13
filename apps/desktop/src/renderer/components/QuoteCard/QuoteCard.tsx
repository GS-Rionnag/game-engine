import {
  type CSSProperties,
  type KeyboardEvent,
  type Ref,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { type Citation, chapterLabel, segmentPassage } from "./passage";

type QuoteSpanState = "untied" | "tied" | "issue";

export interface QuoteSpan {
  /** Stable id for the cited span (e.g. the fact id or `fact#source`). Threads attach to it. */
  id: string;
  /** Offsets of the cited words in `text`, end exclusive (getPassage's quoteStart/quoteEnd). */
  start: number;
  end: number;
  /** The Folio-style footnote numeral; the thread's knot on the board carries the same number. */
  footnote: number;
  /** untied = chosen but not yet used (dashed underline) · tied = wash · issue = canon issue (warning). */
  state?: QuoteSpanState;
  /** What it became on the board, for screen readers: "the vault". */
  usedFor?: string;
  /** Plain words for a canon issue, shown under the passage with an icon. */
  issue?: string;
}

/** Imperative API for the thread overlay: where each cited span sits on screen. */
export interface QuoteCardHandle {
  /** Viewport rect of the span's last line box (threads start there), or null if it is not rendered. */
  getAnchorRect(spanId: string): DOMRect | null;
  /** The element holding the span's last line, for scrollIntoView and observers. */
  getSpanElement(spanId: string): HTMLElement | null;
}

export interface QuoteCardProps {
  chapter: number;
  /** Rendered in italics after the chapter: "Chapter I, *The Empty Vault*". */
  chapterTitle?: string;
  citation?: Citation;
  /** full = serif heading (first chapter in the pane) · compact = small sans label · none. */
  heading?: "full" | "compact" | "none";
  /** The passage; blank lines separate paragraphs. */
  text: string;
  spans: readonly QuoteSpan[];
  /** Controlled hover (e.g. from the board). Omit to let the card track pointer hover itself. */
  hoveredSpanId?: string | null;
  onSpanHover?: (spanId: string | null) => void;
  /** Click or Enter on a span: focus its element on the board. Makes spans focusable. */
  onSpanActivate?: (spanId: string) => void;
  ref?: Ref<QuoteCardHandle>;
  className?: string;
}

/** The highlight wash. It sweeps left to right by animating background-size (450 ms, DESIGN.md 4.1). */
const WASH: CSSProperties = {
  backgroundImage: "linear-gradient(var(--w-thread-wash), var(--w-thread-wash))",
  backgroundRepeat: "no-repeat",
};

const SPAN_BASE =
  "rounded-[2px] border-b px-px transition-[background-size,border-color] duration-450 ease-out-strong motion-reduce:transition-none";

const SPAN_STATE: Record<QuoteSpanState, string> = {
  untied: "[background-size:0_100%] border-dashed border-faint text-inherit",
  tied: "[background-size:100%_100%] text-text",
  issue: "[background-size:100%_100%] border-dashed border-warning text-text",
};

function WarningIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 12 12"
      className="mt-px size-3 shrink-0 fill-none stroke-current"
      strokeWidth={1.3}
    >
      <path d="M6 1.4 11 10.4H1z" strokeLinejoin="round" />
      <path d="M6 4.8v2.6M6 8.9v.1" strokeLinecap="round" />
    </svg>
  );
}

function spanElements(root: HTMLElement | null, spanId: string): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>("[data-quote-span]")).filter(
    (el) => el.dataset.quoteSpan === spanId,
  );
}

/**
 * A passage from the book (DESIGN.md 5): serif read text, each cited span carrying the thread-colour wash and a
 * superscript footnote numeral. Threads attach through the ref (`getAnchorRect`) or the `data-quote-span` /
 * `data-footnote` attributes on each span's last line.
 */
export function QuoteCard({
  chapter,
  chapterTitle,
  citation,
  heading = "full",
  text,
  spans,
  hoveredSpanId,
  onSpanHover,
  onSpanActivate,
  ref,
  className = "",
}: QuoteCardProps) {
  const rootRef = useRef<HTMLElement>(null);
  const headingId = useId();
  const [localHover, setLocalHover] = useState<string | null>(null);
  const hovered = hoveredSpanId !== undefined ? hoveredSpanId : localHover;

  useImperativeHandle(ref, () => {
    const getSpanElement = (spanId: string) =>
      spanElements(rootRef.current, spanId).find((el) => el.dataset.last === "true") ?? null;
    return {
      getSpanElement,
      getAnchorRect(spanId) {
        const rects = getSpanElement(spanId)?.getClientRects();
        return rects && rects.length > 0 ? (rects[rects.length - 1] ?? null) : null;
      },
    };
  }, []);

  const byId = new Map(spans.map((s) => [s.id, s]));
  const paragraphs = segmentPassage(text, spans);
  const issues = spans.filter((s) => s.state === "issue" && s.issue);

  const hover = (spanId: string | null) => {
    setLocalHover(spanId);
    onSpanHover?.(spanId);
  };
  const onKey = (spanId: string) => (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSpanActivate?.(spanId);
    }
  };

  const label = chapterLabel(chapter, citation);
  return (
    <article
      ref={rootRef}
      aria-labelledby={heading === "none" ? undefined : headingId}
      aria-label={heading === "none" ? label : undefined}
      data-quote-card
      className={`text-text ${className}`}
    >
      {heading === "full" ? (
        <h3 id={headingId} className="mb-3.5 font-text text-heading font-normal">
          {label}
          {chapterTitle ? (
            <>
              , <i className="text-muted">{chapterTitle}</i>
            </>
          ) : null}
        </h3>
      ) : heading === "compact" ? (
        <h3 id={headingId} className="mb-2 font-ui text-ui-sm font-medium text-muted">
          {label}
          {chapterTitle ? `, ${chapterTitle}` : null}
        </h3>
      ) : null}
      {paragraphs.map((segments, p) => (
        <p
          // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs are positional and never reorder
          key={p}
          className="mb-3 font-text text-read text-pretty text-text/88 last:mb-0"
        >
          {segments.map((seg) => {
            if (seg.kind === "text") return seg.text;
            const span = byId.get(seg.spanId);
            if (!span) return seg.text;
            const state = span.state ?? "tied";
            const isHovered = hovered === span.id;
            const interactive = onSpanActivate !== undefined;
            const focusable = interactive && seg.last;
            return (
              <span key={span.id}>
                <mark
                  data-quote-span={span.id}
                  data-footnote={span.footnote}
                  data-state={state}
                  data-hovered={isHovered || undefined}
                  data-last={seg.last}
                  role={focusable ? "button" : undefined}
                  tabIndex={focusable ? 0 : undefined}
                  onClick={interactive ? () => onSpanActivate(span.id) : undefined}
                  onKeyDown={focusable ? onKey(span.id) : undefined}
                  onPointerEnter={() => hover(span.id)}
                  onPointerLeave={() => hover(null)}
                  onFocus={focusable ? () => hover(span.id) : undefined}
                  onBlur={focusable ? () => hover(null) : undefined}
                  className={`bg-transparent ${SPAN_BASE} ${SPAN_STATE[state]} ${
                    state === "tied" ? (isHovered ? "border-thread" : "border-transparent") : ""
                  } ${interactive ? "cursor-pointer" : ""}`}
                  style={WASH}
                >
                  {seg.text}
                  {seg.last ? (
                    <span className="sr-only">
                      {` (${[
                        `footnote ${span.footnote}`,
                        span.usedFor ? `used for ${span.usedFor}` : null,
                        state === "untied" ? "not used yet" : null,
                        state === "issue" ? "canon issue" : null,
                      ]
                        .filter(Boolean)
                        .join(", ")})`}
                    </span>
                  ) : null}
                </mark>
                {seg.last ? (
                  <sup
                    aria-hidden
                    className={`ml-px align-super font-ui text-micro leading-[0] font-semibold tabular-nums transition-colors duration-180 ease-out-strong ${
                      state === "untied" ? "text-muted" : "text-thread"
                    }`}
                  >
                    {span.footnote}
                  </sup>
                ) : null}
              </span>
            );
          })}
        </p>
      ))}
      {issues.map((s) => (
        <p
          key={s.id}
          data-testid="quote-issue"
          className="mt-2 flex items-start gap-1.5 font-ui text-ui-sm text-warning"
        >
          <WarningIcon />
          <span>
            <span className="sr-only">Canon issue with footnote {s.footnote}: </span>
            <span aria-hidden className="mr-1 font-semibold tabular-nums">
              {s.footnote}
            </span>
            {s.issue}
          </span>
        </p>
      ))}
    </article>
  );
}
