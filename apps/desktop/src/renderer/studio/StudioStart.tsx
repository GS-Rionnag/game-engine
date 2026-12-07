/* The studio's start screen (R/Q G42, DESIGN.md 6 "Studio prompt"): one centred column. The world in the serif, the
   prompt box, and one footer row: the count, the account this build runs on (the picker, WO10.5) and "Start building".
   Build is off, with the reason under the row, while the account is signed out, being checked, or Claude Code is
   missing. Example prompts are quiet text buttons. The CLI's status sits at the foot, as before. */
import type { ClaudeAccount } from "@ce/contracts";
import { useId, useState } from "react";
import { Button } from "../components/Button";
import { CueLight } from "../components/CueLight";
import { countMessage, promptStatus } from "../components/PromptInput/prompt-input";
import { AccountPicker } from "./AccountPicker";
import { type AccountCheck, startGate } from "./studio-model";

const MAX = 2000;

const EXAMPLES = [
  "A short chase where you must get home before the lamps go out",
  "A puzzle where every move wakes somebody up",
  "A quiet collecting game along the water at night",
];

export interface StudioStartProps {
  worldName: string;
  accounts: readonly ClaudeAccount[];
  defaultId?: string;
  checks: Readonly<Record<string, AccountCheck>>;
  /** The Claude Code line at the foot ("Claude Code 2.1.330"), with its cue. */
  cli: { label: string; state: "standby" | "clear" | "error" };
  /** Starts the build; rejects with plain words when it could not start. */
  onStart: (prompt: string, accountId: string) => Promise<void>;
  onManageAccounts: () => void;
}

function ArrowIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none">
      <path
        d="M3 8h9.5M8.5 4l4 4-4 4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function StudioStart({
  worldName,
  accounts,
  defaultId,
  checks,
  cli,
  onStart,
  onManageAccounts,
}: StudioStartProps) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const promptId = useId();
  const reasonId = useId();
  const status = promptStatus(text, MAX);
  const gate = startGate({
    accounts,
    ...(defaultId !== undefined ? { defaultId } : {}),
    ...(picked !== undefined ? { pickedId: picked } : {}),
    check: undefined,
  });
  const check = gate.account ? checks[gate.account.id] : undefined;
  const live = startGate({
    accounts,
    ...(defaultId !== undefined ? { defaultId } : {}),
    ...(picked !== undefined ? { pickedId: picked } : {}),
    check,
  });
  const canStart = live.canBuild && status.canSubmit && !starting;
  const reason = error ?? live.reason ?? (status.level === "over" ? countMessage(status) : null);

  const start = () => {
    if (!canStart || !live.account) return;
    setStarting(true);
    setError(null);
    onStart(text.trim(), live.account.id).catch((e: unknown) => {
      setStarting(false);
      setError(e instanceof Error ? e.message : String(e));
    });
  };

  return (
    <main
      data-testid="studio-start"
      data-check-frame="Start screen"
      className="mx-auto flex w-full max-w-[680px] flex-col px-6 pt-[clamp(28px,9vh,88px)] pb-10 text-text"
    >
      <p className="m-0 font-ui text-micro font-semibold uppercase tracking-[0.1em] text-muted">
        New game · {worldName}
      </p>
      <h1 className="m-0 mt-2 font-text text-display font-normal text-text">
        What should we make?
      </h1>
      <p className="m-0 mt-2 font-text text-read text-muted">
        Describe it in a sentence or two. The Director asks a few questions, writes a brief for your
        OK, and then the crew builds it while you watch.
      </p>

      <label htmlFor={promptId} className="sr-only">
        Describe your game
      </label>
      <textarea
        id={promptId}
        data-testid="studio-prompt"
        rows={4}
        value={text}
        readOnly={starting}
        placeholder="A game where…"
        aria-describedby={reason ? reasonId : undefined}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            start();
          }
        }}
        className="mt-6 block min-h-[120px] w-full resize-y rounded-lg border border-line bg-surface-raised px-4 py-3 font-text text-[17px] leading-[1.45] text-text shadow-1 placeholder:text-faint focus-visible:border-accent focus-visible:outline-none"
      />

      <div className="mt-3 flex items-center gap-3">
        <span
          data-testid="prompt-count"
          className={`min-w-0 flex-1 font-ui text-ui-sm tabular-nums ${status.level === "over" ? "text-danger" : status.level === "near" ? "text-warning" : "text-muted"}`}
        >
          {status.count} / {MAX}
        </span>
        <span className="font-ui text-ui-sm text-muted">Builds on</span>
        <AccountPicker
          accounts={accounts}
          {...(defaultId !== undefined ? { defaultId } : {})}
          selectedId={live.account?.id ?? null}
          checks={checks}
          onSelect={setPicked}
          onManage={onManageAccounts}
          disabled={starting}
        />
        <Button
          variant="primary"
          data-testid="studio-start-build"
          // Full strength when it can start: a heavier label and a lifted shadow (the disabled state stays flat).
          className="font-semibold shadow-2 enabled:hover:brightness-110"
          disabled={!canStart}
          loading={starting}
          loadingLabel="Starting…"
          trailingIcon={<ArrowIcon />}
          onClick={start}
        >
          Start building
        </Button>
      </div>
      <p
        id={reasonId}
        data-testid="studio-start-reason"
        role={error ? "alert" : undefined}
        aria-live="polite"
        className={`m-0 mt-2 min-h-[1.25em] text-right font-ui text-ui-sm ${error ? "text-danger" : "text-warning"}`}
      >
        {reason ?? ""}
      </p>

      <div className="mt-6 flex flex-col items-start gap-1 border-t border-line-soft pt-4">
        <p className="m-0 font-ui text-ui-sm text-muted">Or start from one of these</p>
        {EXAMPLES.map((ex) => (
          <button
            key={ex}
            type="button"
            disabled={starting}
            onClick={() => setText(ex)}
            className="-mx-1 rounded-sm px-1 py-0.5 text-left font-text text-[15px] text-accent transition-colors duration-120 ease-out-strong hover:bg-accent-wash focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus"
          >
            {ex}
          </button>
        ))}
      </div>

      <span className="mt-8 inline-flex items-center gap-2 font-ui text-ui-sm text-muted">
        <CueLight state={cli.state} decorative />
        <span data-testid="status">{cli.label}</span>
      </span>
    </main>
  );
}
