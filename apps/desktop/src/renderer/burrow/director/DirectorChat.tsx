import { AnimatePresence, motion, useIsPresent } from "motion/react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "../../components/Button";
import { LatestPill } from "../../components/motion/LatestPill";
import { TypeOn } from "../../components/motion/TypeOn";
import { useSpringAutoScroll } from "../../components/motion/useSpringAutoScroll";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import {
  activityKey,
  type Bounds,
  type ChatMessage,
  type ChatRect,
  counterMessage,
  draftStatus,
  groupMessages,
  IDLE_COLLAPSE_MS,
  idleCollapseDelay,
  isSendKey,
  lastDirectorLine,
  MAX_MESSAGE_LENGTH,
  occupiedRect,
  type Point,
  panelPlacement,
  pillWidth,
  queuedCount,
  queuedTag,
  rectEquals,
  shouldOpenOnSlash,
} from "./chat-model";

/** The rect the chat occupies (stage coordinates, whole px). `expanded` says whether it is the thread or the pill. */
export type DirectorChatRect = ChatRect & { expanded: boolean };

export interface DirectorChatProps {
  messages: readonly ChatMessage[];
  /** The customer sent `text` (trimmed, 1 to 2000 characters). The box is cleared; the parent appends the message. */
  onSend: (text: string) => void;
  /** Bots are working: enables the idle auto-collapse. */
  busy?: boolean;
  /** A question card is open: sending still works, but the parent should add the message as `queued`. */
  questionOpen?: boolean;
  /**
   * What holds a sent message (the engine answers neither until the customer does): an open question round, or a brief
   * waiting for approval. Overrides `questionOpen` for the hint; either one marks the hold.
   */
  hold?: "question" | "brief" | null;
  /**
   * The point under the Director, in the stage's coordinates (the chat is absolutely positioned in its nearest
   * positioned ancestor, which is the stage). Omitted: top centre of the stage.
   */
  anchor?: Point;
  /** Fires when the occupied rect changes (and once on mount), so the board can reflow around the thread. */
  onRectChange?: (rect: DirectorChatRect) => void;
  /** Controlled. Omit for uncontrolled (seeded by `defaultExpanded`). */
  expanded?: boolean;
  defaultExpanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** Idle time before the thread springs back while `busy`. Default 6000 ms (stories shorten it). */
  idleMs?: number;
  className?: string;
}

type CloseReason = "escape" | "button" | "idle";

const EASE = [0.23, 1, 0.32, 1] as const; // ease-out-strong
/** spring.settle-ish: a touch of life on the way out of the pill, and no more (DESIGN.md 4). */
const OPEN_SPRING = { type: "spring", visualDuration: 0.38, bounce: 0.1 } as const;
/** The thread starts as a pill-sized sliver of itself, never from zero. */
const START_SCALE_Y = 0.12;

const CSS = `
.dc{--dc-ink:color-mix(in srgb,var(--ce-text) 78%,transparent);--dc-wash:color-mix(in srgb,#efe4cc 88%,transparent)}
[data-theme="dark"] .dc{--dc-wash:rgba(239,228,204,.1)}
.dc-ink{position:relative;isolation:isolate;border:1.4px solid var(--dc-ink);border-radius:18px 14px 20px 12px/13px 20px 12px 17px;background:var(--ce-surface-raised);box-shadow:var(--ce-shadow-2)}
.dc-ink::before{content:"";position:absolute;inset:-1px;z-index:-1;border-radius:inherit;background:var(--dc-wash);border:1px solid color-mix(in srgb,var(--dc-ink) 26%,transparent);transform:translate(2px,-1.5px) rotate(-.4deg);pointer-events:none}
.dc-line{display:flex;flex-direction:column-reverse;max-height:2.7em;overflow:hidden;line-height:1.35;text-align:left;font:italic 400 13px/1.35 var(--font-text)}
.dc-line>*{display:block;flex-shrink:0}
.dc-log{mask-image:linear-gradient(to bottom,transparent 0,#000 10px)}
.dc-bubble{border-radius:11px 8px 12px 7px/8px 12px 7px 11px}
`;

// ---------------------------------------------------------------------------------------------------------------

interface Size {
  width: number;
  height: number;
}

/** Report an element's layout size (transform-free) whenever it changes. */
function useLayoutSize(onSize: (size: Size) => void) {
  const ref = useRef<HTMLElement | null>(null);
  const cb = useRef(onSize);
  cb.current = onSize;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => cb.current({ width: el.offsetWidth, height: el.offsetHeight });
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return ref;
}

const keepSize = (next: Size) => (prev: Size | null) =>
  prev && prev.width === next.width && prev.height === next.height ? prev : next;

export function DirectorChat({
  messages,
  onSend,
  busy = false,
  questionOpen = false,
  hold = null,
  anchor,
  onRectChange,
  expanded: expandedProp,
  defaultExpanded = false,
  onExpandedChange,
  idleMs = IDLE_COLLAPSE_MS,
  className = "",
}: DirectorChatProps) {
  const reduced = useMotionReduced();
  const uid = useId();
  const inputId = `dc-input-${uid}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState<Bounds | null>(null);
  const [pillSize, setPillSize] = useState<Size | null>(null);
  const [panelSize, setPanelSize] = useState<Size | null>(null);

  const [inner, setInner] = useState(defaultExpanded);
  const expanded = expandedProp ?? inner;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const onExpandedChangeRef = useRef(onExpandedChange);
  onExpandedChangeRef.current = onExpandedChange;
  const restoreFocus = useRef(false);

  const setExpanded = useCallback((next: boolean) => {
    if (expandedRef.current === next) return;
    setInner(next);
    onExpandedChangeRef.current?.(next);
  }, []);
  const open = useCallback(() => {
    restoreFocus.current = false;
    setExpanded(true);
  }, [setExpanded]);
  const close = useCallback(
    (reason: CloseReason) => {
      restoreFocus.current = reason !== "idle"; // an idle collapse never had focus to give back
      setExpanded(false);
    },
    [setExpanded],
  );

  // The stage: the nearest positioned ancestor. The thread's 30% / 50% caps are measured against it.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const host = (root?.offsetParent as HTMLElement | null) ?? root?.parentElement;
    if (!host) return;
    const read = () => {
      const next = { width: host.clientWidth, height: host.clientHeight };
      setBounds((prev) =>
        prev && prev.width === next.width && prev.height === next.height ? prev : next,
      );
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  // `/` opens it (or jumps back into the box) unless focus is already in a text field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target instanceof HTMLElement ? e.target : null;
      const ok = shouldOpenOnSlash({
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        isComposing: e.isComposing,
        defaultPrevented: e.defaultPrevented,
        target: t && {
          tagName: t.tagName,
          isContentEditable: t.isContentEditable,
          role: t.getAttribute("role"),
        },
      });
      if (!ok) return;
      e.preventDefault();
      if (expandedRef.current) document.getElementById(inputId)?.focus({ preventScroll: true });
      else open();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [inputId, open]);

  // Esc or the close button gives focus back to the pill, which is already there (kept mounted, only hidden).
  const pillRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!expanded && restoreFocus.current) {
      restoreFocus.current = false;
      pillRef.current?.focus({ preventScroll: true });
    }
  }, [expanded]);

  const ready = bounds !== null;
  useLayoutEffect(() => {
    const el = pillRef.current;
    if (!ready || !el) return;
    const read = () => {
      const next = { width: el.offsetWidth, height: el.offsetHeight };
      setPillSize(keepSize(next));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ready]);

  const atX = anchor ? anchor.x : bounds ? bounds.width / 2 : 0;
  const atY = anchor ? anchor.y : 0;
  const size = expanded ? panelSize : pillSize;
  const rect = useMemo(
    () => (bounds && size ? occupiedRect({ x: atX, y: atY }, bounds, expanded, size) : null),
    [atX, atY, bounds, expanded, size],
  );
  const emitted = useRef<DirectorChatRect | null>(null);
  const onRectChangeRef = useRef(onRectChange);
  onRectChangeRef.current = onRectChange;
  useEffect(() => {
    if (!rect) return;
    const prev = emitted.current;
    if (prev && prev.expanded === expanded && rectEquals(prev, rect)) return;
    const next = { ...rect, expanded };
    emitted.current = next;
    onRectChangeRef.current?.(next);
  }, [rect, expanded]);

  const line = lastDirectorLine(messages);
  const held = queuedCount(messages);
  const placement = bounds ? panelPlacement({ x: atX, y: atY }, bounds) : null;

  return (
    <div
      ref={rootRef}
      data-testid="director-chat"
      data-expanded={expanded}
      className={`dc pointer-events-none absolute z-30 size-0 ${className}`}
      style={anchor ? { left: anchor.x, top: anchor.y } : { left: "50%", top: 0 }}
    >
      <style href="director-chat" precedence="default">
        {CSS}
      </style>
      {placement ? (
        <>
          <motion.button
            ref={(el) => {
              pillRef.current = el;
            }}
            type="button"
            data-testid="director-chat-pill"
            aria-expanded={expanded}
            aria-keyshortcuts="/"
            inert={expanded}
            onClick={open}
            animate={{ opacity: expanded ? 0 : 1 }}
            initial={false}
            transition={{ duration: reduced ? 0 : expanded ? 0.1 : 0.2, ease: EASE }}
            className="dc-ink pointer-events-auto absolute top-0 left-0 flex cursor-pointer items-center gap-2 px-3 py-2 text-left text-text transition-[background-color] duration-120 ease-out-strong hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:scale-[.985]"
            style={{ width: pillWidth(placement.width), x: "-50%" }}
          >
            <span className="sr-only">Open chat with the Director. </span>
            <span className="dc-line min-w-0 flex-1">
              {line ? (
                <TypeOn text={line.text} provisional={line.provisional} />
              ) : (
                <span className="text-muted">Say something to the Director</span>
              )}
            </span>
            {held > 0 ? (
              <span
                data-testid="director-chat-pill-queued"
                className="shrink-0 rounded-xs bg-accent-wash px-1.5 py-[3px] font-ui text-micro font-semibold tabular-nums text-accent"
              >
                {held} queued
              </span>
            ) : null}
            <kbd
              aria-hidden
              className="shrink-0 rounded-xs border border-line bg-surface px-1.5 py-[3px] font-ui text-micro font-semibold text-muted"
            >
              /
            </kbd>
          </motion.button>

          <AnimatePresence initial={false}>
            {expanded ? (
              <Thread
                key="thread"
                messages={messages}
                busy={busy}
                hold={hold ?? (questionOpen ? "question" : null)}
                onSend={onSend}
                onClose={close}
                onSize={(size) => setPanelSize(keepSize(size))}
                idleMs={idleMs}
                inputId={inputId}
                left={placement.left - atX}
                width={placement.width}
                maxHeight={placement.maxHeight}
                originX={placement.originX}
                pillWidth={pillWidth(placement.width)}
              />
            ) : null}
          </AnimatePresence>
        </>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------

interface ThreadProps {
  messages: readonly ChatMessage[];
  busy: boolean;
  hold: "question" | "brief" | null;
  onSend: (text: string) => void;
  onClose: (reason: CloseReason) => void;
  onSize: (size: Size) => void;
  idleMs: number;
  inputId: string;
  left: number;
  width: number;
  maxHeight: number;
  originX: number;
  pillWidth: number;
}

function Thread({
  messages,
  busy,
  hold,
  onSend,
  onClose,
  onSize,
  idleMs,
  inputId,
  left,
  width,
  maxHeight,
  originX,
  pillWidth: fromWidth,
}: ThreadProps) {
  const reduced = useMotionReduced();
  const present = useIsPresent();
  const hintId = `${inputId}-hint`;
  const sectionRef = useLayoutSize(onSize);
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState("");
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const groups = useMemo(() => groupMessages(messages), [messages]);
  const key = activityKey(messages);
  const { atBottom, scrollToLatest } = useSpringAutoScroll(logRef, { deps: [key] });
  const status = draftStatus(draft);
  const note = counterMessage(status);

  // Opening moves focus into the box.
  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  // Grow the box with its text up to ~4 lines, then scroll. Runs on text change only.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `draft` is the trigger, the effect reads the DOM
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 104)}px`;
    el.style.overflowY = el.scrollHeight > 104 ? "auto" : "hidden";
  }, [draft]);

  // Idle: springs back after `idleMs` of no activity while bots work. Hover, focus and a draft all pause it, and
  // every change below restarts the clock, so the delay is always measured from the last thing that happened.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the activity signal that restarts the clock
  useEffect(() => {
    if (!present) return;
    const delay = idleCollapseDelay({ expanded: true, busy, hovered, focused, draft }, idleMs);
    if (delay === null) return;
    const t = setTimeout(() => closeRef.current("idle"), delay);
    return () => clearTimeout(t);
  }, [present, busy, hovered, focused, draft, key, idleMs]);

  // Which messages arrived after the thread opened (they ease in), and which of the Director's were streamed
  // or arrived live (they type on). Everything already there when it opened is plain text.
  const known = useRef<Set<string>>(new Set(messages.map((m) => m.id)));
  const typed = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const m of messages) {
      if (m.from === "director" && (m.provisional || !known.current.has(m.id))) {
        typed.current.add(m.id);
      }
      known.current.add(m.id);
    }
  }, [messages]);

  const send = () => {
    if (!status.canSend) return;
    onSend(draft.trim());
    setDraft("");
    scrollToLatest();
    inputRef.current?.focus({ preventScroll: true });
  };

  const onSectionKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation(); // the question card's own Esc is not ours
    onClose("escape");
  };

  const shown = reduced ? { opacity: 1 } : { opacity: 1, scaleX: 1, scaleY: 1 };
  const sliver = reduced
    ? { opacity: 0 }
    : { opacity: 0, scaleX: fromWidth / width, scaleY: START_SCALE_Y };

  return (
    <motion.section
      ref={(el) => {
        sectionRef.current = el;
      }}
      id={`${inputId}-thread`}
      aria-label="Chat with the Director"
      data-testid="director-chat-thread"
      inert={!present}
      onKeyDown={onSectionKeyDown}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      initial={sliver}
      animate={shown}
      exit={{ ...sliver, transition: { duration: reduced ? 0 : 0.15, ease: EASE } }}
      transition={
        reduced
          ? { duration: 0 }
          : { default: OPEN_SPRING, opacity: { duration: 0.16, ease: EASE } }
      }
      className="dc-ink pointer-events-auto absolute top-0 flex flex-col text-text"
      style={{ left, width, maxHeight, transformOrigin: `${originX * 100}% 0%` }}
    >
      <motion.div
        initial={reduced ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: reduced ? 0 : 0.2, delay: reduced ? 0 : 0.1, ease: EASE }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <header className="flex items-center justify-between gap-2 px-3 pt-2.5 pb-1">
          <h2 className="m-0 flex flex-col font-text text-[15px] font-medium italic leading-tight text-text">
            Director
            <svg viewBox="0 0 60 4" width="52" height="4" aria-hidden className="overflow-visible">
              <path
                d="M1 2.5 C15 0.5 35 3.8 59 1.2"
                fill="none"
                strokeLinecap="round"
                className="stroke-thread"
                strokeWidth="1.3"
              />
            </svg>
          </h2>
          <div className="flex items-center gap-1.5">
            <kbd
              aria-hidden
              className="rounded-xs border border-line bg-surface px-1.5 py-[3px] font-ui text-micro font-semibold text-muted"
            >
              Esc
            </kbd>
            <button
              type="button"
              aria-label="Collapse chat"
              data-testid="director-chat-collapse"
              onClick={() => onClose("button")}
              className="inline-flex size-7 items-center justify-center rounded-md text-muted transition-[transform,background-color,color] duration-120 ease-out-strong hover:bg-accent-wash hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:scale-[.97]"
            >
              <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none">
                <path
                  d="M4 6.5l4 4 4-4"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>
        </header>

        <div className="relative flex min-h-24 flex-initial flex-col overflow-hidden">
          <div
            ref={logRef}
            role="log"
            aria-label="Conversation with the Director"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be keyboard reachable
            tabIndex={0}
            data-testid="director-chat-log"
            className="dc-log flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
          >
            {groups.length === 0 ? (
              <p className="m-0 font-text text-read italic text-muted">
                Nothing said yet. Ask the Director anything, or steer the build.
              </p>
            ) : null}
            {groups.map((g) => (
              <div
                key={g.id}
                data-from={g.from}
                className={`flex flex-col gap-1.5 ${g.from === "customer" ? "items-end" : "items-start"}`}
              >
                {g.messages.map((m) => (
                  <Bubble
                    key={m.id}
                    message={m}
                    animateIn={!reduced && !known.current.has(m.id)}
                    typeOn={
                      m.from === "director" &&
                      (m.provisional || typed.current.has(m.id) || !known.current.has(m.id))
                    }
                  />
                ))}
                <AnimatePresence initial={false}>
                  {g.queued > 0 ? (
                    <motion.p
                      key="queued"
                      data-testid="director-chat-queued"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.15 } }}
                      transition={{ duration: reduced ? 0 : 0.2, ease: EASE }}
                      className="m-0 flex items-center gap-1 font-text text-ui-sm italic text-muted"
                    >
                      <ClockGlyph />
                      {queuedTag(g.queued)}
                    </motion.p>
                  ) : null}
                </AnimatePresence>
              </div>
            ))}
          </div>
          <LatestPill visible={!atBottom} onClick={scrollToLatest} />
        </div>

        <div className="flex flex-col gap-1.5 border-t border-line-soft px-3 pt-2.5 pb-3">
          <div className="flex items-end gap-2">
            <label htmlFor={inputId} className="sr-only">
              Message the Director
            </label>
            <textarea
              ref={inputRef}
              id={inputId}
              data-testid="director-chat-input"
              rows={1}
              value={draft}
              placeholder="Message the Director"
              aria-describedby={hintId}
              aria-invalid={status.level === "over" ? true : undefined}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (
                  isSendKey({
                    key: e.key,
                    shiftKey: e.shiftKey,
                    isComposing: e.nativeEvent.isComposing,
                  })
                ) {
                  e.preventDefault();
                  send();
                }
              }}
              className={`block min-h-8 min-w-0 flex-1 resize-none rounded-md border bg-surface-raised px-3 py-1.5 font-ui text-ui text-text shadow-1 transition-[border-color] duration-120 ease-out-strong placeholder:text-faint ${status.level === "over" ? "border-danger" : "border-line hover:border-faint"}`}
            />
            <Button
              variant="primary"
              size="md"
              disabled={!status.canSend}
              onClick={send}
              aria-label="Send message"
              data-testid="director-chat-send"
            >
              Send
            </Button>
          </div>
          <p
            id={hintId}
            className="m-0 flex items-baseline justify-between gap-3 text-micro text-muted"
          >
            <span data-testid="director-chat-hint">
              {hold === "question"
                ? "A question card is open. Messages you send now wait until you answer it."
                : hold === "brief"
                  ? "The brief is waiting for your OK. Messages you send now wait until you approve it."
                  : "Enter sends, Shift+Enter adds a line."}
            </span>
            {status.level !== "ok" ? (
              <span
                className={`shrink-0 tabular-nums ${status.level === "over" ? "text-danger" : "text-warning"}`}
              >
                {status.count} / {MAX_MESSAGE_LENGTH}
              </span>
            ) : null}
          </p>
          {/* Polite, and only near or over the limit: never per keystroke. */}
          <span role="status" className="sr-only">
            {note}
          </span>
        </div>
      </motion.div>
    </motion.section>
  );
}

// ---------------------------------------------------------------------------------------------------------------

function Bubble({
  message,
  animateIn,
  typeOn,
}: {
  message: ChatMessage;
  animateIn: boolean;
  typeOn: boolean;
}) {
  const customer = message.from === "customer";
  return (
    <motion.div
      initial={animateIn ? { opacity: 0, y: 6 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: EASE }}
      data-testid={customer ? "director-chat-customer" : "director-chat-director"}
      data-queued={message.queued ? true : undefined}
      className={
        customer
          ? `dc-bubble max-w-[88%] whitespace-pre-wrap break-words border px-3 py-1.5 font-ui text-ui text-text ${message.queued ? "border-dashed border-line bg-surface" : "border-transparent bg-accent-wash"}`
          : "max-w-[94%] whitespace-pre-wrap break-words border-l-[1.5px] border-thread pl-2.5 font-text text-read text-text"
      }
    >
      {typeOn ? <TypeOn text={message.text} provisional={message.provisional} /> : message.text}
    </motion.div>
  );
}

/** A small hand-inked clock, hands still: "held, not lost" without a looping animation. */
function ClockGlyph() {
  return (
    <svg
      viewBox="-7 -7 14 14"
      width="13"
      height="13"
      aria-hidden
      className="shrink-0 overflow-visible"
    >
      <path
        d="M0 -5.8 C3.6 -6 6 -3.2 5.8 0.2 C5.6 3.6 3 6 -0.2 5.8 C-3.8 5.6 -6 3 -5.8 -0.4 C-5.6 -3.4 -3.4 -5.4 0.6 -5.9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
      />
      <path
        d="M0 0 L2.6 0.4 M0 0 L0 -4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </svg>
  );
}
