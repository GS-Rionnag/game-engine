import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { CrowdStrip } from "./CrowdStrip";
import type { CrowdMember, CrowdStatus, StripState } from "./crowd-strip-model";

/* The crowd status strip (Burrow spec section 6), prop-driven on a small stage. The question round itself is the
   board's round card now (studio/RoundCard, R5); the legacy question card is gone. */

/* ---------- crowd strip ---------- */

const crew = (status: CrowdStatus, n: number, waitReason?: CrowdMember["waitReason"]) =>
  Array.from({ length: n }, (): CrowdMember => ({ status, ...(waitReason ? { waitReason } : {}) }));

const MIXED: CrowdMember[] = [
  ...crew("needs-you", 1),
  ...crew("working", 4),
  ...crew("queued", 3, "quota"),
  ...crew("sleeping", 3),
  ...crew("idle", 2),
];

const onHighlight = fn();

function StripDemo({
  members,
  mirrorTitle = false,
  startHighlighted = null,
}: {
  members: CrowdMember[];
  mirrorTitle?: boolean;
  startHighlighted?: StripState | null;
}) {
  const [highlighted, setHighlighted] = useState<StripState | null>(startHighlighted);
  const [now, setNow] = useState(members);
  return (
    <div className="flex w-[560px] max-w-full flex-col gap-3 rounded-xl border border-line-soft bg-canvas p-4 text-text">
      <div className="flex h-9 w-fit items-center rounded-full border border-line bg-surface-raised px-4 font-ui text-ui shadow-1">
        Director: Casting the cast…
      </div>
      <CrowdStrip
        members={now}
        highlighted={highlighted}
        mirrorTitle={mirrorTitle}
        onHighlight={(s) => {
          onHighlight(s);
          setHighlighted(s);
        }}
      />
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() =>
            setNow((m) => [...m.filter((x) => x.status !== "needs-you"), ...crew("working", 1)])
          }
          className="min-h-7 rounded-sm border border-line bg-surface px-2 text-ui-sm"
        >
          Answer the question
        </button>
        <button
          type="button"
          onClick={() => setNow((m) => [...m, ...crew("needs-you", 1)])}
          className="min-h-7 rounded-sm border border-line bg-surface px-2 text-ui-sm"
        >
          Ask another
        </button>
      </div>
    </div>
  );
}

const meta = {
  title: "Burrow/Director/Crowd strip",
  component: StripDemo,
  parameters: { layout: "centered" },
  args: { members: [] },
} satisfies Meta<typeof StripDemo>;
export default meta;

type Story = StoryObj<typeof meta>;

/** "waiting on you 1 · working 4 · queued 3 (quota) · napping 5": needs-you first, the only amber in the strip. */
export const StripMixed: Story = {
  render: () => <StripDemo members={MIXED} />,
  play: async ({ canvas }) => {
    const items = segmentLabels(canvas.getByRole("navigation", { name: "Crowd status" }));
    await expect(items).toEqual(["1 waiting on you", "4 working", "3 queued (quota)", "5 napping"]);
  },
};

export const StripNobodyWaiting: Story = {
  render: () => (
    <StripDemo
      members={[...crew("working", 6), ...crew("queued", 2, "memory"), ...crew("idle", 1)]}
    />
  ),
};

export const StripCrewFull: Story = {
  render: () => (
    <StripDemo
      members={[...crew("working", 4), ...crew("queued", 2, "crew"), ...crew("sleeping", 2)]}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "2 queued (crew full)" })).toBeVisible();
  },
};

export const StripLargeCrew: Story = {
  render: () => (
    <StripDemo
      members={[
        ...crew("needs-you", 2),
        ...crew("working", 9),
        ...crew("queued", 6, "dependency"),
        ...crew("sleeping", 3),
      ]}
    />
  ),
};

export const StripAllNapping: Story = {
  render: () => <StripDemo members={[...crew("sleeping", 8)]} />,
};

export const StripHighlighted: Story = {
  render: () => <StripDemo members={MIXED} startHighlighted="queued" />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: /queued/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  },
};

export const StripDark: Story = {
  render: () => <StripDemo members={MIXED} startHighlighted="needs-you" />,
  globals: { theme: "dark" },
};

/** Reduced motion: the needs-you dot is static amber (no pulse loop), counts change without sliding. */
export const StripReducedMotion: Story = {
  render: () => <StripDemo members={MIXED} />,
  globals: { reducedMotion: "on" },
  play: async ({ canvas }) => {
    const dot = canvas
      .getByRole("button", { name: /waiting on you/ })
      .querySelector<HTMLElement>(".ny-dot");
    await waitFor(() => expect(dot).toHaveAttribute("data-pulse", "off"));
  },
};

/** Clicking a count highlights those bots; clicking it again clears the highlight. */
export const StripClickHighlights: Story = {
  render: () => <StripDemo members={MIXED} />,
  play: async ({ canvas }) => {
    onHighlight.mockClear();
    const queued = canvas.getByRole("button", { name: "3 queued (quota)" });
    await userEvent.click(queued);
    await expect(onHighlight).toHaveBeenLastCalledWith("queued");
    await expect(queued).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(canvas.getByRole("button", { name: "1 waiting on you" }));
    await expect(onHighlight).toHaveBeenLastCalledWith("needs-you");
    await expect(queued).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(canvas.getByRole("button", { name: "1 waiting on you" }));
    await expect(onHighlight).toHaveBeenLastCalledWith(null);
  },
};

/** The count follows the crew, and the window title mirrors "N waiting on you" while it is above zero. */
export const StripMirrorsWindowTitle: Story = {
  render: () => <StripDemo members={MIXED} mirrorTitle />,
  play: async ({ canvas }) => {
    await waitFor(() => expect(document.title).toMatch(/^1 waiting on you/));
    await userEvent.click(canvas.getByRole("button", { name: "Ask another" }));
    await waitFor(() => expect(document.title).toMatch(/^2 waiting on you/));
    await userEvent.click(canvas.getByRole("button", { name: "Answer the question" }));
    await userEvent.click(canvas.getByRole("button", { name: "Answer the question" }));
    await waitFor(() => expect(document.title).not.toMatch(/waiting on you/));
  },
};

/** The strip's segments as screen readers hear them, in order. */
function segmentLabels(nav: HTMLElement): string[] {
  return Array.from(nav.querySelectorAll("button")).map((b) => b.getAttribute("aria-label") ?? "");
}
