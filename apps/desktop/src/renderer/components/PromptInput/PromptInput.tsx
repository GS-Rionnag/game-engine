import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "../Button";
import { TextArea } from "../TextArea";
import { countMessage, promptStatus } from "./prompt-input";

export interface PromptInputProps {
  /** Controlled value. Omit for an uncontrolled box seeded by `defaultValue`. */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  onSubmit: (value: string) => void;
  /** Soft limit: the counter warns at 90% and submit is blocked over it. */
  maxLength?: number;
  placeholder?: string;
  label?: string;
  submitLabel?: string;
  /** While the next step starts: blocks edits and clicks, shows the working mark. */
  loading?: boolean;
  disabled?: boolean;
  className?: string;
}

const COUNT_TONE = {
  ok: "text-muted",
  near: "text-warning",
  over: "text-danger",
} as const;

const MAX_PX = 300;

function modKeyLabel(): string {
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
  return mac ? "⌘" : "Ctrl";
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

/** The studio's hero prompt: serif box, live count, and a submit affordance (button + Ctrl/⌘ Enter). */
export function PromptInput({
  value,
  defaultValue = "",
  onChange,
  onSubmit,
  maxLength = 1000,
  placeholder = "Describe the game you want to play",
  label = "Describe your game",
  submitLabel = "Continue",
  loading = false,
  disabled = false,
  className = "",
}: PromptInputProps) {
  const [inner, setInner] = useState(defaultValue);
  const text = value ?? inner;
  const ref = useRef<HTMLTextAreaElement>(null);
  const status = promptStatus(text, maxLength);
  const message = countMessage(status);
  const locked = disabled || loading;

  // Grow with the text up to MAX_PX, then scroll. Runs on text change only (never per frame).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `text` is the trigger, the effect reads the DOM
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_PX)}px`;
    el.style.overflowY = el.scrollHeight > MAX_PX ? "auto" : "hidden";
  }, [text]);

  const submit = () => {
    if (status.canSubmit && !locked) onSubmit(text.trim());
  };

  return (
    <div className={`flex w-full flex-col gap-2.5 ${className}`}>
      <TextArea
        ref={ref}
        tone="prose"
        label={label}
        hideLabel
        rows={4}
        value={text}
        placeholder={placeholder}
        disabled={disabled}
        readOnly={loading}
        error={status.level === "over" ? message : undefined}
        onChange={(e) => {
          setInner(e.target.value);
          onChange?.(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="flex items-center justify-between gap-4">
        <span
          data-testid="prompt-count"
          className={`text-ui-sm tabular-nums transition-colors duration-180 ease-out-strong ${COUNT_TONE[status.level]}`}
        >
          {status.count} / {maxLength}
        </span>
        {/* Polite, and only while near or over the limit: never per keystroke. */}
        <span role="status" className="sr-only">
          {message}
        </span>
        <div className="flex items-center gap-3">
          <span className="hidden items-center gap-1 text-ui-sm text-muted sm:inline-flex">
            <kbd className="rounded-xs border border-line bg-surface px-1.5 py-[3px] font-ui text-micro font-semibold text-muted">
              {modKeyLabel()} ↵
            </kbd>
          </span>
          <Button
            variant="primary"
            size="md"
            disabled={!status.canSubmit || disabled}
            loading={loading}
            loadingLabel="Starting…"
            trailingIcon={<ArrowIcon />}
            onClick={submit}
          >
            {submitLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
