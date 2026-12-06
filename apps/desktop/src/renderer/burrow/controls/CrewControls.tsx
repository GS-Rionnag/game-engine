/* Crew controls (Burrow spec sections 4.5 and 6): "Pause crew" beside the cost meter, plus the pause banner.
   Prop-driven; the host owns the numbers and the pause state.

   - The meter is one compact bar: spent (solid), forecast (striped, out to the forecast), the soft cap (a tick) and the
     hard cap (the end of the bar). Numbers are tabular and tick smoothly when they change; reduced motion: instant.
   - A forecast past the soft cap tints its segment orange-red and its number (never amber: amber is the reserved
     needs-you colour). The stripes carry the meaning too, and the words say it.
   - Quota and sign-in pauses are a needs-you state, so they reuse needs-you.ts (the one amber, the one pulse).
     "Paused by you" is calm and neutral.
   - The one-time warning is a small inline note the host dismisses (it passes `warn` back as null). */
import { AnimatePresence, motion } from "motion/react";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { NEEDS_YOU, NeedsYouDot, NeedsYouStyles } from "../director/needs-you";

export interface CrewControlsProps {
  /** Dollars spent so far (live, reconciled on completion). */
  spentUsd: number;
  /** Dollars the whole plan is forecast to cost. */
  forecastUsd: number;
  /** Past this the Director is warned. */
  softCapUsd: number;
  /** The build stops here. The end of the bar. */
  hardCapUsd: number;
  /** The one-time warning, shown until the host dismisses it (`onDismissWarn`) and then passes null. */
  warn?: "cap" | "orders" | null;
  /** Set while the crew is paused. `resumesAt` is epoch ms (quota pauses). A budget pause waits for the Director's card. */
  paused?: { reason: "quota" | "auth" | "customer" | "budget"; resumesAt?: number } | null;
  /** The account to sign in to, for an auth pause. */
  account?: string;
  /** Finish what is running, start nothing new. */
  onPause: () => void;
  /** Resume a pause the customer started. */
  onResume: () => void;
  /** Open the sign-in flow (auth pauses). Without it the banner has no button. */
  onSignIn?: () => void;
  /** The customer closed the warning. */
  onDismissWarn?: () => void;
  className?: string;
}

const EASE = [0.23, 1, 0.32, 1] as const;

const usd = (v: number): string => `$${v.toFixed(2)}`;
const pad = (n: number): string => String(n).padStart(2, "0");

/** Wall-clock time in the customer's zone, 24 h: "14:05". */
function clockTime(epochMs: number): string {
  const d = new Date(epochMs);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "12:34", or "1:02:05" past an hour. */
function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** Milliseconds left until `at`, re-read every second. Null when there is no deadline. */
function useRemaining(at: number | undefined): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (at === undefined) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [at]);
  return at === undefined ? null : Math.max(0, at - now);
}

const TICK_MS = 420;

/** A dollar amount whose digits glide to a new value. The text is written straight to one text node per frame (no React
    render per frame). Tabular figures keep the width steady; reduced motion jumps. */
function Money({
  value,
  testId,
  className = "",
}: {
  value: number;
  testId: string;
  className?: string;
}) {
  const reduced = useMotionReduced();
  const hostRef = useRef<HTMLSpanElement>(null);
  const nodeRef = useRef<Text | null>(null);
  const shownRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (!nodeRef.current) {
      nodeRef.current = document.createTextNode("");
      host.appendChild(nodeRef.current);
    }
    const node = nodeRef.current;
    const from = shownRef.current;
    if (from === null || reduced || from === value) {
      shownRef.current = value;
      node.data = usd(value);
      return;
    }
    const t0 = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / TICK_MS);
      const eased = 1 - (1 - p) ** 3;
      const v = p >= 1 ? value : from + (value - from) * eased;
      shownRef.current = v;
      node.data = usd(v);
      if (p < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value, reduced]);

  return <span ref={hostRef} data-testid={testId} className={`tabular-nums ${className}`} />;
}

/** A full-width layer that slides in from the left until `ratio` of the track is covered (transform only). */
function Layer({
  ratio,
  reduced,
  className = "",
  style,
  hidden = false,
}: {
  ratio: number;
  reduced: boolean;
  className?: string;
  style?: CSSProperties;
  hidden?: boolean;
}) {
  return (
    <span
      aria-hidden
      className={`absolute inset-0 ${className} ${reduced ? "" : "transition-[transform,opacity] duration-300 ease-out-strong"}`}
      style={{ transform: `translateX(${(ratio - 1) * 100}%)`, opacity: hidden ? 0 : 1, ...style }}
    />
  );
}

const stripes = (color: string): CSSProperties => ({
  backgroundImage: `repeating-linear-gradient(135deg, ${color} 0 2px, transparent 2px 6px)`,
});

function Meter({
  spentUsd,
  forecastUsd,
  softCapUsd,
  hardCapUsd,
}: Pick<CrewControlsProps, "spentUsd" | "forecastUsd" | "softCapUsd" | "hardCapUsd">) {
  const reduced = useMotionReduced();
  const domain = Math.max(hardCapUsd, spentUsd, 0.01);
  const ratio = (v: number) => Math.min(1, Math.max(0, v / domain));
  const over = forecastUsd > softCapUsd;
  const forecastRatio = ratio(Math.max(forecastUsd, spentUsd));
  const description = `Spent ${usd(spentUsd)}, forecast ${usd(forecastUsd)}${over ? ", past the soft cap" : ""}. Soft cap ${usd(softCapUsd)}, hard cap ${usd(hardCapUsd)}.`;

  return (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 font-ui text-ui-sm">
        <span className="flex flex-wrap items-baseline gap-x-3">
          <span className="text-muted">
            Spent <Money value={spentUsd} testId="cost-spent" className="font-medium text-text" />
          </span>
          <span className="text-muted">
            Forecast{" "}
            <Money
              value={forecastUsd}
              testId="cost-forecast"
              className={`font-medium ${over ? "text-danger" : "text-text"}`}
            />
            {over ? <span className="ml-1 text-danger">over soft cap</span> : null}
          </span>
        </span>
        <span className="text-micro tabular-nums text-muted" data-testid="cost-caps">
          soft {usd(softCapUsd)} · hard {usd(hardCapUsd)}
        </span>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: a native <meter> cannot draw the layered spent/forecast/cap bar */}
      <div
        role="meter"
        aria-label="Cost"
        aria-valuemin={0}
        aria-valuemax={hardCapUsd}
        aria-valuenow={Math.min(spentUsd, hardCapUsd)}
        aria-valuetext={description}
        data-over-soft-cap={over}
        data-testid="cost-meter"
        className="relative mt-1.5 h-2"
      >
        <span className="absolute inset-0 overflow-hidden rounded-full bg-line-soft">
          {/* Forecast: stripes out to the forecast. Two layers cross-fade so the tint never snaps. */}
          <Layer
            ratio={forecastRatio}
            reduced={reduced}
            hidden={over}
            className="bg-accent-wash"
            style={stripes("var(--ce-accent)")}
          />
          <Layer
            ratio={forecastRatio}
            reduced={reduced}
            hidden={!over}
            style={{
              backgroundColor: "color-mix(in srgb, var(--ce-danger) 14%, transparent)",
              ...stripes("var(--ce-danger)"),
            }}
          />
          <Layer ratio={ratio(spentUsd)} reduced={reduced} className="bg-accent-fill" />
        </span>
        {/* The soft cap: a tick that pokes out of the bar. The hard cap is the bar's end. */}
        <span
          aria-hidden
          className="absolute -top-0.5 -bottom-0.5 w-0.5 -translate-x-1/2 rounded-full bg-text"
          style={{ left: `${ratio(softCapUsd) * 100}%` }}
          data-testid="cost-soft-tick"
        />
      </div>
    </div>
  );
}

function PauseGlyph() {
  return (
    <svg aria-hidden viewBox="0 0 12 12" className="size-3 shrink-0" fill="currentColor">
      <rect x="2.5" y="2" width="2.4" height="8" rx="0.8" />
      <rect x="7.1" y="2" width="2.4" height="8" rx="0.8" />
    </svg>
  );
}

const BTN =
  "inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-3 font-ui text-ui transition-[transform,background-color,filter,opacity] duration-120 ease-out-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:scale-[.97] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100";

function Banner({
  paused,
  account,
  onResume,
  onSignIn,
}: {
  paused: NonNullable<CrewControlsProps["paused"]>;
  account?: string;
  onResume: () => void;
  onSignIn?: () => void;
}) {
  const remaining = useRemaining(paused.reason === "quota" ? paused.resumesAt : undefined);

  if (paused.reason === "customer") {
    return (
      <div
        data-testid="pause-banner"
        data-reason="customer"
        className="flex items-center gap-2 rounded-md border border-line bg-surface px-3 py-2 font-ui text-ui"
      >
        <span aria-hidden className="text-muted">
          <PauseGlyph />
        </span>
        <span className="min-w-0 flex-1 text-text">Paused by you</span>
        <button
          type="button"
          onClick={onResume}
          className={`${BTN} border-transparent bg-accent-fill font-medium text-on-accent hover:brightness-110`}
        >
          Resume
        </button>
      </div>
    );
  }

  const quota = paused.reason === "quota";
  const auth = paused.reason === "auth";
  const known = quota && paused.resumesAt !== undefined;
  return (
    <div
      data-testid="pause-banner"
      data-reason={paused.reason}
      className="flex items-center gap-2.5 rounded-md border bg-[var(--needs-you-wash)] px-3 py-2 font-ui text-ui text-[var(--needs-you-text)]"
      style={{ borderColor: NEEDS_YOU.fill }}
    >
      <NeedsYouDot />
      <span className="min-w-0 flex-1">
        <span className="font-medium">
          {quota
            ? known
              ? `Paused — quota resets at ${clockTime(paused.resumesAt as number)}`
              : "Paused — waiting for quota to reset"
            : auth
              ? `Paused — sign in to ${account ?? "your account"}`
              : "Paused at your budget — continue, raise it, or stop"}
        </span>
        {quota && known ? (
          <span aria-hidden className="ml-2 tabular-nums" data-testid="pause-countdown">
            {remaining === 0 ? "resuming…" : `${countdown(remaining ?? 0)} left`}
          </span>
        ) : null}
      </span>
      {auth && onSignIn ? (
        <button
          type="button"
          onClick={onSignIn}
          className={`${BTN} border-transparent bg-[var(--needs-you)] font-medium text-[var(--needs-you-ink)] hover:brightness-110`}
        >
          Sign in
        </button>
      ) : null}
    </div>
  );
}

/** Height-and-fade reveal for a row that comes and goes; instant under reduced motion. */
function Reveal({ children, reduced }: { children: ReactNode; reduced: boolean }) {
  return (
    <motion.div
      initial={reduced ? false : { height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={reduced ? { opacity: 0, transition: { duration: 0 } } : { height: 0, opacity: 0 }}
      transition={{ duration: reduced ? 0 : 0.22, ease: EASE }}
      style={{ overflow: "hidden" }}
    >
      <div className="pt-2">{children}</div>
    </motion.div>
  );
}

export function CrewControls({
  spentUsd,
  forecastUsd,
  softCapUsd,
  hardCapUsd,
  warn = null,
  paused = null,
  account,
  onPause,
  onResume,
  onSignIn,
  onDismissWarn,
  className = "",
}: CrewControlsProps) {
  const reduced = useMotionReduced();
  return (
    <section aria-label="Crew and cost" className={`font-ui text-text ${className}`}>
      <NeedsYouStyles />
      <div className="flex items-start gap-3">
        <button
          type="button"
          onClick={onPause}
          disabled={paused !== null}
          title="Finish what is running, start nothing new"
          className={`${BTN} border-line bg-surface text-text hover:bg-line-soft disabled:hover:bg-surface`}
        >
          <PauseGlyph />
          Pause crew
        </button>
        <Meter
          spentUsd={spentUsd}
          forecastUsd={forecastUsd}
          softCapUsd={softCapUsd}
          hardCapUsd={hardCapUsd}
        />
      </div>
      <AnimatePresence initial={false}>
        {warn ? (
          <Reveal key="warn" reduced={reduced}>
            <p
              data-testid="cost-warning"
              className="m-0 flex items-start gap-2 rounded-sm bg-line-soft px-2.5 py-1.5 text-ui-sm text-text"
            >
              <span className="min-w-0 flex-1">
                {warn === "cap"
                  ? `Heads up: the forecast (${usd(forecastUsd)}) is past the soft cap (${usd(softCapUsd)}).`
                  : "Heads up: this is a big plan, more than 25 orders, so the cost may climb."}
              </span>
              {onDismissWarn ? (
                <button
                  type="button"
                  aria-label="Dismiss warning"
                  onClick={onDismissWarn}
                  className="-my-0.5 -mr-1 grid size-6 shrink-0 cursor-pointer place-items-center rounded-sm text-muted transition-[transform,background-color,color] duration-120 ease-out-strong hover:bg-line hover:text-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus active:scale-[.9]"
                >
                  <svg aria-hidden viewBox="0 0 12 12" className="size-3" fill="none">
                    <path
                      d="m3 3 6 6M9 3 3 9"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              ) : null}
            </p>
          </Reveal>
        ) : null}
      </AnimatePresence>
      <div role="status">
        <AnimatePresence initial={false}>
          {paused ? (
            <Reveal key="pause" reduced={reduced}>
              <Banner paused={paused} account={account} onResume={onResume} onSignIn={onSignIn} />
            </Reveal>
          ) : null}
        </AnimatePresence>
      </div>
    </section>
  );
}
