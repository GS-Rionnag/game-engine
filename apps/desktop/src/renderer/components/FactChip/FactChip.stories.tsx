import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { FactChip, type FactChipState } from ".";

const PELL_QUOTE = {
  text: "“I am a weather-vane, not a bloodhound,” said Pell, turning stiffly on his pin.",
  chapter: 2,
  chapterTitle: "A Vane That Talks",
};

const meta = {
  title: "Book/FactChip",
  component: FactChip,
  args: {
    id: "char.pell",
    name: "Pell",
    footnote: 6,
    state: "settled",
    quote: PELL_QUOTE,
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
      canvas.getByRole("button", { name: "Pell (footnote 6, character)" }),
    ).toHaveAttribute("data-state", "settled");
  },
};

/** Just chosen: thread wash and a stronger thread edge; it lands once (spring.settle) and settles. */
export const New: Story = {
  args: {
    state: "new",
    id: "obj.bottled-storm",
    name: "The bottled storm",
    footnote: 4,
    quote: undefined,
  },
  play: async ({ canvas }) => {
    const chip = canvas.getByRole("button", {
      name: "The bottled storm (footnote 4, object, just chosen)",
    });
    await expect(chip).toHaveAttribute("data-state", "new");
    await waitFor(() => expect(chip).toBeVisible());
  },
};

/** A canon issue: warning outline and icon; the words are in the revealed note. */
export const Warning: Story = {
  args: {
    id: "place.weather-vault",
    name: "Weather Vault",
    footnote: 5,
    state: "warning",
    quote: { text: "“The vault was never meant to be empty,” said Orrin Ashby", chapter: 1 },
    note: "The board shows two locks; the book says three.",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: /canon issue/ })).toHaveAccessibleDescription(
      /two locks/,
    );
  },
};

/** The id is not in the world pack (DESIGN.md "missing"): danger outline, and how it shows in words. */
export const ErrorState: Story = {
  name: "Error",
  args: {
    id: "char.gull-king",
    name: "Gull King",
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
    id: "place.weather-vault",
    name: "Weather Vault",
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
      <FactChip id="char.wick-pollard" name="Wick Pollard" footnote={2} />
      <FactChip id="place.cloudwright-tower" name="Cloudwright Tower" footnote={1} />
      <FactChip id="obj.gale-key" name="The Gale-Key" footnote={4} />
      <FactChip id="event.theft" name="The theft" footnote={8} />
      <FactChip id="rule.turn-into-the-wind" name="Turn it into the wind" footnote={7} />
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
        id="place.weather-vault"
        name="Weather Vault"
        footnote={5}
        state={state}
        quote={{ text: "“The vault was never meant to be empty,” said Orrin Ashby", chapter: 1 }}
        note={state === "warning" ? "The board shows two locks; the book says three." : undefined}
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
    await expect(canvas.getByRole("button", { name: /Weather Vault/ })).toHaveAttribute(
      "data-state",
      "settled",
    );
  },
};
