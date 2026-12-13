import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { PromptInput } from "./PromptInput";

const meta = {
  title: "Controls/PromptInput",
  component: PromptInput,
  args: {
    onSubmit: fn(),
    placeholder: "A detective game where someone stole the town's bottled storm",
  },
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div className="w-[640px] max-w-full">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PromptInput>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Empty: the count reads 0 and submit is unavailable until there is real text. */
export const Empty: Story = {
  play: async ({ canvas, args }) => {
    const submit = canvas.getByRole("button", { name: "Continue" });
    await expect(submit).toBeDisabled();
    await expect(canvas.getByTestId("prompt-count")).toHaveTextContent("0 / 1000");
    await userEvent.type(canvas.getByLabelText("Describe your game"), "   ");
    await expect(submit).toBeDisabled();
    await expect(args.onSubmit).not.toHaveBeenCalled();
  },
};

export const Filled: Story = {
  args: {
    defaultValue:
      "A detective game where someone stole the town's bottled storm. The player questions the town and has to name the thief.",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Continue" })).toBeEnabled();
  },
};

/** Typing updates the count, and the button and Ctrl/Cmd+Enter both submit the trimmed text. */
export const Submits: Story = {
  play: async ({ canvas, args }) => {
    const field = canvas.getByLabelText("Describe your game");
    await userEvent.type(field, "  A trial at the Mayor's court  ");
    await expect(canvas.getByTestId("prompt-count")).toHaveTextContent("32 / 1000");
    await userEvent.click(canvas.getByRole("button", { name: "Continue" }));
    await expect(args.onSubmit).toHaveBeenLastCalledWith("A trial at the Mayor's court");
    await userEvent.type(field, "{Control>}{Enter}{/Control}");
    await expect(args.onSubmit).toHaveBeenCalledTimes(2);
  },
};

export const NearLimit: Story = {
  args: {
    maxLength: 90,
    defaultValue:
      "A detective game where someone stole the town's bottled storm from the vault. Hurry",
  },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByRole("status")).toHaveTextContent(/characters? left/));
    await expect(canvas.getByRole("button", { name: "Continue" })).toBeEnabled();
  },
};

export const OverLimit: Story = {
  args: {
    maxLength: 60,
    defaultValue:
      "A detective game where someone stole the town's bottled storm and nobody will own up to it.",
  },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent(/Shorten this by \d+ characters/);
    const submit = canvas.getByRole("button", { name: "Continue" });
    await expect(submit).toBeDisabled();
    await userEvent.type(
      canvas.getByLabelText("Describe your game"),
      "{Control>}{Enter}{/Control}",
    );
    await expect(args.onSubmit).not.toHaveBeenCalled();
  },
};

export const Loading: Story = {
  args: {
    defaultValue: "A detective game where someone stole the town's bottled storm.",
    loading: true,
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Starting…" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await expect(canvas.getByLabelText("Describe your game")).toHaveAttribute("readonly");
  },
};

export const Disabled: Story = {
  args: { defaultValue: "Locked while the crew is working.", disabled: true },
};

/** Many lines: the box grows to a cap, then scrolls. */
export const LongText: Story = {
  args: {
    defaultValue: Array.from(
      { length: 14 },
      (_, i) => `Line ${i + 1}: the Mayor has a clue and keeps it to herself.`,
    ).join("\n"),
  },
};
