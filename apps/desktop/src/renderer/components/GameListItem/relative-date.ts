const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const absolute = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
const absoluteYear = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * "just now", "12 minutes ago", "3 hours ago", "yesterday", "5 days ago", then "Nov 12" (and the year when it is
 * not this year). Days are calendar days, so 23:50 yesterday is "yesterday" at 02:10. Future dates read as "just now".
 */
export function formatRelativeDate(
  date: Date | number | string,
  now: Date | number = Date.now(),
): string {
  const t = new Date(date).getTime();
  const n = new Date(now).getTime();
  const diff = n - t;
  if (Number.isNaN(diff)) return "";
  if (diff < MINUTE) return "just now";
  if (diff < HOUR) return rtf.format(-Math.floor(diff / MINUTE), "minute");
  const days = Math.round((startOfDay(n) - startOfDay(t)) / DAY);
  if (days === 0) return rtf.format(-Math.floor(diff / HOUR), "hour");
  if (days < 7) return rtf.format(-days, "day");
  const sameYear = new Date(t).getFullYear() === new Date(n).getFullYear();
  return (sameYear ? absolute : absoluteYear).format(t);
}
