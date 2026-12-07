import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRef, useState } from "react";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { QuoteCard, type QuoteCardHandle, type QuoteSpan } from ".";

// Chapter XI, as in the Red Thread mockup. Paragraphs are separated by a blank line.
const COURT =

const JURY =






function cite(text: string, phrase: string, span: Omit<QuoteSpan, "start" | "end">): QuoteSpan {
  const start = text.indexOf(phrase);
  if (start < 0) throw new Error(`"${phrase}" is not in the passage`);
  return { ...span, start, end: start + phrase.length };
}

const XI_SPANS: QuoteSpan[] = [

    id: "court",
    footnote: 1,
    usedFor: "the throne",
  }),


    footnote: 2,

  }),


    footnote: 3,

  }),


    footnote: 4,

  }),



    footnote: 6,

  }),
];

const XII_SPANS: QuoteSpan[] = [
  cite(CHAPTER_XII, CHAPTER_XII, { id: "sentence", footnote: 7, state: "untied" }),
];

const meta = {
  title: "Book/QuoteCard",
  component: QuoteCard,
  args: {
    chapter: 11,

    text: CHAPTER_XI,
    spans: XI_SPANS,
    onSpanActivate: fn(),
    onSpanHover: fn(),
  },
  decorators: [
    (Story) => (
      // The book pane: 318 px wide at the 1280 baseline, on the pane surface.
      <div className="w-[318px] rounded-lg border border-line-soft bg-surface px-5 pt-[18px] pb-5">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof QuoteCard>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Every cited span tied: thread wash, footnote numeral in thread colour. */
export const Tied: Story = {
  play: async ({ canvas }) => {
    await expect(

    ).toBeVisible();
    const jury = canvas.getByRole("button", {

    });
    await expect(jury).toHaveAttribute("data-state", "tied");
    await expect(jury).toHaveAttribute("data-footnote", "5");
  },
};

/** Chosen but not used yet: dashed underline, no wash, muted numeral. Listed last in the pane. */
export const Untied: Story = {
  args: {
    chapter: 12,
    chapterTitle: undefined,
    heading: "compact",
    text: CHAPTER_XII,
    spans: XII_SPANS,
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Chapter XII" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: /not used yet/ })).toHaveAttribute(
      "data-state",
      "untied",
    );
  },
};

/** Hovered (from the board or the pointer): a thread-colour rule under the span; its threads go to 1. */
export const Hovered: Story = {
  args: { hoveredSpanId: "jury" },
  play: async ({ canvas }) => {

      "data-hovered",
      "true",
    );
  },
};

/** A canon issue: warning underline on the span, and the problem in words with an icon below. */
export const Issue: Story = {
  args: {
    text: JURY,

    spans: [

        id: "jury",
        footnote: 5,
        state: "issue",


      }),
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: /canon issue/ })).toHaveAttribute(
      "data-state",
      "issue",
    );
    await expect(canvas.getByTestId("quote-issue")).toHaveTextContent(/eleven seats/);
  },
};

/** Enter on a span asks the board to focus its element; hovering reports the span for thread isolation. */
export const KeyboardActivate: Story = {
  play: async ({ args, canvas }) => {
    await userEvent.tab();
    const first = canvas.getByRole("button", { name: /footnote 1/ });
    await expect(first).toHaveFocus();
    await expect(args.onSpanHover).toHaveBeenLastCalledWith("court");
    await userEvent.keyboard("{Enter}");
    await expect(args.onSpanActivate).toHaveBeenCalledWith("court");
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: /footnote 2/ })).toHaveFocus();
  },
};

function TyingDemo() {
  const [tied, setTied] = useState(0);
  const spans = XI_SPANS.map(
    (s, i) => ({ ...s, state: i < tied ? "tied" : "untied" }) as QuoteSpan,
  );
  return (
    <div className="flex flex-col gap-4">

      <button
        type="button"
        className="self-start rounded-md border border-line bg-surface-raised px-2 py-1 font-ui text-ui-sm text-text"
        onClick={() => setTied((n) => (n >= spans.length ? 0 : n + 1))}
      >
        Tie the next quote
      </button>
    </div>
  );
}

/** A quote gets tied to the page: the wash sweeps left to right (450 ms) and the numeral turns thread colour. */
export const Tying: Story = {
  render: () => <TyingDemo />,
  play: async ({ canvasElement, canvas }) => {
    const court = () => canvasElement.querySelector('[data-quote-span="court"]');
    await expect(court()).toHaveAttribute("data-state", "untied");
    await userEvent.click(canvas.getByRole("button", { name: "Tie the next quote" }));
    await waitFor(() => expect(court()).toHaveAttribute("data-state", "tied"));
  },
};

function AnchorDemo() {
  const card = useRef<QuoteCardHandle>(null);
  const [out, setOut] = useState("");
  return (
    <div className="flex flex-col gap-4">
      <QuoteCard
        ref={card}
        chapter={11}

        text={CHAPTER_XI}
        spans={XI_SPANS}
      />
      <button
        type="button"
        className="self-start rounded-md border border-line bg-surface-raised px-2 py-1 font-ui text-ui-sm text-text"
        onClick={() => {

          const missing = card.current?.getAnchorRect("nope");
          setOut(
            r
              ? `${Math.round(r.width)}x${Math.round(r.height)} missing=${String(missing)}`
              : "none",
          );
        }}
      >

      </button>
      <output className="font-ui text-ui-sm text-muted">{out}</output>
    </div>
  );
}

/** Threads attach through `ref.getAnchorRect(spanId)`: the last line box of the cited span. */
export const AnchorApi: Story = {
  render: () => <AnchorDemo />,
  play: async ({ canvas, canvasElement }) => {

    const text = canvasElement.querySelector("output")?.textContent ?? "";
    await expect(text).toMatch(/^\d+x\d+ missing=null$/);
    await expect(Number(text.split("x")[0])).toBeGreaterThan(0);
    const anchors = canvasElement.querySelectorAll('[data-quote-span][data-last="true"]');
    await expect(anchors).toHaveLength(XI_SPANS.length);
  },
};

/** The book pane composition from the mockup: chosen passages grouped by chapter, untied picks last. */
export const BookPane: Story = {
  decorators: [
    (Story) => (
      <section aria-label="Passages the Lorekeeper chose" className="-mt-0.5">
        <h2 className="mb-1 font-ui text-ui-sm font-medium text-muted">Chosen by the Lorekeeper</h2>
        <Story />
      </section>
    ),
  ],
  render: (args) => (
    <>
      <QuoteCard {...args} />
      <div className="mt-[18px] border-t border-line-soft pt-3.5">
        <QuoteCard
          {...args}
          chapter={12}
          chapterTitle={undefined}
          heading="compact"
          text={CHAPTER_XII}
          spans={XII_SPANS}
        />
      </div>
    </>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("article")).toHaveLength(2);
  },
};
