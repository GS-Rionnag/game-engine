import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent } from "storybook/test";
import { Button, type ButtonSize, type ButtonVariant } from "./Button";

const meta = {
  title: "Controls/Button",
  component: Button,
  args: { children: "Start building", onClick: fn() },
  argTypes: {
    variant: { control: "inline-radio", options: ["primary", "secondary", "ghost", "danger"] },
    size: { control: "inline-radio", options: ["sm", "md", "lg"] },
  },
} satisfies Meta<typeof Button>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Primary: Story = { args: { variant: "primary" } };
export const Secondary: Story = { args: { variant: "secondary", children: "Back to shelf" } };
export const Ghost: Story = { args: { variant: "ghost", children: "Back" } };
export const Danger: Story = { args: { variant: "danger", children: "Stop build" } };

export const Disabled: Story = {
  args: { variant: "primary", disabled: true },
  play: async ({ canvas, args }) => {
    const b = canvas.getByRole("button", { name: "Start building" });
    await expect(b).toBeDisabled();
    await expect(args.onClick).not.toHaveBeenCalled();
  },
};

export const Loading: Story = {
  args: { variant: "primary", loading: true, loadingLabel: "Starting…" },
  play: async ({ canvas, args }) => {
    const b = canvas.getByRole("button", { name: "Starting…" });
    await expect(b).toHaveAttribute("aria-busy", "true");
    await userEvent.click(b);
    await expect(args.onClick).not.toHaveBeenCalled();
  },
};

export const Clickable: Story = {
  args: { variant: "primary" },
  play: async ({ canvas, args }) => {
    const b = canvas.getByRole("button", { name: "Start building" });
    await userEvent.click(b);
    await expect(args.onClick).toHaveBeenCalledTimes(1);
    // Keyboard: Enter and Space both activate the focused button.
    b.focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    await expect(args.onClick).toHaveBeenCalledTimes(3);
  },
};

const VARIANTS: ButtonVariant[] = ["primary", "secondary", "ghost", "danger"];
const SIZES: ButtonSize[] = ["sm", "md", "lg"];

/** Every variant against every state, so a theme or token change shows up at a glance. */
export const Matrix: Story = {
  parameters: { layout: "padded" },
  render: () => (
    <div className="grid grid-cols-[auto_repeat(5,max-content)] items-center gap-x-5 gap-y-4">
      <span />
      {["Rest", "Small", "Large", "Disabled", "Loading"].map((h) => (
        <span key={h} className="text-micro font-medium uppercase tracking-wider text-faint">
          {h}
        </span>
      ))}
      {VARIANTS.map((v) => (
        <div key={v} className="contents">
          <span className="text-ui-sm text-muted">{v}</span>
          <Button variant={v}>Continue</Button>
          <Button variant={v} size="sm">
            Continue
          </Button>
          <Button variant={v} size="lg">
            Continue
          </Button>
          <Button variant={v} disabled>
            Continue
          </Button>
          <Button variant={v} loading loadingLabel="Working…">
            Continue
          </Button>
        </div>
      ))}
    </div>
  ),
};

/** The same sizes side by side: 28 / 32 / 40 px tall, all at or above the 28 px minimum hit target. */
export const Sizes: Story = {
  render: () => (
    <div className="flex items-center gap-3">
      {SIZES.map((s) => (
        <Button key={s} variant="primary" size={s}>
          Size {s}
        </Button>
      ))}
    </div>
  ),
};

/** Focus ring (DESIGN.md 8): visible on keyboard focus only. Tab onto each button. */
export const FocusRing: Story = {
  render: () => (
    <div className="flex gap-3 p-2">
      {VARIANTS.map((v) => (
        <Button key={v} variant={v}>
          {v}
        </Button>
      ))}
    </div>
  ),
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "primary" })).toHaveFocus();
  },
};
