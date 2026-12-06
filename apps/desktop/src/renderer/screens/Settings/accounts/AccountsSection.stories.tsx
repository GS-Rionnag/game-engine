import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { AccountsSection } from "./AccountsSection";
import {
  FIXTURE_ACCOUNTS as A,
  installAccounts,
  type MockAccountsApi,
  mockAccounts,
  FIXTURE_STATUS as S,
} from "./mock-accounts";

/** Each story builds its own mock in `beforeEach` and installs it as `window.ce.accounts`. */
let api: MockAccountsApi;

const three = () =>
  mockAccounts({
    accounts: [A.personal, A.work, A.lab],
    defaultAccountId: A.personal.id,
    statuses: { [A.personal.id]: S.signedIn, [A.work.id]: S.signedOut, [A.lab.id]: S.missing },
  });

const meta = {
  component: AccountsSection,
  parameters: { layout: "padded" },
  args: { headingId: "accounts-heading" },
  beforeEach: () => {
    api = three();
    return installAccounts(api);
  },
  decorators: [
    (Story) => (
      <div className="w-[680px] max-w-full bg-canvas p-6">
        <h2
          id="accounts-heading"
          tabIndex={-1}
          className="m-0 mb-4 font-text text-heading font-medium text-text"
        >
          Accounts
        </h2>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AccountsSection>;
export default meta;

type Story = StoryObj<typeof meta>;
const light = { theme: "light" };
const dark = { theme: "dark" };

const card = (canvasElement: HTMLElement, id: string) =>
  within(canvasElement).getByTestId(`account-card-${id}`);

/** Three accounts; each card shows "checking" until its own answer arrives (checks run in parallel). */
export const ThreeAccounts: Story = {
  globals: light,
  play: async ({ canvas, canvasElement }) => {
    await canvas.findByTestId("account-card-claude-default");
    await expect(api.status).toHaveBeenCalledTimes(3);
    await waitFor(() =>
      expect(
        within(card(canvasElement, "claude-default")).getByTestId("account-status"),
      ).toHaveTextContent("Signed in"),
    );
    await expect(
      within(card(canvasElement, "claude-work")).getByTestId("account-status"),
    ).toHaveTextContent("Signed out");
    await expect(
      within(card(canvasElement, "claude-lab")).getByTestId("account-status"),
    ).toHaveTextContent("CLI missing");
    await expect(canvas.getByTestId("accounts-summary")).toHaveTextContent(
      "3 accounts · 1 signed in · 1 needs attention",
    );
  },
};
export const ThreeAccountsDark: Story = { globals: dark };

/** A slow check: that card stays "checking" while the others answer. */
export const OneStillChecking: Story = {
  globals: light,
  beforeEach: () => {
    api = mockAccounts({
      accounts: [A.personal, A.work],
      defaultAccountId: A.personal.id,
      statuses: { [A.personal.id]: S.signedIn },
    });
    return installAccounts(api);
  },
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(
        within(card(canvasElement, "claude-default")).getByTestId("account-status"),
      ).toHaveTextContent("Signed in"),
    );
    await expect(
      within(card(canvasElement, "claude-work")).getByTestId("account-status"),
    ).toHaveTextContent("Checking…");
  },
};

/** Set as default moves the badge; the old default gets the action back. */
export const SetDefault: Story = {
  globals: light,
  play: async ({ canvasElement, userEvent }) => {
    const c = within(canvasElement);
    await c.findByTestId("account-card-claude-work");
    await userEvent.click(
      within(card(canvasElement, "claude-work")).getByRole("button", { name: "Set as default" }),
    );
    await expect(api.setDefault).toHaveBeenCalledWith("claude-work");
    await waitFor(() =>
      expect(
        within(card(canvasElement, "claude-work")).getByTestId("account-default-badge"),
      ).toBeVisible(),
    );
    await expect(
      within(card(canvasElement, "claude-default")).queryByTestId("account-default-badge"),
    ).toBeNull();
    await expect(
      within(card(canvasElement, "claude-default")).getByRole("button", { name: "Set as default" }),
    ).toBeVisible();
  },
};

/** Turning an account off saves it (secrets kept), skips its check and moves the default; on re-checks it. */
export const EnableToggle: Story = {
  globals: light,
  play: async ({ canvasElement, userEvent }) => {
    await within(canvasElement).findByTestId("account-card-claude-default");
    const personal = () => within(card(canvasElement, "claude-default"));
    const toggle = personal().getByRole("switch", { name: "Use Claude" });
    await userEvent.click(toggle);
    await expect(api.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ id: "claude-default", enabled: false }),
    );
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
    await expect(personal().getByTestId("account-status")).toHaveTextContent("Off");
    // main moved the default to the next turned-on account
    await waitFor(() =>
      expect(
        within(card(canvasElement, "claude-work")).getByTestId("account-default-badge"),
      ).toBeVisible(),
    );

    const calls = api.status.mock.calls.length;
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    await expect(api.status.mock.calls.length).toBe(calls + 1);
    await waitFor(() =>
      expect(personal().getByTestId("account-status")).toHaveTextContent("Signed in"),
    );
  },
};

/** Remove a managed account and its folder: the card leaves and focus stays in the section. */
export const RemoveManaged: Story = {
  globals: light,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await canvas.findByTestId("account-card-claude-lab");
    const lab = within(card(canvasElement, "claude-lab"));
    await userEvent.click(lab.getByRole("button", { name: "Remove Claude Lab" }));
    await userEvent.click(await lab.findByRole("checkbox", { name: "Also delete its folder" }));
    await userEvent.click(lab.getByRole("button", { name: "Remove and delete folder" }));
    await expect(api.remove).toHaveBeenCalledWith("claude-lab", true);
    await waitFor(() => expect(canvas.queryByTestId("account-card-claude-lab")).toBeNull());
    await expect(canvas.getByTestId("accounts-refresh-all")).toHaveFocus();
    await expect(canvas.getByTestId("accounts-summary")).toHaveTextContent("2 accounts");
  },
};

/** Remove an external account: never deletes its folder. */
export const RemoveExternal: Story = {
  globals: light,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await canvas.findByTestId("account-card-claude-work");
    const work = within(card(canvasElement, "claude-work"));
    await userEvent.click(work.getByRole("button", { name: "Remove Claude Work" }));
    await expect(await work.findByTestId("account-remove-copy")).toHaveTextContent(
      "The folder stays on disk",
    );
    await userEvent.click(work.getByRole("button", { name: "Remove account" }));
    await expect(api.remove).toHaveBeenCalledWith("claude-work", false);
    await waitFor(() => expect(canvas.queryByTestId("account-card-claude-work")).toBeNull());
  },
};

/** Refresh all re-reads the list and re-checks every turned-on account. */
export const RefreshAll: Story = {
  globals: light,
  play: async ({ canvas, userEvent }) => {
    await canvas.findByTestId("account-card-claude-default");
    // Refresh all is inert while every card is still checking.
    await waitFor(() =>
      expect(canvas.getByTestId("accounts-refresh-all")).not.toHaveAttribute("aria-busy"),
    );
    await expect(api.status).toHaveBeenCalledTimes(3);
    await userEvent.click(canvas.getByTestId("accounts-refresh-all"));
    await waitFor(() => expect(api.status).toHaveBeenCalledTimes(6));
    await expect(api.list).toHaveBeenCalledTimes(2);
  },
};

/** Removing the last account: the empty state shows and focus goes to the section heading. */
export const RemoveLast: Story = {
  globals: light,
  beforeEach: () => {
    api = mockAccounts({
      accounts: [A.work],
      defaultAccountId: A.work.id,
      statuses: { [A.work.id]: S.signedIn },
    });
    return installAccounts(api);
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await canvas.findByTestId("account-card-claude-work");
    const work = within(card(canvasElement, "claude-work"));
    await userEvent.click(work.getByRole("button", { name: "Remove Claude Work" }));
    await userEvent.click(await work.findByRole("button", { name: "Remove account" }));
    await canvas.findByTestId("accounts-empty");
    await waitFor(() => expect(canvas.getByRole("heading", { name: "Accounts" })).toHaveFocus());
  },
};

/** First run: main answers `list` only once seeding is done. A slow answer shows a calm wait, then the cards. */
export const FirstRunSeeding: Story = {
  globals: light,
  beforeEach: () => {
    api = mockAccounts({
      accounts: [A.personal, A.work],
      defaultAccountId: A.personal.id,
      statuses: { [A.personal.id]: S.signedIn, [A.work.id]: S.signedIn },
      firstListDelayMs: 1500,
    });
    return installAccounts(api);
  },
  play: async ({ canvas }) => {
    // Nothing for the first moment (no flash on a fast answer), then the wait.
    await expect(canvas.queryByTestId("accounts-seeding")).toBeNull();
    await expect(await canvas.findByTestId("accounts-seeding")).toHaveTextContent(
      "Looking for Claude accounts…",
    );
    await expect(canvas.queryByTestId("accounts-empty")).toBeNull();
    const work = await canvas.findByTestId("account-card-claude-work", {}, { timeout: 4000 });
    await waitFor(() => expect(work).toBeVisible());
    // One read, no polling.
    await expect(api.list).toHaveBeenCalledTimes(1);
  },
};

/** Still seeding, held open for visual review. */
export const FirstRunWaiting: Story = {
  globals: light,
  beforeEach: () => {
    api = mockAccounts({ accounts: [], firstListDelayMs: Number.POSITIVE_INFINITY });
    return installAccounts(api);
  },
};
export const FirstRunWaitingDark: Story = { ...FirstRunWaiting, globals: dark };

/** No accounts: the list answers at once, so the empty state shows straight away (no "Looking for…"). */
export const Empty: Story = {
  globals: light,
  beforeEach: () => {
    api = mockAccounts({ accounts: [] });
    return installAccounts(api);
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByTestId("accounts-empty")).toHaveTextContent(
      "No Claude accounts yet.",
    );
    await expect(canvas.queryByTestId("accounts-seeding")).toBeNull();
    await expect(canvas.queryByRole("button")).toBeNull();
    await expect(api.list).toHaveBeenCalledTimes(1);
  },
};
export const EmptyDark: Story = { ...Empty, globals: dark, play: undefined };
