import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AccountUsage,
  UsageIpcChannels,
  UsageRefreshRequest,
  UsageSnapshot,
  UsageWindow,
} from "../src/usage";

const fixture: unknown = JSON.parse(
  readFileSync(new URL("../fixtures/usage-snapshot.json", import.meta.url), "utf8"),
);

const win = {
  id: "five_hour",
  kind: "session" as const,
  label: "Session",
  usedPercent: 10,
  windowMins: 300,
};
const account = {
  provider: "claude" as const,
  accountId: "personal",
  label: "Personal",
  checkedAt: 1,
  windows: [win],
};
const snapshotOf = (accounts: unknown[]) => ({
  generatedAt: 1,
  providers: [{ provider: "claude", accounts }],
});

describe("usage contracts", () => {
  it("parses the fixture snapshot", () => {
    expect(UsageSnapshot.safeParse(fixture).success).toBe(true);
  });

  it("bounds windows", () => {
    expect(UsageWindow.safeParse({ ...win, usedPercent: 100 }).success).toBe(true);
    expect(UsageWindow.safeParse({ ...win, usedPercent: 101 }).success).toBe(false);
    expect(UsageWindow.safeParse({ ...win, usedPercent: -1 }).success).toBe(false);
    expect(UsageWindow.safeParse({ ...win, label: "x".repeat(60) }).success).toBe(true);
    expect(UsageWindow.safeParse({ ...win, label: "x".repeat(61) }).success).toBe(false);
    // "Weekly · " + the longest allowed model name must fit.
    const modelName = "m".repeat(40);
    expect(
      UsageWindow.safeParse({ ...win, kind: "weekly", label: `Weekly · ${modelName}`, modelName })
        .success,
    ).toBe(true);
    expect(UsageWindow.safeParse({ ...win, id: "Five Hour" }).success).toBe(false);
    expect(UsageWindow.safeParse({ ...win, windowMins: 0 }).success).toBe(false);
    expect(UsageWindow.safeParse({ ...win, windowMins: 60 * 24 * 31 + 1 }).success).toBe(false);
  });

  it("bounds windows per account and accounts per provider", () => {
    const windows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...win, id: `window_${i}` }));
    expect(AccountUsage.safeParse({ ...account, windows: windows(12) }).success).toBe(true);
    expect(AccountUsage.safeParse({ ...account, windows: windows(13) }).success).toBe(false);
    const accounts = (n: number) => Array.from({ length: n }, () => account);
    expect(UsageSnapshot.safeParse(snapshotOf(accounts(16))).success).toBe(true);
    expect(UsageSnapshot.safeParse(snapshotOf(accounts(17))).success).toBe(false);
  });

  it("requires windowMins for session and weekly windows only", () => {
    const { windowMins: _omit, ...noMins } = win;
    expect(UsageWindow.safeParse(noMins).success).toBe(false);
    expect(UsageWindow.safeParse({ ...noMins, kind: "weekly" }).success).toBe(false);
    expect(UsageWindow.safeParse({ ...noMins, kind: "monthly" }).success).toBe(true);
    expect(UsageWindow.safeParse({ ...noMins, kind: "other" }).success).toBe(true);
    // resetsAt stays optional.
    expect(UsageWindow.safeParse(win).success).toBe(true);
  });

  it("keeps window ids unique per account", () => {
    expect(AccountUsage.safeParse({ ...account, windows: [win, win] }).success).toBe(false);
    expect(
      AccountUsage.safeParse({ ...account, windows: [win, { ...win, id: "seven_day" }] }).success,
    ).toBe(true);
  });

  it("constrains plan to a lowercase slug", () => {
    for (const plan of ["max", "pro", "plus", "team", "prolite"]) {
      expect(AccountUsage.safeParse({ ...account, plan }).success).toBe(true);
    }
    for (const plan of ["Max", "", "has space", "x".repeat(31)]) {
      expect(AccountUsage.safeParse({ ...account, plan }).success).toBe(false);
    }
  });

  it("uses AccountId for account ids", () => {
    expect(AccountUsage.safeParse({ ...account, accountId: "codex-default" }).success).toBe(true);
    expect(AccountUsage.safeParse({ ...account, accountId: "Bad Id" }).success).toBe(false);
    expect(UsageRefreshRequest.safeParse({ accountId: "Bad Id" }).success).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(UsageWindow.safeParse({ ...win, extra: 1 }).success).toBe(false);
    expect(AccountUsage.safeParse({ ...account, extra: 1 }).success).toBe(false);
    expect(
      AccountUsage.safeParse({ ...account, unavailable: { reason: "offline", extra: 1 } }).success,
    ).toBe(false);
    expect(UsageSnapshot.safeParse({ ...snapshotOf([]), extra: 1 }).success).toBe(false);
    expect(UsageRefreshRequest.safeParse({ extra: 1 }).success).toBe(false);
  });

  it("lets unavailable keep windows only when stale", () => {
    const unavailable = { reason: "probe-failed" as const, message: "Could not read" };
    expect(AccountUsage.safeParse({ ...account, unavailable }).success).toBe(false);
    expect(AccountUsage.safeParse({ ...account, unavailable, stale: false }).success).toBe(false);
    expect(AccountUsage.safeParse({ ...account, unavailable, stale: true }).success).toBe(true);
    expect(AccountUsage.safeParse({ ...account, windows: [], unavailable }).success).toBe(true);
    expect(AccountUsage.safeParse({ ...account, unavailable: { reason: "nope" } }).success).toBe(
      false,
    );
    const longMessage = { reason: "offline", message: "x".repeat(201) };
    expect(
      AccountUsage.safeParse({ ...account, windows: [], unavailable: longMessage }).success,
    ).toBe(false);
  });

  it("validates refresh requests", () => {
    expect(UsageRefreshRequest.safeParse({}).success).toBe(true);
    expect(
      UsageRefreshRequest.safeParse({ provider: "codex", accountId: "codex-default" }).success,
    ).toBe(true);
    expect(UsageRefreshRequest.safeParse({ provider: "gemini" }).success).toBe(false);
  });

  it("has unique, prefixed channel names", () => {
    const names = Object.values(UsageIpcChannels);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name.startsWith("ce:usage:")).toBe(true);
  });
});
