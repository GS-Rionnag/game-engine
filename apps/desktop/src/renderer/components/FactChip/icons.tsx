import type { FactKind } from "./fact-kind";

const ICON = "size-3 shrink-0 fill-none stroke-current";
const STROKE = {
  strokeWidth: 1.3,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/** 12 px line icons, one per fact kind. Decorative: the kind is also given in words for screen readers. */
export function KindIcon({ kind }: { kind: FactKind | null }) {
  return (
    <svg aria-hidden viewBox="0 0 12 12" className={ICON} {...STROKE}>
      {kind === "character" ? (
        <>
          <circle cx="6" cy="3.9" r="2.2" />
          <path d="M1.9 10.6c.3-2.3 2-3.6 4.1-3.6s3.8 1.3 4.1 3.6" />
        </>
      ) : kind === "place" ? (
        <>
          <path d="M3 10.6V5a3 3 0 0 1 6 0v5.6" />
          <path d="M1.4 10.6h9.2" />
        </>
      ) : kind === "object" ? (
        <>
          <path d="M6 1.4 10.4 3.8v4.4L6 10.6 1.6 8.2V3.8z" />
          <path d="M1.6 3.8 6 6.2l4.4-2.4M6 6.2v4.4" />
        </>
      ) : kind === "event" ? (
        <>
          <circle cx="6" cy="6" r="4.6" />
          <path d="M6 3.4V6l1.8 1.2" />
        </>
      ) : kind === "rule" ? (
        <>
          <path d="M6 1.6v9M3.4 10.6h5.2M1.8 3.4h8.4" />
          <path d="M1.8 3.4.8 6.4h2zM10.2 3.4l-1 3h2z" />
        </>
      ) : (
        <circle cx="6" cy="6" r="1.6" />
      )}
    </svg>
  );
}

export function WarningIcon({ className = "" }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 12 12" className={`${ICON} ${className}`} {...STROKE}>
      <path d="M6 1.4 11 10.4H1z" />
      <path d="M6 4.8v2.6M6 8.9v.1" />
    </svg>
  );
}

export function ErrorIcon({ className = "" }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 12 12" className={`${ICON} ${className}`} {...STROKE}>
      <circle cx="6" cy="6" r="4.6" />
      <path d="M4.3 4.3l3.4 3.4M7.7 4.3 4.3 7.7" />
    </svg>
  );
}

export function ResolvedIcon({ className = "" }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 12 12" className={`${ICON} ${className}`} {...STROKE}>
      <path d="M2.4 6.4 4.9 8.8 9.6 3.4" />
    </svg>
  );
}
