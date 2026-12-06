import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent, waitFor } from "storybook/test";
import { StageProgress } from ".";

const meta = {
  title: "Build/StageProgress",
  component: StageProgress,
  args: { label: "Checks progress", unit: "checks", tone: "go" },
  argTypes: { tone: { control: "inline-radio", options: ["go", "repair", "done"] } },
  decorators: [
    (Story) => (
      <div className="w-[136px]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof StageProgress>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Before `stage.progress` gives done/total: a static 30 % segment. No shimmer, no loop. */
export const Indeterminate: Story = {
  play: async ({ canvas }) => {
    const bar = canvas.getByRole("progressbar", { name: "Checks progress" });
    await expect(bar).toHaveAttribute("data-state", "indeterminate");
    await expect(bar).not.toHaveAttribute("aria-valuenow");
    await expect(bar).toHaveAttribute("aria-valuetext", "Started");
  },
};

export const Determinate: Story = {
  args: { done: 3, total: 7 },
  play: async ({ canvas }) => {
    const bar = canvas.getByRole("progressbar", { name: "Checks progress" });
    await expect(bar).toHaveAttribute("aria-valuenow", "3");
    await expect(bar).toHaveAttribute("aria-valuemax", "7");
    await expect(bar).toHaveAttribute("aria-valuetext", "3 of 7 checks");
    await expect(canvas.getByText("3/7")).toBeVisible();
  },
};

export const Repairing: Story = {
  args: { done: 2, total: 4, tone: "repair", label: "Builder progress", unit: "files" },
};

export const Complete: Story = {
  args: { done: 4, total: 4, tone: "done" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "4");
  },
};

function SteppingDemo() {
  const [done, setDone] = useState<number | undefined>(undefined);
  return (
    <div className="flex flex-col gap-3">
      <StageProgress
        label="Checks progress"
        unit="checks"
        done={done}
        total={done === undefined ? undefined : 4}
      />
      <button
        type="button"
        className="rounded-md border border-line bg-surface px-2 py-1 text-ui-sm text-text"
        onClick={() => setDone((d) => (d === undefined ? 0 : Math.min(4, d + 1)))}
      >
        Next check
      </button>
    </div>
  );
}

/** Indeterminate until the first `stage.progress`, then the fill grows by scaleX over `ui` (240 ms). */
export const Stepping: Story = {
  render: () => <SteppingDemo />,
  play: async ({ canvas }) => {
    const bar = canvas.getByRole("progressbar");
    const next = canvas.getByRole("button", { name: "Next check" });
    await expect(bar).toHaveAttribute("data-state", "indeterminate");
    await userEvent.click(next);
    await userEvent.click(next);
    await waitFor(() => expect(bar).toHaveAttribute("aria-valuetext", "1 of 4 checks"));
    await expect(bar).toHaveAttribute("data-state", "determinate");
  },
};
