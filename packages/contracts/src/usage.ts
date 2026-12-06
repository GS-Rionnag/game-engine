import { z } from "zod";
import { AccountId } from "./accounts";

export const UsageProvider = z.enum(["claude", "codex"]);
export type UsageProvider = z.infer<typeof UsageProvider>;

export const UsageWindowKind = z.enum(["session", "weekly", "monthly", "other"]);
export type UsageWindowKind = z.infer<typeof UsageWindowKind>;

/** Epoch milliseconds, like `AccountStatus.checkedAt`. */
const EpochMs = z.number().int().nonnegative();

const MAX_WINDOW_MINS = 60 * 24 * 31;

/** One rate-limit window (e.g. the 5-hour session or the 7-day weekly cap). */
export const UsageWindow = z
  .strictObject({
    /** Stable key, e.g. "five_hour", "seven_day", "seven_day_fable", "codex_primary". */
    id: z.string().regex(/^[a-z0-9_:.-]{1,64}$/),
    kind: UsageWindowKind,
    /** Display label, e.g. "Session", "Weekly", "Weekly · Fable". */
    label: z.string().min(1).max(60),
    usedPercent: z.number().min(0).max(100),
    resetsAt: EpochMs.optional(),
    windowMins: z.number().int().min(1).max(MAX_WINDOW_MINS).optional(),
    modelName: z.string().min(1).max(40).optional(),
  })
  .superRefine((w, ctx) => {
    // Pace maths needs the window length; both probes always report it for these kinds.
    if ((w.kind === "session" || w.kind === "weekly") && w.windowMins === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["windowMins"],
        message: "Session and weekly windows need windowMins",
      });
    }
  });
export type UsageWindow = z.infer<typeof UsageWindow>;

export const UsageUnavailableReason = z.enum([
  "signed-out",
  "unsupported",
  "probe-failed",
  "offline",
  "not-installed",
]);
export type UsageUnavailableReason = z.infer<typeof UsageUnavailableReason>;

/** Usage for one account. `stale` means the last good numbers were kept after a failed refresh. */
export const AccountUsage = z
  .strictObject({
    provider: UsageProvider,
    /** Our `AccountId` for Claude; "codex-default" until Codex accounts exist. */
    accountId: AccountId,
    label: z.string().min(1).max(60),
    /** Lowercase slug, e.g. "max", "pro", "plus", "team". Probes normalise (lowercase) before emitting. */
    plan: z
      .string()
      .regex(/^[a-z0-9_-]{1,30}$/)
      .optional(),
    checkedAt: EpochMs,
    windows: z.array(UsageWindow).max(12),
    resetCredits: z.number().int().min(0).max(999).optional(),
    stale: z.boolean().optional(),
    unavailable: z
      .strictObject({ reason: UsageUnavailableReason, message: z.string().max(200).optional() })
      .optional(),
  })
  .superRefine((a, ctx) => {
    const seen = new Set<string>();
    for (const [i, w] of a.windows.entries()) {
      if (seen.has(w.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["windows", i, "id"],
          message: `Window ${w.id} is listed twice`,
        });
      }
      seen.add(w.id);
    }
    if (a.unavailable && a.windows.length > 0 && a.stale !== true) {
      ctx.addIssue({
        code: "custom",
        path: ["unavailable"],
        message: "An unavailable account can only keep windows when they are stale",
      });
    }
  });
export type AccountUsage = z.infer<typeof AccountUsage>;

export const UsageSnapshot = z.strictObject({
  providers: z
    .array(
      z.strictObject({
        provider: UsageProvider,
        accounts: z.array(AccountUsage).max(16),
      }),
    )
    .max(2),
  generatedAt: EpochMs,
});
export type UsageSnapshot = z.infer<typeof UsageSnapshot>;

export const UsageIpcChannels = {
  get: "ce:usage:get",
  refresh: "ce:usage:refresh",
  changed: "ce:usage:changed",
} as const;

/** `ce:usage:get` returns a `UsageSnapshot` (validate with that schema; a second const alias would trip knip). */
export type UsageGetResponse = UsageSnapshot;

/** Omit both fields to refresh everything; give `provider` (and `accountId`) to narrow. */
export const UsageRefreshRequest = z.strictObject({
  provider: UsageProvider.optional(),
  accountId: AccountId.optional(),
});
export type UsageRefreshRequest = z.infer<typeof UsageRefreshRequest>;
