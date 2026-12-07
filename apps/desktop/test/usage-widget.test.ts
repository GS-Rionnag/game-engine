import type { UsageSnapshot } from "@ce/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  pillAriaLabel,
  reasonWords,
  rowAriaLabel,
  spokenDuration,
} from "../src/renderer/components/Usage/usage-labels";
import { connectUsage } from "../src/renderer/components/Usage/use-usage";
import { usageView } from "../src/renderer/lib/usage-model";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;

const snap = (generatedAt: number): UsageSnapshot => ({ providers: [], generatedAt });

function fakeApi() {
  const calls: string[] = [];
  let push: ((s: UsageSnapshot) => void) | undefined;
  let resolveGet: ((s: UsageSnapshot) => void) | undefined;
  const off = vi.fn();
  const api = {
    get: vi.fn(() => {
      calls.push("get");
      return new Promise<UsageSnapshot>((r) => {
        resolveGet = r;
      });
    }),
    refresh: vi.fn(),
    onChange: vi.fn((cb: (s: UsageSnapshot) => void) => {
      calls.push("onChange");
      push = cb;
      return off;
    }),
  };
  return {
    api,
    calls,
    off,
    push: (s: UsageSnapshot) => push?.(s),
    resolveGet: (s: UsageSnapshot) => resolveGet?.(s),
  };
}

describe("connectUsage", () => {
  it("subscribes before it asks for the snapshot, and never polls", () => {
    const f = fakeApi();
    connectUsage(f.api, () => {});
    expect(f.calls).toEqual(["onChange", "get"]);
    expect(f.api.refresh).not.toHaveBeenCalled();
  });

  it("keeps a push that landed while get was in flight over the older get answer", async () => {
    const f = fakeApi();
    const seen: number[] = [];
    connectUsage(f.api, (s) => seen.push(s.generatedAt));
    f.push(snap(200));
    f.resolveGet(snap(100));
    await Promise.resolve();
    await Promise.resolve();
    expect(seen).toEqual([200]);
  });

  it("unsubscribes on cleanup and ignores anything that arrives after", async () => {
    const f = fakeApi();
    const seen: number[] = [];
    const stop = connectUsage(f.api, (s) => seen.push(s.generatedAt));
    stop();
    expect(f.off).toHaveBeenCalledTimes(1);
    f.resolveGet(snap(100));
    await Promise.resolve();
    await Promise.resolve();
    expect(seen).toEqual([]);
  });

  it("survives a rejected get", async () => {
    const f = fakeApi();
    f.api.get.mockImplementationOnce(() => Promise.reject(new Error("x")));
    const seen: number[] = [];
    connectUsage(f.api, (s) => seen.push(s.generatedAt));
    await Promise.resolve();
    f.push(snap(5));
    expect(seen).toEqual([5]);
  });
});

describe("usage labels", () => {
  it.each([
    ["now", "now"],
    ["45m", "45 minutes"],
    ["1h", "1 hour"],
    ["1h 20m", "1 hour 20 minutes"],
    ["1d 18h", "1 day 18 hours"],
    ["2d 1h", "2 days 1 hour"],
    ["1m", "1 minute"],
  ])("speaks %s as %s", (text, spoken) => {
    expect(spokenDuration(text)).toBe(spoken);
  });

  const view = usageView(
    {
      generatedAt: NOW,
      providers: [
        {
          provider: "claude",
          accounts: [
            {
              provider: "claude",
              accountId: "a",
              label: "Work",
              plan: "max",
              checkedAt: NOW,
              windows: [
                {
                  id: "five_hour",
                  kind: "session",
                  label: "Session",
                  usedPercent: 88,
                  windowMins: 300,
                  resetsAt: NOW + HOUR + 20 * MIN,
                },
                {
                  id: "seven_day_fable",
                  kind: "weekly",
                  label: "Weekly · Fable",
                  modelName: "Fable",
                  usedPercent: 6,
                  windowMins: 10_080,
                  resetsAt: NOW + 5 * DAY,
                },
              ],
            },
            {
              provider: "claude",
              accountId: "b",
              label: "Personal",
              plan: "max",
              checkedAt: NOW,
              windows: [
                {
                  id: "five_hour",
                  kind: "session",
                  label: "Session",
                  usedPercent: 100,
                  windowMins: 300,
                  resetsAt: NOW + 2 * HOUR,
                },
              ],
            },
          ],
        },
      ],
    },
    NOW,
  );
  const claude = view.providers[0];
  if (!claude) throw new Error("no claude provider");

  it("reads a row the way the work order asks", () => {
    const row = claude.rows.find((r) => r.id === "session:five_hour");
    if (!row) throw new Error("no session row");
    const label = rowAriaLabel("Claude", row);
    expect(label.startsWith("Claude session: 6 percent left, resets in 1 hour 20 minutes.")).toBe(
      true,
    );
    expect(label).toContain("44 percent comes back in 1 hour 20 minutes.");
  });

  it("says nothing about pace once nothing is left, and keeps it while something is", () => {
    const spent = usageView(
      {
        generatedAt: NOW,
        providers: [
          {
            provider: "claude",
            accounts: [
              {
                provider: "claude",
                accountId: "b",
                label: "Personal",
                plan: "max",
                checkedAt: NOW,
                windows: [
                  {
                    id: "five_hour",
                    kind: "session",
                    label: "Session",
                    usedPercent: 100,
                    windowMins: 300,
                    resetsAt: NOW + 2 * HOUR,
                  },
                ],
              },
            ],
          },
        ],
      },
      NOW,
    );
    const spentRow = spent.providers[0]?.rows[0];
    if (!spentRow) throw new Error("no spent row");
    expect(spentRow.pace).not.toBeNull();
    const spentSentence = rowAriaLabel("Claude", spentRow);
    expect(spentSentence).toMatch(/^Claude session: 0 percent left, resets in 2 hours\./);
    expect(spentSentence).not.toMatch(/pace/i);

    const live = claude.rows.find((r) => r.id === "session:five_hour");
    if (!live) throw new Error("no session row");
    expect(rowAriaLabel("Claude", live)).toMatch(/even pace/i);
  });

  it("names a per-model row with its model", () => {
    const row = claude.rows.find((r) => r.id === "weekly:seven_day_fable");
    if (!row) throw new Error("no fable row");
    expect(rowAriaLabel("Claude", row)).toMatch(
      /^Claude weekly Fable: 94 percent left, resets in 5 days\./,
    );
  });

  it("labels the pill with the worst row, or says why there is none", () => {
    expect(pillAriaLabel(view)).toBe("Usage: Claude session, 6 percent left");
    expect(pillAriaLabel(null)).toBe("Usage: loading");
    expect(pillAriaLabel({ providers: [] })).toBe("Usage: no numbers yet");
  });

  it("puts every unavailable reason in plain words", () => {
    for (const reason of [
      "signed-out",
      "unsupported",
      "probe-failed",
      "offline",
      "not-installed",
    ] as const) {
      const words = reasonWords("codex", reason);
      expect(words.title).not.toMatch(/-/);
      expect(words.hint.length).toBeGreaterThan(0);
    }
    expect(reasonWords("codex", "not-installed").title).toBe("Codex CLI isn't installed");
  });
});
