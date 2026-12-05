import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { QuestionPicker } from "./QuestionPicker";

const TONE = [
  { id: "light", label: "Light", description: "Playful, low stakes" },
  { id: "dry", label: "Dry wit", description: "Deadpan court", suggested: true },
  { id: "dark", label: "Gloomy", description: "Quiet menace" },
];

const meta = {
  title: "Setup/QuestionPicker",
  component: QuestionPicker,
  args: { question: "How should it feel to play?", options: TONE, onChange: fn() },
  decorators: [
    (Story) => (
      <div className="w-[560px] max-w-full">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof QuestionPicker>;
export default meta;

type Story = StoryObj<typeof meta>;

/** The suggested option is preselected and marked; nothing is asked of the user to continue. */
export const SuggestedPreselected: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("radio", { name: /Dry wit/ })).toBeChecked();
    await expect(canvas.getByText("Suggested")).toBeVisible();
  },
};

/** Click selects; arrow keys move and select within the group, Tab leaves it. */
export const KeyboardAndClick: Story = {
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("radio", { name: /Light/ }));
    await expect(canvas.getByRole("radio", { name: /Light/ })).toBeChecked();
    await expect(args.onChange).toHaveBeenLastCalledWith("light");
    await userEvent.keyboard("{ArrowRight}");
    await expect(canvas.getByRole("radio", { name: /Dry wit/ })).toBeChecked();
    await userEvent.keyboard("{ArrowDown}");
    await expect(canvas.getByRole("radio", { name: /Gloomy/ })).toBeChecked();
    await expect(args.onChange).toHaveBeenLastCalledWith("dark");
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await expect(canvas.getByRole("radio", { name: /Light/ })).toBeChecked();
  },
};

export const ExplicitDefault: Story = {
  args: { defaultValue: "dark" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("radio", { name: /Gloomy/ })).toBeChecked();
  },
};

export const PlainOptions: Story = {
  args: {
    question: "How many suspects?",
    options: [
      { id: "3", label: "Three" },
      { id: "5", label: "Five", suggested: true },
      { id: "7", label: "Seven" },
      { id: "9", label: "Nine" },
    ],
  },
};

/** Tab moves between groups, never within one. */
export const TwoGroups: Story = {
  render: (args) => (
    <div className="flex flex-col gap-6">
      <QuestionPicker {...args} name="tone" />
      <QuestionPicker
        name="length"
        question="How long should a game last?"
        options={[
          { id: "short", label: "Short", description: "About five minutes" },
          { id: "medium", label: "Medium", description: "About fifteen", suggested: true },
        ]}
      />
    </div>
  ),
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("radio", { name: /Dry wit/ })).toHaveFocus();
    await userEvent.tab();
    await expect(canvas.getByRole("radio", { name: /Medium/ })).toHaveFocus();
  },
};
