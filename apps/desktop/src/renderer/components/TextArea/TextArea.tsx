import { forwardRef, type TextareaHTMLAttributes, useId } from "react";

export interface TextAreaProps
  extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "aria-label"> {
  label: string;
  /** Keep the label for assistive tech only. */
  hideLabel?: boolean;
  hint?: string;
  /** Inline, below the field, in danger with an icon. Says how to fix it (DESIGN.md 5). */
  error?: string;
  /** `field`: sans, UI size. `prose`: the serif the prompt is written in (17 px, radius lg). */
  tone?: "field" | "prose";
  /** Outer wrapper classes. */
  className?: string;
}

const TONES = {
  field: "rounded-md px-3 py-2 font-ui text-ui",
  prose: "rounded-lg px-4 py-3.5 font-text text-[17px] leading-[1.5]",
} as const;

function ErrorIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="mt-px size-3.5 shrink-0" fill="none">
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 4.6v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="11" r=".95" fill="currentColor" />
    </svg>
  );
}

/** Labelled multi-line field. Focus is the global 2 px ring; invalid adds a danger border plus words and an icon. */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  { label, hideLabel = false, hint, error, tone = "field", className = "", id, rows = 3, ...rest },
  ref,
) {
  const uid = useId();
  const fieldId = id ?? `ta-${uid}`;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <label
        htmlFor={fieldId}
        className={hideLabel ? "sr-only" : "text-ui-sm font-medium text-text"}
      >
        {label}
      </label>
      <textarea
        {...rest}
        ref={ref}
        id={fieldId}
        rows={rows}
        aria-invalid={error ? true : undefined}
        aria-describedby={[hintId, errorId].filter(Boolean).join(" ") || undefined}
        className={`block w-full resize-none border bg-surface-raised text-text shadow-1 transition-[border-color] duration-120 ease-out-strong placeholder:text-faint disabled:bg-surface disabled:text-faint disabled:shadow-none ${TONES[tone]} ${error ? "border-danger" : "border-line hover:border-faint"}`}
      />
      {hint && !error ? (
        <p id={hintId} className="m-0 text-ui-sm text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p
          id={errorId}
          role="alert"
          className="m-0 flex items-start gap-1.5 text-ui-sm text-danger"
        >
          <ErrorIcon />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
});
