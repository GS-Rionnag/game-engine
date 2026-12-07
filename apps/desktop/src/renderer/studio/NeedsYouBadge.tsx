/* "Needs you" on a studio card: the Burrow's one reserved amber and its pulse (burrow/director/needs-you.ts), so the
   round card, the brief sheet and the needs-you cards read as the same call for the customer. */
import { NeedsYouDot, NeedsYouStyles } from "../burrow/director/needs-you";

export function NeedsYouBadge({
  label = "Needs you",
  className = "",
}: {
  label?: string;
  className?: string;
}) {
  return (
    <span
      data-testid="needs-you-badge"
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--needs-you-wash)] px-2.5 py-1 font-ui text-ui-sm font-medium whitespace-nowrap text-[var(--needs-you-text)] ${className}`}
    >
      <NeedsYouStyles />
      <NeedsYouDot />
      {label}
    </span>
  );
}
