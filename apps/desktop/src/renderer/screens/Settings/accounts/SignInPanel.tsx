import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../../components/Button";
import { CueLight } from "../../../components/CueLight";
import { useMotionReduced } from "../../../theme/use-motion-reduced";
import { type AccountAuthView, signInCopy } from "./accounts-model";

const EASE_OUT_STRONG = [0.23, 1, 0.32, 1] as const;
/** How long "Copied" stays before the button reads "Copy link" again. */
const COPIED_MS = 1800;

type Progress = NonNullable<AccountAuthView["progress"]>;
type CopyState = "idle" | "copied" | "selected";

export interface SignInPanelProps {
  name: string;
  progress: Progress;
  onCancel: () => void;
}

/**
 * A running sign-in (M10 WO10.4c): what is happening, the CLI's manual link as read-only selectable text with Copy,
 * and Cancel. The CLI opens the browser itself; this panel never opens the link. The link may carry sign-in
 * secrets, so it is never logged and never put in a title or tooltip; it is gone as soon as the sign-in ends.
 */
export function SignInPanel({ name, progress, onCancel }: SignInPanelProps) {
  const reduced = useMotionReduced();
  const copy = signInCopy(progress.phase, progress.url !== undefined);
  const canceling = progress.phase === "canceling";
  // A live region announces changes, not what it mounts with: start empty, fill it on the next tick.
  const [live, setLive] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLive(true), 0);
    return () => clearTimeout(t);
  }, []);

  return (
    <div
      data-testid="account-sign-in"
      data-phase={progress.phase}
      className="rounded-md border border-line-soft bg-board px-4 py-3"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {/* role=status: each phase change is read out once, politely. */}
          <p
            role="status"
            data-testid="account-sign-in-title"
            className="relative m-0 flex min-h-[1.3em] items-center gap-2 text-ui font-medium text-text"
          >
            <CueLight state="standby" decorative />
            <AnimatePresence mode="popLayout" initial={false}>
              {live && (
                <motion.span
                  key={copy.title}
                  initial={reduced ? false : { opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.12 } }}
                  transition={{ duration: reduced ? 0 : 0.18, ease: EASE_OUT_STRONG }}
                >
                  {copy.title}
                  <span className="sr-only"> Signing in to {name}.</span>
                </motion.span>
              )}
            </AnimatePresence>
          </p>
          {copy.body && (
            <p className="m-0 mt-1 max-w-[60ch] pl-[17px] text-ui-sm text-muted">{copy.body}</p>
          )}
        </div>
        <Button
          size="sm"
          variant="secondary"
          data-autofocus="cancel"
          aria-label={`Cancel signing in to ${name}`}
          loading={canceling}
          loadingLabel="Canceling…"
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
      {progress.url && !canceling && <SignInLink url={progress.url} />}
    </div>
  );
}

/** The link as one line of read-only text (scrolls sideways; select-all on focus) and a Copy button. */
function SignInLink({ url }: { url: string }) {
  const uid = useId();
  const reduced = useMotionReduced();
  const field = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  function settle(next: CopyState) {
    clearTimeout(timer.current);
    setState(next);
    if (next === "copied") timer.current = setTimeout(() => setState("idle"), COPIED_MS);
  }

  function selectLink() {
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }

  async function onCopy() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("no clipboard");
      await navigator.clipboard.writeText(url);
      settle("copied");
    } catch {
      // No clipboard access: select the text so the keyboard copy works.
      selectLink();
      settle("selected");
    }
  }

  return (
    <motion.div
      initial={reduced ? false : { opacity: 0, y: -2 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduced ? 0 : 0.18, ease: EASE_OUT_STRONG }}
      className="mt-2.5 pl-[17px]"
    >
      <label htmlFor={`${uid}-link`} className="sr-only">
        Sign-in link
      </label>
      <div className="flex items-center gap-2">
        <input
          ref={field}
          id={`${uid}-link`}
          data-testid="account-sign-in-url"
          type="text"
          readOnly
          value={url}
          spellCheck={false}
          autoComplete="off"
          onFocus={(e) => e.currentTarget.select()}
          className="h-7 min-w-0 flex-1 rounded-md border border-line-soft bg-board-well px-2.5 font-mono text-[12px] text-text outline-none selection:bg-accent-wash focus-visible:border-line focus-visible:outline-2 focus-visible:outline-focus focus-visible:outline-offset-2"
        />
        <Button
          size="sm"
          variant="ghost"
          data-testid="account-sign-in-copy"
          data-copy={state}
          onClick={() => void onCopy()}
          leadingIcon={state === "copied" ? <CheckIcon /> : <CopyIcon />}
          className="min-w-[6.5rem]"
        >
          {state === "copied" ? "Copied" : "Copy link"}
        </Button>
      </div>
      <p
        aria-live="polite"
        className={`m-0 text-ui-sm text-muted ${state === "selected" ? "mt-1.5" : ""}`}
      >
        {state === "selected" ? "Link selected. Press Ctrl+C (⌘C on a Mac) to copy it." : ""}
        {state === "copied" ? <span className="sr-only">Link copied.</span> : null}
      </p>
    </motion.div>
  );
}

function CopyIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M10.5 3.5v-.5A1.5 1.5 0 0 0 9 1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none">
      <path
        d="m3.5 8.5 3 3 6-7"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
