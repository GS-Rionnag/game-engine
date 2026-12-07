import type { UsageProvider, UsageUnavailableReason } from "@ce/contracts";
import { formatDuration, type UsageView } from "../../lib/usage-model";

/** Row shapes from the model (only `UsageView` is exported there). */
export type UsageProviderView = UsageView["providers"][number];
export type UsageRowView = UsageProviderView["rows"][number];
export type UsageUnavailableView = UsageProviderView["unavailable"][number];

const UNITS: Record<string, [string, string]> = {
  d: ["day", "days"],
  h: ["hour", "hours"],
  m: ["minute", "minutes"],
};

/** "1h 20m" → "1 hour 20 minutes", "1d" → "1 day", "now" → "now". Reads the model's text so rounding matches. */
export function spokenDuration(text: string): string {
  if (text === "now") return "now";
  const parts = text.split(" ").map((token) => {
    const match = /^(\d+)([dhm])$/.exec(token);
    if (!match) return token;
    const n = Number(match[1]);
    const unit = UNITS[match[2] as string] as [string, string];
    return `${n} ${n === 1 ? unit[0] : unit[1]}`;
  });
  return parts.join(" ");
}

/** "Session" → "session", "Weekly · Fable" → "weekly Fable": the row's name inside a sentence. */
function rowName(label: string): string {
  const plain = label.replaceAll(" · ", " ");
  return plain.charAt(0).toLowerCase() + plain.slice(1);
}

const PACE_WORDS = {
  ahead: "Using it faster than an even pace",
  on: "On an even pace",
  under: "Using it slower than an even pace",
} as const;

/** Short visual hint next to the arrow (tooltip). */
export function paceTitle(pace: UsageRowView["pace"]): string | undefined {
  return pace ? PACE_WORDS[pace] : undefined;
}

/** "in 1h 20m" / "now" for the visual reset line. */
export function resetsText(row: UsageRowView): string | null {
  if (!row.resetsIn) return null;
  return row.resetsIn.text === "now" ? "Resets now" : `Resets in ${row.resetsIn.text}`;
}

/**
 * The row's screen-reader sentence: "Claude session: 6 percent left, resets in 1 hour 20 minutes." Then pace,
 * recovery and staleness, when there are any.
 */
export function rowAriaLabel(providerLabel: string, row: UsageRowView): string {
  let first = `${providerLabel} ${rowName(row.label)}: ${row.leftPercent} percent left`;
  if (row.resetsIn) {
    first +=
      row.resetsIn.text === "now"
        ? ", resets now"
        : `, resets in ${spokenDuration(row.resetsIn.text)}`;
  }
  const parts = [`${first}.`];
  // Nothing left to pace: a spent row says no more than the sighted one does (no arrow there either).
  if (row.pace && row.leftPercent > 0) parts.push(`${PACE_WORDS[row.pace]}.`);
  if (row.recovery) {
    const when = spokenDuration(formatDuration(row.recovery.inMs));
    parts.push(`${row.recovery.percent} percent comes back in ${when}.`);
  }
  if (row.stale) parts.push("These numbers may be out of date.");
  return parts.join(" ");
}

/** The header pill's accessible name: the worst row in words, or what is going on when there is none. */
export function pillAriaLabel(view: UsageView | null): string {
  if (!view) return "Usage: loading";
  const worst = view.worst;
  if (!worst) return "Usage: no numbers yet";
  const provider = view.providers.find((p) => p.provider === worst.provider);
  const row = provider?.rows.find((r) => r.id === worst.rowId);
  if (!provider || !row) return `Usage: ${worst.leftPercent} percent left`;
  return `Usage: ${provider.label} ${rowName(row.label)}, ${worst.leftPercent} percent left`;
}

const CLI_NAME: Record<UsageProvider, string> = { claude: "Claude Code", codex: "Codex CLI" };

/** Reason codes in plain words: a short title and what the user can do about it. */
export function reasonWords(
  provider: UsageProvider,
  reason: UsageUnavailableReason,
): { title: string; hint: string } {
  switch (reason) {
    case "signed-out":
      return { title: "Signed out", hint: "Sign in under Settings › Accounts to see usage." };
    case "unsupported":
      return {
        title: "No usage limits to show",
        hint: "This account isn't a subscription sign-in.",
      };
    case "probe-failed":
      return { title: "Couldn't read usage", hint: "Try again in a moment." };
    case "offline":
      return { title: "Offline", hint: "Usage updates when you're back online." };
    case "not-installed":
      return {
        title: `${CLI_NAME[provider]} isn't installed`,
        hint: "Install it to see usage here.",
      };
  }
}

/** The oldest reading among a row's accounts, for "as of 12m ago" on a stale row. */
export function oldestAsOf(row: UsageRowView): string | null {
  let oldest: UsageRowView["segments"][number] | undefined;
  for (const s of row.segments) if (!oldest || s.checkedAt < oldest.checkedAt) oldest = s;
  return oldest ? oldest.asOfText : null;
}
