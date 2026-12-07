/* <PeekPanel>: the per-bot side sheet of the Burrow (spec section 6, "Peek panel"; live content 4.7). Prop-driven:
   the parent (D6) feeds it from the order.* events. It shows one bot: the bot itself and its order state, the task
   note, the lore cards it used, its typed live output (provisional until the order completes, then reconciled),
   a result / no-op / stale / failure notice, and, for a studio build's
   file write, the file as a line diff, its text fetched through the injected `loadText`). Actions are Stop
   (inline confirm), Redo with note (inline textarea) and Ask (inline input; the Director gets it as a customer message
   tagged with this bot). Lay it over a positioned ancestor: the sheet docks to its right edge, at most 30 % wide, so
   the board's critical area stays clear.

   Motion: the sheet springs in from the right (interruptible: leaving mid-entrance retargets the same spring) and
   leaves faster. Reduced motion: instant, no travel, no typing (TypeOn handles that), no auto-scroll spring.
   Focus: it moves into the sheet when it opens; Esc (or the close button) hands it back to the element that was
   focused when the sheet opened, normally the bot that opened it. Esc first cancels an open inline form. It is a
   non-modal dialog: the board behind stays live, so there is no focus trap and no backdrop. */
import type { BotType, OrderState } from "@ce/contracts";
import { AnimatePresence, motion } from "motion/react";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "../../components/Button";
import { LatestPill } from "../../components/motion/LatestPill";
import { TypeOn } from "../../components/motion/TypeOn";
import { useSpringAutoScroll } from "../../components/motion/useSpringAutoScroll";
import { TextArea } from "../../components/TextArea";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { Bot } from "../bots/Bot";
import type { BotState } from "../bots/bot-look";
import type { DrawerCard } from "../drawer/drawer-model";
import { DrawerStyles, IndexCard } from "../drawer/IndexCard";
import { FileDiffView, type LoadFileText, type PeekFileWrite } from "./FileDiff";

interface PeekBot {
  id: string;
  type: BotType;
  name: string;
  roleLabel: string;
  variant: number;
  state: BotState;
}

interface PeekOrder {
  id: string;
  task: string;
  state: OrderState;
  /** Studio: the path globs the order may write (`src/**`). */
  writes?: readonly string[];
  /** Queued only: why it waits (`quota`, `dependency`, …). */
  waitReason?: string;
  /** Completed with nothing to write: the bot's reason. */
  noop?: string;
  /** Finished, but something it read has changed since. */
  stale?: boolean;
  /** Failed or rejected: why. */
  reason?: string;
}

interface PeekOutputField {
  fieldPath: string;
  text: string;
  /** True while the text is the live stream; false once reconciled to the validated output. */
  provisional: boolean;
}

export interface PeekPanelProps {
  bot: PeekBot;
  order?: PeekOrder;
  output: readonly PeekOutputField[];
  /** The dataset cards the bot read, as the drawer builds them. */
  loreCards: readonly DrawerCard[];
  /** A studio build's file write to show as a line diff. Needs `loadText`. */
  file?: PeekFileWrite;
  /** Fetches a file's text at a hash (Phase U: `readProjectFile`). Without it `file` is not shown. */
  loadText?: LoadFileText;
  /** Show the sheet. False plays the exit; the parent unmounts nothing. Default true. */
  open?: boolean;
  /** Where focus goes when the sheet closes. Default: the element focused when it opened. */
  returnFocusTo?: () => HTMLElement | null;
  onStop: () => void;
  onRedo: (note: string) => void;
  onAsk: (text: string) => void;
  onClose: () => void;
}

const ACTIVE: readonly OrderState[] = ["queued", "admitted", "running", "input-required"];
const isActive = (s: OrderState | undefined) => s !== undefined && ACTIVE.includes(s);

/** spring.settle-ish for a sheet; the exit is a quicker, bounce-free spring (exits are faster than entrances). */
const ENTER = { type: "spring", visualDuration: 0.42, bounce: 0.08 } as const;
const LEAVE = { type: "spring", visualDuration: 0.26, bounce: 0 } as const;
const EASE = [0.23, 1, 0.32, 1] as const;
/** Text that is already settled (an old order opened) types in fast: it is reading material, not a performance. */
const SETTLED_CPS = 320;

/* ---------- words ---------- */

interface Chip {
  label: string;
  dot: string;
}
const ORDER_CHIP: Record<OrderState, Chip> = {
  queued: { label: "Queued", dot: "bg-cue-clear" },
  admitted: { label: "Starting", dot: "bg-cue-clear" },
  running: { label: "Working", dot: "bg-cue-go" },
  "input-required": { label: "Needs you", dot: "bg-cue-standby" },
  completed: { label: "Done", dot: "bg-success" },
  failed: { label: "Failed", dot: "bg-danger" },
  canceled: { label: "Stopped", dot: "bg-cue-clear" },
  rejected: { label: "Rejected", dot: "bg-danger" },
  interrupted: { label: "Interrupted", dot: "bg-cue-clear" },
};
const BOT_CHIP: Record<BotState, Chip> = {
  idle: { label: "Idle", dot: "bg-cue-off" },
  working: { label: "Working", dot: "bg-cue-go" },
  queued: { label: "Queued", dot: "bg-cue-clear" },
  "needs-you": { label: "Needs you", dot: "bg-cue-standby" },
  sleeping: { label: "Asleep", dot: "bg-cue-off" },
  hatching: { label: "Hatching", dot: "bg-cue-go" },
  retiring: { label: "Retiring", dot: "bg-cue-clear" },
};

const WAIT_PHRASE: Record<string, string> = {
  dependency: "an earlier order has to finish first",
  scope: "another bot is writing the same files",
  quota: "the model quota is full",
  memory: "memory is tight",
  renderer: "the renderer is busy",
  crew: "the crew is at its size cap",
};
/** The globs an order may write, as one short line: the first three, then a count. */
const writesText = (writes: readonly string[]) =>
  writes.length <= 3
    ? writes.join(", ")
    : `${writes.slice(0, 3).join(", ")} and ${writes.length - 3} more`;
const waitPhrase = (reason: string | undefined) =>
  reason ? (WAIT_PHRASE[reason] ?? reason) : "the crew is busy";

/** Streamed fields grouped by path, first-seen order; two entries for one path read as one stream. */
function groupOutput(output: readonly PeekOutputField[]): PeekOutputField[] {
  const groups = new Map<string, PeekOutputField>();
  for (const o of output) {
    const g = groups.get(o.fieldPath);
    groups.set(
      o.fieldPath,
      g
        ? {
            fieldPath: o.fieldPath,
            text: g.text + o.text,
            provisional: g.provisional || o.provisional,
          }
        : o,
    );
  }
  return [...groups.values()];
}

/* ---------- small parts ---------- */

const LABEL = "m-0 font-ui text-micro font-medium uppercase tracking-[0.08em] text-muted";

function ClockIcon() {
  return (
    <svg aria-hidden viewBox="-7 -7 14 14" className="size-3.5 shrink-0" fill="none">
      <path
        d="M0 -5.8 C3.6 -6 6 -3.2 5.8 0.2 C5.6 3.6 3 6 -0.2 5.8 C-3.8 5.6 -6 3 -5.8 -0.4 C-5.6 -3.4 -3.4 -5.4 0.6 -5.9 M0 0 L2.6 0.4 M0 0 L0 -3.6"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </svg>
  );
}

function NoticeIcon({ kind }: { kind: "info" | "warn" | "fail" | "ok" }) {
  const path =
    kind === "ok"
      ? "M4.4 8.4 7 11 11.8 5.2"
      : kind === "info"
        ? "M8 7.2v4M8 4.8v.1"
        : "M8 4.4v4.2M8 11v.1";
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="mt-px size-3.5 shrink-0" fill="none">
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.4" />
      <path d={path} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function Notice({
  tone,
  icon,
  title,
  children,
  testId,
}: {
  tone: "ok" | "info" | "warn" | "fail";
  icon: "info" | "warn" | "fail" | "ok";
  title: string;
  children?: ReactNode;
  testId: string;
}) {
  const color = {
    ok: "text-success",
    info: "text-muted",
    warn: "text-warning",
    fail: "text-danger",
  }[tone];
  return (
    <div
      role="status"
      data-testid={testId}
      className="flex gap-2 rounded-md border border-line-soft bg-surface-raised px-2.5 py-2"
    >
      <span className={color}>
        <NoticeIcon kind={icon} />
      </span>
      <div className="min-w-0">
        <p className={`m-0 font-ui text-ui-sm font-semibold ${color}`}>{title}</p>
        {children && (
          <p className="m-0 mt-0.5 break-words font-text text-[13.5px] leading-[1.4] text-text">
            {children}
          </p>
        )}
      </div>
    </div>
  );
}

/** What happened to the order, in words. Several can stack (a stale, completed result). */
function Notices({ order }: { order: PeekOrder }) {
  const { state, noop, stale, reason, writes } = order;
  return (
    <>
      {state === "completed" && noop === undefined && (
        <Notice tone="ok" icon="ok" title="Done" testId="peek-result">
          {writes?.length ? `Result written to ${writesText(writes)}.` : "Result recorded."}
        </Notice>
      )}
      {state === "completed" && noop !== undefined && (
        <Notice tone="info" icon="info" title="Nothing to change" testId="peek-noop">
          {noop}
        </Notice>
      )}
      {state === "failed" && (
        <Notice tone="fail" icon="fail" title="Failed" testId="peek-failed">
          {reason ?? "The bot could not finish this order."}
        </Notice>
      )}
      {state === "rejected" && (
        <Notice tone="fail" icon="fail" title="Rejected" testId="peek-rejected">
          {reason ?? "The workbench would not take this result."}
        </Notice>
      )}
      {state === "canceled" && (
        <Notice tone="info" icon="info" title="Stopped" testId="peek-canceled">
          This order was stopped before it finished.
        </Notice>
      )}
      {state === "interrupted" && (
        <Notice tone="info" icon="info" title="Interrupted" testId="peek-interrupted">
          The app restarted mid-order. It goes back in the queue.
        </Notice>
      )}
      {stale && (
        <Notice tone="warn" icon="warn" title="Out of date" testId="peek-stale">
          Something this bot read has changed since it finished, so the Director may redo it.
        </Notice>
      )}
    </>
  );
}

/* ---------- the scrolling body ---------- */

function PeekBody({
  bot,
  order,
  output,
  loreCards,
  file,
  loadText,
}: Pick<PeekPanelProps, "bot" | "order" | "output" | "loreCards" | "file" | "loadText">) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const groups = groupOutput(output);
  const active = order === undefined || isActive(order.state);
  const streaming = groups.some((g) => g.provisional) || (order !== undefined && active);
  const total = groups.reduce((n, g) => n + g.text.length, 0);
  const { atBottom, scrollToLatest } = useSpringAutoScroll(scrollRef, {
    deps: [groups.length, total, order?.state, order?.stale, file?.hash],
  });

  // A finished order opens at the top (task, lore, then what it wrote); a live one follows the stream.
  const liveAtOpen = useRef(streaming);
  const openAtTop = () => {
    const el = scrollRef.current;
    if (!el || liveAtOpen.current) return;
    el.scrollTop = 0;
    // A spring the hook already started toward the bottom would read our jump as its own write (its first frames sit
    // within a pixel of the top) and keep going. An upward wheel is the hook's "the reader took over": it stops the
    // spring and forgets its last write. Then the scroll event tells it where the reader is (the top, not following),
    // since the browser may send none for a jump back to where it already was.
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
    el.dispatchEvent(new Event("scroll"));
  };
  // (A passive effect on purpose: the hook attaches its scroll listener in one, and this must run after it.)
  useEffect(openAtTop, []);

  const waiting = order?.state === "queued" || order?.state === "admitted";
  const empty =
    order === undefined
      ? "Nothing on this bot's desk right now."
      : waiting
        ? `Waiting: ${waitPhrase(order.waitReason)}. Its output starts when it is admitted.`
        : order.state === "running" || order.state === "input-required"
          ? "Waiting for the first words…"
          : "No output was captured for this order.";

  return (
    <div className="relative min-h-0 flex-1">
      <DrawerStyles />
      {/* biome-ignore lint/a11y/useSemanticElements: a scroller the keyboard must reach, labelled as a region */}
      <div
        ref={scrollRef}
        role="region"
        aria-label={`${bot.name}: task, lore and output`}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable to scroll by keyboard
        tabIndex={0}
        data-testid="peek-scroll"
        className="flex h-full flex-col gap-4 overflow-y-auto overscroll-contain px-3.5 py-3 [&>*]:shrink-0"
      >
        <section
          aria-label="Task note"
          data-testid="peek-task"
          className="rounded-[3px_6px_4px_5px/5px_3px_6px_4px] border border-line bg-card-face px-3 pb-2.5 pt-2 text-card-ink shadow-1"
        >
          <p className="m-0 font-ui text-micro font-medium uppercase tracking-[0.08em] opacity-70">
            Task
          </p>
          <div aria-hidden className="mb-1.5 mt-1 h-px bg-card-red opacity-70" />
          {order ? (
            <>
              <p className="m-0 whitespace-pre-wrap break-words font-text text-[14.5px] leading-[1.45] [font-optical-sizing:auto]">
                {order.task}
              </p>
              {(order.writes?.length || waiting) && (
                <p className="m-0 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-ui text-ui-sm opacity-80">
                  {order.writes?.length ? (
                    <span>
                      Writes <strong className="font-semibold">{writesText(order.writes)}</strong>
                    </span>
                  ) : null}
                  {waiting && (
                    <span className="inline-flex items-center gap-1" data-testid="peek-wait">
                      <ClockIcon />
                      Waiting: {waitPhrase(order.waitReason)}
                    </span>
                  )}
                </p>
              )}
            </>
          ) : (
            <p className="m-0 font-text text-[14.5px] italic leading-[1.45] opacity-80">
              No task right now.
            </p>
          )}
        </section>

        {loreCards.length > 0 && (
          <section aria-label="Lore cards used" data-testid="peek-lore">
            <h3 className={LABEL}>
              Lore used <span className="tabular-nums">· {loreCards.length}</span>
            </h3>
            <ul className="-mx-3.5 m-0 mt-1 flex list-none snap-x snap-mandatory scroll-px-3.5 gap-3 overflow-x-auto px-3.5 pb-3 pt-2 [scrollbar-width:thin]">
              {loreCards.map((card) => (
                <li key={card.slug} className="w-[176px] shrink-0 snap-start">
                  <IndexCard card={card} tabbable />
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-label="Live output" data-testid="peek-output">
          <h3 className={LABEL}>Output</h3>
          {groups.length === 0 ? (
            <p className="m-0 mt-1.5 font-text text-[14px] italic leading-[1.4] text-muted">
              {empty}
            </p>
          ) : (
            <div className="mt-1.5 flex flex-col gap-3">
              {groups.map((g) => {
                const live = g.provisional && active;
                const status = live ? "draft" : g.provisional ? "unfinished" : "final";
                return (
                  <div key={g.fieldPath} data-testid="peek-field" data-field={g.fieldPath}>
                    <div className="mb-0.5 flex items-baseline justify-between gap-2 font-ui text-micro text-muted">
                      <span className="min-w-0 truncate" title={g.fieldPath}>
                        {g.fieldPath}
                      </span>
                      <span className="shrink-0 italic" data-testid="peek-field-status">
                        {status}
                      </span>
                    </div>
                    <div
                      className={`whitespace-pre-wrap break-words font-text text-read transition-colors duration-240 ease-out-strong [font-optical-sizing:auto] ${live ? "text-muted" : "text-text"}`}
                    >
                      <TypeOn
                        text={g.text}
                        provisional={live}
                        cps={live ? undefined : SETTLED_CPS}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {order && <Notices order={order} />}
        {file && loadText && <FileDiffView file={file} loadText={loadText} onSettled={openAtTop} />}
      </div>
      <LatestPill visible={!atBottom && streaming} onClick={scrollToLatest} />
    </div>
  );
}

/* ---------- actions ---------- */

type Mode = "none" | "stop" | "redo" | "ask";

function Actions({
  bot,
  order,
  rootRef,
  onStop,
  onRedo,
  onAsk,
}: Pick<PeekPanelProps, "bot" | "order" | "onStop" | "onRedo" | "onAsk"> & {
  rootRef: RefObject<HTMLDivElement | null>;
}) {
  const reduced = useMotionReduced();
  const uid = useId();
  const [mode, setMode] = useState<Mode>("none");
  const [note, setNote] = useState("");
  const [question, setQuestion] = useState("");
  const [sent, setSent] = useState(false);
  const buttons = useRef<Partial<Record<Exclude<Mode, "none">, HTMLButtonElement | null>>>({});
  const confirmRef = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const askRef = useRef<HTMLInputElement>(null);
  const canStop = isActive(order?.state);
  const canRedo = order !== undefined;

  // The order moved on while the confirm was open: there is nothing left to stop.
  useEffect(() => {
    if (mode === "stop" && !canStop) setMode("none");
  }, [mode, canStop]);

  useEffect(() => {
    if (mode === "stop") confirmRef.current?.focus();
    else if (mode === "redo") noteRef.current?.focus();
    else if (mode === "ask") askRef.current?.focus();
  }, [mode]);

  useEffect(() => {
    if (!sent) return;
    const t = setTimeout(() => setSent(false), 4000);
    return () => clearTimeout(t);
  }, [sent]);

  // Esc inside a form cancels the form only; the sheet's own Esc handler sees `none` and closes.
  const cancel = (back: Exclude<Mode, "none">) => {
    setMode("none");
    requestAnimationFrame(() => buttons.current[back]?.focus());
  };
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || mode === "none" || e.defaultPrevented) return;
      e.stopPropagation();
      e.preventDefault();
      cancel(mode);
    };
    // Capture: runs before the sheet's own Esc handling, so one Esc cancels the form and a second closes the sheet.
    root.addEventListener("keydown", onKey, true);
    return () => root.removeEventListener("keydown", onKey, true);
  });

  const toggle = (next: Exclude<Mode, "none">) => {
    setSent(false);
    setMode((m) => (m === next ? "none" : next));
  };

  const submitRedo = () => {
    const text = note.trim();
    if (!text) return;
    onRedo(text);
    setNote("");
    cancel("redo");
  };
  const submitAsk = () => {
    const text = question.trim();
    if (!text) return;
    onAsk(text);
    setQuestion("");
    setSent(true);
    cancel("ask");
  };

  const formMotion = reduced
    ? { initial: false as const, exit: { opacity: 0, transition: { duration: 0 } } }
    : {
        initial: { opacity: 0, y: 6 },
        animate: { opacity: 1, y: 0, transition: { duration: 0.24, ease: EASE } },
        exit: { opacity: 0, y: 4, transition: { duration: 0.15, ease: EASE } },
      };

  return (
    <footer className="border-t border-line-soft px-3.5 pb-3 pt-2.5" data-testid="peek-actions">
      <AnimatePresence initial={false} mode="wait">
        {mode === "stop" && (
          <motion.div
            key="stop"
            {...formMotion}
            role="group"
            aria-label="Confirm stop"
            id={`${uid}-stop`}
            className="mb-2.5 rounded-md border border-line bg-surface-raised p-2.5"
          >
            <p className="m-0 font-text text-[14px] leading-[1.35] text-text">
              Stop {bot.name}'s order? The Director is told it was stopped.
            </p>
            <div className="mt-2 flex gap-1.5">
              <Button
                ref={confirmRef}
                size="sm"
                variant="danger"
                data-testid="peek-stop-confirm"
                onClick={() => {
                  onStop();
                  cancel("stop");
                }}
              >
                Stop order
              </Button>
              <Button size="sm" variant="ghost" onClick={() => cancel("stop")}>
                Keep going
              </Button>
            </div>
          </motion.div>
        )}
        {mode === "redo" && (
          <motion.div
            key="redo"
            {...formMotion}
            role="group"
            aria-label="Redo with a note"
            id={`${uid}-redo`}
            className="mb-2.5"
          >
            <TextArea
              ref={noteRef}
              label="What should it do differently?"
              rows={3}
              value={note}

              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  submitRedo();
                }
              }}
            />
            <div className="mt-1.5 flex items-center gap-1.5">
              <Button
                size="sm"
                variant="primary"
                disabled={note.trim() === ""}
                data-testid="peek-redo-send"
                onClick={submitRedo}
              >
                Redo with this note
              </Button>
              <Button size="sm" variant="ghost" onClick={() => cancel("redo")}>
                Cancel
              </Button>
              <span className="ml-auto font-ui text-micro text-faint">Ctrl+Enter</span>
            </div>
          </motion.div>
        )}
        {mode === "ask" && (
          <motion.form
            key="ask"
            {...formMotion}
            aria-label={`Ask the Director about ${bot.name}`}
            id={`${uid}-ask`}
            className="mb-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              submitAsk();
            }}
          >
            <label htmlFor={`${uid}-ask-field`} className="text-ui-sm font-medium text-text">
              Ask the Director about {bot.name}
            </label>
            <div className="mt-1.5 flex gap-1.5">
              <input
                ref={askRef}
                id={`${uid}-ask-field`}
                type="text"
                value={question}
                maxLength={2000}
                autoComplete="off"
                placeholder="Why did it pick the kitchen?"
                onChange={(e) => setQuestion(e.target.value)}
                className="h-8 min-w-0 flex-1 rounded-md border border-line bg-surface-raised px-3 font-ui text-ui text-text placeholder:text-faint"
              />
              <Button
                size="sm"
                variant="primary"
                type="submit"
                disabled={question.trim() === ""}
                data-testid="peek-ask-send"
              >
                Send
              </Button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>

      <p
        role="status"
        aria-live="polite"
        data-testid="peek-sent"
        className={`m-0 mb-2 font-ui text-ui-sm text-success ${sent ? "" : "sr-only"}`}
      >
        {sent ? `Sent to the Director, tagged with ${bot.name}.` : ""}
      </p>

      <div className="flex flex-wrap gap-1.5">
        {canStop && (
          <Button
            ref={(el) => {
              buttons.current.stop = el;
            }}
            size="sm"
            variant="danger"
            aria-expanded={mode === "stop"}
            aria-controls={`${uid}-stop`}
            data-testid="peek-stop"
            onClick={() => toggle("stop")}
          >
            Stop
          </Button>
        )}
        {canRedo && (
          <Button
            ref={(el) => {
              buttons.current.redo = el;
            }}
            size="sm"
            aria-expanded={mode === "redo"}
            aria-controls={`${uid}-redo`}
            data-testid="peek-redo"
            onClick={() => toggle("redo")}
          >
            Redo with note
          </Button>
        )}
        <Button
          ref={(el) => {
            buttons.current.ask = el;
          }}
          size="sm"
          aria-expanded={mode === "ask"}
          aria-controls={`${uid}-ask`}
          data-testid="peek-ask"
          onClick={() => toggle("ask")}
        >
          Ask
        </Button>
      </div>
    </footer>
  );
}

/* ---------- the sheet ---------- */

function PeekSheet(props: Omit<PeekPanelProps, "open">) {
  const { bot, order, onClose, returnFocusTo } = props;
  const reduced = useMotionReduced();
  const rootRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // Whoever had focus when the sheet opened (the bot's button) gets it back. Read during the first render only.
  const [opener] = useState<Element | null>(() =>
    typeof document === "undefined" || document.activeElement === document.body
      ? null
      : document.activeElement,
  );

  const restoreFocus = () => {
    const target = returnFocusTo?.() ?? (opener instanceof HTMLElement ? opener : null);
    if (target?.isConnected) target.focus({ preventScroll: true });
  };
  const close = () => {
    restoreFocus();
    onClose();
  };

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.stopPropagation();
      close();
    }
  };

  const chip = order ? ORDER_CHIP[order.state] : BOT_CHIP[bot.state];

  return (
    <motion.div
      ref={rootRef}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-testid="peek-panel"
      data-bot={bot.id}
      onKeyDown={onKeyDown}
      initial={reduced ? { opacity: 0 } : { x: "104%", opacity: 0.4 }}
      animate={{
        x: 0,
        opacity: 1,
        transition: reduced ? { duration: 0 } : { default: ENTER, opacity: { duration: 0.18 } },
      }}
      exit={{
        ...(reduced ? null : { x: "104%" }),
        opacity: 0,
        transition: reduced
          ? { duration: 0 }
          : { default: LEAVE, opacity: { duration: 0.18, delay: 0.08 } },
      }}
      className="absolute inset-y-0 right-0 z-20 flex w-[30%] min-w-[264px] max-w-[380px] flex-col border-l border-line bg-surface text-text shadow-3 outline-none"
    >
      <header className="flex items-start gap-2.5 border-b border-line-soft py-3 pl-3 pr-2.5">
        {/* The bot itself, small: a picture here, never a second button (the board's bot is the control). Queued and
            needs-you draw a label or a "?" above the bot that would hit the sheet's edge: the chip says those. */}
        <div inert aria-hidden className="pointer-events-none -mb-1 mt-1.5 shrink-0">
          <Bot
            type={bot.type}
            variant={bot.variant}
            state={bot.state === "queued" || bot.state === "needs-you" ? "idle" : bot.state}
            name={bot.name}
            roleLabel={bot.roleLabel}
            size={44}
          />
        </div>
        <div className="min-w-0 flex-1 pt-0.5">
          <h2
            id={titleId}
            className="m-0 truncate font-text text-[17px] font-medium leading-[1.2] tracking-[-0.005em] [font-optical-sizing:auto]"
          >
            {bot.name}
            <span className="sr-only">, peek</span>
          </h2>
          <p className="m-0 mt-0.5 truncate font-ui text-ui-sm text-muted">{bot.roleLabel}</p>
          <span
            aria-live="polite"
            data-testid="peek-state"
            className="mt-1.5 inline-flex h-5 items-center gap-1.5 rounded-sm border border-line bg-surface-raised px-2 font-ui text-micro font-medium text-text"
          >
            <i aria-hidden className={`size-[7px] rounded-full ${chip.dot}`} />
            {chip.label}
          </span>
        </div>
        <button
          type="button"
          aria-label="Close peek"
          data-testid="peek-close"
          onClick={close}
          className="grid size-7 shrink-0 place-items-center rounded-md text-muted transition-[transform,background-color,color] duration-120 ease-out-strong hover:bg-accent-wash hover:text-accent active:scale-[.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none">
            <path
              d="M3.5 3.5 12.5 12.5M12.5 3.5 3.5 12.5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </header>

      <PeekBody
        key={bot.id}
        bot={bot}
        order={order}
        output={props.output}
        loreCards={props.loreCards}
        file={props.file}
        loadText={props.loadText}
      />
      <Actions
        key={`${bot.id}:actions`}
        bot={bot}
        order={order}
        rootRef={rootRef}
        onStop={props.onStop}
        onRedo={props.onRedo}
        onAsk={props.onAsk}
      />
    </motion.div>
  );
}

export function PeekPanel({ open = true, ...rest }: PeekPanelProps) {
  return <AnimatePresence>{open ? <PeekSheet key="peek" {...rest} /> : null}</AnimatePresence>;
}
