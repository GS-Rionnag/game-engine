import { type ReactNode, useEffect, useRef } from "react";
import { Button } from "../Button";
import { createDismissTimer, type DismissTimer } from "./toast-timer";

export type ToastVariant = "info" | "success" | "warning" | "error";

export interface ToastProps {
  variant?: ToastVariant;
  /** Plain words, one sentence. Errors say how to fix it. */
  children: ReactNode;
  /** At most one action (DESIGN.md 5), e.g. "Undo". */
  actionLabel?: string;
  onAction?: () => void;
  onDismiss?: () => void;
  /** Auto-dismiss after this many ms (paused on hover, focus and while the window is hidden). 0 keeps it. */
  duration?: number;
  className?: string;
}

/** Errors stay a little longer than the rest. */
const DEFAULT_DURATION: Record<ToastVariant, number> = {
  info: 5000,
  success: 4000,
  warning: 7000,
  error: 9000,
};

const TONE: Record<ToastVariant, string> = {
  info: "text-accent",
  success: "text-success",
  warning: "text-warning",
  error: "text-danger",
};

const NAME: Record<ToastVariant, string> = {
  info: "Note",
  success: "Done",
  warning: "Warning",
  error: "Error",
};

function IconShapes({ variant }: { variant: ToastVariant }) {
  const stroke = { stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round" as const };
  switch (variant) {
    case "success":
      return (
        <>
          <circle cx="8" cy="8" r="6.5" {...stroke} />
          <path d="m5.2 8.2 2 2 3.6-4" {...stroke} strokeLinejoin="round" />
        </>
      );
    case "warning":
      return (
        <>
          <path d="M8 2.2 14.2 13H1.8L8 2.2Z" {...stroke} strokeLinejoin="round" />
          <path d="M8 6.5v3" {...stroke} />
          <circle cx="8" cy="11.3" r=".9" fill="currentColor" />
        </>
      );
    case "error":
      return (
        <>
          <circle cx="8" cy="8" r="6.5" {...stroke} />
          <path d="M8 4.6v4" {...stroke} />
          <circle cx="8" cy="11" r=".95" fill="currentColor" />
        </>
      );
    default:
      return (
        <>
          <circle cx="8" cy="8" r="6.5" {...stroke} />
          <path d="M8 7.2v4" {...stroke} />
          <circle cx="8" cy="4.9" r=".95" fill="currentColor" />
        </>
      );
  }
}

/** Decorative: the variant is also stated in sr-only text and the toast's role. */
function Icon({ variant }: { variant: ToastVariant }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="mt-0.5 size-4 shrink-0">
      <IconShapes variant={variant} />
    </svg>
  );
}

/**
 * A toast card (DESIGN.md 5): glass, radius md, elevation 3, an icon so colour is never the only signal, one
 * optional action, a dismiss button, and a timer that waits while it is hovered, focused or the window is hidden.
 * Entry and exit motion belongs to the viewport (see ToastProvider).
 */
export function Toast({
  variant = "info",
  children,
  actionLabel,
  onAction,
  onDismiss,
  duration = DEFAULT_DURATION[variant],
  className = "",
}: ToastProps) {
  const timer = useRef<DismissTimer | null>(null);
  const hold = useRef({ pointer: false, focus: false });
  const syncRef = useRef<(() => void) | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (duration <= 0) return;
    const t = createDismissTimer(duration, () => onDismissRef.current?.());
    timer.current = t;
    const sync = () => {
      const held =
        hold.current.pointer || hold.current.focus || document.visibilityState === "hidden";
      if (held) t.pause();
      else t.resume();
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    syncRef.current = sync;
    return () => {
      document.removeEventListener("visibilitychange", sync);
      t.cancel();
      timer.current = null;
      syncRef.current = null;
    };
  }, [duration]);

  const setHold = (key: "pointer" | "focus", value: boolean) => {
    hold.current[key] = value;
    syncRef.current?.();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: pointer and focus only pause the dismiss timer; the toast itself is not a control
    <div
      role={variant === "error" || variant === "warning" ? "alert" : "status"}
      data-variant={variant}
      onPointerEnter={() => setHold("pointer", true)}
      onPointerLeave={() => setHold("pointer", false)}
      onFocus={() => setHold("focus", true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setHold("focus", false);
      }}
      className={`pointer-events-auto flex w-max min-w-64 max-w-[min(30rem,calc(100vw-2rem))] items-start gap-2.5 rounded-md border border-line-soft bg-[var(--ce-glass)] py-2.5 pr-2 pl-3.5 shadow-3 backdrop-blur-[18px] dark:border-transparent dark:shadow-[var(--ce-shadow-3),inset_0_1px_0_rgba(255,255,255,.07)] [@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none ${className}`}
    >
      <span className={TONE[variant]}>
        <Icon variant={variant} />
      </span>
      <span className="sr-only">{NAME[variant]}: </span>
      <div className="min-w-0 flex-1 py-px font-text text-read leading-[1.35] text-text">
        {children}
      </div>
      <div className="-my-1 flex shrink-0 items-center gap-0.5">
        {actionLabel ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onAction?.();
              onDismiss?.();
            }}
          >
            {actionLabel}
          </Button>
        ) : null}
        {onDismiss ? (
          <Button
            variant="ghost"
            size="sm"
            aria-label="Dismiss"
            onClick={onDismiss}
            className="px-0 text-muted"
          >
            <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none">
              <path
                d="m4 4 8 8M12 4l-8 8"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
