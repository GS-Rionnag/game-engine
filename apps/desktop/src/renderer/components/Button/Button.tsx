import { type ButtonHTMLAttributes, forwardRef, type ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a static "working" marker (no spinner, DESIGN.md 1.3), blocks clicks, keeps focus. */
  loading?: boolean;
  /** Replaces the label while loading, e.g. "Starting…". */
  loadingLabel?: string;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
  fullWidth?: boolean;
}

// DESIGN.md 5: height 32, radius md, ui 13.5/500, `:active` scale .97 (press, 120 ms).
const BASE =
  "relative inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-transparent font-medium transition-[transform,background-color,border-color,color,filter] duration-120 ease-out-strong active:scale-[.97] disabled:pointer-events-none disabled:text-faint disabled:shadow-none aria-busy:cursor-progress";

const SIZES: Record<ButtonSize, string> = {
  sm: "h-7 min-w-7 px-2.5 text-ui-sm",
  md: "h-8 min-w-8 px-3.5 text-ui",
  lg: "h-10 min-w-10 px-5 text-[15px]",
};

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "bg-accent-fill text-on-accent shadow-1 hover:brightness-110 disabled:bg-line-soft disabled:text-faint",
  secondary:
    "border-line bg-surface text-text shadow-1 hover:border-faint hover:bg-surface-raised disabled:bg-surface disabled:text-faint",
  ghost: "text-muted hover:bg-accent-wash hover:text-accent disabled:text-faint",
  danger:
    "border-line bg-surface text-danger shadow-1 hover:border-danger hover:bg-surface-raised disabled:border-line-soft disabled:text-faint",
};

/** Three static dots at rising opacity: reads as "working" without a looping animation. */
function WorkingMark() {
  return (
    <span aria-hidden className="inline-flex gap-[3px]" data-testid="button-working">
      <i className="size-[3px] rounded-full bg-current opacity-40" />
      <i className="size-[3px] rounded-full bg-current opacity-70" />
      <i className="size-[3px] rounded-full bg-current" />
    </span>
  );
}

/** Actions say what they do: "Start building", "Play", "Stop build". */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    size = "md",
    loading = false,
    loadingLabel,
    leadingIcon,
    trailingIcon,
    fullWidth = false,
    disabled,
    className = "",
    type = "button",
    onClick,
    children,
    ...rest
  },
  ref,
) {
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      data-variant={variant}
      onClick={(e) => {
        // Loading keeps the button focusable (no `disabled`) but inert.
        if (loading) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
      className={`${BASE} ${SIZES[size]} ${VARIANTS[variant]} ${fullWidth ? "w-full" : ""} ${className}`}
    >
      {loading ? <WorkingMark /> : leadingIcon}
      <span>{loading && loadingLabel ? loadingLabel : children}</span>
      {loading ? null : trailingIcon}
    </button>
  );
});
