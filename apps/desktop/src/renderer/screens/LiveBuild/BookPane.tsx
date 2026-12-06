import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { FactChip } from "../../components/FactChip";
import {
  chapterLabel,
  QuoteCard,
  type QuoteCardHandle,
  type QuoteSpan,
} from "../../components/QuoteCard";
import { groupPassages, type PassageRef } from "../../lib/live-build/passages";
import type { FactView, LiveView } from "../../lib/live-build/view";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { useAnchorRegistry } from "./anchors";
import { type BookSource, nameOf, type WorldNames } from "./book-source";
import { type Loaded, usePassages } from "./use-passages";

/** Characters of surrounding text either side of a pick. */
const CONTEXT = 140;
/** Auto-scroll to the newest pick only when the user hasn't scrolled lately (DESIGN.md 4.1 step 3). */
const USER_SCROLL_QUIET_MS = 4000;
/**
 * At most one auto-scroll this often. Only a new pick scrolls the pane, never a burst of pieces tying old picks: a
 * pane that keeps moving would drag every thread's start to the edge.
 */
const AUTO_SCROLL_EVERY_MS = 1500;

interface BookPaneProps {
  view: LiveView;
  book: BookSource;
  names: WorldNames;
  /** A quote the user hovers or focuses (threads isolate to it). */
  onHover?: (factId: string | null) => void;
  /** Enter or click on a quote: show its element on the board. */
  onActivate?: (factId: string) => void;
}

function usedForWords(f: FactView, view: LiveView, names: WorldNames): string | undefined {
  if (f.usedBy.length === 0) return undefined;
  const words = f.usedBy.slice(0, 3).map((key) => {
    const e = view.elements.find((x) => x.key === key);
    const n = e ? (e.name ?? nameOf(names, e.id)) : key;
    return e?.kind === "dialogue" ? `${n}'s lines` : n;
  });
  return words.join(", ");
}

function Passage({
  passage,
  heading,
  loaded,
  view,
  names,
  focusFact,
  hovered,
  setHovered,
  onActivate,
}: {
  passage: PassageRef;
  /** The chapter's first passage carries its heading: serif for the first chapter, a small label after. */
  heading: "full" | "compact" | "none";
  loaded: Loaded | undefined;
  view: LiveView;
  names: WorldNames;
  focusFact: string | null;
  hovered: string | null;
  setHovered: (id: string | null) => void;
  onActivate?: (factId: string) => void;
}) {
  const registry = useAnchorRegistry();
  const card = useRef<QuoteCardHandle>(null);
  const facts = passage.factIds
    .map((id) => view.facts.find((f) => f.factId === id))
    .filter((f): f is FactView => f !== undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the card handle changes when the text loads
  useEffect(() => {
    if (!registry) return;
    for (const id of passage.factIds) registry.setQuote(id, card.current);
    registry.notify();
    return () => {
      for (const id of passage.factIds) registry.setQuote(id, null);
    };
  }, [registry, passage.factIds, loaded]);

  const title = names.chapters.get(passage.chapter);
  if (loaded === undefined || loaded === "error") {
    // Until the text arrives (or if it can't), the pick shows as its name, so the pane never jumps empty.
    return (
      <div
        className={`${heading === "none" ? "mt-3" : ""} flex flex-col gap-2`}
        data-passage={passage.key}
      >
        {heading !== "none" ? (
          <p
            className={
              heading === "full"
                ? "m-0 mb-1.5 font-text text-heading text-text"
                : "m-0 mb-1 text-ui-sm font-medium text-muted"
            }
          >
            {chapterLabel(passage.chapter)}
            {title ? `, ${title}` : null}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-1.5">
          {facts.map((f) => (
            // biome-ignore lint/a11y/noStaticElementInteractions: focus and hover bubble up from the chip's button; they light its threads like the quote it stands in for
            <span
              key={f.factId}
              className="inline-flex"
              onFocus={() => setHovered(f.factId)}
              onBlur={() => setHovered(null)}
              onPointerEnter={() => setHovered(f.factId)}
              onPointerLeave={() => setHovered(null)}
            >
              <FactChip id={f.factId} name={nameOf(names, f.factId)} footnote={f.footnote} />
            </span>
          ))}
        </div>
      </div>
    );
  }

  const spans: QuoteSpan[] = facts.flatMap((f) => {
    if (!f.source) return [];
    return [
      {
        id: f.factId,
        start: loaded.toLocal(f.source.start),
        end: loaded.toLocal(f.source.end),
        footnote: f.footnote,
        state: f.state,
        usedFor: usedForWords(f, view, names),
        issue: f.issue,
      },
    ];
  });
  return (
    <div data-passage={passage.key} className={heading === "none" ? "mt-3" : ""}>
      <QuoteCard
        ref={card}
        chapter={passage.chapter}
        chapterTitle={title}
        heading={heading}
        text={loaded.text}
        spans={spans}
        hoveredSpanId={
          hovered ?? (focusFact && passage.factIds.includes(focusFact) ? focusFact : null)
        }
        onSpanHover={setHovered}
        onSpanActivate={onActivate}
      />
    </div>
  );
}

/**
 * The Lorekeeper's passages, grouped by chapter in selection order (DESIGN.md 6 "Book pane"). Each pick is a quote
 * card span with its footnote numeral; the wash sweeps in when the Builder ties it to the board.
 */
export const BookPane = memo(function BookPane({
  view,
  book,
  names,
  onHover,
  onActivate,
}: BookPaneProps) {
  const registry = useAnchorRegistry();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [hovered, setHoveredState] = useState<string | null>(null);
  const setHovered = (id: string | null) => {
    setHoveredState(id);
    onHover?.(id);
  };
  const groups = groupPassages(view.facts, { context: CONTEXT });
  const refs = groups.flatMap((g) => g.passages);
  const loaded = usePassages(book, refs);

  // Who is being worked on: the first focused fact that has a quote.
  const focusFact =
    view.focus?.factIds.find((id) => view.facts.some((f) => f.factId === id)) ?? null;

  // Auto-scroll: bring the newest pick into view when it isn't, unless the user scrolled in the last 4 s.
  const userScrolledAt = useRef(0);
  const reduced = useMotionReduced();
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const lastAuto = useRef(Number.NEGATIVE_INFINITY);
  const newestPick = view.facts.at(-1)?.factId ?? null;
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !newestPick) return;
    const go = () => {
      const now = performance.now();
      if (now - userScrolledAt.current < USER_SCROLL_QUIET_MS) return;
      const el = root.querySelector<HTMLElement>(
        `[data-quote-span="${CSS.escape(newestPick)}"][data-last="true"]`,
      );
      if (!el) return;
      const r = el.getBoundingClientRect();
      const box = root.getBoundingClientRect();
      if (r.top >= box.top + 24 && r.bottom <= box.bottom - 56) return;
      lastAuto.current = now;
      root.scrollTo({
        top: root.scrollTop + (r.top - box.top) - box.height / 3,
        behavior: reducedRef.current ? "auto" : "smooth",
      });
    };
    // Picks come faster than a smooth scroll settles: the newest waits its turn (trailing, throttled), so a run of
    // picks ends with the last one in view, and the pane moves at most once every 1.5 s.
    const wait = lastAuto.current + AUTO_SCROLL_EVERY_MS - performance.now();
    if (wait <= 0) return go();
    const t = setTimeout(go, wait);
    return () => clearTimeout(t);
  }, [newestPick]);

  useEffect(() => {
    if (registry) registry.bookEl = scrollRef.current;
  }, [registry]);
  // A new passage can push the ones below it down: thread starts move.
  useLayoutEffect(() => {
    registry?.notify();
  });

  return (
    <section
      aria-label="Passages the Lorekeeper chose"
      data-testid="book-pane"
      className="relative flex min-h-0 flex-col rounded-l-lg border border-r-0 border-line-soft bg-surface"
    >
      <h2 className="m-0 px-5 pt-[18px] pb-2 text-ui-sm font-medium text-muted">
        Chosen by the Lorekeeper
      </h2>
      <div
        ref={scrollRef}
        className="lb-book-scroll relative min-h-0 flex-1 overflow-y-auto px-5 pt-3 pb-14"
        onWheel={() => {
          userScrolledAt.current = performance.now();
        }}
        onPointerDown={() => {
          userScrolledAt.current = performance.now();
        }}
        onScroll={() => registry?.notify()}
      >
        {view.facts.length === 0 ? (
          view.considered.length > 0 ? (
            <div data-testid="considered">
              <p className="mt-2 mb-3 font-text text-read text-muted">Reading the book for…</p>
              <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
                {view.considered.map((n, i) => (
                  <li key={n.factId}>
                    <FactChip
                      id={n.factId}
                      name={nameOf(names, n.factId)}
                      state={i === view.considered.length - 1 ? "new" : "settled"}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="mt-2 font-text text-read text-muted">
              The Lorekeeper's passages land here, each with the line it rests on.
            </p>
          )
        ) : (
          groups.map((g, gi) => (
            <div
              key={g.chapter}
              data-chapter={g.chapter}
              className={gi === 0 ? "pt-1" : "mt-[18px] border-t border-line-soft pt-3.5"}
            >
              {g.passages.map((p, pi) => (
                <Passage
                  key={p.key}
                  passage={p}
                  heading={pi > 0 ? "none" : gi === 0 ? "full" : "compact"}
                  loaded={loaded.get(p.key)}
                  view={view}
                  names={names}
                  focusFact={focusFact}
                  hovered={hovered}
                  setHovered={setHovered}
                  onActivate={onActivate}
                />
              ))}
            </div>
          ))
        )}
      </div>
    </section>
  );
});
