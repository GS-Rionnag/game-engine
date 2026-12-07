import type { AccountUsage, UsageProvider, UsageSnapshot, UsageWindow } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { formatDuration, planWeight, usageView } from "../src/renderer/lib/usage-model";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;

type WinOpts = {
  id?: string;
  label?: string;
  /** ms from NOW until the window resets; omit for "no reset time". */
  resetsIn?: number;
  windowMins?: number;
  modelName?: string;
};

function session(usedPercent: number, o: WinOpts = {}): UsageWindow {
  return {
    id: o.id ?? "five_hour",
    kind: "session",
    label: o.label ?? "Session",
    usedPercent,
    windowMins: "windowMins" in o ? o.windowMins : 300,
    ...(o.resetsIn === undefined ? {} : { resetsAt: NOW + o.resetsIn }),
  };
}

function weekly(usedPercent: number, o: WinOpts = {}): UsageWindow {
  return {
    id: o.id ?? "seven_day",
    kind: "weekly",
    label: o.label ?? "Weekly",
    usedPercent,
    windowMins: "windowMins" in o ? o.windowMins : 10_080,
    ...(o.resetsIn === undefined ? {} : { resetsAt: NOW + o.resetsIn }),
    ...(o.modelName === undefined ? {} : { modelName: o.modelName }),
  };
}

function account(
  provider: UsageProvider,
  id: string,
  windows: UsageWindow[],
  extra: Partial<AccountUsage> = {},
): AccountUsage {
  return {
    provider,
    accountId: id,
    label: `Account ${id}`,
    plan: "max",
    checkedAt: NOW,
    windows,
    ...extra,
  } as AccountUsage;
}

function snap(
  claude: AccountUsage[] = [],
  codex: AccountUsage[] = [],
  only?: UsageProvider,
): UsageSnapshot {
  const providers: UsageSnapshot["providers"] = [];
  if (only !== "codex") providers.push({ provider: "claude", accounts: claude });
  if (only !== "claude" && (codex.length > 0 || only === "codex"))
    providers.push({ provider: "codex", accounts: codex });
  return { providers, generatedAt: NOW };
}

function row(view: ReturnType<typeof usageView>, provider: UsageProvider, id: string) {
  const r = view.providers.find((p) => p.provider === provider)?.rows.find((x) => x.id === id);
  if (!r) throw new Error(`no row ${provider}/${id}`);
  return r;
}

describe("formatDuration", () => {
  it.each([
    [0, "now"],
    [-5 * MIN, "now"],
    [20_000, "now"],
    [MIN, "1m"],
    [45 * MIN, "45m"],
    [59 * MIN, "59m"],
    [HOUR, "1h"],
    [HOUR + 20 * MIN, "1h 20m"],
    [3 * HOUR + 59 * MIN, "3h 59m"],
    [23 * HOUR + 59 * MIN, "23h 59m"],
    [DAY, "1d"],
    [DAY + 18 * HOUR, "1d 18h"],
    [5 * DAY + 7 * HOUR + 40 * MIN, "5d 7h"],
  ])("%d ms → %s", (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });

  it("rounds to the nearest minute, so 59m30s reads as 1h", () => {
    expect(formatDuration(59 * MIN + 30_000)).toBe("1h");
    expect(formatDuration(59 * MIN + 29_000)).toBe("59m");
  });
});

describe("planWeight", () => {
  it.each([
    ["pro", 1],
    ["max", 5],
    ["max_5x", 5],
    ["max_20x", 20],
    ["ultra", 20],
    ["ultra_plus", 20],
    ["team", null],
    ["plus", null],
    [undefined, null],
  ])("%s → %s", (plan, weight) => {
    expect(planWeight(plan)).toBe(weight);
  });
});

describe("owner's reference screenshot", () => {
  const A = account("claude", "a", [
    session(88, { resetsIn: HOUR + 20 * MIN }),
    weekly(46, { resetsIn: 5 * DAY + 7 * HOUR }),
    weekly(6, {
      id: "seven_day_fable",
      label: "Weekly · Fable",
      modelName: "Fable",
      resetsIn: 5 * DAY,
    }),
  ]);
  // Weekly exhausted: its session counts as 100 % used whatever the session window says.
  const B = account("claude", "b", [
    session(40, { resetsIn: 2 * HOUR }),
    weekly(100, { resetsIn: DAY + 18 * HOUR }),
  ]);
  const view = usageView(snap([A, B]), NOW);

  it("pools Session to 6 % left with +44% in 1h 20m", () => {
    const r = row(view, "claude", "session:five_hour");
    expect(r.label).toBe("Session");
    expect(r.leftPercent).toBe(6);
    expect(r.recovery).toEqual({ percent: 44, inMs: HOUR + 20 * MIN, text: "+44% in 1h 20m" });
    expect(r.resetsIn).toEqual({ ms: HOUR + 20 * MIN, text: "1h 20m" });
  });

  it("pools Weekly to 27 % left with +50% in 1d 18h", () => {
    const r = row(view, "claude", "weekly:seven_day");
    expect(r.leftPercent).toBe(27);
    expect(r.recovery).toEqual({ percent: 50, inMs: DAY + 18 * HOUR, text: "+50% in 1d 18h" });
  });

  it("keeps Weekly · Fable separate at 94 %", () => {
    const r = row(view, "claude", "weekly:seven_day_fable");
    expect(r.label).toBe("Weekly · Fable");
    expect(r.leftPercent).toBe(94);
    expect(r.segments).toHaveLength(1);
  });

  it("orders session, weekly, per-model weekly", () => {
    expect(view.providers[0]?.rows.map((r) => r.id)).toEqual([
      "session:five_hour",
      "weekly:seven_day",
      "weekly:seven_day_fable",
    ]);
  });

  it("reports the worst row for the header pill", () => {
    expect(view.worst).toEqual({ provider: "claude", rowId: "session:five_hour", leftPercent: 6 });
  });

  it("lists per-account segments in snapshot order", () => {
    const r = row(view, "claude", "session:five_hour");
    expect(r.segments.map((s) => [s.accountId, s.leftPercent, s.weight])).toEqual([
      ["a", 12, 5],
      ["b", 0, 5],
    ]);
    expect(r.segments[1]?.resetsIn?.text).toBe("1d 18h");
  });

  it("gives each segment its own tone with the row's thresholds", () => {
    expect(row(view, "claude", "session:five_hour").segments.map((s) => s.tone)).toEqual([
      "warning",
      "error",
    ]);
    expect(row(view, "claude", "weekly:seven_day").segments.map((s) => s.tone)).toEqual([
      "ok",
      "error",
    ]);
  });
});

describe("segment tone thresholds", () => {
  it.each([
    [79, "ok"],
    [80, "warning"],
    [89, "warning"],
    [90, "error"],
    [100, "error"],
  ] as const)("used %d %% → %s", (used, tone) => {
    const r = row(
      usageView(snap([account("claude", "a", [session(used)])]), NOW),
      "claude",
      "session:five_hour",
    );
    expect(r.segments[0]?.tone).toBe(tone);
    expect(r.segments[0]?.tone).toBe(r.tone);
  });
});

describe("plan weights on the session window", () => {
  const sessionLeft = (planA: string | undefined, planB: string | undefined) => {
    const a = account(
      "claude",
      "a",
      [session(0)],
      planA === undefined ? { plan: undefined } : { plan: planA },
    );
    const b = account(
      "claude",
      "b",
      [session(100)],
      planB === undefined ? { plan: undefined } : { plan: planB },
    );
    const r = row(usageView(snap([a, b]), NOW), "claude", "session:five_hour");
    return { left: r.leftPercent, weights: r.segments.map((s) => s.weight) };
  };

  it("weights Max 5 against Pro 1", () => {
    // used = (5×0 + 1×100) / 6 = 16.67 → 83 % left
    expect(sessionLeft("max", "pro")).toEqual({ left: 83, weights: [5, 1] });
  });

  it("weights 20x against Max", () => {
    // used = (20×0 + 5×100) / 25 = 20 → 80 % left
    expect(sessionLeft("max_20x", "max")).toEqual({ left: 80, weights: [20, 5] });
  });

  it("falls back to weight 1 everywhere when any plan is unknown", () => {
    expect(sessionLeft("max", "team")).toEqual({ left: 50, weights: [1, 1] });
    expect(sessionLeft("max", undefined)).toEqual({ left: 50, weights: [1, 1] });
  });

  it("never weights the weekly window", () => {
    const a = account("claude", "a", [session(0), weekly(0, { resetsIn: DAY })], { plan: "max" });
    const b = account("claude", "b", [session(0), weekly(100, { resetsIn: DAY })], { plan: "pro" });
    const r = row(usageView(snap([a, b]), NOW), "claude", "weekly:seven_day");
    expect(r.leftPercent).toBe(50);
    expect(r.segments.map((s) => s.weight)).toEqual([1, 1]);
  });

  it("only looks at accounts that contribute to the row", () => {
    // The unknown-plan account has no session window, so it cannot spoil the weights.
    const a = account("claude", "a", [session(0)], { plan: "max" });
    const b = account("claude", "b", [session(100)], { plan: "pro" });
    const c = account("claude", "c", [weekly(10, { resetsIn: DAY })], { plan: "team" });
    const r = row(usageView(snap([a, b, c]), NOW), "claude", "session:five_hour");
    expect(r.segments.map((s) => s.weight)).toEqual([5, 1]);
  });
});

describe("tone", () => {
  const toneAt = (used: number) =>
    row(
      usageView(snap([account("claude", "a", [session(used)])]), NOW),
      "claude",
      "session:five_hour",
    );

  it.each([
    [0, 100, "ok"],
    [79, 21, "ok"],
    [80, 20, "warning"],
    [89, 11, "warning"],
    [90, 10, "error"],
    [100, 0, "error"],
  ] as const)("%d%% used → %d%% left → %s", (used, left, tone) => {
    const r = toneAt(used);
    expect(r.leftPercent).toBe(left);
    expect(r.tone).toBe(tone);
  });

  it("clamps out-of-range usage", () => {
    expect(toneAt(140).leftPercent).toBe(0);
    expect(toneAt(-5).leftPercent).toBe(100);
  });
});

describe("pace and the even-pace tick", () => {
  // A 300-minute window with 150 minutes left: elapsed 50 %, even pace = 50 % left.
  const paceFor = (used: number, o: WinOpts = { resetsIn: 150 * MIN }) =>
    row(
      usageView(snap([account("claude", "a", [session(used, o)])]), NOW),
      "claude",
      "session:five_hour",
    );

  it("puts the tick at (1 − elapsed) × 100", () => {
    expect(paceFor(50).paceTickPercent).toBeCloseTo(50, 5);
    expect(paceFor(50, { resetsIn: 75 * MIN }).paceTickPercent).toBeCloseTo(25, 5);
    expect(paceFor(50, { resetsIn: 300 * MIN }).paceTickPercent).toBeCloseTo(100, 5);
  });

  it("clamps the tick when the reset is outside the window", () => {
    expect(paceFor(50, { resetsIn: 600 * MIN }).paceTickPercent).toBe(100);
    expect(paceFor(50, { resetsIn: -10 * MIN }).paceTickPercent).toBe(0);
  });

  it.each([
    [60, "ahead"], // 10 over pace
    [55.5, "ahead"],
    [55, "on"], // exactly +5 is inside the band
    [50, "on"],
    [45, "on"], // exactly −5
    [44.5, "under"],
    [20, "under"],
  ] as const)("%d%% used at 50%% elapsed → %s", (used, pace) => {
    expect(paceFor(used).pace).toBe(pace);
  });

  it("is null without a reset time", () => {
    const r = paceFor(50, {});
    expect(r.pace).toBeNull();
    expect(r.paceTickPercent).toBeNull();
    expect(r.resetsIn).toBeNull();
  });

  it("is null without a window length", () => {
    const r = paceFor(50, { resetsIn: 150 * MIN, windowMins: undefined });
    expect(r.pace).toBeNull();
    expect(r.paceTickPercent).toBeNull();
    expect(r.resetsIn?.text).toBe("2h 30m");
  });
});

describe("exhausted weekly override", () => {
  it("shows the session 100 % used, resetting at the weekly reset", () => {
    const a = account("claude", "a", [
      session(10, { resetsIn: 2 * HOUR }),
      weekly(100, { resetsIn: 3 * DAY }),
    ]);
    const r = row(usageView(snap([a]), NOW), "claude", "session:five_hour");
    expect(r.leftPercent).toBe(0);
    expect(r.tone).toBe("error");
    expect(r.resetsIn).toEqual({ ms: 3 * DAY, text: "3d" });
    expect(r.recovery).toEqual({ percent: 100, inMs: 3 * DAY, text: "+100% in 3d" });
  });

  it("ignores a model-scoped weekly window at 100 %", () => {
    const a = account("claude", "a", [
      session(10, { resetsIn: 2 * HOUR }),
      weekly(100, {
        id: "seven_day_fable",
        label: "Weekly · Fable",
        modelName: "Fable",
        resetsIn: DAY,
      }),
    ]);
    expect(row(usageView(snap([a]), NOW), "claude", "session:five_hour").leftPercent).toBe(90);
  });

  it("does not invent a session row when the account has none", () => {
    const a = account("claude", "a", [weekly(100, { resetsIn: DAY })]);
    const ids = usageView(snap([a]), NOW).providers[0]?.rows.map((r) => r.id);
    expect(ids).toEqual(["weekly:seven_day"]);
  });
});

describe("recovery hint", () => {
  it("skips past resets and members with nothing to restore", () => {
    const a = account("claude", "a", [session(0, { resetsIn: HOUR })]); // nothing to restore
    const b = account("claude", "b", [session(100, { resetsIn: -HOUR })]); // reset already past
    const c = account("claude", "c", [session(100, { resetsIn: 2 * HOUR })]);
    const r = row(usageView(snap([a, b, c]), NOW), "claude", "session:five_hour");
    // weights 5/5/5 → c restores round(100 × 1/3) = 33
    expect(r.recovery).toEqual({ percent: 33, inMs: 2 * HOUR, text: "+33% in 2h" });
  });

  it("is null when no member can recover", () => {
    const a = account("claude", "a", [session(0, { resetsIn: HOUR })]);
    expect(row(usageView(snap([a]), NOW), "claude", "session:five_hour").recovery).toBeNull();
  });

  it("is null without reset times", () => {
    const a = account("claude", "a", [session(90)]);
    expect(row(usageView(snap([a]), NOW), "claude", "session:five_hour").recovery).toBeNull();
  });
});

describe("stale and unavailable accounts", () => {
  it("leaves accounts with no windows out of the numbers and lists them", () => {
    const ok = account("claude", "a", [session(40, { resetsIn: HOUR })]);
    const signedOut = account("claude", "b", [], {
      unavailable: { reason: "signed-out", message: "Sign in again" },
      checkedAt: NOW - 3 * HOUR,
    });
    const view = usageView(snap([ok, signedOut]), NOW);
    const r = row(view, "claude", "session:five_hour");
    expect(r.leftPercent).toBe(60);
    expect(r.segments.map((s) => s.accountId)).toEqual(["a"]);
    expect(r.stale).toBe(false);
    expect(view.providers[0]?.unavailable).toEqual([
      {
        accountId: "b",
        label: "Account b",
        reason: "signed-out",
        message: "Sign in again",
        stale: false,
        checkedAt: NOW - 3 * HOUR,
        asOfText: "as of 3h ago",
      },
    ]);
  });

  it("pools a failed account's last good numbers, marks the row stale and still lists it", () => {
    const ok = account("claude", "a", [session(0, { resetsIn: HOUR })]);
    const failed = account("claude", "b", [session(40, { resetsIn: 2 * HOUR })], {
      stale: true,
      unavailable: { reason: "probe-failed" },
      checkedAt: NOW - 12 * MIN,
    });
    const view = usageView(snap([ok, failed]), NOW);
    const r = row(view, "claude", "session:five_hour");
    expect(r.leftPercent).toBe(80); // (0 + 40) / 2 used
    expect(r.stale).toBe(true);
    expect(r.segments.map((s) => [s.accountId, s.leftPercent, s.asOfText])).toEqual([
      ["a", 100, "as of just now"],
      ["b", 60, "as of 12m ago"],
    ]);
    expect(r.segments[1]?.checkedAt).toBe(NOW - 12 * MIN);
    expect(view.providers[0]?.unavailable).toEqual([
      {
        accountId: "b",
        label: "Account b",
        reason: "probe-failed",
        stale: true,
        checkedAt: NOW - 12 * MIN,
        asOfText: "as of 12m ago",
      },
    ]);
  });

  it("counts a stale account's reset credits", () => {
    const a = account("codex", "x", [session(10)], {
      resetCredits: 2,
      stale: true,
      unavailable: { reason: "offline" },
    });
    expect(usageView(snap([], [a], "codex"), NOW).providers[0]?.resetCredits).toBe(2);
  });

  it("marks a row stale when any contributing account is stale", () => {
    const fresh = account("claude", "a", [session(10, { resetsIn: HOUR })]);
    const old = account("claude", "b", [session(20, { resetsIn: HOUR })], { stale: true });
    const view = usageView(snap([fresh, old]), NOW);
    expect(row(view, "claude", "session:five_hour").stale).toBe(true);
    expect(usageView(snap([fresh]), NOW).providers[0]?.rows[0]?.stale).toBe(false);
  });

  it("produces no rows and no worst when every account is unavailable", () => {
    const a = account("claude", "a", [], { unavailable: { reason: "not-installed" } });
    const view = usageView(snap([a]), NOW);
    expect(view.providers[0]?.rows).toEqual([]);
    expect(view.worst).toBeUndefined();
  });
});

describe("Codex", () => {
  const codexAccount = (id: string, windows: UsageWindow[], credits?: number) =>
    account("codex", id, windows, {
      plan: "plus",
      ...(credits === undefined ? {} : { resetCredits: credits }),
    });

  it("pools by kind and sums reset credits over contributing accounts", () => {
    const a = codexAccount("x", [session(20, { id: "codex_primary" })], 2);
    const b = codexAccount("y", [session(60, { id: "primary" })], 3);
    const gone = account("codex", "z", [], {
      resetCredits: 9,
      unavailable: { reason: "signed-out" },
    });
    const view = usageView(snap([], [a, b, gone], "codex"), NOW);
    const codex = view.providers.find((p) => p.provider === "codex");
    expect(codex?.label).toBe("Codex");
    expect(codex?.rows.map((r) => r.id)).toEqual(["session"]);
    expect(codex?.rows[0]?.leftPercent).toBe(60);
    expect(codex?.resetCredits).toBe(5);
  });

  it("leaves resetCredits undefined when no account reports them", () => {
    const a = codexAccount("x", [session(20, { id: "codex_primary" })]);
    expect(usageView(snap([], [a], "codex"), NOW).providers[0]?.resetCredits).toBeUndefined();
  });

  it("orders session, weekly, monthly, other", () => {
    const a = codexAccount("x", [
      { id: "misc", kind: "other", label: "Misc", usedPercent: 1 },
      { id: "m", kind: "monthly", label: "Monthly", usedPercent: 1 },
      weekly(1, { id: "w" }),
      session(1, { id: "s" }),
    ]);
    const view = usageView(snap([], [a], "codex"), NOW);
    expect(view.providers[0]?.rows.map((r) => r.id)).toEqual([
      "session",
      "weekly",
      "monthly",
      "other",
    ]);
  });
});

describe("no usable clock", () => {
  const a = account("claude", "a", [
    session(60, { resetsIn: HOUR }),
    weekly(10, { resetsIn: DAY }),
  ]);

  it.each([Number.NaN, Number.POSITIVE_INFINITY])(
    "now = %s shows numbers but nothing time-relative",
    (bad) => {
      const view = usageView(snap([a]), bad);
      for (const id of ["session:five_hour", "weekly:seven_day"]) {
        const r = row(view, "claude", id);
        expect(r.pace).toBeNull();
        expect(r.paceTickPercent).toBeNull();
        expect(r.resetsIn).toBeNull();
        expect(r.recovery).toBeNull();
        expect(r.segments[0]?.resetsIn).toBeUndefined();
        expect(r.segments[0]?.asOfText).toBe("as of earlier");
      }
      expect(row(view, "claude", "session:five_hour").leftPercent).toBe(40);
      expect(JSON.stringify(view)).not.toMatch(/NaN|null.*Infinity/);
    },
  );
});

describe("worst row", () => {
  it("prefers the fresher row on a tie", () => {
    const stale = account("claude", "a", [session(50)], {
      stale: true,
      unavailable: { reason: "offline" },
    });
    const fresh = account("codex", "x", [session(50)]);
    const view = usageView(snap([stale], [fresh]), NOW);
    expect(view.worst).toEqual({ provider: "codex", rowId: "session", leftPercent: 50 });
  });

  it("keeps the first row on a tie between equally fresh rows", () => {
    const view = usageView(
      snap([account("claude", "a", [session(50)])], [account("codex", "x", [session(50)])]),
      NOW,
    );
    expect(view.worst?.provider).toBe("claude");
  });
});

describe("odd input", () => {
  it("handles an empty snapshot", () => {
    expect(usageView({ providers: [], generatedAt: NOW }, NOW)).toEqual({ providers: [] });
  });

  it("keeps a provider with no accounts, with no rows", () => {
    const view = usageView(snap([]), NOW);
    expect(view.providers).toEqual([
      { provider: "claude", label: "Claude", rows: [], unavailable: [] },
    ]);
  });

  it("skips non-finite usage values instead of throwing", () => {
    const a = account("claude", "a", [session(Number.NaN), weekly(10, { resetsIn: DAY })]);
    const view = usageView(snap([a]), NOW);
    expect(view.providers[0]?.rows.map((r) => r.id)).toEqual(["weekly:seven_day"]);
  });

  it("merges duplicate provider entries", () => {
    const view = usageView(
      {
        providers: [
          { provider: "claude", accounts: [account("claude", "a", [session(10)])] },
          { provider: "claude", accounts: [account("claude", "b", [session(30)])] },
        ],
        generatedAt: NOW,
      },
      NOW,
    );
    expect(view.providers).toHaveLength(1);
    expect(view.providers[0]?.rows[0]?.segments).toHaveLength(2);
  });

  it("is deterministic regardless of window order", () => {
    const ws = [weekly(10, { resetsIn: DAY }), session(20, { resetsIn: HOUR })];
    const v1 = usageView(snap([account("claude", "a", ws)]), NOW);
    const v2 = usageView(snap([account("claude", "a", [...ws].reverse())]), NOW);
    expect(v2).toEqual(v1);
  });
});
