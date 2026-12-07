import type { StatusResponse } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor } from "storybook/test";
import {
  FIXTURE_ACCOUNTS as A,
  installAccounts,
  mockAccounts,
  FIXTURE_STATUS as S,
} from "./accounts/mock-accounts";
import { Settings } from "./Settings";

const found = (): Promise<StatusResponse> =>
  Promise.resolve({
    providers: [{ id: "claude", status: { installed: true, version: "2.1.330" } }],
  });
const missing = (): Promise<StatusResponse> =>
  Promise.resolve({ providers: [{ id: "claude", status: { installed: false } }] });

const meta = {
  component: Settings,
  parameters: { layout: "fullscreen" },
  args: { onBack: fn(), onSectionChange: fn(), version: "0.4.0", loadStatus: found },
  // Accounts reads `window.ce.accounts`: three accounts (signed in default, signed out, CLI missing).
  beforeEach: () =>
    installAccounts(
      mockAccounts({
        accounts: [A.personal, A.work, A.lab],
        defaultAccountId: A.personal.id,
        statuses: { [A.personal.id]: S.signedIn, [A.work.id]: S.signedOut, [A.lab.id]: S.missing },
      }),
    ),
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-canvas">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Settings>;
export default meta;

type Story = StoryObj<typeof meta>;

const light = { theme: "light" };
const dark = { theme: "dark" };

/** Opens on General with focus on the checked Appearance option, like the app after Ctrl+,. */
export const GeneralLight: Story = {
  globals: light,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "General" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(canvas.getByLabelText("Light")).toHaveFocus();
    await expect(canvas.getByTestId("motion-toggle")).toBeVisible();
  },
};
export const GeneralDark: Story = {
  globals: dark,
  play: async ({ canvas }) => {
    await expect(canvas.getByLabelText("Dark")).toBeChecked();
    await expect(document.documentElement.dataset.theme).toBe("dark");
  },
};

/** Accounts with three cards: signed in (default), signed out and CLI missing. */
export const AccountsLight: Story = {
  globals: light,
  args: { defaultSection: "accounts" },
  play: async ({ canvas }) => {
    // The list is still loading on the first frame, so focus lands on the section heading.
    await expect(canvas.getByRole("heading", { level: 2, name: "Accounts" })).toHaveFocus();
    const first = await canvas.findByTestId("account-card-claude-default");
    await waitFor(() => expect(first).toBeVisible());
    await waitFor(() =>
      expect(canvas.getByTestId("settings-accounts")).toHaveTextContent("CLI missing"),
    );
  },
};
export const AccountsDark: Story = { globals: dark, args: { defaultSection: "accounts" } };

export const RolesLight: Story = {
  globals: light,
  args: { defaultSection: "roles" },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("settings-roles")).toHaveTextContent(
      "Coming with the new Studio",
    );
    await expect(canvas.getByTestId("settings-roles")).toHaveTextContent("Claude or Codex");
  },
};
export const RolesDark: Story = { globals: dark, args: { defaultSection: "roles" } };

export const MediaLight: Story = {
  globals: light,
  args: { defaultSection: "media" },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("settings-media")).toHaveTextContent("your own key");
  },
};
export const MediaDark: Story = { globals: dark, args: { defaultSection: "media" } };

export const AboutLight: Story = {
  globals: light,
  args: { defaultSection: "about" },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("settings-version")).toHaveTextContent("0.4.0");
    await waitFor(() =>
      expect(canvas.getByTestId("settings-claude-status")).toHaveTextContent("Claude Code 2.1.330"),
    );
  },
};
export const AboutDark: Story = { globals: dark, args: { defaultSection: "about" } };

export const AboutClaudeMissing: Story = {
  globals: light,
  args: { defaultSection: "about", loadStatus: missing },
  play: async ({ canvas }) => {
    await waitFor(() =>
      expect(canvas.getByTestId("settings-claude-status")).toHaveTextContent(
        "Claude Code not found",
      ),
    );
  },
};

/** Reduced motion: the screen and section swaps appear at once (no rise, no fade). */
export const ReducedMotion: Story = {
  globals: { theme: "light", reducedMotion: "on" },
  // The toolbar sets the attribute in an effect after the first render; set it before so the first frame is reduced.
  beforeEach: () => {
    document.documentElement.dataset.reducedMotion = "true";
  },
  play: async ({ canvas, userEvent }) => {
    const panel = canvas.getByTestId("settings-panel");
    await expect(getComputedStyle(panel).opacity).toBe("1");
    await expect(getComputedStyle(panel).transform).toBe("none");
    await userEvent.click(canvas.getByRole("button", { name: "Media" }));
    await expect(getComputedStyle(canvas.getByTestId("settings-content-media")).opacity).toBe("1");
  },
};

/** Tab reaches every section in order (a nav list, not a tab widget); arrows, Home and End also move and select. */
export const KeyboardSections: Story = {
  globals: light,
  play: async ({ args, canvas, userEvent }) => {
    const button = (name: string) => canvas.getByRole("button", { name });
    const general = button("General");
    general.focus();
    for (const name of ["Accounts", "Roles", "Media", "About"]) {
      await userEvent.tab();
      await expect(button(name)).toHaveFocus();
    }
    // Tab only moves focus; General is still the current section.
    await expect(general).toHaveAttribute("aria-current", "page");

    general.focus();
    await userEvent.keyboard("{ArrowDown}");
    const accounts = button("Accounts");
    await expect(accounts).toHaveFocus();
    await expect(accounts).toHaveAttribute("aria-current", "page");
    await expect(general).not.toHaveAttribute("aria-current");
    await waitFor(() => expect(canvas.getByTestId("settings-accounts")).toBeVisible());
    await expect(args.onSectionChange).toHaveBeenLastCalledWith("accounts");

    await userEvent.keyboard("{ArrowUp}");
    await expect(general).toHaveFocus();
    await expect(general).toHaveAttribute("aria-current", "page");

    await userEvent.keyboard("{End}");
    await expect(button("About")).toHaveFocus();
    await waitFor(() => expect(canvas.getByTestId("settings-about")).toBeVisible());

    await userEvent.keyboard("{Home}");
    await expect(general).toHaveFocus();
    await waitFor(() => expect(canvas.getByTestId("settings-general")).toBeVisible());
  },
};

/** Esc and the Back control both return to the previous screen; an Esc a control already handled does not. */
export const EscAndBack: Story = {
  globals: light,
  args: { returnTo: "World" },
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.keyboard("{Escape}");
    await expect(args.onBack).toHaveBeenCalledTimes(1);

    await userEvent.click(canvas.getByRole("button", { name: /Back to World/ }));
    await expect(args.onBack).toHaveBeenCalledTimes(2);

    const handled = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    handled.preventDefault();
    window.dispatchEvent(handled);
    await expect(args.onBack).toHaveBeenCalledTimes(2);
  },
};
