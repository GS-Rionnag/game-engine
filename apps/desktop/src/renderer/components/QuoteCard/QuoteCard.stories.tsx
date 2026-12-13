import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRef, useState } from "react";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { QuoteCard, type QuoteCardHandle, type QuoteSpan } from ".";

// Chapter I of the Quillbarrow book (worlds/quillbarrow/sources/book.txt). Paragraphs are separated by a blank line.
const VAULT =
  "Every child in Quillbarrow knew the story. Sixty summers ago, in the wet year, old Master Cloudwright Ashby had climbed the tower with a copper jar and a cork the size of a fist, and he had caught the last storm of autumn before it could blow itself out over the lowlands. The jar had sat in the Weather Vault ever since, under three locks and the iron Gale-Key, waiting for the year the hill would need it.";
const ORRIN =
  "“The vault was never meant to be empty,” said Orrin Ashby, and for the first time in forty years his hands shook.";
const CLOUD =
  "Inside, on the stone shelf where the copper jar had stood, there was nothing but a ring of dust and a single grey feather of cloud, curling slowly in the still air like smoke that had forgotten which way to go.";
const CHAPTER_I = [VAULT, ORRIN, CLOUD].join("\n\n");
const CHAPTER_VI = "The storm came out grey and furious and enormous.";

function cite(text: string, phrase: string, span: Omit<QuoteSpan, "start" | "end">): QuoteSpan {
  const start = text.indexOf(phrase);
  if (start < 0) throw new Error(`"${phrase}" is not in the passage`);
  return { ...span, start, end: start + phrase.length };
}

const I_SPANS: QuoteSpan[] = [
  cite(CHAPTER_I, "old Master Cloudwright Ashby had climbed the tower", {
    id: "tower",
    footnote: 1,
    usedFor: "the tower",
  }),
  cite(CHAPTER_I, "a copper jar and a cork the size of a fist", {
    id: "jar",
    footnote: 2,
    usedFor: "the jar",
  }),
  cite(CHAPTER_I, "sat in the Weather Vault", {
    id: "vault",
    footnote: 3,
    usedFor: "the vault",
  }),
  cite(CHAPTER_I, "the iron Gale-Key", {
    id: "key",
    footnote: 4,
    usedFor: "the Gale-Key",
  }),
  cite(CHAPTER_I, "The vault was never meant to be empty", {
    id: "empty",
    footnote: 5,
    usedFor: "the empty vault",
  }),
  cite(CHAPTER_I, "a single grey feather of cloud", {
    id: "cloud",
    footnote: 6,
    usedFor: "the cloud",
  }),
];

const VI_SPANS: QuoteSpan[] = [
  cite(CHAPTER_VI, CHAPTER_VI, { id: "storm", footnote: 7, state: "untied" }),
];

const meta = {
  title: "Book/QuoteCard",
  component: QuoteCard,
  args: {
    chapter: 1,
    chapterTitle: "The Empty Vault",
    text: CHAPTER_I,
    spans: I_SPANS,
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
    await expect(canvas.getByRole("heading", { name: "Chapter I, The Empty Vault" })).toBeVisible();
    const empty = canvas.getByRole("button", {
      name: /never meant to be empty \(footnote 5, used for the empty vault\)/,
    });
    await expect(empty).toHaveAttribute("data-state", "tied");
    await expect(empty).toHaveAttribute("data-footnote", "5");
  },
};

/** Chosen but not used yet: dashed underline, no wash, muted numeral. Listed last in the pane. */
export const Untied: Story = {
  args: {
    chapter: 6,
    chapterTitle: undefined,
    heading: "compact",
    text: CHAPTER_VI,
    spans: VI_SPANS,
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Chapter VI" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: /not used yet/ })).toHaveAttribute(
      "data-state",
      "untied",
    );
  },
};

/** Hovered (from the board or the pointer): a thread-colour rule under the span; its threads go to 1. */
export const Hovered: Story = {
  args: { hoveredSpanId: "empty" },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", { name: /meant to be empty \(footnote 5/ }),
    ).toHaveAttribute("data-hovered", "true");
  },
};

/** A canon issue: warning underline on the span, and the problem in words with an icon below. */
export const Issue: Story = {
  args: {
    text: ORRIN,
    chapterTitle: "The Empty Vault",
    spans: [
      cite(ORRIN, "The vault was never meant to be empty", {
        id: "empty",
        footnote: 5,
        state: "issue",
        usedFor: "the empty vault",
        issue: "The board shows two locks on the vault; the book says three.",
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
    await expect(args.onSpanHover).toHaveBeenLastCalledWith("tower");
    await userEvent.keyboard("{Enter}");
    await expect(args.onSpanActivate).toHaveBeenCalledWith("tower");
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: /footnote 2/ })).toHaveFocus();
  },
};

function TyingDemo() {
  const [tied, setTied] = useState(0);
  const spans = I_SPANS.map((s, i) => ({ ...s, state: i < tied ? "tied" : "untied" }) as QuoteSpan);
  return (
    <div className="flex flex-col gap-4">
      <QuoteCard chapter={1} chapterTitle="The Empty Vault" text={CHAPTER_I} spans={spans} />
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
    const tower = () => canvasElement.querySelector('[data-quote-span="tower"]');
    await expect(tower()).toHaveAttribute("data-state", "untied");
    await userEvent.click(canvas.getByRole("button", { name: "Tie the next quote" }));
    await waitFor(() => expect(tower()).toHaveAttribute("data-state", "tied"));
  },
};

function AnchorDemo() {
  const card = useRef<QuoteCardHandle>(null);
  const [out, setOut] = useState("");
  return (
    <div className="flex flex-col gap-4">
      <QuoteCard
        ref={card}
        chapter={1}
        chapterTitle="The Empty Vault"
        text={CHAPTER_I}
        spans={I_SPANS}
      />
      <button
        type="button"
        className="self-start rounded-md border border-line bg-surface-raised px-2 py-1 font-ui text-ui-sm text-text"
        onClick={() => {
          const r = card.current?.getAnchorRect("jar");
          const missing = card.current?.getAnchorRect("nope");
          setOut(
            r
              ? `${Math.round(r.width)}x${Math.round(r.height)} missing=${String(missing)}`
              : "none",
          );
        }}
      >
        Measure the jar
      </button>
      <output className="font-ui text-ui-sm text-muted">{out}</output>
    </div>
  );
}

/** Threads attach through `ref.getAnchorRect(spanId)`: the last line box of the cited span. */
export const AnchorApi: Story = {
  render: () => <AnchorDemo />,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Measure the jar" }));
    const text = canvasElement.querySelector("output")?.textContent ?? "";
    await expect(text).toMatch(/^\d+x\d+ missing=null$/);
    await expect(Number(text.split("x")[0])).toBeGreaterThan(0);
    const anchors = canvasElement.querySelectorAll('[data-quote-span][data-last="true"]');
    await expect(anchors).toHaveLength(I_SPANS.length);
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
          chapter={6}
          chapterTitle={undefined}
          heading="compact"
          text={CHAPTER_VI}
          spans={VI_SPANS}
        />
      </div>
    </>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("article")).toHaveLength(2);
  },
};
