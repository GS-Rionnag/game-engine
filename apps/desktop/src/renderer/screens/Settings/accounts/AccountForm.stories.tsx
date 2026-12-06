import type { PickDirResponse } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor, within } from "storybook/test";
import { AccountForm } from "./AccountForm";
import { FIXTURE_ACCOUNTS as A } from "./mock-accounts";

/** A made-up value; checked to never show up as text anywhere in the form. */
const NEW_SECRET = "sk-example-not-a-real-key";
const PICKED = "D:\\Claude\\team-folder";

const meta = {
  component: AccountForm,
  parameters: { layout: "padded" },
  args: {
    mode: "add",
    takenIds: [A.personal.id, A.work.id, A.proxy.id],
    pickDir: fn(async (): Promise<PickDirResponse> => ({ path: PICKED })),
    onSave: fn(async () => {}),
    onCancel: fn(),
  },
  decorators: [
    (Story) => (
      <div className="w-[680px] max-w-full bg-canvas p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AccountForm>;
export default meta;

type Story = StoryObj<typeof meta>;
const light = { theme: "light" };
const dark = { theme: "dark" };

/** Add: a managed folder, automatic Claude Code, no variables. Focus starts in Name. */
export const EmptyAdd: Story = {
  globals: light,
  play: async ({ canvas }) => {
    await expect(canvas.getByLabelText("Name")).toHaveFocus();
    await expect(canvas.getByRole("radio", { name: "Made by the app" })).toBeChecked();
    await expect(canvas.getByRole("radio", { name: "Automatic" })).toBeChecked();
    await expect(canvas.getByTestId("account-form-save")).toHaveTextContent("Add account");
  },
};
export const EmptyAddDark: Story = { globals: dark };

/** Add with a managed folder and one secret: the payload has a fresh id and the value, sent once. */
export const AddManaged: Story = {
  globals: light,
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.type(canvas.getByLabelText("Name"), "Claude Work");
    await userEvent.click(canvas.getByRole("button", { name: "Add variable" }));
    await waitFor(() => expect(canvas.getByLabelText("Variable 1 name")).toHaveFocus());
    await userEvent.keyboard("ANTHROPIC_API_KEY");
    await userEvent.click(canvas.getByLabelText("Variable 1 is secret"));
    await userEvent.type(canvas.getByLabelText("Variable 1 secret value"), NEW_SECRET);
    await expect(canvas.getByLabelText("Variable 1 secret value")).toHaveAttribute(
      "type",
      "password",
    );
    await userEvent.click(canvas.getByTestId("account-form-save"));
    await expect(args.onSave).toHaveBeenCalledWith({
      id: "claude-work-2",
      driver: "claude",
      displayName: "Claude Work",
      enabled: true,
      managedConfigDir: true,
      env: [{ name: "ANTHROPIC_API_KEY", sensitive: true, value: NEW_SECRET }],
    });
  },
};

/** The add form with a secret row filled in (the screenshot state). */
export const AddWithSecretRow: Story = {
  globals: light,
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByLabelText("Name"), "Claude via proxy");
    await userEvent.click(canvas.getByRole("button", { name: "Add variable" }));
    await userEvent.keyboard("ANTHROPIC_BASE_URL");
    await userEvent.type(
      canvas.getByLabelText("Variable 1 value"),
      "https://llm-proxy.example.com",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Add variable" }));
    await userEvent.keyboard("ANTHROPIC_API_KEY");
    await userEvent.click(canvas.getByLabelText("Variable 2 is secret"));
    await userEvent.type(canvas.getByLabelText("Variable 2 secret value"), NEW_SECRET);
    await expect(canvas.getAllByTestId("env-row")).toHaveLength(2);
  },
};
export const AddWithSecretRowDark: Story = { ...AddWithSecretRow, globals: dark };

/** Picking "Use an existing folder" only selects it; Choose folder… opens the dialog and the path shows read-only. */
export const AddExistingFolder: Story = {
  globals: light,
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.type(canvas.getByLabelText("Name"), "Team");
    await userEvent.click(canvas.getByRole("radio", { name: "Use an existing folder" }));
    await expect(args.pickDir).not.toHaveBeenCalled();
    await expect(canvas.getByTestId("account-form-folder-none")).toHaveTextContent(
      "No folder chosen yet.",
    );
    await expect(canvas.getByTestId("account-form-save")).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Choose folder…" }));
    await expect(args.pickDir).toHaveBeenCalledTimes(1);
    await expect(await canvas.findByTestId("account-form-folder-path")).toHaveTextContent(PICKED);
    await expect(canvas.queryByRole("textbox", { name: /folder/i })).toBeNull();
    await expect(canvas.getByTestId("account-form-save")).toBeEnabled();
    await userEvent.click(canvas.getByTestId("account-form-save"));
    await expect(args.onSave).toHaveBeenCalledWith(
      expect.objectContaining({ id: "team", configDir: PICKED, managedConfigDir: false }),
    );
  },
};

/** Arrow keys move through the folder options without opening the OS dialog; Enter on Choose folder… opens it. */
export const ExistingFolderKeyboard: Story = {
  globals: light,
  play: async ({ args, canvas, userEvent }) => {
    canvas.getByRole("radio", { name: "Made by the app" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(canvas.getByRole("radio", { name: "Use an existing folder" })).toBeChecked();
    await userEvent.keyboard("{ArrowLeft}");
    await expect(canvas.getByRole("radio", { name: "Made by the app" })).toBeChecked();
    await userEvent.keyboard("{ArrowRight}");
    await expect(args.pickDir).not.toHaveBeenCalled();
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Choose folder…" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.pickDir).toHaveBeenCalledTimes(1);
    await expect(await canvas.findByTestId("account-form-folder-path")).toHaveTextContent(PICKED);
  },
};

/** The folder dialog closed without a choice: still no folder, and Save waits for one. */
export const ExistingFolderCancelled: Story = {
  globals: light,
  args: { pickDir: fn(async (): Promise<PickDirResponse> => ({})) },
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.type(canvas.getByLabelText("Name"), "Team");
    await userEvent.click(canvas.getByRole("radio", { name: "Use an existing folder" }));
    await userEvent.click(canvas.getByRole("button", { name: "Choose folder…" }));
    await expect(args.pickDir).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(canvas.getByTestId("account-form-folder-none")).toHaveTextContent(
        "No folder chosen yet.",
      ),
    );
    await expect(canvas.getByTestId("account-form-save")).toBeDisabled();
    await userEvent.click(canvas.getByRole("radio", { name: "Made by the app" }));
    await expect(canvas.getByTestId("account-form-save")).toBeEnabled();
  },
};

/** A custom Claude Code path must be a full path. */
export const CustomCliPath: Story = {
  globals: light,
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.type(canvas.getByLabelText("Name"), "Lab");
    await userEvent.click(canvas.getByRole("radio", { name: "Custom path" }));
    const path = await canvas.findByTestId("account-form-cli-path");
    await waitFor(() => expect(path).toHaveFocus());
    await userEvent.type(path, "claude.exe");
    await userEvent.click(canvas.getByTestId("account-form-save"));
    await expect(await canvas.findByText(/Enter the full path/)).toBeVisible();
    await expect(args.onSave).not.toHaveBeenCalled();
    await userEvent.clear(path);
    await userEvent.type(path, "D:\\tools\\claude.exe");
    await userEvent.click(canvas.getByTestId("account-form-save"));
    await expect(args.onSave).toHaveBeenCalledWith(
      expect.objectContaining({ binaryPath: "D:\\tools\\claude.exe" }),
    );
  },
};

/** Edit: a saved secret shows as "••• saved" with Replace and Clear; its value is never in the form. */
export const EditWithSavedSecret: Story = {
  globals: light,
  args: { mode: "edit", account: A.proxy },
  play: async ({ canvas }) => {
    await expect(canvas.getByLabelText("Name")).toHaveValue("Claude via proxy");
    await expect(canvas.getByTestId("env-secret-saved")).toHaveTextContent("saved");
    await expect(canvas.getByLabelText("Variable 1 value")).toHaveValue(
      "https://llm-proxy.example.com",
    );
    await expect(canvas.queryByLabelText("Variable 2 secret value")).toBeNull();
    await expect(canvas.getByTestId("account-form-save")).toHaveTextContent("Save changes");
  },
};
export const EditWithSavedSecretDark: Story = { ...EditWithSavedSecret, globals: dark };

/** Replace sends the new value once (and keeps the id); the old one is never shown. */
export const EditReplaceSecret: Story = {
  globals: light,
  args: { mode: "edit", account: A.proxy },
  play: async ({ args, canvas, canvasElement, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "Replace the saved value of variable 2" }),
    );
    const input = await canvas.findByLabelText("Variable 2 secret value");
    await waitFor(() => expect(input).toHaveFocus());
    await expect(input).toHaveValue("");
    await userEvent.type(input, NEW_SECRET);
    await expect(canvasElement.textContent).not.toContain(NEW_SECRET);
    await userEvent.click(canvas.getByTestId("account-form-save"));
    await expect(args.onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "claude-proxy",
        configDir: A.proxy.configDir,
        env: [
          { name: "ANTHROPIC_BASE_URL", sensitive: false, value: "https://llm-proxy.example.com" },
          { name: "ANTHROPIC_API_KEY", sensitive: true, value: NEW_SECRET },
        ],
      }),
    );
  },
};

/** Clear sends `clear: true`; Undo before saving keeps the secret. */
export const EditClearSecret: Story = {
  globals: light,
  args: { mode: "edit", account: A.proxy },
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "Clear the saved value of variable 2" }),
    );
    await expect(canvas.getByTestId("env-secret-cleared")).toHaveTextContent(
      "Cleared when you save",
    );
    await userEvent.click(canvas.getByTestId("account-form-save"));
    await expect(args.onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        env: [
          { name: "ANTHROPIC_BASE_URL", sensitive: false, value: "https://llm-proxy.example.com" },
          { name: "ANTHROPIC_API_KEY", sensitive: true, clear: true },
        ],
      }),
    );
  },
};

/** Kept secrets are sent without a value (main keeps what it has). */
export const EditKeepsSecret: Story = {
  globals: light,
  args: { mode: "edit", account: A.proxy },
  play: async ({ args, canvas, userEvent }) => {
    const name = canvas.getByLabelText("Name");
    await userEvent.clear(name);
    await userEvent.type(name, "Proxy");
    await userEvent.click(canvas.getByTestId("account-form-save"));
    await expect(args.onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "claude-proxy",
        displayName: "Proxy",
        env: expect.arrayContaining([{ name: "ANTHROPIC_API_KEY", sensitive: true }]),
      }),
    );
  },
};

/** Duplicate: everything but secrets is copied; each secret must be typed again, and it gets a new id. */
export const Duplicate: Story = {
  globals: light,
  args: { mode: "duplicate", account: A.proxy },
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.getByLabelText("Name")).toHaveValue("Claude via proxy copy");
    // Its own folder by default: two accounts on one folder would share one sign-in.
    await expect(canvas.getByRole("radio", { name: "Made by the app" })).toBeChecked();
    await expect(canvas.getByTestId("account-form-folder-hint")).toHaveTextContent(
      `The original uses ${A.proxy.configDir}; choose it again only if you want both to share one sign-in.`,
    );
    await expect(canvas.getByTestId("account-form-secrets-note")).toHaveTextContent(
      "Secrets aren't copied",
    );
    await expect(canvas.queryByTestId("env-secret-saved")).toBeNull();
    const secret = canvas.getByLabelText("Variable 2 secret value");
    await expect(secret).toHaveValue("");

    await userEvent.click(canvas.getByTestId("account-form-save"));
    await expect(await canvas.findByText("Enter the secret, or remove this row.")).toBeVisible();
    await waitFor(() => expect(secret).toHaveFocus());
    await expect(args.onSave).not.toHaveBeenCalled();

    await userEvent.type(secret, NEW_SECRET);
    await userEvent.click(canvas.getByTestId("account-form-save"));
    await expect(args.onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "claude-via-proxy-copy",
        displayName: "Claude via proxy copy",
        managedConfigDir: true,
        env: [
          { name: "ANTHROPIC_BASE_URL", sensitive: false, value: "https://llm-proxy.example.com" },
          { name: "ANTHROPIC_API_KEY", sensitive: true, value: NEW_SECRET },
        ],
      }),
    );
  },
};
/** Renaming a saved secret leaves its saved value behind: the value must be typed again for the new name. */
export const EditRenameSecret: Story = {
  globals: light,
  args: { mode: "edit", account: A.proxy },
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.getByTestId("env-secret-saved")).toBeVisible();
    const name = canvas.getByLabelText("Variable 2 name");
    await userEvent.clear(name);
    await userEvent.type(name, "ANTHROPIC_AUTH_TOKEN");
    await expect(canvas.queryByTestId("env-secret-saved")).toBeNull();
    await expect(await canvas.findByText("Enter the value again for the new name.")).toBeVisible();
    await userEvent.click(canvas.getByTestId("account-form-save"));
    await expect(args.onSave).not.toHaveBeenCalled();
    const value = canvas.getByLabelText("Variable 2 secret value");
    await waitFor(() => expect(value).toHaveFocus());
    await userEvent.type(value, NEW_SECRET);
    await userEvent.click(canvas.getByTestId("account-form-save"));
    await expect(args.onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "claude-proxy",
        env: [
          { name: "ANTHROPIC_BASE_URL", sensitive: false, value: "https://llm-proxy.example.com" },
          { name: "ANTHROPIC_AUTH_TOKEN", sensitive: true, value: NEW_SECRET },
        ],
      }),
    );
  },
};

/** Renamed back to its saved name, the saved secret is kept again. */
export const EditRenameSecretBack: Story = {
  globals: light,
  args: { mode: "edit", account: A.proxy },
  play: async ({ args, canvas, userEvent }) => {
    const name = canvas.getByLabelText("Variable 2 name");
    await userEvent.type(name, "X");
    await expect(canvas.queryByTestId("env-secret-saved")).toBeNull();
    await userEvent.type(name, "{Backspace}");
    await expect(canvas.getByTestId("env-secret-saved")).toBeVisible();
    await userEvent.click(canvas.getByTestId("account-form-save"));
    await expect(args.onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        env: expect.arrayContaining([{ name: "ANTHROPIC_API_KEY", sensitive: true }]),
      }),
    );
  },
};

export const DuplicateDark: Story = {
  globals: dark,
  args: { mode: "duplicate", account: A.proxy },
};

/** Inline validation: a denied name, a name listed twice, an empty display name; Save focuses the first problem. */
export const ValidationErrors: Story = {
  globals: light,
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add variable" }));
    await userEvent.keyboard("CLAUDE_CONFIG_DIR");
    await expect(
      await canvas.findByText("CLAUDE_CONFIG_DIR is set by the Folder field."),
    ).toBeVisible();

    await userEvent.click(canvas.getByRole("button", { name: "Add variable" }));
    await userEvent.keyboard("MODE");
    await userEvent.click(canvas.getByRole("button", { name: "Add variable" }));
    await userEvent.keyboard("mode");
    await expect(await canvas.findByText("MODE is already listed above.")).toBeVisible();

    await userEvent.click(canvas.getByRole("button", { name: "Add variable" }));
    await userEvent.keyboard("NODE_OPTIONS");
    await expect(await canvas.findByText("NODE_OPTIONS can't be set on an account.")).toBeVisible();

    await userEvent.click(canvas.getByTestId("account-form-save"));
    await expect(await canvas.findByText("Give the account a name.")).toBeVisible();
    await waitFor(() => expect(canvas.getByLabelText("Name")).toHaveFocus());
    await expect(canvas.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
    await expect(args.onSave).not.toHaveBeenCalled();
  },
};
export const ValidationErrorsDark: Story = { ...ValidationErrors, globals: dark };

/** Main refuses the save (no OS keychain): its reason shows in plain words and the form stays open. */
export const MainRejectsSave: Story = {
  globals: light,
  args: {
    mode: "edit",
    account: A.proxy,
    onSave: fn(async () => {
      throw new Error(
        "Error invoking remote method 'ce:accounts:upsert': SecretsUnavailableError: Secure storage isn't available on this system, so secret values can't be saved.",
      );
    }),
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "Replace the saved value of variable 2" }),
    );
    await userEvent.type(await canvas.findByLabelText("Variable 2 secret value"), NEW_SECRET);
    await userEvent.click(canvas.getByTestId("account-form-save"));
    const alert = await canvas.findByTestId("account-form-error");
    await expect(alert).toHaveTextContent(
      "Secure storage isn't available on this system, so secret values can't be saved.",
    );
    await expect(alert).not.toHaveTextContent("Error invoking");
    await expect(canvas.getByTestId("account-form-save")).toHaveTextContent("Save changes");
  },
};

/** Esc and Cancel both close the form (Esc is handled here, so Settings stays open). */
export const EscapeCancels: Story = {
  globals: light,
  play: async ({ args, canvasElement, userEvent }) => {
    const c = within(canvasElement);
    await userEvent.type(c.getByLabelText("Name"), "Draft");
    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    c.getByLabelText("Name").dispatchEvent(esc);
    await expect(esc.defaultPrevented).toBe(true);
    await expect(args.onCancel).toHaveBeenCalledTimes(1);
    await userEvent.click(c.getByTestId("account-form-cancel"));
    await expect(args.onCancel).toHaveBeenCalledTimes(2);
  },
};

/** Narrow: labels sit above their fields and each variable stacks into a small card. */
export const Narrow: Story = {
  globals: light,
  args: { mode: "edit", account: A.proxy },
  decorators: [
    (Story) => (
      <div className="w-[380px] max-w-full">
        <Story />
      </div>
    ),
  ],
};
