import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { TextArea } from "./TextArea";

const meta = {
  title: "Controls/TextArea",
  component: TextArea,
  args: { label: "Notes for the Director", placeholder: "Anything the crew should know." },
  decorators: [
    (Story) => (
      <div className="w-[420px]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TextArea>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas }) => {
    const field = canvas.getByLabelText("Notes for the Director");
    await userEvent.type(field, "Keep it short");
    await expect(field).toHaveValue("Keep it short");
  },
};

export const WithHint: Story = {
  args: { hint: "Plain words are fine. Mention a tone if you have one." },
};

export const Filled: Story = {
  args: { defaultValue: "The clerk should be easy to overlook and hard to prove." },
};

export const Invalid: Story = {
  args: {
    defaultValue: "Hmm",
    error: "Add a sentence about what the player does, then try again.",
  },
  play: async ({ canvas }) => {
    const field = canvas.getByLabelText("Notes for the Director");
    await expect(field).toBeInvalid();
    await expect(field).toHaveAccessibleDescription(
      "Add a sentence about what the player does, then try again.",
    );
  },
};

export const Disabled: Story = { args: { disabled: true, defaultValue: "Locked while building." } };

export const Prose: Story = {
  args: {
    tone: "prose",
    label: "Describe your game",
    rows: 4,
    placeholder: "A detective game where someone stole the town's bottled storm",
  },
};
