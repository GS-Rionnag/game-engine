import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useRef, useState } from "react";
import { expect, waitFor } from "storybook/test";
import { Button } from "../Button";
import { LatestPill } from "./LatestPill";
import { TypeOn } from "./TypeOn";
import { useSpringAutoScroll } from "./useSpringAutoScroll";

const meta = {
  title: "Primitives/Motion",
  component: TypeOn,
  parameters: { layout: "padded" },
} satisfies Meta<typeof TypeOn>;
export default meta;

type Story = StoryObj<typeof meta>;

// ---------------------------------------------------------------------------------------------------------------
// A scripted timeline stands in for the engine's `order.progress` batches (~50 ms) and `order.completed`.

interface Step {
  /** ms after the run starts. */
  at: number;
  text: string;
  provisional: boolean;
}

const CHUNK_MS = 50;

/** `full` arriving at `cps` in 50 ms batches from `startAt`; the last batch clears `provisional` when `final`. */
function streamSteps(full: string, cps: number, startAt = 0, final = true): Step[] {
  const per = Math.max(1, Math.round((cps * CHUNK_MS) / 1000));
  const steps: Step[] = [];
  for (let n = per, i = 0; ; n += per, i++) {
    const end = Math.min(full.length, n);
    const last = end === full.length;
    steps.push({
      at: startAt + i * CHUNK_MS,
      text: full.slice(0, end),
      provisional: !(last && final),
    });
    if (last) return steps;
  }
}

const endOf = (steps: Step[]) => steps[steps.length - 1]?.at ?? 0;

function useScript(steps: Step[], runKey: number) {
  const [current, setCurrent] = useState({ text: "", provisional: true });
  const stepsRef = useRef(steps);
  stepsRef.current = steps;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a replay restarts the script on purpose
  useEffect(() => {
    setCurrent({ text: "", provisional: true });
    const timers = stepsRef.current.map((s) =>
      setTimeout(() => setCurrent({ text: s.text, provisional: s.provisional }), s.at),
    );
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, [runKey]);
  return current;
}

const STORY_FAST =
  "The innkeeper hesitates, then slides the key across the counter. Room four, at the top of the stairs. " +
  "Mind the third step: it complains. Breakfast is whenever the hens are in the mood, and the bell by the door " +
  "only works if you ask it nicely. If the lamp in the window is out, the cellar is closed for the night.";
const STORY_SLOW = "A pause, a long breath, and then a single word: stay.";
const PROVISIONAL =
  "The innkeeper hesitates, then slides the key across the counter and nods toward the stairs.";
const VALIDATED =
  "The innkeeper hesitates, then slides a rusted key across the oak counter and nods toward the narrow stairs.";
const ATTEMPT_ONE = "Attempt one drifts off-topic about the harbour and the price of salt, then";
const ATTEMPT_TWO =
  "The second try is on the mark: the innkeeper hesitates, then slides the key across the counter.";

const typedText = (root: HTMLElement) =>
  root.querySelector<HTMLElement>('[data-testid="type-on-text"]')?.textContent ?? "";

interface DemoProps {
  steps: Step[];
  caption: string;
  cps?: number;
}

function Demo({ steps, caption, cps }: DemoProps) {
  const [run, setRun] = useState(0);
  const { text, provisional } = useScript(steps, run);
  return (
    <figure className="m-0 flex w-[34rem] max-w-full flex-col gap-3">
      <figcaption className="text-ui-sm text-muted">{caption}</figcaption>
      <p
        data-testid="demo"
        className="m-0 min-h-[7.5rem] rounded-md border border-line-soft bg-surface p-4 font-serif text-[15px] leading-relaxed text-text"
      >
        <TypeOn text={text} provisional={provisional} cps={cps} />
      </p>
      <div>
        <Button size="sm" onClick={() => setRun((n) => n + 1)}>
          Replay
        </Button>
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// TypeOn

/** A fast live stream (~450 chars/s): the typing speeds up so it never trails by more than about half a second. */
export const FastStream: Story = {
  args: { text: "" },
  render: () => (
    <Demo steps={streamSteps(STORY_FAST, 450)} caption="Fast stream, 450 characters per second" />
  ),
  play: async ({ canvas }) => {
    const demo = await canvas.findByTestId("demo");
    await waitFor(() => expect(typedText(demo)).toBe(STORY_FAST), { timeout: 8000 });
    await waitFor(() =>
      expect(canvas.getByTestId("type-on-caret")).toHaveAttribute("data-visible", "false"),
    );
    await expect(canvas.getByTestId("type-on")).toHaveAttribute("aria-busy", "false");
  },
};

/** A slow stream (slower than the base rate): it types as the words arrive and never runs dry-and-jumps. */
export const SlowStream: Story = {
  args: { text: "" },
  render: () => (
    <Demo steps={streamSteps(STORY_SLOW, 14)} caption="Slow stream, 14 characters per second" />
  ),
  play: async ({ canvas }) => {
    const demo = await canvas.findByTestId("demo");
    await waitFor(() => expect(typedText(demo)).toBe(STORY_SLOW), { timeout: 9000 });
  },
};

/** The validated output replaces the live text: the shared prefix stays put and only the rest is typed. */
export const Reconciliation: Story = {
  args: { text: "" },
  render: () => {
    const stream = streamSteps(PROVISIONAL, 300, 0, false);
    const steps = [...stream, { at: endOf(stream) + 700, text: VALIDATED, provisional: false }];
    return (
      <Demo steps={steps} caption="Provisional stream, then reconciled to the validated output" />
    );
  },
  play: async ({ canvas }) => {
    const demo = await canvas.findByTestId("demo");
    await waitFor(() => expect(typedText(demo)).toBe(VALIDATED), { timeout: 9000 });
    await expect(canvas.getByTestId("type-on-caret")).toHaveAttribute("data-visible", "false");
  },
};

/** The CLI retried: the stream restarts from nothing. The old text clears and the new one types, with no flash. */
export const RetryRestart: Story = {
  args: { text: "" },
  render: () => {
    const first = streamSteps(ATTEMPT_ONE, 120, 0, false);
    const restart = streamSteps(ATTEMPT_TWO, 120, endOf(first) + 600, true);
    const steps = [...first, { at: endOf(first) + 450, text: "", provisional: true }, ...restart];
    return <Demo steps={steps} caption="Attempt one is abandoned and the stream starts over" />;
  },
  play: async ({ canvas }) => {
    const demo = await canvas.findByTestId("demo");
    await waitFor(() => expect(typedText(demo)).toBe(ATTEMPT_TWO), { timeout: 9000 });
  },
};

/** Reduced motion: the text appears instantly as it arrives and the caret holds still (no blink). */
export const ReducedMotion: Story = {
  args: { text: "" },
  globals: { reducedMotion: "on" },
  render: () => {
    const stream = streamSteps(STORY_SLOW, 40, 0, false);
    const steps = [...stream, { at: endOf(stream) + 500, text: STORY_SLOW, provisional: false }];
    return <Demo steps={steps} caption="Reduced motion: instant reveal, still caret" />;
  },
  play: async ({ canvas }) => {
    const demo = await canvas.findByTestId("demo");
    const caret = canvas.getByTestId("type-on-caret");
    // Provisional: the caret is up but never animates.
    await waitFor(() => expect(caret).toHaveAttribute("data-visible", "true"));
    await expect(caret.getAnimations()).toHaveLength(0);
    await waitFor(() => expect(typedText(demo)).toBe(STORY_SLOW), { timeout: 4000 });
    await waitFor(() => expect(caret).toHaveAttribute("data-visible", "false"));
  },
};

/** Twenty live instances at once, as in a busy Burrow (this is the frame-cost scenario). */
export const TwentyInstances: Story = {
  args: { text: "" },
  render: () => (
    <div className="grid w-[56rem] max-w-full grid-cols-2 gap-3" data-testid="twenty">
      {Array.from({ length: 20 }, (_, i) => (
        <Demo
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of twenty
          key={i}
          steps={streamSteps(`${i + 1}. ${STORY_FAST}`, 150 + i * 20)}
          caption={`Bot ${i + 1}`}
        />
      ))}
    </div>
  ),
  play: async ({ canvas }) => {
    const demos = await canvas.findAllByTestId("demo");
    await expect(demos).toHaveLength(20);
    await waitFor(
      () => {
        demos.forEach((el, i) => {
          expect(typedText(el)).toBe(`${i + 1}. ${STORY_FAST}`);
        });
      },
      { timeout: 12000 },
    );
  },
};

// ---------------------------------------------------------------------------------------------------------------
// useSpringAutoScroll + LatestPill

const LOG_LINES = 30;
const distanceFromBottom = (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop;

function GrowingLog() {
  const [lines, setLines] = useState(2);
  const logRef = useRef<HTMLDivElement>(null);
  const { atBottom, scrollToLatest } = useSpringAutoScroll(logRef, { deps: [lines] });
  useEffect(() => {
    if (lines >= LOG_LINES) return;
    const t = setTimeout(() => setLines((n) => n + 1), 180);
    return () => clearTimeout(t);
  }, [lines]);
  return (
    <div className="relative w-[26rem] max-w-full">
      <div
        ref={logRef}
        role="log"
        aria-label="Bot activity"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be keyboard reachable
        tabIndex={0}
        className="h-48 overflow-y-auto rounded-md border border-line-soft bg-surface p-3 text-ui text-text focus-visible:outline-2 focus-visible:outline-focus"
      >
        {Array.from({ length: lines }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: an append-only log
          <p key={i} data-testid="log-line" className="m-0 py-1">
            <span className="text-faint">{String(i + 1).padStart(2, "0")}</span> Builder placed a
            prop on the shelf
          </p>
        ))}
      </div>
      <LatestPill visible={!atBottom} onClick={scrollToLatest} />
    </div>
  );
}

/** A log that keeps growing. Scroll up and it stops following and the pill appears; the pill springs back. */
export const AutoScrollLog: Story = {
  args: { text: "" },
  render: () => <GrowingLog />,
  play: async ({ canvas, userEvent }) => {
    const log = await canvas.findByRole("log");
    await waitFor(
      () => expect(canvas.getAllByTestId("log-line").length).toBeGreaterThanOrEqual(14),
      { timeout: 6000 },
    );
    // Following: a line lands every 180 ms and the spring takes ~350 ms, so it trails by about a line, never more.
    await waitFor(() => expect(distanceFromBottom(log)).toBeLessThan(60));
    await expect(canvas.queryByRole("button", { name: /latest/i })).toBeNull();

    // The reader scrolls up (wheel intent, then the scroll itself).
    log.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
    log.scrollTop = 0;
    const pill = await canvas.findByRole("button", { name: /latest/i });
    await waitFor(() => expect(pill).toBeVisible()); // fades in over `ui`

    // New lines keep arriving but the view stays where the reader put it.
    await waitFor(() => expect(canvas.getAllByTestId("log-line")).toHaveLength(LOG_LINES), {
      timeout: 10000,
    });
    await expect(log.scrollTop).toBeLessThan(4);

    await userEvent.click(pill);
    await waitFor(() => expect(distanceFromBottom(log)).toBeLessThanOrEqual(2), { timeout: 4000 });
    await waitFor(() => expect(canvas.queryByRole("button", { name: /latest/i })).toBeNull());
  },
};

/** Reduced motion: the same behaviour, but "latest" is an instant jump and the pill only fades. */
export const AutoScrollReducedMotion: Story = {
  args: { text: "" },
  globals: { reducedMotion: "on" },
  render: () => <GrowingLog />,
  play: async ({ canvas, userEvent }) => {
    const log = await canvas.findByRole("log");
    await waitFor(
      () => expect(canvas.getAllByTestId("log-line").length).toBeGreaterThanOrEqual(14),
      { timeout: 6000 },
    );
    log.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
    log.scrollTop = 0;
    const pill = await canvas.findByRole("button", { name: /latest/i });
    await userEvent.click(pill);
    await waitFor(() => expect(distanceFromBottom(log)).toBeLessThanOrEqual(2), { timeout: 1000 });
  },
};

const BUBBLE_TEXT = `${STORY_FAST} ${STORY_FAST}`;

function StreamingBubble() {
  const steps = useRef(streamSteps(BUBBLE_TEXT, 200)).current;
  const { text, provisional } = useScript(steps, 0);
  const ref = useRef<HTMLDivElement>(null);
  const { atBottom, scrollToLatest } = useSpringAutoScroll(ref);
  return (
    <div className="relative w-[22rem] max-w-full">
      <div
        ref={ref}
        role="log"
        aria-label="Live bubble"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be keyboard reachable
        tabIndex={0}
        className="h-40 overflow-y-auto rounded-md border border-line-soft bg-surface p-3 text-ui leading-relaxed text-text"
      >
        <p className="m-0" data-testid="bubble">
          <TypeOn text={text} provisional={provisional} />
        </p>
      </div>
      <LatestPill visible={!atBottom} onClick={scrollToLatest} />
    </div>
  );
}

/** Growth inside one child (a bubble that types as it streams) is followed with no `deps` bump from the caller. */
export const FollowsTypingBubble: Story = {
  args: { text: "" },
  render: () => <StreamingBubble />,
  play: async ({ canvas }) => {
    const log = await canvas.findByRole("log");
    const bubble = await canvas.findByTestId("bubble");
    await waitFor(() => expect(typedText(bubble)).toBe(BUBBLE_TEXT), { timeout: 12000 });
    await waitFor(() => expect(log.scrollHeight).toBeGreaterThan(log.clientHeight));
    await waitFor(() => expect(distanceFromBottom(log)).toBeLessThanOrEqual(2), { timeout: 3000 });
    await expect(canvas.queryByRole("button", { name: /latest/i })).toBeNull();
  },
};
