import { describe, expect, it } from "vitest";
import { formatRelativeDate } from "./relative-date";

// Local-time dates so the calendar-day rules hold in any timezone.
const now = new Date(2026, 11, 5, 14, 0, 0);
const ago = (ms: number) => new Date(now.getTime() - ms);
const MIN = 60_000;
const HOUR = 60 * MIN;

describe("formatRelativeDate", () => {
  it("says just now under a minute, and for future dates", () => {
    expect(formatRelativeDate(ago(10_000), now)).toBe("just now");
    expect(formatRelativeDate(new Date(now.getTime() + HOUR), now)).toBe("just now");
  });

  it("counts minutes then hours within the day", () => {
    expect(formatRelativeDate(ago(MIN), now)).toBe("1 minute ago");
    expect(formatRelativeDate(ago(12 * MIN), now)).toBe("12 minutes ago");
    expect(formatRelativeDate(ago(3 * HOUR), now)).toBe("3 hours ago");
  });

  it("uses calendar days: late last night is yesterday even if under 24 hours", () => {
    expect(formatRelativeDate(new Date(2026, 11, 4, 23, 50), new Date(2026, 11, 5, 2, 10))).toBe(
      "yesterday",
    );
    expect(formatRelativeDate(new Date(2026, 11, 4, 9, 0), now)).toBe("yesterday");
    expect(formatRelativeDate(new Date(2026, 11, 2, 9, 0), now)).toBe("3 days ago");
  });

  it("switches to a short date after a week, with the year only when it differs", () => {
    expect(formatRelativeDate(new Date(2026, 10, 12, 9, 0), now)).toBe("Nov 12");
    expect(formatRelativeDate(new Date(2025, 10, 12, 9, 0), now)).toBe("Nov 12, 2025");
  });

  it("accepts timestamps and ISO strings, and returns empty for garbage", () => {
    expect(formatRelativeDate(ago(2 * HOUR).getTime(), now)).toBe("2 hours ago");
    expect(formatRelativeDate(ago(2 * HOUR).toISOString(), now)).toBe("2 hours ago");
    expect(formatRelativeDate("not a date", now)).toBe("");
  });
});
