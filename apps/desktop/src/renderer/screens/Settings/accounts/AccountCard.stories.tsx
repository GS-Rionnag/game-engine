import type { ClaudeAccount } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor } from "storybook/test";
import { AccountCard, type AccountCardProps } from "./AccountCard";
import { type AccountCheck, accountCardView } from "./accounts-model";
import { FIXTURE_ACCOUNTS as A, FIXTURE_STATUS as S } from "./mock-accounts";

const view = (account: ClaudeAccount, check: AccountCheck, isDefault = false) =>
  accountCardView(account, check, isDefault);

const meta = {
  component: AccountCard,
  parameters: { layout: "padded" },
  args: {
    view: view(A.personal, S.signedIn, true),
    onSetDefault: fn(),
    onToggle: fn(),
    onRefresh: fn(),
    onRemove: fn(),
  },
  decorators: [
    (Story) => (
      <div className="w-[640px] max-w-full bg-canvas p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AccountCard>;
export default meta;

type Story = StoryObj<typeof meta>;
const light = { theme: "light" };
const dark = { theme: "dark" };

/** Signed in and the default: plan, org and a masked email; no "Set as default". */
export const SignedInDefault: Story = {
  globals: light,
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("account-status")).toHaveTextContent("Signed in");
    await expect(canvas.getByTestId("account-default-badge")).toHaveTextContent("Default");
    await expect(canvas.getByTestId("account-plan")).toHaveTextContent("Max plan · Example Studio");
    await expect(canvas.getByTestId("account-folder")).toHaveTextContent("Claude's default folder");
    await expect(canvas.queryByRole("button", { name: "Set as default" })).toBeNull();
    await expect(canvas.getByTestId("cue-light")).toHaveAttribute("data-state", "go");
  },
};

/** The email stays masked until the pointer is over the card or focus is inside it. */
export const EmailUnmask: Story = {
  globals: light,
  play: async ({ canvas, userEvent }) => {
    const email = canvas.getByTestId("account-email");
    const card = canvas.getByTestId("account-card-claude-default");
    await expect(email).toHaveTextContent("s•••@e•••.com");
    // The masked text stays in the DOM; screen readers also hear that it is hidden.
    await expect(email).toHaveTextContent("(email hidden)");
    await expect(card).not.toHaveTextContent("sam.rivera");

    await userEvent.hover(card);
    await expect(email).toHaveTextContent("sam.rivera@example.com");
    await userEvent.unhover(card);
    await expect(email).toHaveTextContent("s•••@e•••.com");

    canvas.getByRole("button", { name: "Refresh Claude" }).focus();
    await waitFor(() => expect(email).toHaveTextContent("sam.rivera@example.com"));
    (document.activeElement as HTMLElement).blur();
    await waitFor(() => expect(email).toHaveTextContent("s•••@e•••.com"));
  },
};

export const SignedOut: Story = {
  globals: light,
  args: { view: view(A.work, S.signedOut) },
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.getByTestId("account-status")).toHaveTextContent("Signed out");
    await expect(canvas.queryByTestId("account-email")).toBeNull();
    await expect(canvas.getByTestId("account-folder")).toHaveTextContent(".claude_work");
    await userEvent.click(canvas.getByRole("button", { name: "Set as default" }));
    await expect(args.onSetDefault).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByRole("button", { name: "Refresh Claude Work" }));
    await expect(args.onRefresh).toHaveBeenCalledTimes(1);
  },
};

export const CliMissing: Story = {
  globals: light,
  args: { view: view(A.lab, S.missing) },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("account-status")).toHaveTextContent("CLI missing");
    await expect(canvas.getByTestId("account-cli")).toHaveTextContent("Not found");
    await expect(canvas.getByTestId("account-detail")).toHaveTextContent("wasn't found");
    await expect(canvas.getByTestId("cue-light")).toHaveAttribute("data-state", "error");
  },
};

export const Checking: Story = {
  globals: light,
  args: { view: view(A.work, "checking") },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("account-status")).toHaveTextContent("Checking…");
    await expect(canvas.getByRole("button", { name: "Refresh Claude Work" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
  },
};

/** A failed check says what went wrong in plain words. */
export const CheckError: Story = {
  globals: light,
  args: { view: view(A.work, S.error) },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("account-status")).toHaveTextContent("Couldn't check");
    await expect(canvas.getByTestId("account-detail")).toHaveTextContent("within 10 seconds");
  },
};

/** Off: flat card, no status check, no "Set as default" or Refresh; the switch turns it back on. */
export const Disabled: Story = {
  globals: light,
  args: { view: view({ ...A.work, enabled: false }, undefined) },
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.getByTestId("account-status")).toHaveTextContent("Off");
    await expect(canvas.queryByRole("button", { name: "Set as default" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: /Refresh/ })).toBeNull();
    const toggle = canvas.getByRole("switch", { name: "Use Claude Work" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await userEvent.click(toggle);
    await expect(args.onToggle).toHaveBeenCalledWith(true);
  },
};

export const ManagedFolder: Story = {
  globals: light,
  args: { view: view(A.lab, S.signedIn) },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("account-card-claude-lab")).toHaveTextContent(
      "Made by the app",
    );
  },
};

export const ExternalFolder: Story = {
  globals: light,
  args: { view: view(A.work, S.signedIn) },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("account-card-claude-work")).toHaveTextContent("Your folder");
  },
};

/** Managed folder: "also delete its folder" is offered, off by default, and changes the copy and the button. */
export const RemoveConfirmManaged: Story = {
  globals: light,
  args: { view: view(A.lab, S.signedIn) },
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Remove Claude Lab" }));
    const confirm = await canvas.findByTestId("account-remove-confirm");
    await expect(canvas.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await expect(canvas.getByTestId("account-remove-copy")).toHaveTextContent("stays on disk");
    const box = canvas.getByRole("checkbox", { name: "Also delete its folder" });
    await expect(box).not.toBeChecked();

    await userEvent.click(box);
    await expect(canvas.getByTestId("account-remove-copy")).toHaveTextContent("deleted too");
    await userEvent.click(canvas.getByRole("button", { name: "Remove and delete folder" }));
    await expect(args.onRemove).toHaveBeenCalledWith(true);
    await expect(confirm).toBeVisible();
  },
};

/** External folder: no delete option; the copy says the folder stays. Esc cancels and returns focus to Remove. */
export const RemoveConfirmExternal: Story = {
  globals: light,
  args: { view: view(A.work, S.signedOut, true) },
  play: async ({ args, canvas, userEvent }) => {
    const remove = canvas.getByRole("button", { name: "Remove Claude Work" });
    await userEvent.click(remove);
    await canvas.findByTestId("account-remove-confirm");
    await expect(canvas.getByTestId("account-remove-copy")).toHaveTextContent(
      "The folder stays on disk",
    );
    await expect(canvas.getByTestId("account-remove-copy")).toHaveTextContent(
      "becomes the default",
    );
    await expect(canvas.queryByRole("checkbox")).toBeNull();

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByTestId("account-remove-confirm")).toBeNull());
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Remove Claude Work" })).toHaveFocus(),
    );

    await userEvent.click(canvas.getByRole("button", { name: "Remove Claude Work" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Remove account" }));
    await expect(args.onRemove).toHaveBeenCalledWith(false);
  },
};

/** The confirm open, as it looks (for visual review). */
export const RemoveConfirmOpen: Story = {
  globals: light,
  args: { view: view(A.lab, S.signedIn), defaultConfirmOpen: true },
};
export const RemoveConfirmOpenDark: Story = { ...RemoveConfirmOpen, globals: dark };

/** A failed action shows under the card in plain words. */
export const ActionError: Story = {
  globals: light,
  args: {
    view: view({ ...A.work }, S.signedIn),
    error: "Turn Claude Work on before making it the default",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Turn Claude Work on");
  },
};

function Gallery(
  props: Pick<AccountCardProps, "onSetDefault" | "onToggle" | "onRefresh" | "onRemove">,
) {
  const states: [string, ReturnType<typeof view>][] = [
    ["signed-in", view(A.personal, S.signedIn, true)],
    ["signed-out", view(A.work, S.signedOut)],
    ["missing", view(A.lab, S.missing)],
    ["checking", view({ ...A.work, id: "claude-checking" }, "checking")],
    ["error", view({ ...A.work, id: "claude-error" }, S.error)],
    ["disabled", view({ ...A.work, id: "claude-off", enabled: false }, undefined)],
  ];
  return (
    <div className="flex flex-col gap-3">
      {states.map(([key, v]) => (
        <AccountCard {...props} key={key} view={v} />
      ))}
      <AccountCard {...props} view={view(A.lab, S.signedIn)} defaultConfirmOpen />
    </div>
  );
}

/** Every state in one column, per theme. */
export const AllStatesLight: Story = {
  globals: light,
  render: (args) => <Gallery {...args} />,
};
export const AllStatesDark: Story = {
  globals: dark,
  render: (args) => <Gallery {...args} />,
};

/** Reduced motion: the confirm appears at once. */
export const RemoveConfirmReduced: Story = {
  globals: { theme: "light", reducedMotion: "on" },
  args: { view: view(A.lab, S.signedIn) },
  beforeEach: () => {
    document.documentElement.dataset.reducedMotion = "true";
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Remove Claude Lab" }));
    const confirm = await canvas.findByTestId("account-remove-confirm");
    await expect(getComputedStyle(confirm).opacity).toBe("1");
  },
};
