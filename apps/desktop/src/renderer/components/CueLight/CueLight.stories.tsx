import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { CueLight, type CueState } from "./CueLight";

const meta = {
  title: "Primitives/CueLight",
  component: CueLight,
  args: { state: "off" },
  argTypes: {
    state: { control: "inline-radio", options: ["off", "standby", "go", "clear", "error"] },
  },
} satisfies Meta<typeof CueLight>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Off: Story = {
  args: { state: "off" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("img", { name: "Waiting" })).toBeVisible();
  },
};
export const Standby: Story = {
  args: { state: "standby" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("img", { name: "Next up" })).toBeVisible();
  },
};
export const Go: Story = {
  args: { state: "go" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("img", { name: "Working" })).toBeVisible();
  },
};
export const Clear: Story = {
  args: { state: "clear" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("img", { name: "Done" })).toBeVisible();
  },
};
export const ErrorState: Story = {
  name: "Error",
  args: { state: "error" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("img", { name: "Stopped" })).toBeVisible();
  },
};

const ALL: CueState[] = ["off", "standby", "go", "clear", "error"];

/** Colour is never the only signal: each light sits beside its badge text (and is `decorative` there). */
export const WithBadges: Story = {
  render: () => (
    <ul className="m-0 flex list-none flex-col gap-3 p-6">
      {ALL.map((s) => (
        <li key={s} className="flex items-center gap-2.5 text-ui text-text">
          <CueLight state={s} decorative />
          <span className="font-medium capitalize">{s}</span>
        </li>
      ))}
    </ul>
  ),
};

/** On the three surfaces a light actually sits on, so contrast is judged in context (DESIGN.md 2.3: >= 3:1). */
export const OnSurfaces: Story = {
  parameters: { layout: "padded" },
  render: () => (
    <div className="flex gap-3">
      {["bg-canvas", "bg-surface", "bg-surface-raised"].map((bg) => (
        <div key={bg} className={`${bg} flex gap-5 rounded-md border border-line-soft px-5 py-4`}>
          {ALL.map((s) => (
            <CueLight key={s} state={s} />
          ))}
        </div>
      ))}
    </div>
  ),
};
