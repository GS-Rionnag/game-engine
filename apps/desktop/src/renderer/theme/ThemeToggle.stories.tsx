import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { ThemeToggle } from "./ThemeToggle";

const meta = {
  title: "Shell/ThemeToggle",
  component: ThemeToggle,
} satisfies Meta<typeof ThemeToggle>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Reflects the toolbar's Theme global: the matching radio is checked and the document carries the same data-theme. */
export const Default: Story = {
  play: async ({ canvas, globals }) => {
    const theme = globals.theme === "dark" ? "dark" : "light";
    await expect(canvas.getByLabelText(theme === "dark" ? "Dark" : "Light")).toBeChecked();
    await expect(document.documentElement.dataset.theme).toBe(theme);
  },
};
