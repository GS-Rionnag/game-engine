import type { AccountUsage, UsageSnapshot, UsageWindow } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, type Mock, userEvent, waitFor, within } from "storybook/test";
import { UsageMeter, UsagePill } from "./UsagePill";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Fixed clock: every countdown, tick and pace below is computed against this. */
const NOW = 1_800_000_000_000;

const session = (used: number, resetsIn: number): UsageWindow => ({
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: used,
  windowMins: 300,
  resetsAt: NOW + resetsIn,
});
const weekly = (used: number, resetsIn: number, model?: string): UsageWindow => ({
  id: model ? `seven_day_${model.toLowerCase()}` : "seven_day",
  kind: "weekly",
  label: model ? `Weekly · ${model}` : "Weekly",
  usedPercent: used,
  windowMins: 10_080,
  resetsAt: NOW + resetsIn,
  ...(model ? { modelName: model } : {}),
});
const codexSession = (used: number, resetsIn: number): UsageWindow => ({
  ...session(used, resetsIn),
  id: "codex_primary",
});
const codexWeekly = (used: number, resetsIn: number): UsageWindow => ({
  ...weekly(used, resetsIn),
  id: "codex_secondary",
});

function claude(
  id: string,
  label: string,
  windows: UsageWindow[],
  extra: Partial<AccountUsage> = {},
) {
  return {
    provider: "claude",
    accountId: id,
    label,
    plan: "max",
    checkedAt: NOW,
    windows,
    ...extra,
  } satisfies AccountUsage;
}
function codex(windows: UsageWindow[], extra: Partial<AccountUsage> = {}) {
  return {
    provider: "codex",
    accountId: "codex-default",
    label: "Codex",
    plan: "plus",
    checkedAt: NOW,
    windows,
    ...extra,
  } satisfies AccountUsage;
}
function snap(claudeAccounts: AccountUsage[], codexAccounts: AccountUsage[] = []): UsageSnapshot {
  const providers: UsageSnapshot["providers"] = [];
  if (claudeAccounts.length > 0) providers.push({ provider: "claude", accounts: claudeAccounts });
  if (codexAccounts.length > 0) providers.push({ provider: "codex", accounts: codexAccounts });
  return { providers, generatedAt: NOW };
}

/**
 * The owner's reference screenshot: Session 6 % left (accounts at 12 % and 0 %), "+44 % in 1h 20m"; Weekly 27 %
 * left, "+50 % in 1d 18h"; Weekly · Fable 94 %. Personal's weekly is spent, so its session counts as spent too.
 */
const OWNER = snap(
  [
    claude("work", "Work", [
      session(88, HOUR + 20 * MIN),
      weekly(46, 5 * DAY + 7 * HOUR),
      weekly(6, 5 * DAY, "Fable"),
    ]),
    claude("personal", "Personal", [session(40, 2 * HOUR), weekly(100, DAY + 18 * HOUR)]),
  ],
  [
    codex([codexSession(12.5, 3 * HOUR + 10 * MIN), codexWeekly(54, 4 * DAY + 2 * HOUR)], {
      resetCredits: 2,
    }),
  ],
);

const ONE_ACCOUNT = snap([
  claude("work", "Work", [
    session(31, 3 * HOUR + 5 * MIN),
    weekly(38, 3 * DAY + 4 * HOUR),
    weekly(12, 3 * DAY + 4 * HOUR, "Fable"),
  ]),
]);

const CODEX_CREDITS = snap(
  [],
  [
    codex([codexSession(72, 2 * HOUR + 40 * MIN), codexWeekly(85, 2 * DAY + 9 * HOUR)], {
      resetCredits: 2,
    }),
  ],
);

const STALE = snap([
  claude("work", "Work", [session(64, 2 * HOUR), weekly(41, 4 * DAY)], {
    checkedAt: NOW - 12 * MIN,
    stale: true,
    unavailable: { reason: "probe-failed" },
  }),
]);

const UNAVAILABLE = snap(
  [
    claude("work", "Work", [], { unavailable: { reason: "signed-out" } }),
    claude("console", "Console key", [], { unavailable: { reason: "unsupported" } }),
  ],
  [codex([], { unavailable: { reason: "not-installed" } })],
);

const EXHAUSTED = snap(
  [
    claude("work", "Work", [session(100, 40 * MIN), weekly(100, DAY + 2 * HOUR)]),
    claude("personal", "Personal", [session(100, 3 * HOUR), weekly(100, 2 * DAY)]),
  ],
  [codex([codexSession(100, 55 * MIN), codexWeekly(100, 3 * DAY)])],
);

const EMPTY: UsageSnapshot = { providers: [], generatedAt: NOW };

/** A slice of the app header, so the pill sits where it lives and the popover has room below. */
function HeaderFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="h-[760px] w-[760px] bg-canvas">
      <div className="flex h-[52px] items-center justify-between gap-4 border-b border-line-soft bg-surface px-6">
        <div className="flex items-baseline gap-3">
          <span className="font-text text-[17px] font-medium tracking-[-0.005em] text-text">
            Quillbarrow
          </span>
          <span className="text-ui-sm text-muted">Character Engine</span>
        </div>
        <div className="flex items-center gap-2">
          {children}
          <span className="inline-flex h-7 items-center rounded-md px-2.5 text-ui-sm font-medium text-muted">
            Settings
          </span>
        </div>
      </div>
    </div>
  );
}

const meta = {
  title: "Usage/Usage meter",
  component: UsagePill,
  args: { snapshot: OWNER, now: NOW, refreshing: false, onRefresh: fn(), defaultOpen: true },
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <HeaderFrame>
        <Story />
      </HeaderFrame>
    ),
  ],
} satisfies Meta<typeof UsagePill>;
export default meta;

type Story = StoryObj<typeof meta>;

export const OwnerScreenshot: Story = {
  name: "Owner's numbers",
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("usage-pill")).toHaveAccessibleName(
      "Usage: Claude session, 6 percent left",
    );
    const row = canvas.getByTestId("usage-row-claude-session:five_hour");
    // Real (sr-only) text, not an aria-label, so browse mode reads it.
    await expect(within(row).getByTestId("usage-row-sentence")).toHaveTextContent(
      /^Claude session: 6 percent left, resets in 1 hour 20 minutes\. .*44 percent comes back in 1 hour 20 minutes\./,
    );
    await expect(row).not.toHaveAttribute("aria-label");
    await expect(row).toHaveTextContent("+44% in 1h 20m");
    await expect(canvas.getByTestId("usage-row-claude-weekly:seven_day")).toHaveTextContent(
      "+50% in 1d 18h",
    );
    await expect(
      within(canvas.getByTestId("usage-row-claude-weekly:seven_day_fable")).getByTestId(
        "usage-row-sentence",
      ),
    ).toHaveTextContent(/^Claude weekly Fable: 94 percent left/);
    await expect(canvas.getByTestId("usage-credits-codex")).toHaveTextContent("2 resets banked");
    const segments = within(row).getAllByRole("listitem");
    await expect(segments.map((li) => li.dataset.tone)).toEqual(["warning", "error"]);
    // Account rows read "left" too (the visual "%" alone is just a number to a screen reader).
    await expect(segments[0]).toHaveTextContent("Work12% left");
    await expect(segments[1]).toHaveTextContent("Personal0% left");
  },
};

export const Pill: Story = {
  name: "Pill (closed)",
  args: { defaultOpen: false },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("usage-pill")).toHaveAttribute("aria-expanded", "false");
    await expect(canvas.queryByTestId("usage-popover")).toBeNull();
  },
};

export const Keyboard: Story = {
  name: "Keyboard: Enter opens, Esc returns focus",
  args: { defaultOpen: false, onOpen: fn() },
  play: async ({ canvas, args }) => {
    const pill = canvas.getByTestId("usage-pill");
    pill.focus();
    await userEvent.keyboard("{Enter}");
    // Focus moves inside the popover, and opening asks main for fresh numbers.
    await waitFor(() => expect(canvas.getByTestId("usage-popover")).toHaveFocus());
    await expect(pill).toHaveAttribute("aria-expanded", "true");
    await expect(args.onOpen).toHaveBeenCalledTimes(1);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByTestId("usage-popover")).toBeNull());
    await expect(pill).toHaveFocus();
    await expect(pill).toHaveAttribute("aria-expanded", "false");
  },
};

export const MouseOpenEscClose: Story = {
  name: "Mouse open, Esc closes",
  args: { defaultOpen: false, onOpen: fn() },
  play: async ({ canvas, args }) => {
    const pill = canvas.getByTestId("usage-pill");
    await userEvent.click(pill);
    await expect(canvas.getByTestId("usage-popover")).toBeInTheDocument();
    await expect(args.onOpen).toHaveBeenCalledTimes(1);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByTestId("usage-popover")).toBeNull());
    await expect(pill).toHaveFocus();
  },
};

export const OneAccount: Story = {
  args: { snapshot: ONE_ACCOUNT },
  play: async ({ canvas }) => {
    const row = canvas.getByTestId("usage-row-claude-session:five_hour");
    await expect(within(row).queryByRole("list", { name: "By account" })).toBeNull();
  },
};

export const CodexResetCredits: Story = {
  args: { snapshot: CODEX_CREDITS },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("usage-credits-codex")).toHaveTextContent("2 resets banked");
    await expect(canvas.getByTestId("usage-pill")).toHaveAttribute("data-tone", "warning");
  },
};

export const Stale: Story = {
  args: { snapshot: STALE },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("usage-row-claude-session:five_hour")).toHaveTextContent(
      "as of 12m ago",
    );
    await expect(canvas.getByTestId("usage-unavailable-claude-work")).toHaveTextContent(
      "Couldn't refresh",
    );
  },
};

export const Unavailable: Story = {
  name: "Unavailable / signed out",
  args: { snapshot: UNAVAILABLE },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("usage-unavailable-claude-work")).toHaveTextContent(
      "Signed out",
    );
    await expect(canvas.getByTestId("usage-unavailable-codex-codex-default")).toHaveTextContent(
      "Codex CLI isn't installed",
    );
    await expect(canvas.getByTestId("usage-pill")).toHaveAccessibleName("Usage: no numbers yet");
  },
};

export const AllExhausted: Story = {
  args: { snapshot: EXHAUSTED },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("usage-pill")).toHaveAttribute("data-tone", "error");
    await expect(canvas.getByTestId("usage-pill")).toHaveTextContent("0%");
    // Nothing left to pace: spent rows show no arrow.
    await expect(canvas.queryAllByTestId(/^usage-pace-(ahead|under)$/)).toHaveLength(0);
    // ...and the screen-reader sentence doesn't talk about pace either.
    for (const sentence of canvas.getAllByTestId("usage-row-sentence")) {
      await expect(sentence).not.toHaveTextContent(/pace/i);
    }
    // A spent row tints its own bar only; the per-account mini bars keep the plain track.
    const row = canvas.getByTestId("usage-row-claude-session:five_hour");
    const tracks = [...row.querySelectorAll<HTMLElement>("[data-track]")].map(
      (t) => t.dataset.track,
    );
    await expect(tracks).toEqual(["danger", "plain", "plain"]);
  },
};

export const Empty: Story = {
  args: { snapshot: EMPTY },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("usage-empty")).toHaveTextContent("No usage to show yet");
  },
};

export const Loading: Story = {
  args: { snapshot: null },
};

export const RetryWhileRefreshing: Story = {
  name: "Try again while a refresh runs",
  args: { snapshot: STALE, refreshing: true },
  play: async ({ canvas, args }) => {
    const retry = canvas.getByTestId("usage-retry");
    await expect(retry).toHaveTextContent("Checking");
    await expect(retry).toHaveAttribute("aria-busy", "true");
    await userEvent.click(retry);
    await expect(args.onRefresh).not.toHaveBeenCalled();
  },
};

export const Refreshing: Story = {
  args: { refreshing: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("usage-refresh")).toHaveAttribute("aria-busy", "true");
  },
};

export const RefreshClick: Story = {
  name: "Refresh asks main once",
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByTestId("usage-refresh"));
    await expect(args.onRefresh).toHaveBeenCalledTimes(1);
  },
};

/** The meter wired to a fake `window.ce.usage`: one `get` when it mounts, one more every time the popover opens. */
let fakeUsage: { get: Mock; refresh: Mock; onChange: Mock };

export const OpeningAsksMainForNumbers: Story = {
  name: "Opening the popover calls get()",
  args: { defaultOpen: false },
  render: () => <UsageMeter />,
  beforeEach: () => {
    fakeUsage = {
      get: fn(async () => OWNER),
      refresh: fn(async () => OWNER),
      onChange: fn(() => () => {}),
    };
    const w = window as unknown as { ce?: unknown };
    const before = w.ce;
    w.ce = { ...(before as object | undefined), usage: fakeUsage };
    return () => {
      w.ce = before;
    };
  },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByTestId("usage-pill")).toHaveTextContent("6%"));
    await expect(fakeUsage.get).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByTestId("usage-pill"));
    await expect(canvas.getByTestId("usage-popover")).toBeInTheDocument();
    await expect(fakeUsage.get).toHaveBeenCalledTimes(2);
    // Closing and opening again asks again; merely opening never forces a refresh and nothing polls.
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByTestId("usage-popover")).toBeNull());
    await userEvent.click(canvas.getByTestId("usage-pill"));
    await expect(fakeUsage.get).toHaveBeenCalledTimes(3);
    await expect(fakeUsage.refresh).not.toHaveBeenCalled();
  },
};
