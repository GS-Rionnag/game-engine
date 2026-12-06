import type { Question } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useLayoutEffect, useRef, useState } from "react";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { CrowdStrip } from "./CrowdStrip";
import type { CrowdMember, CrowdStatus, StripState } from "./crowd-strip-model";
import { type QuestionAnswer, QuestionCard } from "./QuestionCard";

/* The Director's question card and the crowd status strip (Burrow spec section 6), prop-driven on a small stage.
   Real time by default; the play tests pass timeScale ~8 so the envelope lands quickly. */

const TONE: Question = {
  id: "tone",
  text: "How should it feel to play?",
  options: ["Light and playful", "Dry wit", "Gloomy"],
  default: "Dry wit",
};
const LENGTH: Question = {
  id: "length",
  text: "How long should a game last?",
  options: ["About five minutes", "About fifteen minutes", "As long as it takes"],
  default: "About fifteen minutes",
};
const LONG: Question = {
  id: "ending",

  options: [
    "Everything, laid out plainly in the final scene, with every clue pointing back to the evidence the player found along the way",

    "Nothing at all: end on the verdict and let the player argue about it afterwards",
  ],

};

interface QuestionDemoProps {
  questions: Question[];
  initialOpen?: boolean;
  initialMinimised?: boolean;
  timeScale?: number;
  onAnswer?: (answers: QuestionAnswer[]) => void;
  onMinimise?: () => void;
  onRestore?: () => void;
}

/** The card over a faux Burrow. The "hand" stands in for the Director's hand; the buttons behind show the app stays usable. */
function QuestionDemo({
  questions,
  initialOpen = true,
  initialMinimised = false,
  timeScale = 1,
  onAnswer,
  onMinimise,
  onRestore,
}: QuestionDemoProps) {
  const [open, setOpen] = useState(initialOpen);
  const [minimised, setMinimised] = useState(initialMinimised);
  const [sent, setSent] = useState<QuestionAnswer[] | null>(null);
  const [clicks, setClicks] = useState(0);
  const handRef = useRef<HTMLButtonElement>(null);
  const [from, setFrom] = useState<DOMRect | null>(null);
  useLayoutEffect(() => setFrom(handRef.current?.getBoundingClientRect() ?? null), []);

  return (
    <div className="relative h-[540px] w-[760px] max-w-full overflow-hidden rounded-xl border border-line-soft bg-canvas font-ui text-text">
      <div className="absolute inset-x-6 top-24 bottom-6 rounded-lg border border-line-soft bg-board p-4">
        <p className="m-0 font-text text-heading">The board</p>
        <p className="m-0 mt-1 text-ui-sm text-muted">
          Behind the card: dimmed, but still yours to use.
        </p>
        <button
          type="button"
          onClick={() => setClicks((c) => c + 1)}
          className="mt-3 min-h-8 rounded-md border border-line bg-surface px-3 text-ui"
        >
          Background button
        </button>
        <span data-testid="clicks" className="ml-3 text-ui-sm tabular-nums text-muted">
          clicked {clicks}
        </span>
        {sent ? (
          <output data-testid="sent" className="mt-4 block text-ui-sm text-muted">
            Sent: {sent.map((a) => `${a.questionId} → ${a.answer}`).join(" · ")}
          </output>
        ) : null}
      </div>
      <button
        ref={handRef}
        type="button"
        aria-label="Director's hand"
        onClick={() => {
          setSent(null);
          setOpen(true);
          setMinimised(false);
        }}
        className="absolute top-8 left-14 grid size-11 place-items-center rounded-full border border-line bg-surface-raised text-ui-sm shadow-2"
      >
        hand
      </button>
      {from ? (
        <QuestionCard
          questions={questions}
          from={from}
          open={open}
          minimised={minimised}
          timeScale={timeScale}
          onAnswer={(a) => {
            setSent(a);
            setOpen(false);
            onAnswer?.(a);
          }}
          onMinimise={() => {
            setMinimised(true);
            onMinimise?.();
          }}
          onRestore={() => {
            setMinimised(false);
            onRestore?.();
          }}
        />
      ) : null}
    </div>
  );
}

const meta = {
  title: "Burrow/Director/Question card and crowd strip",
  component: QuestionDemo,
  parameters: { layout: "centered" },
  args: {
    questions: [TONE],
    timeScale: 8,
    onAnswer: fn(),
    onMinimise: fn(),
    onRestore: fn(),
  },
} satisfies Meta<typeof QuestionDemo>;
export default meta;

type Story = StoryObj<typeof meta>;

/* ---------- question card ---------- */

/** One question: flies from the hand to the centre, the default is preselected and marked. */
export const CardOpen: Story = {
  args: { timeScale: 1 },
  play: async ({ canvas }) => {
    const dialog = await canvas.findByRole("dialog");
    await expect(dialog).toHaveAccessibleName("The Director has a question");
    await expect(canvas.getByRole("radio", { name: /Dry wit/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await waitFor(() => expect(canvas.getByText("Suggested")).toBeVisible());
  },
};

/** Two cards in one: Tab moves between them, Enter on a picked chip continues to the next. */
export const CardTwoQuestions: Story = {
  args: { questions: [TONE, LENGTH], timeScale: 1 },
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await expect(canvas.getAllByRole("radiogroup")).toHaveLength(2);
    await waitFor(() => expect(canvas.getByRole("button", { name: "Send answers" })).toBeVisible());
  },
};

/** Long option text wraps inside its chip instead of stretching the card. */
export const CardLongOptionText: Story = {
  args: { questions: [LONG], timeScale: 1 },
  play: async ({ canvas }) => {
    const dialog = await canvas.findByRole("dialog");
    await expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    for (const chip of canvas.getAllByRole("radio")) {
      await expect(chip.scrollWidth).toBeLessThanOrEqual(chip.clientWidth);
    }
  },
};

/** Set aside: the card has shrunk into the hand and a pulsing needs-you badge waits. Clicking it brings the card back. */
export const CardMinimised: Story = {
  args: { initialMinimised: true, timeScale: 1 },
  play: async ({ canvas, args }) => {
    const badge = await canvas.findByTestId("needs-you-badge");
    await expect(canvas.queryByRole("dialog")).toBeNull();
    await expect(badge).toHaveAttribute("data-pulse", "on");
    await userEvent.click(badge);
    await expect(args.onRestore).toHaveBeenCalledTimes(1);
    const dlg = await canvas.findByRole("dialog");
    await waitFor(() => expect(dlg).toBeVisible());
    await waitFor(() => expect(canvas.queryByTestId("needs-you-badge")).toBeNull());
  },
};

/** Sent: the card folds, an envelope flies back to the hand and the answer is on its way. */
export const CardAnswered: Story = {
  play: async ({ canvas, args }) => {
    await canvas.findByRole("dialog");
    await userEvent.click(canvas.getByRole("radio", { name: /Gloomy/ }));
    await userEvent.click(canvas.getByRole("button", { name: "Send answer" }));
    await expect(args.onAnswer).toHaveBeenCalledWith([{ questionId: "tone", answer: "Gloomy" }]);
    await waitFor(() => expect(canvas.queryByRole("dialog")).toBeNull());
    await expect(canvas.getByTestId("sent")).toHaveTextContent("tone → Gloomy");
  },
};

export const CardDark: Story = {
  args: { questions: [TONE, LENGTH], timeScale: 1 },
  globals: { theme: "dark" },
};

export const CardMinimisedDark: Story = {
  args: { initialMinimised: true, timeScale: 1 },
  globals: { theme: "dark" },
};

/** Reduced motion: the card crossfades in place (no flight), the badge is a static amber dot with no pulse loop. */
export const CardReducedMotion: Story = {
  args: { questions: [TONE, LENGTH] },
  globals: { reducedMotion: "on" },
  play: async ({ canvas, args }) => {
    const dlg = await canvas.findByRole("dialog");
    await waitFor(() => expect(dlg).toBeVisible());
    await userEvent.click(canvas.getByRole("button", { name: "Later" }));
    await expect(args.onMinimise).toHaveBeenCalledTimes(1);
    const badge = await canvas.findByTestId("needs-you-badge");
    await waitFor(() => expect(badge).toHaveAttribute("data-pulse", "off"));
    await expect(badge.querySelector(".ny-dot")).toHaveAttribute("data-pulse", "off");
  },
};

/** The backdrop dims but never blocks: the app behind keeps working while the card is open. */
export const BackgroundStaysInteractive: Story = {
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await userEvent.click(canvas.getByRole("button", { name: "Background button" }));
    await expect(canvas.getByTestId("clicks")).toHaveTextContent("clicked 1");
    await waitFor(() => expect(canvas.getByRole("dialog")).toBeVisible());
  },
};

/** Keyboard only: arrows move, Enter picks, Enter again continues to Send, Enter sends. */
export const KeyboardOnlyAnswer: Story = {
  play: async ({ canvas, args }) => {
    await canvas.findByRole("dialog");
    const dry = canvas.getByRole("radio", { name: /Dry wit/ });
    const gloomy = canvas.getByRole("radio", { name: /Gloomy/ });
    await waitFor(() => expect(dry).toHaveFocus());
    await userEvent.keyboard("{ArrowRight}");
    await expect(gloomy).toHaveFocus();
    await expect(gloomy).toHaveAttribute("aria-checked", "false");
    await userEvent.keyboard("{Enter}");
    await expect(gloomy).toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("{Enter}");
    await expect(canvas.getByRole("button", { name: "Send answer" })).toHaveFocus();
    await expect(args.onAnswer).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    await expect(args.onAnswer).toHaveBeenCalledTimes(1);
    await expect(args.onAnswer).toHaveBeenCalledWith([{ questionId: "tone", answer: "Gloomy" }]);
  },
};

/** Two questions by keyboard: Enter on the preselected default continues without changing it. */
export const KeyboardOnlyTwoQuestions: Story = {
  args: { questions: [TONE, LENGTH] },
  play: async ({ canvas, args }) => {
    await canvas.findByRole("dialog");
    await waitFor(() => expect(canvas.getByRole("radio", { name: /Dry wit/ })).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    await expect(canvas.getByRole("radio", { name: /About fifteen/ })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}{Enter}{Enter}{Enter}");
    await expect(args.onAnswer).toHaveBeenCalledWith([
      { questionId: "tone", answer: "Dry wit" },
      { questionId: "length", answer: "As long as it takes" },
    ]);
  },
};

/** Free text replaces the choice, and Ctrl+Enter sends from anywhere in the card. */
export const FreeTextAnswer: Story = {
  play: async ({ canvas, args }) => {
    await canvas.findByRole("dialog");

    await waitFor(() => expect(canvas.getByText(/sent instead of the choice/)).toBeVisible());
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect(args.onAnswer).toHaveBeenCalledWith([

    ]);
  },
};

/** Esc sets the card aside and gives focus back to where it was; the badge brings it back. */
export const EscMinimisesAndRestoresFocus: Story = {
  args: { initialOpen: false },
  play: async ({ canvas, args }) => {
    const hand = canvas.getByRole("button", { name: "Director's hand" });
    await userEvent.click(hand);
    const dialog = await canvas.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await userEvent.keyboard("{Escape}");
    await expect(args.onMinimise).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(hand).toHaveFocus());
    const badge = await canvas.findByTestId("needs-you-badge");
    await waitFor(() => expect(canvas.queryByRole("dialog")).toBeNull());
    await userEvent.click(badge);
    const again = await canvas.findByRole("dialog");
    await waitFor(() => expect(again.contains(document.activeElement)).toBe(true));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(hand).toHaveFocus());
  },
};

/** Tab wraps inside the card while it is open. */
export const TabStaysInsideTheCard: Story = {
  play: async ({ canvas }) => {
    const dialog = await canvas.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    for (let i = 0; i < 6; i++) {
      await userEvent.tab();
      await expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await userEvent.tab({ shift: true });
    await expect(dialog.contains(document.activeElement)).toBe(true);
  },
};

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
