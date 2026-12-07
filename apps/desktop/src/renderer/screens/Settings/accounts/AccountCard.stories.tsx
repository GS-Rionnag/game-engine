import type { AccountUsage, ClaudeAccount } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor, within } from "storybook/test";
import { AccountCard, type AccountCardProps } from "./AccountCard";
import { AccountsSection } from "./AccountsSection";
import type { AccountUsageProps } from "./AccountUsage";
import { type AccountCheck, accountCardView, type SignInState } from "./accounts-model";
import {
  FIXTURE_ACCOUNTS as A,
  FIXTURE_SIGN_IN_URL,
  installAccounts,
  type MockAccountsApi,
  type MockSignIn,
  mockAccounts,
  FIXTURE_STATUS as S,
  FIXTURE_USAGE as U,
  USAGE_NOW,
} from "./mock-accounts";

const view = (
  account: ClaudeAccount,
  check: AccountCheck,
  isDefault = false,
  signIn?: SignInState,
) => accountCardView(account, check, isDefault, signIn);

const meta = {
  component: AccountCard,
  parameters: { layout: "padded" },
  args: {
    view: view(A.personal, S.signedIn, true),
    onSetDefault: fn(),
    onToggle: fn(),
    onRefresh: fn(),
    onRemove: fn(),
    onSignIn: fn(),
    onSignInCancel: fn(),
    onSignOut: fn(),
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

type Handlers = Pick<
  AccountCardProps,
  | "onSetDefault"
  | "onToggle"
  | "onRefresh"
  | "onRemove"
  | "onSignIn"
  | "onSignInCancel"
  | "onSignOut"
>;

function Gallery(props: Handlers) {
  const states: [string, ReturnType<typeof view>][] = [
    ["signed-in", view(A.personal, S.signedIn, true)],
    ["signed-out", view(A.work, S.signedOut)],
    ["missing", view(A.lab, S.missing)],
    ["checking", view({ ...A.work, id: "claude-checking" }, "checking")],
    ["error", view({ ...A.work, id: "claude-error" }, S.error)],
    ["disabled", view({ ...A.work, id: "claude-off", enabled: false }, undefined)],
    [
      "sign-in-waiting",
      view({ ...A.work, id: "claude-waiting" }, S.signedOut, false, {
        phase: "waiting",
        url: FIXTURE_SIGN_IN_URL,
      }),
    ],
    [
      "sign-in-failed",
      view({ ...A.work, id: "claude-failed" }, S.signedOut, false, {
        phase: "failed",
        error: "Sign-in didn't finish.",
      }),
    ],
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

/* ------------------------------------------------------------------ sign-in and sign-out (WO10.4c) */

const signedOut = (signIn?: SignInState) => view(A.work, S.signedOut, false, signIn);
const waitingWithUrl: SignInState = {
  phase: "waiting",
  method: "claudeai",
  url: FIXTURE_SIGN_IN_URL,
};

/** Signed out: Sign in (Claude subscription) is the main action; Console and SSO sit under "Other ways". */
export const SignInOffered: Story = {
  globals: light,
  args: { view: signedOut() },
  play: async ({ args, canvas, userEvent }) => {
    const other = canvas.getByRole("button", { name: "Other ways" });
    await expect(other).toHaveAttribute("aria-expanded", "false");
    await expect(canvas.queryByTestId("account-other-ways")).toBeNull();
    await userEvent.click(other);
    await expect(other).toHaveAttribute("aria-expanded", "true");
    const group = canvas.getByRole("group", { name: "Other ways to sign in" });
    await userEvent.click(within(group).getByRole("button", { name: "Anthropic Console" }));
    await expect(args.onSignIn).toHaveBeenLastCalledWith("console");
    await userEvent.click(canvas.getByRole("button", { name: "Sign in to Claude Work" }));
    await expect(args.onSignIn).toHaveBeenLastCalledWith("claudeai");
  },
};
export const SignInOtherWaysDark: Story = {
  globals: dark,
  args: { view: signedOut(), defaultOtherWaysOpen: true },
};

/** A turned-off account can't sign in, and says why. */
export const SignInBlocked: Story = {
  globals: light,
  args: { view: view({ ...A.work, enabled: false }, undefined) },
  play: async ({ canvas }) => {
    const button = canvas.getByRole("button", { name: "Sign in" });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAccessibleDescription("Turn this account on to sign in.");
  },
};

export const SignInStarting: Story = {
  globals: light,
  args: { view: signedOut({ phase: "starting", method: "claudeai" }) },
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.getByTestId("account-status")).toHaveTextContent("Signing in…");
    await waitFor(() =>
      expect(canvas.getByTestId("account-sign-in-title")).toHaveTextContent("Starting…"),
    );
    await expect(canvas.queryByRole("button", { name: /^Sign in/ })).toBeNull();
    await expect(canvas.queryByTestId("account-sign-in-url")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Cancel signing in to Claude Work" }));
    await expect(args.onSignInCancel).toHaveBeenCalledTimes(1);
  },
};
/** While a sign-in runs the on/off switch is off-limits, and says why (turning off would strand the CLI). */
export const SignInSwitchBlocked: Story = {
  globals: light,
  args: { view: signedOut(waitingWithUrl) },
  play: async ({ args, canvas }) => {
    const toggle = canvas.getByRole("switch", { name: "Use Claude Work" });
    await expect(toggle).toHaveAttribute("aria-disabled", "true");
    await expect(toggle).toHaveAccessibleDescription("Finish or cancel signing in first.");
    toggle.click();
    await expect(args.onToggle).not.toHaveBeenCalled();
    // Cancel stays reachable.
    await expect(
      canvas.getByRole("button", { name: "Cancel signing in to Claude Work" }),
    ).toBeEnabled();
  },
};

export const SignInStartingDark: Story = { ...SignInStarting, globals: dark, play: undefined };

/** Waiting: the link is read-only, selectable text with Copy; nothing on the card opens it. */
export const SignInWaiting: Story = {
  globals: light,
  args: { view: signedOut(waitingWithUrl) },
  play: async ({ canvas, canvasElement }) => {
    await waitFor(() =>
      expect(canvas.getByTestId("account-sign-in-title")).toHaveTextContent(
        "Waiting for your browser…",
      ),
    );
    const url = canvas.getByRole("textbox", { name: "Sign-in link" });
    await expect(url).toHaveValue(FIXTURE_SIGN_IN_URL);
    await expect(url).toHaveAttribute("readonly");
    // Not a link that opens anything, and never in a title or tooltip.
    await expect(canvasElement.querySelector("a[href]")).toBeNull();
    for (const el of canvasElement.querySelectorAll("[title]")) {
      await expect(el.getAttribute("title")).not.toContain("oauth");
    }
  },
};
export const SignInWaitingDark: Story = { ...SignInWaiting, globals: dark, play: undefined };

export const SignInWaitingNoUrl: Story = {
  globals: light,
  args: { view: signedOut({ phase: "waiting", method: "sso" }) },
  play: async ({ canvas }) => {
    await waitFor(() =>
      expect(canvas.getByTestId("account-sign-in-title")).toHaveTextContent(
        "Waiting for your browser…",
      ),
    );
    await expect(canvas.queryByTestId("account-sign-in-url")).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Copy link" })).toBeNull();
  },
};
export const SignInWaitingNoUrlDark: Story = {
  ...SignInWaitingNoUrl,
  globals: dark,
  play: undefined,
};

export const SignInCanceling: Story = {
  globals: light,
  args: { view: signedOut({ phase: "canceling", method: "claudeai" }) },
  play: async ({ canvas }) => {
    await waitFor(() =>
      expect(canvas.getByTestId("account-sign-in-title")).toHaveTextContent("Canceling…"),
    );
    await expect(
      canvas.getByRole("button", { name: "Cancel signing in to Claude Work" }),
    ).toHaveAttribute("aria-busy", "true");
  },
};

/** A failed sign-in: the reason in plain words and Try again (same method). */
export const SignInFailed: Story = {
  globals: light,
  args: {
    view: signedOut({
      phase: "failed",
      method: "sso",
      error: "Single sign-on isn't set up for this organization.",
    }),
  },
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Single sign-on isn't set up");
    const retry = canvas.getByRole("button", { name: "Try again" });
    await expect(retry).toHaveAccessibleDescription(/Single sign-on isn't set up/);
    await userEvent.click(retry);
    await expect(args.onSignIn).toHaveBeenCalledWith("sso");
  },
};
export const SignInFailedDark: Story = { ...SignInFailed, globals: dark, play: undefined };

/** Just signed in: the status turns in and a soft ring fades once. */
export const SignedInFlip: Story = {
  globals: light,
  args: { view: view(A.work, S.signedIn), flip: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("account-status")).toHaveTextContent("Signed in");
    await expect(canvas.getByTestId("account-flip")).toBeInTheDocument();
  },
};
export const SignedInFlipDark: Story = { ...SignedInFlip, globals: dark };

/** Reduced motion: the card flips at once, with no ring. */
export const SignedInFlipReduced: Story = {
  globals: { theme: "light", reducedMotion: "on" },
  args: { view: view(A.work, S.signedIn), flip: true },
  beforeEach: () => {
    document.documentElement.dataset.reducedMotion = "true";
    return () => {
      delete document.documentElement.dataset.reducedMotion;
    };
  },
  play: async ({ canvas }) => {
    await expect(canvas.queryByTestId("account-flip")).toBeNull();
    await expect(getComputedStyle(canvas.getByTestId("account-status")).opacity).toBe("1");
  },
};

/** Sign out asks first; Esc cancels and focus returns to Sign out. */
export const SignOutConfirm: Story = {
  globals: light,
  args: { view: view(A.work, S.signedIn) },
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Sign out of Claude Work" }));
    const confirm = await canvas.findByTestId("account-sign-out-confirm");
    await expect(confirm).toHaveTextContent("Sign out of Claude Work?");
    await expect(confirm).toHaveTextContent("You'll need to sign in again to use this account.");
    await waitFor(() => expect(canvas.getByRole("button", { name: "Cancel" })).toHaveFocus());

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByTestId("account-sign-out-confirm")).toBeNull());
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Sign out of Claude Work" })).toHaveFocus(),
    );

    await userEvent.click(canvas.getByRole("button", { name: "Sign out of Claude Work" }));
    const inside = within(await canvas.findByTestId("account-sign-out-confirm"));
    await userEvent.click(inside.getByRole("button", { name: "Sign out" }));
    await expect(args.onSignOut).toHaveBeenCalledTimes(1);
  },
};
export const SignOutConfirmOpen: Story = {
  globals: light,
  args: { view: view(A.work, S.signedIn), defaultSignOutOpen: true },
};
export const SignOutConfirmOpenDark: Story = { ...SignOutConfirmOpen, globals: dark };

/* Copy: the clipboard is stubbed per story (headless Chromium may refuse the real one). */
type ClipboardStub = { writeText: (text: string) => Promise<void> };
function stubClipboard(stub: ClipboardStub | undefined): () => void {
  const own = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { value: stub, configurable: true });
  return () => {
    if (own) Object.defineProperty(navigator, "clipboard", own);
    else delete (navigator as { clipboard?: unknown }).clipboard;
  };
}
const writeText = fn(async (_text: string) => {});

export const CopyLink: Story = {
  globals: light,
  args: { view: signedOut(waitingWithUrl) },
  beforeEach: () => {
    writeText.mockReset();
    writeText.mockResolvedValue(undefined);
    return stubClipboard({ writeText });
  },
  play: async ({ canvas, userEvent }) => {
    const copy = canvas.getByRole("button", { name: "Copy link" });
    await userEvent.click(copy);
    await expect(writeText).toHaveBeenCalledWith(FIXTURE_SIGN_IN_URL);
    await waitFor(() => expect(copy).toHaveTextContent("Copied"));
    // Back to "Copy link" after a moment.
    await waitFor(() => expect(copy).toHaveTextContent("Copy link"), { timeout: 3000 });
  },
};

/** No clipboard: Copy selects the link so the keyboard copy works, and says so. */
export const CopyLinkFallback: Story = {
  globals: light,
  args: { view: signedOut(waitingWithUrl) },
  beforeEach: () => stubClipboard(undefined),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Copy link" }));
    const url = canvas.getByRole<HTMLInputElement>("textbox", { name: "Sign-in link" });
    await waitFor(() => expect(url).toHaveFocus());
    await expect(url.selectionStart).toBe(0);
    await expect(url.selectionEnd).toBe(FIXTURE_SIGN_IN_URL.length);
    await expect(canvas.getByText(/Link selected/)).toBeVisible();
  },
};

/* Flows: the card inside the section, against an in-memory main that plays sign-in progress. */

let flowApi: MockAccountsApi;
const flow = (opts: { signIn?: MockSignIn; signedIn?: boolean; signOutError?: string } = {}) => ({
  render: () => <AccountsSection />,
  beforeEach: () => {
    flowApi = mockAccounts({
      accounts: [A.work],
      defaultAccountId: A.work.id,
      statuses: { [A.work.id]: opts.signedIn ? S.signedIn : S.signedOut },
      statusDelayMs: 60,
      ...(opts.signIn ? { signIn: opts.signIn } : {}),
      ...(opts.signOutError ? { signOutError: opts.signOutError } : {}),
    });
    return installAccounts(flowApi);
  },
});

/** Sign in → starting → waiting with the link → Cancel → back to signed out, quietly. */
export const FlowSignInCancel: Story = {
  globals: light,
  ...flow(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Sign in to Claude Work" }));
    await expect(flowApi.signIn).toHaveBeenCalledWith("claude-work", "claudeai");
    await waitFor(() =>
      expect(canvas.getByTestId("account-sign-in-title")).toHaveTextContent("Starting…"),
    );
    await waitFor(() =>
      expect(canvas.getByTestId("account-sign-in-title")).toHaveTextContent(
        "Waiting for your browser…",
      ),
    );
    await expect(await canvas.findByRole("textbox", { name: "Sign-in link" })).toHaveValue(
      FIXTURE_SIGN_IN_URL,
    );
    const cancel = canvas.getByRole("button", { name: "Cancel signing in to Claude Work" });
    await expect(cancel).toHaveFocus();
    await userEvent.click(cancel);
    await expect(flowApi.signInCancel).toHaveBeenCalledWith("claude-work");
    await waitFor(() => expect(canvas.queryByTestId("account-sign-in")).toBeNull());
    await expect(canvas.getByTestId("account-status")).toHaveTextContent("Signed out");
    await expect(canvas.queryByRole("alert")).toBeNull();
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Sign in to Claude Work" })).toHaveFocus(),
    );
    // The link is gone with the panel.
    await expect(canvas.queryByRole("textbox", { name: "Sign-in link" })).toBeNull();
  },
};

/** Sign in → waiting → main says signed in → re-check → the card flips to signed in. */
export const FlowSignedIn: Story = {
  globals: light,
  ...flow({ signIn: { outcome: "signed-in", stepMs: 300 } }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Sign in to Claude Work" }));
    await canvas.findByRole("textbox", { name: "Sign-in link" });
    const checks = flowApi.status.mock.calls.length;
    await waitFor(() => expect(flowApi.status.mock.calls.length).toBe(checks + 1), {
      timeout: 2000,
    });
    await waitFor(() =>
      expect(canvas.getByTestId("account-status")).toHaveTextContent("Signed in"),
    );
    await waitFor(() => expect(canvas.queryByTestId("account-sign-in")).toBeNull());
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Sign out of Claude Work" })).toBeVisible(),
    );
    await expect(canvas.getByTestId("accounts-summary")).toHaveTextContent("1 signed in");
  },
};
export const FlowSignedInDark: Story = { ...FlowSignedIn, globals: dark };

/** The switch can't turn the account off under a waiting CLI; once canceled it works again. */
export const FlowSwitchBlockedDuringSignIn: Story = {
  globals: light,
  ...flow(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Sign in to Claude Work" }));
    await canvas.findByRole("textbox", { name: "Sign-in link" });
    const toggle = canvas.getByRole("switch", { name: "Use Claude Work" });
    await expect(toggle).toHaveAttribute("aria-disabled", "true");
    await expect(canvas.getByTestId("account-enable-blocked")).toHaveTextContent(
      "Finish or cancel signing in first.",
    );
    toggle.click();
    await expect(flowApi.upsert).not.toHaveBeenCalled();
    await expect(canvas.getByTestId("account-sign-in")).toBeVisible();

    await userEvent.click(canvas.getByRole("button", { name: "Cancel signing in to Claude Work" }));
    await waitFor(() => expect(toggle).not.toHaveAttribute("aria-disabled"));
    await expect(canvas.queryByTestId("account-enable-blocked")).toBeNull();
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
    await expect(flowApi.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ id: "claude-work", enabled: false }),
    );
    // Off: no panel, no link, and Sign in says why it can't be used.
    await expect(canvas.queryByRole("textbox", { name: "Sign-in link" })).toBeNull();
    await waitFor(() =>
      expect(canvas.getByTestId("account-sign-in-blocked")).toHaveTextContent(
        "Turn this account on to sign in.",
      ),
    );
  },
};

/** The blocked switch stays in the Tab order (aria-disabled), so the keyboard reaches it and hears why. */
export const SwitchBlockedKeyboard: Story = {
  globals: light,
  args: { view: signedOut(waitingWithUrl) },
  play: async ({ args, canvas, userEvent }) => {
    const toggle = canvas.getByRole("switch", { name: "Use Claude Work" });
    await expect(toggle).not.toBeDisabled();
    toggle.focus();
    await expect(toggle).toHaveFocus();
    await expect(toggle).toHaveAccessibleDescription("Finish or cancel signing in first.");
    await userEvent.keyboard(" ");
    await userEvent.keyboard("{Enter}");
    await expect(args.onToggle).not.toHaveBeenCalled();
  },
};

/** While the switch saves a turn-off, no sign-in can start; once off, any sign-in main still runs is canceled. */
export const FlowSignInDisabledWhileSaving: Story = {
  globals: light,
  render: () => <AccountsSection />,
  beforeEach: () => {
    flowApi = mockAccounts({
      accounts: [A.work],
      defaultAccountId: A.work.id,
      statuses: { [A.work.id]: S.signedOut },
      statusDelayMs: 60,
      upsertDelayMs: 600,
    });
    return installAccounts(flowApi);
  },
  play: async ({ canvas, userEvent }) => {
    const signIn = await canvas.findByRole("button", { name: "Sign in to Claude Work" });
    await userEvent.click(canvas.getByRole("button", { name: "Other ways" }));
    await userEvent.click(canvas.getByRole("switch", { name: "Use Claude Work" }));
    await expect(flowApi.upsert).toHaveBeenCalled();
    await waitFor(() => expect(signIn).toBeDisabled());
    await expect(canvas.getByRole("button", { name: "Other ways" })).toBeDisabled();
    await expect(canvas.queryByTestId("account-other-ways")).toBeNull();
    signIn.click();
    await expect(flowApi.signIn).not.toHaveBeenCalled();
    await waitFor(() => expect(flowApi.signInCancel).toHaveBeenCalledWith("claude-work"), {
      timeout: 2000,
    });
    await expect(flowApi.signIn).not.toHaveBeenCalled();
  },
};

/** Settings reopened mid-sign-in: the screen does not know of it, so turning off cancels whatever main runs. */
export const FlowTurnOffCancelsUnknownSignIn: Story = {
  globals: light,
  ...flow(),
  play: async ({ canvas, userEvent }) => {
    await canvas.findByRole("button", { name: "Sign in to Claude Work" });
    await expect(flowApi.signInCancel).not.toHaveBeenCalled();
    const toggle = canvas.getByRole("switch", { name: "Use Claude Work" });
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
    await waitFor(() => expect(flowApi.signInCancel).toHaveBeenCalledWith("claude-work"));
    // Turning it back on cancels nothing.
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    await expect(flowApi.signInCancel).toHaveBeenCalledTimes(1);
  },
};

/** A double click starts one sign-in, not two. */
export const FlowDoubleClickGuarded: Story = {
  globals: light,
  ...flow(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.dblClick(await canvas.findByRole("button", { name: "Sign in to Claude Work" }));
    await canvas.findByTestId("account-sign-in");
    await expect(flowApi.signIn).toHaveBeenCalledTimes(1);
    // One subscription for the whole section.
    await expect(flowApi.listenerCount()).toBe(1);
  },
};

/** Failure: plain words and Try again, which repeats the same method. */
export const FlowSignInFailed: Story = {
  globals: light,
  ...flow({
    signIn: {
      outcome: "failed",
      error: "The browser sign-in timed out. Try again.",
      stepMs: 120,
    },
  }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Other ways" }));
    await userEvent.click(canvas.getByRole("button", { name: "Single sign-on (SSO)" }));
    await expect(flowApi.signIn).toHaveBeenLastCalledWith("claude-work", "sso");
    await expect(await canvas.findByRole("alert", {}, { timeout: 2000 })).toHaveTextContent(
      "The browser sign-in timed out.",
    );
    await waitFor(() => expect(canvas.queryByRole("textbox", { name: "Sign-in link" })).toBeNull());
    await userEvent.click(await canvas.findByRole("button", { name: "Try again" }));
    await expect(flowApi.signIn).toHaveBeenCalledTimes(2);
    await expect(flowApi.signIn).toHaveBeenLastCalledWith("claude-work", "sso");
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/** Sign out: confirm, then the card re-checks and offers Sign in. */
export const FlowSignOut: Story = {
  globals: light,
  ...flow({ signedIn: true }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Sign out of Claude Work" }));
    const inside = within(await canvas.findByTestId("account-sign-out-confirm"));
    await userEvent.click(inside.getByRole("button", { name: "Sign out" }));
    await expect(flowApi.signOut).toHaveBeenCalledWith("claude-work");
    await waitFor(() =>
      expect(canvas.getByTestId("account-status")).toHaveTextContent("Signed out"),
    );
    await waitFor(() => expect(canvas.queryByTestId("account-sign-out-confirm")).toBeNull());
    await waitFor(
      () => expect(canvas.getByRole("button", { name: "Sign in to Claude Work" })).toBeVisible(),
      { timeout: 2000 },
    );
  },
};

/** A failed sign-out keeps the confirm open and says why. */
export const FlowSignOutError: Story = {
  globals: light,
  ...flow({ signedIn: true, signOutError: "Claude Code couldn't sign out. Try again." }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Sign out of Claude Work" }));
    const inside = within(await canvas.findByTestId("account-sign-out-confirm"));
    await userEvent.click(inside.getByRole("button", { name: "Sign out" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("couldn't sign out");
    await expect(canvas.getByTestId("account-sign-out-confirm")).toBeVisible();
    await expect(canvas.getByTestId("account-status")).toHaveTextContent("Signed in");
  },
};

/** Usage on the card (WO12.U6b): this account's own windows; the card passes `now` so the numbers hold still. */
const withUsage = (data: AccountUsage, extra: Partial<AccountUsageProps> = {}) => ({
  usage: { data, now: USAGE_NOW, refreshing: false, onRetry: fn(), ...extra },
});

/** Session 12 % left (warning), weekly 54 %, and a per-model weekly (Fable). */
export const UsageHealthy: Story = {
  globals: light,
  args: withUsage(U.healthy),
  play: async ({ canvas }) => {
    const session = canvas.getByTestId("account-usage-session:five_hour");
    await expect(session).toHaveAttribute("data-tone", "warning");
    // Real (sr-only) text, so browse mode reads it; no recovery sentence on a single account's card.
    await expect(within(session).getByTestId("account-usage-sentence")).toHaveTextContent(
      /^Claude session: 12 percent left, resets in 1 hour 20 minutes\./,
    );
    await expect(within(session).getByTestId("account-usage-sentence")).not.toHaveTextContent(
      "comes back",
    );
    await expect(canvas.getByTestId("account-usage-weekly:seven_day")).toHaveTextContent(
      /54%s*left/,
    );
    await expect(canvas.getByTestId("account-usage-weekly:seven_day_fable")).toHaveTextContent(
      /Weekly · Fable.*94%s*left/,
    );
    await expect(canvas.getByTestId("account-usage-weekly:seven_day")).toHaveTextContent(
      "Resets in 5d 7h",
    );
    await expect(canvas.queryByTestId("account-usage-note")).toBeNull();
  },
};
export const UsageHealthyDark: Story = { ...UsageHealthy, globals: dark };

/** Nothing left: red numbers, no pace arrow, and the sentence says no more than the visuals. */
export const UsageSpent: Story = {
  globals: light,
  args: withUsage(U.spent),
  play: async ({ canvas }) => {
    const session = canvas.getByTestId("account-usage-session:five_hour");
    await expect(session).toHaveAttribute("data-tone", "error");
    await expect(session).toHaveTextContent(/0%s*left/);
    await expect(within(session).getByTestId("account-usage-sentence")).toHaveTextContent(
      "Claude session: 0 percent left, resets in 1 day 2 hours.",
    );
    await expect(within(session).getByTestId("account-usage-sentence")).not.toHaveTextContent(
      "even pace",
    );
    await expect(canvas.queryAllByTestId(/^usage-pace-(ahead|under)$/)).toHaveLength(0);
  },
};

/** A failed refresh keeps the last numbers, says since when, and offers Try again. */
export const UsageStale: Story = {
  globals: light,
  args: withUsage(U.stale),
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.getByTestId("account-usage-session:five_hour")).toHaveTextContent(
      "as of 12m ago",
    );
    await expect(canvas.getByTestId("account-usage-note")).toHaveTextContent(
      "Couldn't refresh usage",
    );
    await userEvent.click(canvas.getByTestId("account-usage-retry"));
    await expect(args.usage?.onRetry).toHaveBeenCalledTimes(1);
  },
};
export const UsageStaleDark: Story = { ...UsageStale, globals: dark };

/** While a refresh runs the retry button says so and does not fire a second one. */
export const UsageRetrying: Story = {
  globals: light,
  args: withUsage(U.failed, { refreshing: true }),
  play: async ({ args, canvas, userEvent }) => {
    const retry = canvas.getByTestId("account-usage-retry");
    await expect(retry).toHaveTextContent("Checking");
    await expect(retry).toHaveAttribute("aria-busy", "true");
    await userEvent.click(retry);
    await expect(args.usage?.onRetry).not.toHaveBeenCalled();
  },
};

export const UsageFailed: Story = {
  globals: light,
  args: withUsage(U.failed),
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.queryByTestId("account-usage-session:five_hour")).toBeNull();
    await expect(canvas.getByTestId("account-usage-note")).toHaveTextContent(
      "Couldn't read usage · Try again in a moment.",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Try again" }));
    await expect(args.usage?.onRetry).toHaveBeenCalledTimes(1);
  },
};

/** An API-key account has no subscription limits: one plain line, no retry. */
export const UsageUnsupported: Story = {
  globals: light,
  args: withUsage(U.unsupported),
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("account-usage-note")).toHaveTextContent(
      "No usage limits to show · This account isn't a subscription sign-in.",
    );
    await expect(canvas.queryByTestId("account-usage-retry")).toBeNull();
  },
};

/** A signed-out card shows nothing usage-related, even with numbers on hand. */
export const UsageHiddenSignedOut: Story = {
  globals: light,
  args: { view: view(A.work, S.signedOut), ...withUsage(U.healthy) },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("account-status")).toHaveTextContent("Signed out");
    await expect(canvas.queryByTestId("account-usage")).toBeNull();
  },
};

/** Usage that says "signed out" (the probe's own reason) adds nothing the card doesn't already say. */
export const UsageSignedOutReason: Story = {
  globals: light,
  args: withUsage(U.signedOut),
  play: async ({ canvas }) => {
    await expect(canvas.queryByTestId("account-usage")).toBeNull();
  },
};

/** A turned-off account isn't probed: no usage on its card. */
export const UsageHiddenWhenOff: Story = {
  globals: light,
  args: {
    view: view({ ...A.work, enabled: false }, S.signedIn),
    ...withUsage(U.healthy),
  },
  play: async ({ canvas }) => {
    await expect(canvas.queryByTestId("account-usage")).toBeNull();
  },
};
