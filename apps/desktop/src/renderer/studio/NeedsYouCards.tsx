/* The board's needs-you cards (R/Q G42), docked at the foot of the board in its flow, under the game (never over it):
   - **Budget:** a hard limit paused the crew (never a failure). Continue (the engine lifts the limit by one step),
     raise the spend cap and continue (`crewControl {raise}` then `{resume}`), or stop the build.
   - **Fuzz waiver:** random play won the game, so the win check may not need the goal. The customer may waive it
     with a reason (the only way to waive a fuzz win); otherwise the crew fixes it.
   One card at a time, queued behind the round and the brief; the amber and its pulse are the Burrow's reserved
   needs-you look. Compact: the board is small at the minimum window. */
import { useId, useState } from "react";
import { NeedsYouDot } from "../burrow/director/needs-you";
import { Button } from "../components/Button";
import { NeedsYouBadge } from "./NeedsYouBadge";
import { type FuzzWaiver, raiseSteps, usd } from "./studio-model";

const CARD =
  "flex w-full max-w-[600px] flex-col gap-2 rounded-md border border-line bg-surface-raised px-4 py-3 shadow-2";

function Header({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <h3 className="m-0 font-ui text-ui font-semibold text-text">{title}</h3>
        <p className="m-0 mt-0.5 font-text text-[14px] leading-[1.35] text-muted">{body}</p>
      </div>
      <NeedsYouBadge />
    </div>
  );
}

export interface BudgetCardProps {
  spentUsd: number;
  hardCapUsd?: number;
  onContinue: () => Promise<void>;
  onRaise: (hardCapUsd: number) => Promise<void>;
  onStop: () => void;
}

export function BudgetCard({ spentUsd, hardCapUsd, onContinue, onRaise, onStop }: BudgetCardProps) {
  const steps = raiseSteps(spentUsd, hardCapUsd);
  const [pick, setPick] = useState(steps[1] ?? steps[0] ?? 0);
  const [busy, setBusy] = useState<"continue" | "raise" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (which: "continue" | "raise", act: () => Promise<void>) => {
    if (busy) return;
    setBusy(which);
    setError(null);
    act().then(
      () => setBusy(null),
      (e: unknown) => {
        setBusy(null);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };
  return (
    <section
      data-testid="budget-card"
      data-check-frame="Budget card"
      aria-label="Paused at your budget"
      className={CARD}
    >
      <Header
        title="Paused at your budget"
        body={`Stopped at a limit you set, with ${usd(spentUsd)} spent. Nothing is lost.`}
      />
      {/* One row: the new cap and "Raise to", then Continue (one step past the limit) and Stop. */}
      <div className="flex items-center gap-1.5">
        {steps.map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={pick === v}
            aria-label={`New cap ${usd(v)}`}
            disabled={busy !== null}
            onClick={() => setPick(v)}
            className={`h-7 min-w-11 rounded-sm border px-2 font-ui text-ui-sm tabular-nums transition-colors duration-120 ease-out-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${pick === v ? "border-accent bg-accent-wash text-accent" : "border-line bg-surface text-text hover:border-faint"}`}
          >
            {usd(v)}
          </button>
        ))}
        <Button
          variant="primary"
          size="sm"
          data-testid="budget-raise"
          loading={busy === "raise"}
          disabled={busy === "continue"}
          onClick={() => run("raise", () => onRaise(pick))}
        >
          Raise to {usd(pick)}
        </Button>
        <span className="min-w-0 flex-1" />
        <Button
          variant="secondary"
          size="sm"
          data-testid="budget-continue"
          title="Goes one step past the limit"
          loading={busy === "continue"}
          disabled={busy === "raise"}
          onClick={() => run("continue", onContinue)}
        >
          Continue
        </Button>
        <Button variant="danger" size="sm" disabled={busy !== null} onClick={onStop}>
          Stop
        </Button>
      </div>
      {error ? (
        <p className="m-0 font-ui text-ui-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

export interface WaiverCardProps {
  waiver: FuzzWaiver;
  onWaive: (findingId: string, reason: string) => Promise<void>;
}

export function WaiverCard({ waiver, onWaive }: WaiverCardProps) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const text = reason.replace(/\s+/g, " ").trim();
  return (
    <section
      data-testid="waiver-card"
      data-check-frame="Waiver card"
      aria-label="Random play won the game"
      className={CARD}
    >
      <Header
        title="Random play won the game"
        body={`${waiver.claim} (${waiver.wins} of ${waiver.runs} random runs.) The crew fixes it unless you waive it.`}
      />
      <div className="flex items-center gap-2">
        <label htmlFor={id} className="sr-only">
          Why it's fine (for the crew's notes)
        </label>
        <input
          id={id}
          maxLength={300}
          value={reason}
          disabled={busy}
          data-testid="waiver-reason"
          placeholder="Why it's fine, e.g. winning by chance is part of the fun"
          onChange={(e) => setReason(e.target.value)}
          className="h-7 min-w-0 flex-1 rounded-md border border-line bg-surface px-2.5 font-text text-[14px] text-text placeholder:font-ui placeholder:text-ui-sm placeholder:text-faint focus-visible:border-accent focus-visible:outline-none"
        />
        <Button
          variant="secondary"
          size="sm"
          data-testid="waiver-submit"
          disabled={text.length === 0}
          loading={busy}
          onClick={() => {
            if (busy || !text) return;
            setBusy(true);
            setError(null);
            onWaive(waiver.findingId, text).then(
              () => setBusy(false),
              (e: unknown) => {
                setBusy(false);
                setError(e instanceof Error ? e.message : String(e));
              },
            );
          }}
        >
          Waive it
        </Button>
      </div>
      {error ? (
        <p className="m-0 font-ui text-ui-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** In place of the board: a build this app can't continue (an older studio, or another kit template). */
export function UnsupportedCard({ onNewBuild }: { onNewBuild?: () => void }) {
  return (
    <section
      data-testid="unsupported-card"
      data-check-frame="Unsupported card"
      aria-label="This build can't continue"
      className="flex w-full max-w-[440px] flex-col items-center gap-4 text-center"
    >
      <p className="m-0 font-ui text-micro font-semibold uppercase tracking-[0.08em] text-muted">
        Older build
      </p>
      <p className="m-0 font-text text-[20px] leading-[1.3] text-text">
        This build was made by an older version of the studio, so it can't continue here.
      </p>
      <p className="m-0 font-ui text-ui-sm text-muted">
        A finished game from it stays playable. To change it, start a new build.
      </p>
      {onNewBuild ? (
        <Button variant="primary" data-testid="unsupported-new" onClick={onNewBuild}>
          Start a new build
        </Button>
      ) : null}
    </section>
  );
}

/**
 * The Burrow header's paused state in one line (a live build): who paused it and what lifts it. The customer's own
 * pause offers Resume; a budget pause points at the board's card; quota and sign-in pauses say what they wait for.
 */
export function PausedHeader({
  paused,
  spentUsd,
  onResume,
  className = "",
}: {
  paused: { reason: "quota" | "auth" | "customer" | "budget"; resumesAt?: number };
  spentUsd: number;
  onResume: () => void;
  className?: string;
}) {
  const mine = paused.reason === "customer";
  const words =
    paused.reason === "budget"
      ? { title: "Paused at your budget", sub: `${usd(spentUsd)} spent · decide on the board` }
      : paused.reason === "quota"
        ? { title: "Paused for quota", sub: "The crew goes on when it resets" }
        : paused.reason === "auth"
          ? { title: "Paused: sign in", sub: "The account needs signing in again" }
          : { title: "Paused by you", sub: "Running work finishes; nothing new starts" };
  return (
    <section
      data-testid="paused-header"
      data-reason={paused.reason}
      aria-label="Crew paused"
      className={`flex items-center gap-3 rounded-md border px-3 py-2 font-ui ${mine ? "border-line bg-surface" : "border-transparent bg-[var(--needs-you-wash)]"} ${className}`}
    >
      {mine ? (
        <svg
          aria-hidden
          viewBox="0 0 12 12"
          className="size-3 shrink-0 text-muted"
          fill="currentColor"
        >
          <rect x="2.5" y="2" width="2.4" height="8" rx="0.8" />
          <rect x="7.1" y="2" width="2.4" height="8" rx="0.8" />
        </svg>
      ) : (
        <NeedsYouDot />
      )}
      <span className="min-w-0 flex-1">
        <span
          className={`block truncate text-ui font-medium ${mine ? "text-text" : "text-[var(--needs-you-text)]"}`}
        >
          {words.title}
        </span>
        <span className="block truncate text-ui-sm text-muted">{words.sub}</span>
      </span>
      {mine ? (
        <Button variant="primary" size="sm" onClick={onResume}>
          Resume
        </Button>
      ) : null}
    </section>
  );
}
