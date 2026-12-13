import type { BotType, EngineEvent } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useMemo } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import fixture from "../../../../test/fixtures/studio-events.jsonl?raw";
import { Burrow } from "./Burrow";
import type { BurrowEventSource } from "./burrow-pump";
import { checkBurrowLayout } from "./layout-check";
import { createReplay, studioScript } from "./replay";

/* The Burrow playing the scripted studio build (test/fixtures/studio-events.jsonl: a synthetic world, never
   the bundled worlds/quillbarrow/data), enriched with the Dots' commentary, one ask between two Dots and a critics' round. Stories jump
   into the build (`startAtSeq`) and may freeze it (`stopAtSeq`) so a moment can be looked at and captured. */

const SCRIPT = studioScript(fixture);

/** Moments of the script (seqs of the enriched script; see `studioScript`). */
const MOMENTS = {
  /** Coder, scribe, artist and sound at work round the brief; the second coder queued behind the first. */
  midBuild: 57,
  /** The test build fails: the Builder is hired and gets its order. */
  builderHired: 95,
  /** The critics have filed and voted; the inspector is at work. */
  playTest: 136,
  /** A brief revision waits for the customer's OK: the Director needs you, the chat holds messages. */
  briefWaiting: 138,
  /** The designer and the builder are done: they celebrate and fly home into the Director. */
  homecoming: 148,
} as const;

interface Args {
  width: number;
  height: number;
  /** Jump to this seq at once. */
  startAtSeq: number;
  /** Freeze after this seq (-1: play to the end). */
  stopAtSeq: number;
  speed: number;
}

function Stage({ width, height, startAtSeq, stopAtSeq, speed }: Args) {
  // One replay per mount: a new `events` function would restart the stream.
  const events = useMemo(
    () =>
      createReplay(SCRIPT, {
        speed,
        startAtSeq,
        ...(stopAtSeq >= 0 ? { stopAtSeq } : {}),
      }),
    [speed, startAtSeq, stopAtSeq],
  );
  return (
    <div style={{ width, height }} className="overflow-hidden">
      <Burrow
        events={events}
        worldName="Sample world"
        onSendMessage={fn()}
        onPause={fn()}
        onResume={fn()}
        onStop={fn()}
        onRedo={fn()}
        onPlay={fn()}
      />
    </div>
  );
}

const meta = {
  title: "Screens/Burrow",
  component: Stage,
  parameters: { layout: "fullscreen" },
  args: { width: 1280, height: 800, startAtSeq: 0, stopAtSeq: -1, speed: 3 },
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The whole scripted build, from the first question round to Play (about a minute at speed 3). */
export const Live: Story = {};

type Play = NonNullable<Story["play"]>;
const SMALL = { width: 1100, height: 720 };
const dark = { theme: "dark" };

/**
 * The layout check (layout-check.ts): retried until the moment has settled (Dots walked to their spots, the board
 * glided into place), then it fails with every overlap, crossed divider or misaligned rail line it still finds.
 */
const tidy: Play = async ({ canvasElement }) => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // Settled: no Dot still hatching or leaving, then time for the walk to its spot and the board's glide.
  await waitFor(
    () =>
      expect(
        canvasElement.querySelectorAll(
          ".ce-dots__hit:is([data-state=hatching],[data-state=retiring],[data-state=done])",
        ),
      ).toHaveLength(0),
    { timeout: 9000 },
  );
  await sleep(1500);
  // Then it must hold twice in a row, half a second apart (a passing glance mid-walk does not count).
  let problems: string[] = [];
  let clean = 0;
  const end = Date.now() + 3500;
  while (Date.now() < end && clean < 2) {
    problems = checkBurrowLayout(canvasElement);
    clean = problems.length === 0 ? clean + 1 : 0;
    if (clean < 2) await sleep(500);
  }
  if (clean < 2) throw new Error(`Layout problems:\n${problems.join("\n")}`);
};

const midBuild: Play = async (ctx) => {
  const { canvasElement } = ctx;
  const c = within(canvasElement);
  await waitFor(() => expect(c.getByTestId("board-brief")).toBeTruthy(), { timeout: 8000 });
  // The Director and seven Dots are on stage, each a button with its name and state.
  await waitFor(
    () =>
      expect(
        canvasElement.querySelectorAll("[data-testid=burrow-stage] .ce-dots__hit"),
      ).toHaveLength(8),
    { timeout: 8000 },
  );
  await waitFor(
    () => expect(c.getByRole("button", { name: /Cog, Coder lead, working/ })).toBeTruthy(),
    { timeout: 8000 },
  );
  await tidy(ctx);
};

/** Mid-build at the 1280 × 800 baseline: four Dots working on all sides of the brief, bubbles, the flights in. */
export const MidBuild: Story = {
  args: { startAtSeq: MOMENTS.midBuild - 14, stopAtSeq: MOMENTS.midBuild, speed: 2 },
  play: midBuild,
};
export const MidBuildDark: Story = { args: MidBuild.args, globals: dark, play: midBuild };

/** The minimum window (1100 × 720): the board keeps its minimum width; spots still ring it. */
export const MidBuildMinimum: Story = { args: { ...MidBuild.args, ...SMALL }, play: midBuild };
export const MidBuildMinimumDark: Story = {
  args: { ...MidBuild.args, ...SMALL },
  globals: dark,
  play: midBuild,
};

const playTest: Play = async (ctx) => {
  const c = within(ctx.canvasElement);
  await waitFor(() => expect(c.getByTestId("burrow-critics-strip")).toBeTruthy(), {
    timeout: 8000,
  });
  expect(c.getByTestId("board-game")).toBeTruthy();
  expect(c.getByTestId("burrow-stage").dataset.layout).toBe("beside");
  await tidy(ctx);
};

/** The play-test: the board keeps its place; the critics' corner waits as a strip under it. */
export const PlayTest: Story = {
  args: { startAtSeq: MOMENTS.playTest - 8, stopAtSeq: MOMENTS.playTest, speed: 2 },
  play: playTest,
};
export const PlayTestDark: Story = { args: PlayTest.args, globals: dark, play: playTest };
export const PlayTestMinimum: Story = { args: { ...PlayTest.args, ...SMALL }, play: playTest };
export const PlayTestMinimumDark: Story = {
  args: { ...PlayTest.args, ...SMALL },
  globals: dark,
  play: playTest,
};

const criticsOpen: Play = async (ctx) => {
  const { canvasElement } = ctx;
  const c = within(canvasElement);
  const strip = await waitFor(() => c.getByTestId("burrow-critics-strip"), { timeout: 8000 });
  await userEvent.click(strip);
  await waitFor(() => expect(c.getByTestId("burrow-critics")).toBeTruthy());
  // Three critics seated as Dots: a picture on one stage, not buttons.
  expect(c.getAllByTestId("critic")).toHaveLength(3);
  expect(canvasElement.querySelector("[data-testid=critic-dots] canvas")).toBeTruthy();
  expect(canvasElement.querySelectorAll("[data-testid=critic-dots] button")).toHaveLength(0);
  await tidy(ctx);
};

/** The critics' corner opened from its strip: at real size in the right-hand column, its critics as Dots. */
export const CriticsOpen: Story = { args: PlayTest.args, play: criticsOpen };
export const CriticsOpenDark: Story = { args: PlayTest.args, globals: dark, play: criticsOpen };
export const CriticsOpenMinimum: Story = {
  args: { ...PlayTest.args, ...SMALL },
  play: criticsOpen,
};
export const CriticsOpenMinimumDark: Story = {
  args: { ...PlayTest.args, ...SMALL },
  globals: dark,
  play: criticsOpen,
};

/** A brief revision waits for approval: the Brief line runs on the rail and the chat says messages wait. */
export const BriefWaiting: Story = {
  args: { startAtSeq: MOMENTS.briefWaiting, stopAtSeq: MOMENTS.briefWaiting, speed: 2 },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await waitFor(
      () => expect(c.getByRole("button", { name: /Director, needs you/ })).toBeTruthy(),
      { timeout: 8000 },
    );
    expect(c.getByText("waiting for your OK")).toBeTruthy();
  },
};

/** A send flight: the test build failed, the Director hires the Builder and sends it its order. */
export const SendFlight: Story = {
  args: { startAtSeq: MOMENTS.builderHired - 4, stopAtSeq: MOMENTS.builderHired + 2, speed: 1 },
};

/** Done homecoming: the designer and the builder finish, hop, and fly home into the Director. */
export const Homecoming: Story = {
  args: { startAtSeq: MOMENTS.homecoming - 3, stopAtSeq: MOMENTS.homecoming + 1, speed: 1 },
};

/* ---------- performance gate: 20 Dots + 3 flights ---------- */

const PERF_TYPES: BotType[] = [
  "coder",
  "coder",
  "coder",
  "artist",
  "artist",
  "sound",
  "scribe",
  "scribe",
  "builder",
  "tester",
  "inspector",
  "designer",
  "archivist",
  "coder",
  "artist",
  "sound",
  "builder",
  "tester",
  "scribe",
];

/** The Director and 19 Dots, 12 of them working (with commentary); asks fly between them all the time, so the
 *  flight lane stays full at 3. Endless; deterministic. */
function perfSource(): BurrowEventSource {
  return (onEvent) => {
    const buildId = "perf-1";
    let seq = 0;
    const at = () => new Date(Date.UTC(2026, 11, 6, 12, 0, 0) + seq * 100).toISOString();
    const emit = (e: Record<string, unknown>) =>
      onEvent({ buildId, seq: seq++, at: at(), ...e } as EngineEvent);
    emit({ type: "build.started", prompt: "Performance gate: a large crew." });
    PERF_TYPES.forEach((t, i) => {
      emit({
        type: "bot.spawned",
        botId: `b${i}`,
        botType: t,
        name: `Dot ${i + 1}`,
        variant: i % 8,
      });
    });
    PERF_TYPES.forEach((_, i) => {
      emit({ type: "order.queued", orderId: `o${i}`, botId: `b${i}` });
      if (i < 12) {
        emit({ type: "order.started", orderId: `o${i}`, attempt: 1 });
        emit({
          type: "order.progress",
          orderId: `o${i}`,
          fieldPath: "summary",
          textDelta: "Working through the plan, one file at a time.",
        });
      }
    });
    let n = 0;
    const timer = setInterval(() => {
      const from = n % PERF_TYPES.length;
      const to = (n * 7 + 3) % PERF_TYPES.length;
      n++;
      if (from === to) return;
      emit({
        type: "message.sent",
        from: `b${from}`,
        to: `b${to}`,
        kind: "ask",
        text: "Quick question.",
      });
    }, 380);
    return () => clearInterval(timer);
  };
}

function PerfStage({ width, height }: Pick<Args, "width" | "height">) {
  const events = useMemo(() => perfSource(), []);
  return (
    <div style={{ width, height }} className="overflow-hidden">
      <Burrow
        events={events}
        worldName="Performance gate"
        onSendMessage={fn()}
        onPause={fn()}
        onResume={fn()}
        onStop={fn()}
        onRedo={fn()}
        onPlay={fn()}
      />
    </div>
  );
}

/** 20 Dots and 3 flights: the frame-rate gate (measured headless by test/perf/burrow-perf.mjs). */
export const PerfGate: Story = {
  render: (args) => <PerfStage width={args.width} height={args.height} />,
  play: async ({ canvasElement }) => {
    await waitFor(
      () =>
        expect(
          canvasElement.querySelectorAll("[data-testid=burrow-stage] .ce-dots__hit"),
        ).toHaveLength(20),
      { timeout: 10000 },
    );
  },
};
