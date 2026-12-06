import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { FactChip, type FactChipState } from ".";

const THIMBLE_QUOTE = {

  chapter: 11,

};

const meta = {
  title: "Book/FactChip",
  component: FactChip,
  args: {


    footnote: 6,
    state: "settled",
    quote: THIMBLE_QUOTE,
    onSelect: fn(),
  },
  argTypes: {
    state: {
      control: "inline-radio",
      options: ["new", "settled", "warning", "error", "resolved"],
    },
  },
  decorators: [
    (Story) => (
      // Room above for the quote it reveals.
      <div className="flex min-h-[200px] w-[340px] items-end justify-center pb-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof FactChip>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Default: numeral disc, kind icon, name; surface + line-soft. */
export const Settled: Story = {
  play: async ({ canvas }) => {
    await expect(

    ).toHaveAttribute("data-state", "settled");
  },
};

/** Just chosen: thread wash and a stronger thread edge; it lands once (spring.settle) and settles. */
export const New: Story = {

  play: async ({ canvas }) => {
    const chip = canvas.getByRole("button", {

    });
    await expect(chip).toHaveAttribute("data-state", "new");
    await waitFor(() => expect(chip).toBeVisible());
  },
};

/** A canon issue: warning outline and icon; the words are in the revealed note. */
export const Warning: Story = {
  args: {


    footnote: 5,
    state: "warning",

    note: "The board has eleven seats; the book says twelve creatures.",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: /canon issue/ })).toHaveAccessibleDescription(
      /eleven seats/,
    );
  },
};

/** The id is not in the world pack (DESIGN.md "missing"): danger outline, and how it shows in words. */
export const ErrorState: Story = {
  name: "Error",
  args: {


    footnote: undefined,
    state: "error",
    quote: undefined,
  },
  play: async ({ canvas }) => {
    const chip = canvas.getByRole("button", { name: /not in the world pack/ });
    await expect(chip).toHaveAccessibleDescription("This fact isn't in the world pack.");
  },
};

/** The issue was fixed: back to settled, with a success tick. */
export const Resolved: Story = {
  args: {


    footnote: 5,
    state: "resolved",
    quote: undefined,
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: /issue resolved/ })).toBeVisible();
  },
};

/** One icon per kind: character, place, object, event, rule. */
export const Kinds: Story = {
  render: () => (
    <div className="flex flex-wrap justify-center gap-2">

      <FactChip id="place.court" name="Court of Justice" footnote={1} />

      <FactChip id="event.trial" name="The trial" footnote={8} />

    </div>
  ),
  play: async ({ canvas }) => {
    for (const kind of ["character", "place", "object", "event", "rule"]) {
      await expect(canvas.getByRole("button", { name: new RegExp(`, ${kind}\\)$`) })).toBeVisible();
    }
  },
};

/** Keyboard focus reveals the quote at once; Escape hides it; Enter selects. */
export const RevealOnFocus: Story = {
  play: async ({ args, canvas }) => {
    const tip = canvas.getByTestId("fact-chip-quote");
    await expect(tip).toHaveAttribute("data-open", "false");
    await userEvent.tab();
    await expect(canvas.getByRole("button")).toHaveFocus();
    await expect(tip).toHaveAttribute("data-open", "true");
    await waitFor(() => expect(tip).toBeVisible());
    await userEvent.keyboard("{Escape}");
    await expect(tip).toHaveAttribute("data-open", "false");
    await userEvent.keyboard("{Enter}");
    await expect(args.onSelect).toHaveBeenCalledOnce();
  },
};

/** Hover reveals the quote after a short beat, so sweeping across a row of chips doesn't flash. */
export const RevealOnHover: Story = {
  play: async ({ canvas }) => {
    const tip = canvas.getByTestId("fact-chip-quote");
    await userEvent.hover(canvas.getByRole("button"));
    await waitFor(() => expect(tip).toHaveAttribute("data-open", "true"));
    await userEvent.unhover(canvas.getByRole("button"));
    await expect(tip).toHaveAttribute("data-open", "false");
  },
};

const STATES: FactChipState[] = ["new", "settled", "warning", "error", "resolved"];

function LifecycleDemo() {
  const [i, setI] = useState(0);
  const state = STATES[i] ?? "settled";
  return (
    <div className="flex flex-col items-center gap-4">
      <FactChip
        key={i === 0 ? "fresh" : "chip"}


        footnote={5}
        state={state}

        note={
          state === "warning"
            ? "The board has eleven seats; the book says twelve creatures."
            : undefined
        }
      />
      <button
        type="button"
        className="rounded-md border border-line bg-surface-raised px-2 py-1 font-ui text-ui-sm text-text"
        onClick={() => setI((n) => (n + 1) % STATES.length)}
      >
        Next state ({state})
      </button>
    </div>
  );
}

/** Step through new → settled → warning → error → resolved to see the transitions. */
export const Lifecycle: Story = {
  render: () => <LifecycleDemo />,
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: /Next state/ }));

      "data-state",
      "settled",
    );
  },
};
