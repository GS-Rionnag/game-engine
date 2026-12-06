/* The Director's question card (Burrow spec section 6). The Director holds up a card; it flies from the hand to
   the centre with a spring, over a dimmed but NOT blocking backdrop (the rest of the app stays interactive; focus is
   trapped in the card only while it is open and not minimised). Choice chips plus a free-text field, keyboard first.
   Submit folds the card into an envelope that flies back to the hand (onAnswer fires on submit, not after the
   animation). Esc minimises it into the hand, where a needs-you badge waits. Reduced motion: crossfades, no pulse loop.
   Lay it over a positioned ancestor: the layer fills it and the Director's hand is placed in its space. */
import type { Question } from "@ce/contracts";
import { AnimatePresence, motion, useIsPresent, type Variants } from "motion/react";
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Flight } from "../../components/motion/Flight";
import type { Point } from "../../components/motion/flight-path";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { NeedsYouDot, NeedsYouStyles, useNeedsYouPulse } from "./needs-you";

export interface QuestionAnswer {
  questionId: string;
  answer: string;
}

export interface QuestionCardProps {
  /** At most two per build. */
  questions: readonly Question[];
  /** The Director's hand: a DOMRect (its centre is used) or a point, in viewport coordinates. */
  from: DOMRect | Point;
  /** The user sent their answers. Fires immediately on submit. */
  onAnswer: (answers: QuestionAnswer[]) => void;
  /** Esc or "Later": the user set the card aside. The parent should set `minimised`. */
  onMinimise: () => void;
  /** The badge was clicked. The parent should clear `minimised`. */
  onRestore?: () => void;
  /** A question is pending. When false nothing shows. */
  open: boolean;
  /** Shrunk into the hand with a needs-you badge. */
  minimised: boolean;
  /** Speeds up the envelope flight. 1 = real time. Tests pass ~8. */
  timeScale?: number;
}

const isRect = (from: DOMRect | Point): from is DOMRect => "width" in from;

const SPRING = { type: "spring", visualDuration: 0.5, bounce: 0.16 } as const;
const FOLD_EASE = [0.77, 0, 0.175, 1] as const;
const HELD_TILT = -7;
/** Never scale 0: the card leaves and arrives as a small card, not a dot. */
const HELD_SCALE = 0.22;

interface Ctx {
  dx: number;
  dy: number;
  mode: "hand" | "fold";
  reduced: boolean;
}

const cardVariants: Variants = {
  hidden: (c: Ctx) =>
    c.reduced
      ? { opacity: 0 }
      : { opacity: 0, x: c.dx, y: c.dy, scale: HELD_SCALE, rotate: HELD_TILT },
  shown: (c: Ctx) => ({
    opacity: 1,
    x: 0,
    y: 0,
    scale: 1,
    scaleX: 1,
    scaleY: 1,
    rotate: 0,
    transition: c.reduced
      ? { duration: 0.18, ease: "easeOut" }
      : { default: SPRING, opacity: { duration: 0.14 } },
  }),
  exit: (c: Ctx) => {
    if (c.reduced) return { opacity: 0, transition: { duration: 0.15 } };
    if (c.mode === "fold") {
      // Squeezed flat like an envelope being sealed; the envelope flight takes over at the centre.
      return {
        scaleX: 0.6,
        scaleY: 0.05,
        opacity: 0,
        transition: { duration: 0.2, ease: FOLD_EASE },
      };
    }
    return {
      x: c.dx,
      y: c.dy,
      scale: HELD_SCALE,
      rotate: HELD_TILT,
      opacity: 0,
      transition: {
        default: { type: "spring", visualDuration: 0.34, bounce: 0 },
        opacity: { duration: 0.16, delay: 0.14 },
      },
    };
  },
};

const initialAnswer = (q: Question): string =>
  q.options.includes(q.default) ? q.default : (q.options[0] ?? q.default);

/* ---------- the card ---------- */

function Tick({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={`mt-0.5 grid size-3.5 shrink-0 place-items-center rounded-full border transition-[background-color,border-color] duration-120 ease-out-strong ${checked ? "border-accent bg-accent-fill" : "border-faint bg-surface-raised"}`}
    >
      <svg viewBox="0 0 10 10" width="8" height="8" fill="none" aria-hidden="true">
        <path
          d="M2 5.3 4.2 7.5 8 2.8"
          stroke="var(--ce-on-accent)"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{
            opacity: checked ? 1 : 0,
            transition: "opacity 120ms cubic-bezier(.23,1,.32,1)",
          }}
        />
      </svg>
    </span>
  );
}

function Sheet({
  questions,
  ctx,
  onSubmit,
  onMinimise,
}: {
  questions: readonly Question[];
  ctx: Ctx;
  onSubmit: (answers: QuestionAnswer[]) => void;
  onMinimise: () => void;
}) {
  const uid = useId();
  const present = useIsPresent();
  const rootRef = useRef<HTMLDivElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  const chips = useRef<Record<string, (HTMLButtonElement | null)[]>>({});
  const [picked, setPicked] = useState<Record<string, string>>(() =>
    Object.fromEntries(questions.map((q) => [q.id, initialAnswer(q)])),
  );
  // Roving tabindex: arrows move focus, Enter picks, so the focused chip can differ from the picked one.
  const [focusAt, setFocusAt] = useState<Record<string, number>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});

  const chipIndex = (q: Question) =>
    focusAt[q.id] ?? Math.max(0, q.options.indexOf(picked[q.id] ?? ""));

  // Focus moves into the card as it opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on mount
  useEffect(() => {
    const first = questions[0];
    if (first) chips.current[first.id]?.[chipIndex(first)]?.focus({ preventScroll: true });
  }, []);

  const answers = (): QuestionAnswer[] =>
    questions.map((q) => ({
      questionId: q.id,
      answer: (texts[q.id] ?? "").trim() || (picked[q.id] ?? initialAnswer(q)),
    }));

  /** Move on from question `i`: its successor's chips, or the Send button after the last. */
  const advance = (i: number) => {
    const next = questions[i + 1];
    if (next) chips.current[next.id]?.[chipIndex(next)]?.focus();
    else sendRef.current?.focus();
  };

  const onChipKey = (e: KeyboardEvent<HTMLButtonElement>, qi: number, i: number) => {
    const q = questions[qi];
    if (!q) return;
    const n = q.options.length;
    const to =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? (i + 1) % n
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? (i - 1 + n) % n
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? n - 1
              : -1;
    if (to >= 0) {
      e.preventDefault();
      chips.current[q.id]?.[to]?.focus();
    } else if (e.key === "Enter" && picked[q.id] === q.options[i]) {
      // Enter on the chip that is already picked means "continue". (preventDefault also stops the keypress
      // from activating whatever takes focus next.)
      e.preventDefault();
      advance(qi);
    }
  };

  const onRootKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onMinimise();
    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      onSubmit(answers());
    } else if (e.key === "Tab") {
      // Trap: Tab wraps inside the card while it is open.
      const els = Array.from(
        rootRef.current?.querySelectorAll<HTMLElement>("button, input") ?? [],
      ).filter((el) => el.tabIndex >= 0);
      const first = els[0];
      const last = els[els.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    }
  };

  const many = questions.length > 1;
  return (
    <motion.div
      ref={rootRef}
      role="dialog"
      aria-modal="false"
      aria-labelledby={`${uid}-title`}
      tabIndex={-1}
      inert={!present}
      variants={cardVariants}
      custom={ctx}
      initial="hidden"
      animate="shown"
      exit="exit"
      onKeyDown={onRootKey}
      className="pointer-events-auto flex max-h-full w-full max-w-[34rem] flex-col overflow-hidden rounded-xl border border-line bg-surface-raised shadow-3"
    >
      <header className="flex items-center gap-2 bg-[var(--needs-you-wash)] px-5 py-2.5">
        {/* Held still while it is open: the pulse is for getting attention, and this card already has it. */}
        <NeedsYouDot pulse={false} />
        <h2
          id={`${uid}-title`}
          className="m-0 font-ui text-ui-sm font-medium text-[var(--needs-you-text)]"
        >
          {many ? "The Director has two questions" : "The Director has a question"}
        </h2>
      </header>

      <div className="flex min-h-0 flex-col gap-6 overflow-y-auto px-5 py-5">
        {questions.map((q, qi) => {
          const typed = (texts[q.id] ?? "").trim().length > 0;
          return (
            <section key={q.id} className="min-w-0">
              <p
                id={`${uid}-q-${q.id}`}
                className={`m-0 mb-3 font-text text-text ${many ? "text-heading" : "text-title"}`}
              >
                {q.text}
              </p>
              <div
                role="radiogroup"
                aria-labelledby={`${uid}-q-${q.id}`}
                data-overridden={typed}
                className="flex flex-wrap gap-2 transition-opacity duration-120 ease-out-strong data-[overridden=true]:opacity-55"
              >
                {q.options.map((opt, i) => {
                  const checked = picked[q.id] === opt;
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: a roving-tabindex radio where arrows move focus and Enter picks
                    <button
                      // biome-ignore lint/suspicious/noArrayIndexKey: options are plain strings and may repeat
                      key={`${opt}-${i}`}
                      ref={(el) => {
                        const row = chips.current[q.id] ?? [];
                        row[i] = el;
                        chips.current[q.id] = row;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      data-checked={checked}
                      tabIndex={chipIndex(q) === i ? 0 : -1}
                      onFocus={() => setFocusAt((f) => ({ ...f, [q.id]: i }))}
                      onClick={() => setPicked((p) => ({ ...p, [q.id]: opt }))}
                      onKeyDown={(e) => onChipKey(e, qi, i)}
                      className="group flex min-h-9 max-w-full cursor-pointer items-start gap-2 rounded-sm border border-line bg-surface px-3 py-2 text-left font-ui text-ui text-text transition-[transform,background-color,border-color] duration-120 ease-out-strong hover:border-faint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:scale-[.97] data-[checked=true]:border-accent data-[checked=true]:bg-accent-wash"
                    >
                      <Tick checked={checked} />
                      <span className="min-w-0 break-words">{opt}</span>
                      {opt === q.default ? (
                        <span className="shrink-0 rounded-xs bg-accent-wash px-1.5 py-[3px] text-micro font-medium text-accent group-data-[checked=true]:bg-surface-raised">
                          Suggested
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
              <label className="mt-3 block">
                <span className="mb-1 block font-ui text-micro text-muted">
                  Or say it your own way
                </span>
                <input
                  type="text"
                  value={texts[q.id] ?? ""}
                  autoComplete="off"
                  enterKeyHint={qi === questions.length - 1 ? "send" : "next"}
                  placeholder="Type your own answer"
                  aria-describedby={typed ? `${uid}-over-${q.id}` : undefined}
                  onChange={(e) => setTexts((t) => ({ ...t, [q.id]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing)
                      return;
                    e.preventDefault();
                    if (qi === questions.length - 1) onSubmit(answers());
                    else advance(qi);
                  }}
                  className="w-full rounded-md border border-line bg-surface px-3 py-2 font-text text-read text-text placeholder:text-faint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                />
                {typed ? (
                  <span
                    id={`${uid}-over-${q.id}`}
                    className="mt-1 block font-ui text-micro text-muted"
                  >
                    Your words are sent instead of the choice above.
                  </span>
                ) : null}
              </label>
            </section>
          );
        })}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line-soft px-5 py-3">
        <p className="m-0 font-ui text-micro text-muted">
          Arrows move · Enter picks, again to continue · Esc for later
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onMinimise}
            className="min-h-8 cursor-pointer rounded-md border border-line bg-surface px-3 font-ui text-ui text-text transition-[transform,background-color] duration-120 ease-out-strong hover:bg-line-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:scale-[.97]"
          >
            Later
          </button>
          <button
            ref={sendRef}
            type="button"
            onClick={() => onSubmit(answers())}
            aria-keyshortcuts="Control+Enter"
            className="min-h-8 cursor-pointer rounded-md border border-transparent bg-accent-fill px-4 font-ui text-ui font-medium text-on-accent transition-[transform,filter] duration-120 ease-out-strong hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:scale-[.97]"
          >
            {many ? "Send answers" : "Send answer"}
          </button>
        </div>
      </footer>
    </motion.div>
  );
}

/* ---------- the layer: backdrop, card, badge, envelope ---------- */

interface Geo {
  /** The Director's hand, in the layer's own coordinates. */
  hand: Point;
  /** Top-centre of the hand: where the badge sits. */
  top: Point;
  centre: Point;
}

const same = (a: Point, b: Point) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;

export function QuestionCard({
  questions,
  from,
  onAnswer,
  onMinimise,
  onRestore,
  open,
  minimised,
  timeScale = 1,
}: QuestionCardProps) {
  const reduced = useMotionReduced();
  const pulse = useNeedsYouPulse();
  const layerRef = useRef<HTMLDivElement>(null);
  const badgeRef = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const [geo, setGeo] = useState<Geo | null>(null);
  const [flight, setFlight] = useState<{ from: Point; to: Point } | null>(null);
  const qKey = questions.map((q) => q.id).join("|");
  const [sentKey, setSentKey] = useState<string | null>(null);
  const sent = sentKey === qKey;

  const showCard = open && !minimised && !sent;
  const showBadge = open && minimised && !sent;

  // Where the hand is, in the layer's coordinates. Re-measured on resize.
  const hx = isRect(from) ? from.left + from.width / 2 : from.x;
  const hy = isRect(from) ? from.top + from.height / 2 : from.y;
  const topY = isRect(from) ? from.top : from.y;
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    const measure = () => {
      const r = layer.getBoundingClientRect();
      const next: Geo = {
        hand: { x: hx - r.left, y: hy - r.top },
        top: { x: hx - r.left, y: topY - r.top },
        centre: { x: r.width / 2, y: r.height / 2 },
      };
      setGeo((g) =>
        g && same(g.hand, next.hand) && same(g.top, next.top) && same(g.centre, next.centre)
          ? g
          : next,
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(layer);
    return () => ro.disconnect();
  }, [hx, hy, topY]);

  // A fresh open starts a fresh round (the same questions can be asked again after a restart).
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current) setSentKey(null);
    wasOpen.current = open;
  }, [open]);

  // Focus: remember where it was before the card took it (layout effects run before the card's own focus effect).
  const wasShown = useRef(false);
  useLayoutEffect(() => {
    if (showCard && !wasShown.current) {
      const a = document.activeElement;
      if (a instanceof HTMLElement && a !== document.body && a !== badgeRef.current) {
        returnTo.current = a;
      }
    }
  }, [showCard]);
  // ...and give it back when the card leaves (Esc, Later, or sent), unless the user already went elsewhere.
  useEffect(() => {
    if (wasShown.current && !showCard) {
      const a = document.activeElement;
      const lost = !a || a === document.body || !!layerRef.current?.contains(a);
      if (lost) {
        const back = returnTo.current?.isConnected ? returnTo.current : badgeRef.current;
        back?.focus({ preventScroll: true });
      }
    }
    wasShown.current = showCard;
  }, [showCard]);

  const submit = (answers: QuestionAnswer[]) => {
    onAnswer(answers);
    setSentKey(qKey);
    if (geo) setFlight({ from: geo.centre, to: geo.hand });
  };

  const ctx: Ctx = {
    dx: geo ? geo.hand.x - geo.centre.x : 0,
    dy: geo ? geo.hand.y - geo.centre.y : 0,
    mode: sent ? "fold" : "hand",
    reduced,
  };
  const n = questions.length;

  return (
    <div
      ref={layerRef}
      data-testid="question-layer"
      className="pointer-events-none absolute inset-0 z-40"
    >
      <NeedsYouStyles />
      {/* Dimmed, not blocked: the app behind stays interactive. */}
      <motion.div
        aria-hidden
        className="absolute inset-0 bg-[rgb(12_16_28/0.4)]"
        initial={false}
        animate={{ opacity: showCard ? 1 : 0 }}
        transition={{ duration: showCard ? 0.24 : 0.18, ease: [0.23, 1, 0.32, 1] }}
      />
      <div className="pointer-events-none absolute inset-0 grid place-items-center p-4">
        <AnimatePresence custom={ctx}>
          {geo && showCard ? (
            <Sheet
              key={qKey}
              questions={questions}
              ctx={ctx}
              onSubmit={submit}
              onMinimise={onMinimise}
            />
          ) : null}
        </AnimatePresence>
      </div>

      {geo ? (
        <div
          className="absolute"
          style={{
            left: geo.top.x,
            top: geo.top.y,
            transform: "translate(-50%, calc(-100% - 8px))",
          }}
        >
          <AnimatePresence>
            {showBadge ? (
              <motion.button
                ref={badgeRef}
                type="button"
                data-testid="needs-you-badge"
                data-pulse={pulse}
                onClick={onRestore}
                aria-label={`${n === 1 ? "The Director has a question" : `The Director has ${n} questions`}. Open it`}
                initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.6 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, transition: { duration: 0.15 } }}
                transition={
                  reduced
                    ? { duration: 0.18 }
                    : { type: "spring", visualDuration: 0.35, bounce: 0.25 }
                }
                style={{ transformOrigin: "50% 100%" }}
                className="ny-halo pointer-events-auto flex min-h-8 cursor-pointer items-center gap-2 whitespace-nowrap rounded-full border border-[var(--needs-you)] bg-surface-raised bg-[image:linear-gradient(var(--needs-you-wash),var(--needs-you-wash))] px-3 font-ui text-ui-sm font-medium text-[var(--needs-you-text)] shadow-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
              >
                <NeedsYouDot pulse />
                {n === 1 ? "Needs you" : `Needs you · ${n}`}
              </motion.button>
            ) : null}
          </AnimatePresence>
        </div>
      ) : null}

      {flight ? (
        <Flight
          kind="envelope"
          from={flight.from}
          to={flight.to}
          delay={0.12}
          timeScale={timeScale}
          onDone={() => setFlight(null)}
        />
      ) : null}
      <span role="status" className="sr-only">
        {showBadge ? "Question set aside. It still needs you." : ""}
      </span>
    </div>
  );
}
