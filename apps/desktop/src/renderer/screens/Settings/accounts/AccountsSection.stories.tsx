import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { AccountsSection } from "./AccountsSection";
import {
  FIXTURE_ACCOUNTS as A,
  FIXTURE_CANDIDATES as C,
  FIXTURE_USAGE,
  installAccounts,
  type MockAccountsApi,
  type MockUsageApi,
  mockAccounts,
  mockUsage,
  FIXTURE_STATUS as S,
  USAGE_NOW,
  usageFor,
  usageSnapshot,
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
    // Any sign-in main may still run for it is stopped.
    await expect(api.signInCancel).toHaveBeenCalledWith("claude-default");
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
    await waitFor(() => expect(canvas.getByTestId("accounts-add")).toBeVisible());
    await expect(canvas.queryByTestId("accounts-refresh-all")).toBeNull();
    await expect(api.list).toHaveBeenCalledTimes(1);
  },
};
export const EmptyDark: Story = { ...Empty, globals: dark, play: undefined };

/* ------------------------------------------------------------------ add / edit / duplicate (WO10.4d) */

/** Add account → a managed account: saved with a new id, its card appears and is checked, focus returns to Add. */
export const AddAccount: Story = {
  globals: light,
  play: async ({ canvas, userEvent }) => {
    await canvas.findByTestId("account-card-claude-lab");
    const add = canvas.getByTestId("accounts-add");
    await userEvent.click(add);
    await expect(add).toHaveAttribute("aria-expanded", "true");
    const form = within(await canvas.findByTestId("account-form"));
    await waitFor(() => expect(form.getByLabelText("Name")).toHaveFocus());
    await userEvent.keyboard("Claude Lab");
    await userEvent.click(form.getByTestId("account-form-save"));
    await expect(api.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "claude-lab-2",
        displayName: "Claude Lab",
        managedConfigDir: true,
      }),
    );
    const created = await canvas.findByTestId("account-card-claude-lab-2");
    await waitFor(() => expect(canvas.queryByTestId("account-form")).toBeNull());
    await expect(api.status).toHaveBeenCalledWith("claude-lab-2");
    await expect(within(created).getByTestId("account-folder")).toHaveTextContent("claude-lab-2");
    await waitFor(() => expect(add).toHaveFocus());
  },
};

/** The add form open in the section, held for visual review. */
export const AddFormOpen: Story = {
  globals: light,
  play: async ({ canvas, userEvent }) => {
    await canvas.findByTestId("account-card-claude-lab");
    await userEvent.click(canvas.getByTestId("accounts-add"));
    await canvas.findByTestId("account-form");
  },
};
export const AddFormOpenDark: Story = { ...AddFormOpen, globals: dark };

/** Edit opens below its card; Esc closes it and puts focus back on Edit. */
export const EditFromCard: Story = {
  globals: light,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await canvas.findByTestId("account-card-claude-work");
    const work = within(card(canvasElement, "claude-work"));
    const edit = work.getByRole("button", { name: "Edit Claude Work" });
    await userEvent.click(edit);
    await expect(edit).toHaveAttribute("aria-expanded", "true");
    const form = within(await canvas.findByTestId("account-form"));
    await expect(form.getByLabelText("Name")).toHaveValue("Claude Work");
    await expect(form.getByTestId("account-form-folder-path")).toHaveTextContent(".claude_work");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByTestId("account-form")).toBeNull());
    await waitFor(() => expect(edit).toHaveFocus());
    await expect(api.upsert).not.toHaveBeenCalled();
  },
};

/** Editing renames in place: the same id, the card shows the new name and is checked again. */
export const EditRename: Story = {
  globals: light,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await canvas.findByTestId("account-card-claude-work");
    await userEvent.click(
      within(card(canvasElement, "claude-work")).getByRole("button", { name: "Edit Claude Work" }),
    );
    const name = within(await canvas.findByTestId("account-form")).getByLabelText("Name");
    await userEvent.clear(name);
    await userEvent.type(name, "Studio{Enter}");
    await expect(api.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ id: "claude-work", displayName: "Studio" }),
    );
    await waitFor(() =>
      expect(within(card(canvasElement, "claude-work")).getByRole("heading")).toHaveTextContent(
        "Studio",
      ),
    );
    await waitFor(() =>
      expect(
        within(card(canvasElement, "claude-work")).getByRole("button", { name: "Edit Studio" }),
      ).toHaveFocus(),
    );
  },
};

/** Duplicate a proxy account: secrets must be typed again; it saves as a new account. */
export const DuplicateFromCard: Story = {
  globals: light,
  beforeEach: () => {
    api = mockAccounts({
      accounts: [A.personal, A.proxy],
      defaultAccountId: A.personal.id,
      statuses: { [A.personal.id]: S.signedIn, [A.proxy.id]: S.signedIn },
    });
    return installAccounts(api);
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await canvas.findByTestId("account-card-claude-proxy");
    await userEvent.click(
      within(card(canvasElement, "claude-proxy")).getByRole("button", {
        name: "Duplicate Claude via proxy",
      }),
    );
    const form = within(await canvas.findByTestId("account-form"));
    await waitFor(() => expect(form.getByTestId("account-form-secrets-note")).toBeVisible());
    await userEvent.type(form.getByLabelText("Variable 2 secret value"), "sk-example-copy");
    await userEvent.click(form.getByTestId("account-form-save"));
    await expect(api.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "claude-via-proxy-copy",
        env: expect.arrayContaining([
          { name: "ANTHROPIC_API_KEY", sensitive: true, value: "sk-example-copy" },
        ]),
      }),
    );
    await canvas.findByTestId("account-card-claude-via-proxy-copy");
  },
};

/** Main refuses a save: the reason shows in the form, which stays open with what was typed. */
export const SaveRejected: Story = {
  globals: light,
  beforeEach: () => {
    api = mockAccounts({
      accounts: [A.personal],
      defaultAccountId: A.personal.id,
      statuses: { [A.personal.id]: S.signedIn },
      upsertError: "Could not save Claude Lab",
    });
    return installAccounts(api);
  },
  play: async ({ canvas, userEvent }) => {
    await canvas.findByTestId("account-card-claude-default");
    await userEvent.click(canvas.getByTestId("accounts-add"));
    await userEvent.type(
      within(await canvas.findByTestId("account-form")).getByLabelText("Name"),
      "Claude Lab{Enter}",
    );
    await expect(await canvas.findByTestId("account-form-error")).toHaveTextContent(
      "Could not save Claude Lab",
    );
    await expect(canvas.getByTestId("account-form")).toBeVisible();
    await expect(canvas.queryByTestId("account-card-claude-lab")).toBeNull();
  },
};

/* --------------------------------------------------------------------------------- found folders */

const withFolders = () =>
  mockAccounts({
    accounts: [A.personal, A.work],
    defaultAccountId: A.personal.id,
    statuses: { [A.personal.id]: S.signedIn, [A.work.id]: S.signedIn },
    candidates: [C.home, C.work, C.research],
  });

/** Look for Claude folders: new ones have Add, ones in use say "Added". Adding makes an external account. */
export const FoundFolders: Story = {
  globals: light,
  beforeEach: () => {
    api = withFolders();
    return installAccounts(api);
  },
  play: async ({ canvas, userEvent }) => {
    await canvas.findByTestId("account-card-claude-work");
    await userEvent.click(canvas.getByRole("button", { name: "Look for Claude folders" }));
    await expect(api.rescan).toHaveBeenCalledTimes(1);
    const rows = await canvas.findAllByTestId("found-folder");
    await expect(rows).toHaveLength(3);
    const [, work, research] = rows as [HTMLElement, HTMLElement, HTMLElement];
    await expect(work).toHaveAttribute("data-state", "added");
    await waitFor(() => expect(within(work).getByText("Added")).toBeVisible());

    await userEvent.click(canvas.getByRole("button", { name: "Add Claude Research" }));
    await expect(api.upsert).toHaveBeenCalledWith({
      id: "claude-research",
      driver: "claude",
      displayName: "Claude Research",
      enabled: true,
      configDir: C.research.configDir,
      managedConfigDir: false,
      env: [],
    });
    await canvas.findByTestId("account-card-claude-research");
    await waitFor(() => expect(research).toHaveAttribute("data-state", "added"));
    await waitFor(() =>
      expect(within(research).getByText("Added").closest("[data-added]")).toHaveFocus(),
    );
    await expect(canvas.getByRole("button", { name: "Look again" })).toBeVisible();
  },
};

/** The found list as first shown, held for visual review. */
export const FoundFoldersList: Story = {
  globals: light,
  beforeEach: () => {
    api = withFolders();
    return installAccounts(api);
  },
  play: async ({ canvas, userEvent }) => {
    await canvas.findByTestId("account-card-claude-work");
    await userEvent.click(canvas.getByRole("button", { name: "Look for Claude folders" }));
    await canvas.findAllByTestId("found-folder");
  },
};
export const FoundFoldersListDark: Story = { ...FoundFoldersList, globals: dark };

/** Nothing found: says so plainly. */
export const FoundNone: Story = {
  globals: light,
  beforeEach: () => {
    api = mockAccounts({
      accounts: [A.personal],
      statuses: { [A.personal.id]: S.signedIn },
      candidates: [],
    });
    return installAccounts(api);
  },
  play: async ({ canvas, userEvent }) => {
    await canvas.findByTestId("account-card-claude-default");
    await userEvent.click(canvas.getByRole("button", { name: "Look for Claude folders" }));
    await expect(await canvas.findByTestId("accounts-found-none")).toBeVisible();
  },
};

/** Usage on the cards (WO12.U6b): one shared subscription, each card its own account's numbers. */
let usageApi: MockUsageApi;

const withUsage = (): Story => ({
  render: (args) => <AccountsSection {...args} usageApi={usageApi} usageNow={USAGE_NOW} />,
  beforeEach: () => {
    api = mockAccounts({
      accounts: [A.personal, A.work, A.lab],
      defaultAccountId: A.personal.id,
      statuses: { [A.personal.id]: S.signedIn, [A.work.id]: S.signedIn, [A.lab.id]: S.signedOut },
    });
    usageApi = mockUsage(
      usageSnapshot([
        usageFor(A.personal.id, FIXTURE_USAGE.healthy),
        usageFor(A.work.id, FIXTURE_USAGE.stale),
        usageFor(A.lab.id, FIXTURE_USAGE.healthy),
      ]),
    );
    return installAccounts(api);
  },
});

/** Signed-in cards show their windows; the signed-out card shows nothing, whatever the snapshot holds. */
export const UsageOnCards: Story = {
  globals: light,
  ...withUsage(),
  play: async ({ canvasElement }) => {
    const personal = card(canvasElement, "claude-default");
    await waitFor(() =>
      expect(within(personal).getByTestId("account-usage-session:five_hour")).toHaveTextContent(
        /12%s*left/,
      ),
    );
    await expect(
      within(card(canvasElement, "claude-work")).getByTestId("account-usage-note"),
    ).toHaveTextContent("Couldn't refresh usage");
    await waitFor(() =>
      expect(
        within(card(canvasElement, "claude-lab")).getByTestId("account-status"),
      ).toHaveTextContent("Signed out"),
    );
    await expect(
      within(card(canvasElement, "claude-lab")).queryByTestId("account-usage"),
    ).toBeNull();
    // One subscription and one get for the whole section; nothing polls.
    await expect(usageApi.listenerCount()).toBe(1);
    await expect(usageApi.get).toHaveBeenCalledTimes(1);
    await expect(usageApi.refresh).not.toHaveBeenCalled();
  },
};
export const UsageOnCardsDark: Story = { ...UsageOnCards, globals: dark };

/** A snapshot pushed by main updates the card in place, with no request from here. */
export const UsageLiveUpdate: Story = {
  globals: light,
  ...withUsage(),
  play: async ({ canvasElement }) => {
    const personal = card(canvasElement, "claude-default");
    const session = () => within(personal).getByTestId("account-usage-session:five_hour");
    await waitFor(() => expect(session()).toHaveTextContent(/12%s*left/));
    usageApi.push(
      usageSnapshot(
        [
          usageFor(A.personal.id, FIXTURE_USAGE.plenty),
          usageFor(A.work.id, FIXTURE_USAGE.stale),
          usageFor(A.lab.id, FIXTURE_USAGE.healthy),
        ],
        USAGE_NOW + 1000,
      ),
    );
    await waitFor(() => expect(session()).toHaveTextContent(/69%s*left/));
    await expect(usageApi.get).toHaveBeenCalledTimes(1);
    await expect(usageApi.refresh).not.toHaveBeenCalled();
  },
};

/** Try again on one card asks main to refresh that account only. */
export const UsageRetryOneAccount: Story = {
  globals: light,
  ...withUsage(),
  play: async ({ canvasElement, userEvent }) => {
    const work = card(canvasElement, "claude-work");
    await userEvent.click(await within(work).findByTestId("account-usage-retry"));
    await expect(usageApi.refresh).toHaveBeenCalledWith({
      provider: "claude",
      accountId: "claude-work",
    });
  },
};
