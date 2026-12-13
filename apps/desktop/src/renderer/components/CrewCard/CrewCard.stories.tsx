import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent, waitFor } from "storybook/test";
import { CrewCard, type CrewState, deriveStandby, QUILLBARROW_CREW } from ".";

const meta = {
  title: "Build/CrewCard",
  component: CrewCard,
  args: {
    role: QUILLBARROW_CREW.designer,
    state: "working",
    status: "Seating twelve stallholders on the green",
  },
  argTypes: {
    state: {
      control: "inline-radio",
      options: ["waiting", "working", "repairing", "done", "failed"],
    },
  },
  decorators: [
    (Story, { parameters }) => (
      // One column of the 6-column crew strip at the 1280 baseline, or the whole strip.
      <div className={parameters.strip ? "w-[1236px] pt-3" : "w-[200px] pt-3"}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CrewCard>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Face down, cue off. The card is dimmed; the text keeps full contrast. */
export const Waiting: Story = {
  args: { role: QUILLBARROW_CREW.builder, state: "waiting", status: "Assembles the playable game" },
  play: async ({ canvas }) => {
    const card = canvas.getByRole("group", {
      name: "Builder, waiting: assembles the playable game",
    });
    await expect(card).toHaveAttribute("data-cue", "off");
    await expect(canvas.getByTestId("crew-card-graphic")).toHaveAttribute("data-face", "down");
  },
};

/** Derived "next up": still face down, the cue is amber and the badge says so. Never pulses. */
export const Standby: Story = {
  args: {
    role: QUILLBARROW_CREW.writer,
    state: "waiting",
    standby: true,
    status: "Starts when the cast is placed",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("group", { name: /^Writer, next up/ })).toHaveAttribute(
      "data-cue",
      "standby",
    );
  },
};

/** Face up and lifted, cue go, badge in accent. */
export const Working: Story = {
  play: async ({ canvas }) => {
    const card = canvas.getByRole("group", {
      name: "Designer, working: seating twelve stallholders on the green",
    });
    await expect(card).toHaveAttribute("data-cue", "go");
    await expect(canvas.getByTestId("crew-card-graphic")).toHaveAttribute("data-face", "up");
  },
};

/** Face up and lifted, cue standby, badge "Fixing". */
export const Repairing: Story = {
  args: { state: "repairing", status: "Moving Silas Thorne back to his orchard" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("group", { name: /^Designer, fixing:/ })).toHaveAttribute(
      "data-cue",
      "standby",
    );
  },
};

/** Face up, flat, cue clear (grey with a tick); the status is the stage summary. */
export const Done: Story = {
  args: {
    role: QUILLBARROW_CREW.lorekeeper,
    state: "done",
    status: "Chose 11 passages, chapters XI and XII",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("group", { name: /^Lorekeeper, done:/ })).toHaveAttribute(
      "data-cue",
      "clear",
    );
  },
};

/** Face up, cue off, badge "Stopped" in danger. Calm, not alarming. */
export const Failed: Story = {
  args: {
    role: QUILLBARROW_CREW.builder,
    state: "failed",
    status: "The game wouldn't start: the vault has no way in",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("crew-badge")).toHaveTextContent("Stopped");
    await expect(canvas.getByRole("group", { name: /^Builder, stopped:/ })).toHaveAttribute(
      "data-cue",
      "off",
    );
  },
};

/** Builder and Checks show done/total when the stage reports done/total. */
export const WithProgress: Story = {
  args: {
    role: QUILLBARROW_CREW.checks,
    state: "working",
    status: "Walking every path from the door to the throne",
    progress: { done: 3, total: 7, unit: "checks" },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("group", { name: /\. 3 of 7 checks$/ })).toBeVisible();
  },
};

/** A long status clamps to two lines with an ellipsis. */
export const LongStatus: Story = {
  args: {
    status:
      "Putting the cast where the book has them, with the clerk on the wharf between two Wardens and Silas Thorne in his orchard",
  },
};

function CalledDemo() {
  const [state, setState] = useState<CrewState>("waiting");
  const [status, setStatus] = useState("Starts when the cast is placed");
  return (
    <div className="flex flex-col gap-4">
      <CrewCard role={QUILLBARROW_CREW.writer} state={state} standby status={status} />
      <div className="flex gap-2">
        <button
          type="button"
          className="rounded-md border border-line bg-surface px-2 py-1 text-ui-sm text-text"
          onClick={() => {
            setState("working");
            setStatus("Writing Pell: dry, vain about his eyesight");
          }}
        >
          Call the Writer
        </button>
        <button
          type="button"
          className="rounded-md border border-line bg-surface px-2 py-1 text-ui-sm text-text"
          onClick={() => {
            setState("waiting");
            setStatus("Starts when the cast is placed");
          }}
        >
          Reset
        </button>
      </div>
    </div>
  );
}

/**
 * When a stage starts: the card turns over (600 ms rotateY), lifts with spring.settle from t+420, the cue snaps to go and
 * the status cross-fades. With reduced motion the card turns instantly and is not lifted.
 */
export const Called: Story = {
  render: () => <CalledDemo />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("group", { name: /^Writer, next up/ })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Call the Writer" }));
    const card = await canvas.findByRole("group", {
      name: "Writer, working: writing Pell: dry, vain about his eyesight",
    });
    await expect(card).toHaveAttribute("data-cue", "go");
    await expect(canvas.getByTestId("crew-card-graphic")).toHaveAttribute("data-face", "up");
    await waitFor(() => expect(canvas.getAllByTestId("crew-status")).toHaveLength(1));
  },
};

/** Tab reaches the card and it announces its state. */
export const Keyboard: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole("group", { name: /^Designer, working/ })).toHaveFocus();
  },
};

const MID_BUILD: { id: keyof typeof QUILLBARROW_CREW; state: CrewState; status: string }[] = [
  { id: "director", state: "done", status: "A stolen-storm mystery, played as Tamsin" },
  { id: "lorekeeper", state: "done", status: "Chose 11 passages, chapters XI and XII" },
  { id: "designer", state: "working", status: "Seating twelve stallholders on the green" },
  { id: "writer", state: "waiting", status: "Starts when the cast is placed" },
  { id: "builder", state: "waiting", status: "Assembles the playable game" },
  { id: "checks", state: "waiting", status: "Plays it through, checks it against the book" },
];

/** The crew strip as in the mockup: a list of six equal columns. */
export const Strip: Story = {
  parameters: { strip: true },
  render: () => {
    const standby = deriveStandby(MID_BUILD.map((m) => m.state));
    return (
      <ul aria-label="Crew" className="m-0 grid h-[112px] list-none grid-cols-6 gap-2 p-0">
        {MID_BUILD.map((m, i) => (
          <li key={m.id}>
            <CrewCard
              role={QUILLBARROW_CREW[m.id]}
              state={m.state}
              status={m.status}
              standby={standby[i]}
            />
          </li>
        ))}
      </ul>
    );
  },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("listitem")).toHaveLength(6);
    await expect(canvas.getByRole("group", { name: /^Writer, next up/ })).toBeVisible();
  },
};
