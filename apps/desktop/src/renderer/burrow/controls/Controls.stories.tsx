import type { OrderState } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { CrewControls, type CrewControlsProps } from "./CrewControls";
import { PhaseRail } from "./PhaseRail";
import type { PhaseOrder } from "./phase-model";

/* Crew controls (Pause crew + the cost meter, forecast, warning and pause banner) and the phase rail (Burrow spec
   sections 4.5 and 6), prop-driven. The stage keeps the pause state and the one-time warning the way a host would. */

interface Cost {
  spentUsd: number;
  forecastUsd: number;
  softCapUsd: number;
  hardCapUsd: number;
}

interface StageProps {
  cost?: Cost;
  warn?: CrewControlsProps["warn"];
  /** Start paused. `resumesInMs` is turned into an absolute `resumesAt` when the stage mounts. */
  pause?: { reason: NonNullable<CrewControlsProps["paused"]>["reason"]; resumesInMs?: number };
  account?: string;
  /** Adds a "Spend $0.50" button so the numbers can be seen (or not) ticking. */
  spendable?: boolean;
  orders?: PhaseOrder[];
  /** Draw the studio rail (Questions → Brief → … → Play-test). Left out, the rail goes by the orders. */
  studio?: boolean;
  /** Steps the rail through a whole build with a button. `studio` steps through a studio build instead. */
  stepper?: boolean;
  onPause?: () => void;
  onResume?: () => void;
  onSignIn?: () => void;
  onDismissWarn?: () => void;
}

const o = (botType: PhaseOrder["botType"], slot: string, state: OrderState): PhaseOrder => ({
  botType,
  slot,
  state,
});

interface Plan {
  lore?: OrderState;
  case?: OrderState;
  words?: OrderState[];
  art?: OrderState[];
  assemble?: OrderState[];
  inspect?: OrderState;
  critics?: OrderState[];
}

/** A plan of 14 orders; anything not given is still queued. */
function plan(p: Plan = {}): PhaseOrder[] {
  const q: OrderState = "queued";
  return [
    o("archivist", "lore", p.lore ?? q),
    o("planner", "case", p.case ?? q),
    ...(p.words ?? [q, q, q, q]).map((s, i) => o("scribe", `dialogue/npc-${i}`, s)),
    ...(p.art ?? [q, q, q]).map((s, i) => o("artist", `art/card-${i}`, s)),
    ...(p.assemble ?? [q, q]).map((s, i) => o("tinker", i === 0 ? "board" : "blueprint", s)),
    o("inspector", "report", p.inspect ?? q),
    ...(p.critics ?? [q, q]).map((s) => o("critic", "report", s)),
  ];
}

const C: OrderState = "completed";
const R: OrderState = "running";
const F: OrderState = "failed";

const STEPS: { label: string; orders: PhaseOrder[]; current: string | null }[] = [
  { label: "Planned: nothing has started", orders: plan(), current: "lore" },
  { label: "The Archivist is on the lore", orders: plan({ lore: R }), current: "lore" },
  {
    label: "Lore done, the Planner has the case",
    orders: plan({ lore: C, case: R }),
    current: "case",
  },
  {
    label: "Words and art in parallel",
    orders: plan({ lore: C, case: C, words: [C, R, R, "queued"], art: [C, R, "queued"] }),
    current: "words",
  },
  {
    label: "Words done, one picture failed",
    orders: plan({ lore: C, case: C, words: [C, C, C, C], art: [C, C, F] }),
    current: "assemble",
  },
  {
    label: "Assembling",
    orders: plan({ lore: C, case: C, words: [C, C, C, C], art: [C, C, F], assemble: [C, R] }),
    current: "assemble",
  },
  {
    label: "The Inspector checks the lore",
    orders: plan({
      lore: C,
      case: C,
      words: [C, C, C, C],
      art: [C, C, F],
      assemble: [C, C],
      inspect: R,
    }),
    current: "check",
  },
  {
    label: "Critics playtest",
    orders: plan({
      lore: C,
      case: C,
      words: [C, C, C, C],
      art: [C, C, F],
      assemble: [C, C],
      inspect: C,
      critics: [R, R],
    }),
    current: "playtest",
  },
  {
    label: "All settled",
    orders: plan({
      lore: C,
      case: C,
      words: [C, C, C, C],
      art: [C, C, C],
      assemble: [C, C],
      inspect: C,
      critics: [C, C],
    }),
    current: null,
  },
];

/** A studio build: the Director's question rounds and brief, then one order per role. Anything not given is queued. */
interface StudioPlan {
  questions?: OrderState[];
  brief?: OrderState;
  design?: OrderState[];
  build?: OrderState[];
  artSound?: OrderState[];
  check?: OrderState[];
  critics?: OrderState[];
}

function studioPlan(p: StudioPlan = {}): PhaseOrder[] {
  const q: OrderState = "queued";
  return [
    ...(p.questions ?? [q]).map((s) => o("director", "questions", s)),
    o("director", "brief", p.brief ?? q),
    ...(p.design ?? [q, q]).map((s, i) => o(i === 0 ? "archivist" : "designer", "design.md", s)),
    ...(p.build ?? [q, q, q]).map((s, i) => o(i === 2 ? "builder" : "coder", `src/m-${i}`, s)),
    ...(p.artSound ?? [q, q]).map((s, i) => o(i === 0 ? "artist" : "sound", `assets/${i}`, s)),
    ...(p.check ?? [q, q]).map((s, i) => o(i === 0 ? "inspector" : "tester", "report", s)),
    ...(p.critics ?? [q, q]).map((s) => o("critic", "report", s)),
  ];
}

const STUDIO_STEPS: { label: string; orders: PhaseOrder[]; current: string | null }[] = [
  { label: "Planned: the crew is about to ask", orders: studioPlan(), current: "questions" },
  {
    label: "Waiting for your answers",
    orders: studioPlan({ questions: [R] }),
    current: "questions",
  },
  {
    label: "Waiting for your OK on the brief",
    orders: studioPlan({ questions: [C], brief: R }),
    current: "brief",
  },
  {
    label: "The brief is approved, the designers are at work",
    orders: studioPlan({ questions: [C], brief: C, design: [C, R] }),
    current: "design",
  },
  {
    label: "Building, with art and sound alongside",
    orders: studioPlan({
      questions: [C],
      brief: C,
      design: [C, C],
      build: [C, R, R],
      artSound: [C, R],
    }),
    current: "build",
  },
  {
    label: "One check failed",
    orders: studioPlan({
      questions: [C],
      brief: C,
      design: [C, C],
      build: [C, C, C],
      artSound: [C, C],
      check: [C, F],
    }),
    current: "playtest",
  },
  {
    label: "Critics play-test",
    orders: studioPlan({
      questions: [C],
      brief: C,
      design: [C, C],
      build: [C, C, C],
      artSound: [C, C],
      check: [C, C],
      critics: [R, R],
    }),
    current: "playtest",
  },
  {
    label: "All settled",
    orders: studioPlan({
      questions: [C],
      brief: C,
      design: [C, C],
      build: [C, C, C],
      artSound: [C, C],
      check: [C, C],
      critics: [C, C],
    }),
    current: null,
  },
];

const MID: Cost = { spentUsd: 1.84, forecastUsd: 4.6, softCapUsd: 6, hardCapUsd: 8 };
const OVER: Cost = { spentUsd: 3.2, forecastUsd: 6.9, softCapUsd: 6, hardCapUsd: 8 };

function Stage({
  cost,
  warn: initialWarn = null,
  pause,
  account,
  spendable = false,
  orders,
  studio,
  stepper = false,
  onPause,
  onResume,
  onSignIn,
  onDismissWarn,
}: StageProps) {
  const [spent, setSpent] = useState(cost?.spentUsd ?? 0);
  const [warn, setWarn] = useState(initialWarn);
  const [paused, setPaused] = useState<CrewControlsProps["paused"]>(() =>
    pause
      ? {
          reason: pause.reason,
          ...(pause.resumesInMs !== undefined ? { resumesAt: Date.now() + pause.resumesInMs } : {}),
        }
      : null,
  );
  const [step, setStep] = useState(0);
  const steps = studio ? STUDIO_STEPS : STEPS;
  const railOrders = stepper ? (steps[step]?.orders ?? []) : (orders ?? []);

  return (
    <div className="w-[560px] max-w-full rounded-xl border border-line-soft bg-surface p-4 font-ui text-text">
      {cost ? (
        <CrewControls
          {...cost}
          spentUsd={spent}
          warn={warn}
          paused={paused}
          {...(account ? { account } : {})}
          onPause={() => {
            setPaused({ reason: "customer" });
            onPause?.();
          }}
          onResume={() => {
            setPaused(null);
            onResume?.();
          }}
          {...(onSignIn ? { onSignIn } : {})}
          onDismissWarn={() => {
            setWarn(null);
            onDismissWarn?.();
          }}
        />
      ) : null}
      {spendable ? (
        <button
          type="button"
          onClick={() => setSpent((s) => Math.round((s + 0.5) * 100) / 100)}
          className="mt-3 min-h-8 rounded-md border border-line bg-surface-raised px-3 text-ui"
        >
          Spend $0.50
        </button>
      ) : null}
      {cost && (orders || stepper) ? <hr className="my-4 border-line-soft" /> : null}
      {orders || stepper ? (
        <div className="pb-14">
          <PhaseRail orders={railOrders} {...(studio === undefined ? {} : { studio })} />
        </div>
      ) : null}
      {stepper ? (
        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={step >= steps.length - 1}
            onClick={() => setStep((s) => Math.min(steps.length - 1, s + 1))}
            className="min-h-8 rounded-md border border-line bg-surface-raised px-3 text-ui disabled:opacity-50"
          >
            Next step
          </button>
          <span data-testid="step-label" className="text-ui-sm text-muted">
            {steps[step]?.label}
          </span>
        </div>
      ) : null}
    </div>
  );
}

const meta = {
  title: "Burrow/Controls/Crew controls and phase rail",
  component: Stage,
  parameters: { layout: "centered" },
  args: {
    onPause: fn(),
    onResume: fn(),
    onSignIn: fn(),
    onDismissWarn: fn(),
  },
} satisfies Meta<typeof Stage>;
export default meta;

type Story = StoryObj<typeof meta>;

/* ---------- crew controls ---------- */

/** Just started: a little spent, a forecast well under the caps, no warning, no pause. */
export const Idle: Story = {
  args: { cost: { spentUsd: 0.12, forecastUsd: 3.2, softCapUsd: 6, hardCapUsd: 8 } },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByTestId("cost-spent")).toHaveTextContent("$0.12"));
    await expect(canvas.getByTestId("cost-forecast")).toHaveTextContent("$3.20");
    await expect(canvas.getByTestId("cost-meter")).toHaveAttribute("data-over-soft-cap", "false");
    await expect(canvas.getByRole("button", { name: "Pause crew" })).toBeEnabled();
    await expect(canvas.queryByTestId("cost-warning")).toBeNull();
    await expect(canvas.queryByTestId("pause-banner")).toBeNull();
  },
};

/** Mid-build: spent, forecast and both caps on one bar. The forecast is under the soft cap, so it stays blue. */
export const MidBuild: Story = {
  args: { cost: MID },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByTestId("cost-spent")).toHaveTextContent("$1.84"));
    await expect(canvas.getByTestId("cost-forecast")).toHaveTextContent("$4.60");
    await expect(canvas.getByTestId("cost-caps")).toHaveTextContent("soft $6.00 · hard $8.00");
    const meter = canvas.getByRole("meter", { name: "Cost" });
    await expect(meter).toHaveAttribute("aria-valuemax", "8");
    await expect(meter).toHaveAttribute("aria-valuenow", "1.84");
    await expect(meter).toHaveAttribute("data-over-soft-cap", "false");
  },
};

/** The forecast passes the soft cap: the forecast segment and number are tinted, and the one-time note appears.
    Dismissing it tells the host and the note folds away. */
export const OverSoftCapWarning: Story = {
  args: { cost: OVER, warn: "cap" },
  play: async ({ canvas, args }) => {
    await waitFor(() => expect(canvas.getByTestId("cost-forecast")).toHaveTextContent("$6.90"));
    await expect(canvas.getByTestId("cost-meter")).toHaveAttribute("data-over-soft-cap", "true");
    await expect(canvas.getByText("over soft cap")).toBeVisible();
    const note = await canvas.findByTestId("cost-warning");
    await expect(note).toHaveTextContent(/forecast \(\$6\.90\) is past the soft cap \(\$6\.00\)/);
    await userEvent.click(canvas.getByRole("button", { name: "Dismiss warning" }));
    await expect(args.onDismissWarn).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(canvas.queryByTestId("cost-warning")).toBeNull());
  },
};

/** A long plan (more than 25 orders) gets the same kind of note. */
export const ManyOrdersWarning: Story = {
  args: { cost: MID, warn: "orders" },
  play: async ({ canvas }) => {
    await expect(await canvas.findByTestId("cost-warning")).toHaveTextContent(
      /more than 25 orders/,
    );
  },
};

/** Rate-limited: a needs-you banner (the reserved amber) with the reset time and a live countdown. */
export const QuotaPause: Story = {
  args: { cost: MID, pause: { reason: "quota", resumesInMs: 12 * 60_000 + 34_000 } },
  play: async ({ canvas }) => {
    const banner = await canvas.findByTestId("pause-banner");
    await expect(banner).toHaveAttribute("data-reason", "quota");
    await expect(banner).toHaveTextContent(/Paused — quota resets at \d{2}:\d{2}/);
    const count = canvas.getByTestId("pause-countdown");
    await expect(count).toHaveTextContent(/^1[12]:\d{2} left$/);
    const first = count.textContent;
    // It is live: a second or two later the text has moved on.
    await waitFor(() => expect(canvas.getByTestId("pause-countdown").textContent).not.toBe(first), {
      timeout: 3500,
    });
    await expect(canvas.getByRole("button", { name: "Pause crew" })).toBeDisabled();
    await expect(canvas.queryByRole("button", { name: "Resume" })).toBeNull();
  },
};

/** The deadline passed while the banner was up: it says so instead of showing a negative time. */
export const QuotaPauseResuming: Story = {
  args: { cost: MID, pause: { reason: "quota", resumesInMs: 1500 } },
  play: async ({ canvas }) => {
    await waitFor(
      () => expect(canvas.getByTestId("pause-countdown")).toHaveTextContent("resuming…"),
      { timeout: 4000 },
    );
  },
};

/** The CLI lost its login: the same needs-you look, with a Sign in button. */
export const AuthPause: Story = {
  args: { cost: MID, pause: { reason: "auth" }, account: "Claude (owner)" },
  play: async ({ canvas, args }) => {
    const banner = await canvas.findByTestId("pause-banner");
    await expect(banner).toHaveAttribute("data-reason", "auth");
    await expect(banner).toHaveTextContent("Paused — sign in to Claude (owner)");
    await userEvent.click(within(banner).getByRole("button", { name: "Sign in" }));
    await expect(args.onSignIn).toHaveBeenCalledTimes(1);
  },
};

/** A hard budget cap was reached: the needs-you look and a plain sentence; the choice is on the Director's card. */
export const BudgetPause: Story = {
  args: { cost: OVER, pause: { reason: "budget" } },
  play: async ({ canvas }) => {
    const banner = await canvas.findByTestId("pause-banner");
    await expect(banner).toHaveAttribute("data-reason", "budget");
    await expect(banner).toHaveTextContent("Paused at your budget — continue, raise it, or stop");
    await expect(within(banner).queryByRole("button")).toBeNull();
    await expect(canvas.queryByTestId("pause-countdown")).toBeNull();
    await expect(canvas.getByRole("button", { name: "Pause crew" })).toBeDisabled();
  },
};

/** The customer paused: a calm neutral banner with Resume. */
export const PausedByCustomer: Story = {
  args: { cost: MID, pause: { reason: "customer" } },
  play: async ({ canvas, args }) => {
    const banner = await canvas.findByTestId("pause-banner");
    await expect(banner).toHaveTextContent("Paused by you");
    await expect(banner).toHaveAttribute("data-reason", "customer");
    await userEvent.click(within(banner).getByRole("button", { name: "Resume" }));
    await expect(args.onResume).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(canvas.queryByTestId("pause-banner")).toBeNull());
    await expect(canvas.getByRole("button", { name: "Pause crew" })).toBeEnabled();
  },
};

/** The full round trip: Pause crew, the banner, Resume. */
export const PauseAndResume: Story = {
  args: { cost: MID },
  play: async ({ canvas, args }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Pause crew" }));
    await expect(args.onPause).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(canvas.getByText("Paused by you")).toBeVisible());
    await expect(canvas.getByRole("button", { name: "Pause crew" })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: "Resume" }));
    await expect(args.onResume).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(canvas.queryByText("Paused by you")).toBeNull());
  },
};

/** Spend and the digits glide to the new value (a fraction of a second). */
export const NumbersTick: Story = {
  args: { cost: MID, spendable: true },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByTestId("cost-spent")).toHaveTextContent("$1.84"));
    await userEvent.click(canvas.getByRole("button", { name: "Spend $0.50" }));
    await waitFor(() => expect(canvas.getByTestId("cost-spent")).toHaveTextContent("$2.34"));
    await expect(canvas.getByRole("meter", { name: "Cost" })).toHaveAttribute(
      "aria-valuenow",
      "2.34",
    );
  },
};

export const MidBuildDark: Story = {
  args: { cost: MID },
  globals: { theme: "dark" },
};

export const OverSoftCapDark: Story = {
  args: { cost: OVER, warn: "cap" },
  globals: { theme: "dark" },
};

export const QuotaPauseDark: Story = {
  args: { cost: MID, pause: { reason: "quota", resumesInMs: 62 * 60_000 } },
  globals: { theme: "dark" },
  play: async ({ canvas }) => {
    // Past an hour the countdown grows an hours column.
    await expect(await canvas.findByTestId("pause-countdown")).toHaveTextContent(
      /^1:0[12]:\d{2} left$/,
    );
  },
};

export const AuthPauseDark: Story = {
  args: { cost: MID, pause: { reason: "auth" }, account: "Claude" },
  globals: { theme: "dark" },
};

export const PausedByCustomerDark: Story = {
  args: { cost: MID, pause: { reason: "customer" } },
  globals: { theme: "dark" },
};

/** Reduced motion: no ticking (the number is the new value straight away), and the banner has no pulse loop. */
export const ReducedMotion: Story = {
  args: { cost: OVER, warn: "cap", spendable: true, pause: { reason: "auth" } },
  globals: { reducedMotion: "on" },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("cost-spent")).toHaveTextContent("$3.20");
    await userEvent.click(canvas.getByRole("button", { name: "Spend $0.50" }));
    // No waiting: reduced motion updates in the same frame as the click.
    await expect(canvas.getByTestId("cost-spent")).toHaveTextContent("$3.70");
    const dot = canvas.getByTestId("pause-banner").querySelector(".ny-dot");
    await expect(dot).toHaveAttribute("data-pulse", "off");
  },
};

/* ---------- phase rail ---------- */

const PHASE_NAMES = ["Lore", "Case", "Words", "Art", "Assemble", "Check", "Playtest"];

/** The plan, before anything starts: seven phases, all waiting, Lore is next. */
export const RailPlanned: Story = {
  args: { orders: STEPS[0]?.orders ?? [] },
  play: async ({ canvas }) => {
    const rail = canvas.getByRole("list", { name: "Build phases" });
    await expect(within(rail).getAllByRole("listitem")).toHaveLength(7);
    const items = within(rail).getAllByRole("listitem");
    for (const [i, li] of items.entries())
      await expect(li).toHaveTextContent(PHASE_NAMES[i] ?? "?");
    await expect(canvas.getByTestId("phase-lore")).toHaveAttribute("aria-current", "step");
    await expect(canvas.getByTestId("phase-words-count")).toHaveTextContent("0/4");
    await expect(canvas.getByTestId("phase-lore")).toHaveAttribute("data-status", "waiting");
  },
};

/** Words and art in parallel: Words is the current phase, Case and Lore are inked, Art is running too. */
export const RailMidBuild: Story = {
  args: { orders: STEPS[3]?.orders ?? [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("phase-words")).toHaveAttribute("aria-current", "step");
    await expect(canvas.getByTestId("phase-lore")).toHaveAttribute("data-status", "done");
    await expect(canvas.getByTestId("phase-case")).toHaveAttribute("data-status", "done");
    await expect(canvas.getByTestId("phase-art")).toHaveAttribute("data-status", "active");
    await expect(canvas.getByTestId("phase-words-count")).toHaveTextContent("1/4");
    await expect(canvas.getByTestId("phase-art-count")).toHaveTextContent("1/3");
    await expect(canvas.getByTestId("phase-lore-count")).toHaveTextContent("1/1");
  },
};

/** A picture failed: the Art phase carries a failure mark and says so in words. */
export const RailWithFailure: Story = {
  args: { orders: STEPS[5]?.orders ?? [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("phase-art-failed")).not.toHaveClass("invisible");
    await expect(canvas.getByTestId("phase-words-failed")).toHaveClass("invisible");
    await expect(canvas.getByTestId("phase-art")).toHaveTextContent(/2 done · 1 failed/);
    await expect(canvas.getByTestId("phase-assemble")).toHaveAttribute("aria-current", "step");
  },
};

/** The critics are playtesting: everything before is inked, Playtest is current. */
export const RailPlaytest: Story = {
  args: { orders: STEPS[7]?.orders ?? [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("phase-playtest")).toHaveAttribute("aria-current", "step");
    await expect(canvas.getByTestId("phase-check")).toHaveAttribute("data-status", "done");
    await expect(canvas.getByTestId("phase-playtest-running")).not.toHaveClass("invisible");
  },
};

/** Everything settled: nothing is current, every phase is inked. */
export const RailFinished: Story = {
  args: { orders: STEPS[8]?.orders ?? [] },
  play: async ({ canvas }) => {
    const rail = canvas.getByRole("list", { name: "Build phases" });
    await expect(rail.querySelector('[aria-current="step"]')).toBeNull();
    for (const item of within(rail).getAllByRole("listitem")) {
      await expect(item).toHaveAttribute("data-status", "done");
    }
  },
};

/** Each phase carries a plain-words tooltip (shown on hover; hidden, but present, until then). */
export const RailTooltip: Story = {
  args: { orders: STEPS[3]?.orders ?? [] },
  play: async ({ canvas }) => {
    const tip = canvas.getByTestId("phase-words-tip");
    await expect(tip).toHaveTextContent("Words · writing what the characters say");
    await expect(tip).toHaveTextContent("1 done · 2 running · 1 queued");
    await expect(getComputedStyle(tip).opacity).toBe("0");
  },
};

/** Step through a whole build. Nothing about the rail's size or its phases' positions ever changes. */
export const RailStepThrough: Story = {
  args: { stepper: true },
  play: async ({ canvas }) => {
    const rail = canvas.getByRole("list", { name: "Build phases" });
    const geometry = () =>
      within(rail)
        .getAllByRole("listitem")
        .map((li) => {
          const r = li.getBoundingClientRect();
          return [r.left, r.top, r.width, r.height].map(Math.round).join(",");
        })
        .concat(String(Math.round(rail.getBoundingClientRect().height)));
    const before = geometry();
    const next = canvas.getByRole("button", { name: "Next step" });
    for (let i = 1; i < STEPS.length; i++) {
      await userEvent.click(next);
      await expect(geometry()).toEqual(before);
      const want = STEPS[i]?.current;
      if (want)
        await expect(canvas.getByTestId(`phase-${want}`)).toHaveAttribute("aria-current", "step");
      else await expect(rail.querySelector('[aria-current="step"]')).toBeNull();
    }
    await expect(canvas.getByTestId("step-label")).toHaveTextContent("All settled");
    await expect(next).toBeDisabled();
  },
};

/** Crew controls and the phase rail together, as the panel will hold them. */
export const PanelTogether: Story = {
  args: { cost: MID, orders: STEPS[3]?.orders ?? [] },
};

export const RailMidBuildDark: Story = {
  args: { orders: STEPS[3]?.orders ?? [] },
  globals: { theme: "dark" },
};

export const RailWithFailureDark: Story = {
  args: { orders: STEPS[5]?.orders ?? [] },
  globals: { theme: "dark" },
};

export const PanelTogetherDark: Story = {
  args: { cost: OVER, warn: "cap", orders: STEPS[4]?.orders ?? [] },
  globals: { theme: "dark" },
};

/** Reduced motion: bars jump, no transitions, same layout. */
export const RailReducedMotion: Story = {
  args: { stepper: true },
  globals: { reducedMotion: "on" },
  play: async ({ canvas }) => {
    const next = canvas.getByRole("button", { name: "Next step" });
    await userEvent.click(next);
    await userEvent.click(next);
    await expect(canvas.getByTestId("phase-case")).toHaveAttribute("aria-current", "step");
    await expect(canvas.getByTestId("phase-lore")).toHaveAttribute("data-status", "done");
  },
};

/* ---------- studio phase rail ---------- */

const STUDIO_NAMES = ["Questions", "Brief", "Design", "Build", "Art & Sound", "Check", "Play-test"];

/** A studio build before anything starts: the seven studio phases, Questions is next. Nothing here is amber:
    waiting on the customer is an ordinary green "running" state on the rail. */
export const StudioRailPlanned: Story = {
  args: { studio: true, orders: STUDIO_STEPS[0]?.orders ?? [] },
  play: async ({ canvas }) => {
    const rail = canvas.getByRole("list", { name: "Build phases" });
    const items = within(rail).getAllByRole("listitem");
    await expect(items).toHaveLength(7);
    for (const [i, li] of items.entries())
      await expect(li).toHaveTextContent(STUDIO_NAMES[i] ?? "?");
    await expect(canvas.getByTestId("phase-questions")).toHaveAttribute("aria-current", "step");
    await expect(canvas.getByTestId("phase-build-count")).toHaveTextContent("0/3");
  },
};

/** The crew has asked and is waiting: the Questions bar is live and says so in words. */
export const StudioRailWaitingForYou: Story = {
  args: { studio: true, orders: STUDIO_STEPS[1]?.orders ?? [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("phase-questions")).toHaveAttribute("data-status", "active");
    await expect(canvas.getByTestId("phase-questions")).toHaveTextContent(
      /waiting for your answers/,
    );
  },
};

/** Mid-build: Questions, Brief and Design are inked, Build and Art & Sound run together. */
export const StudioRailMidBuild: Story = {
  args: { studio: true, orders: STUDIO_STEPS[4]?.orders ?? [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("phase-build")).toHaveAttribute("aria-current", "step");
    await expect(canvas.getByTestId("phase-questions")).toHaveAttribute("data-status", "done");
    await expect(canvas.getByTestId("phase-brief")).toHaveAttribute("data-status", "done");
    await expect(canvas.getByTestId("phase-design")).toHaveAttribute("data-status", "done");
    await expect(canvas.getByTestId("phase-art-sound")).toHaveAttribute("data-status", "active");
    await expect(canvas.getByTestId("phase-build-count")).toHaveTextContent("1/3");
  },
};

/** The studio rail is picked from the orders alone when nobody says: a coder is a studio-only role. */
export const StudioRailFromOrders: Story = {
  args: { orders: STUDIO_STEPS[4]?.orders ?? [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("phase-art-sound")).toBeVisible();
    await expect(canvas.queryByTestId("phase-lore")).toBeNull();
  },
};

/** A mystery build keeps its own seven phases, with or without the flag. */
export const MysteryRailKept: Story = {
  args: { studio: false, orders: STEPS[3]?.orders ?? [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByTestId("phase-lore")).toBeVisible();
    await expect(canvas.getByTestId("phase-words")).toHaveAttribute("aria-current", "step");
    await expect(canvas.queryByTestId("phase-questions")).toBeNull();
  },
};

/** Step through a whole studio build: the rail's size and its phases' positions never change. */
export const StudioRailStepThrough: Story = {
  args: { stepper: true, studio: true },
  play: async ({ canvas }) => {
    const rail = canvas.getByRole("list", { name: "Build phases" });
    const geometry = () =>
      within(rail)
        .getAllByRole("listitem")
        .map((li) => {
          const r = li.getBoundingClientRect();
          return [r.left, r.top, r.width, r.height].map(Math.round).join(",");
        })
        .concat(String(Math.round(rail.getBoundingClientRect().height)));
    const before = geometry();
    const next = canvas.getByRole("button", { name: "Next step" });
    for (let i = 1; i < STUDIO_STEPS.length; i++) {
      await userEvent.click(next);
      await expect(geometry()).toEqual(before);
      const want = STUDIO_STEPS[i]?.current;
      if (want)
        await expect(canvas.getByTestId(`phase-${want}`)).toHaveAttribute("aria-current", "step");
      else await expect(rail.querySelector('[aria-current="step"]')).toBeNull();
    }
    await expect(next).toBeDisabled();
  },
};

export const StudioRailMidBuildDark: Story = {
  args: { studio: true, orders: STUDIO_STEPS[4]?.orders ?? [] },
  globals: { theme: "dark" },
};

/** Reduced motion: bars jump, no transitions, same layout. */
export const StudioRailReducedMotion: Story = {
  args: { stepper: true, studio: true },
  globals: { reducedMotion: "on" },
  play: async ({ canvas }) => {
    const next = canvas.getByRole("button", { name: "Next step" });
    await userEvent.click(next);
    await userEvent.click(next);
    await expect(canvas.getByTestId("phase-brief")).toHaveAttribute("aria-current", "step");
    await expect(canvas.getByTestId("phase-questions")).toHaveAttribute("data-status", "done");
  },
};

/** No label on the rail is ever cut (no ellipsis), in the 560 px panel, studio or mystery. */
const labelsFit = async (
  canvas: Parameters<NonNullable<Story["play"]>>[0]["canvas"],
  names: string[],
) => {
  const rail = canvas.getByRole("list", { name: "Build phases" });
  for (const [i, li] of within(rail).getAllByRole("listitem").entries()) {
    const label = li.querySelector<HTMLElement>(".truncate");
    await expect(label).toHaveTextContent(names[i] ?? "?");
    await expect(label?.scrollWidth ?? 1).toBeLessThanOrEqual(label?.clientWidth ?? 0);
  }
};

export const StudioRailLabelsFit: Story = {
  args: { studio: true, orders: STUDIO_STEPS[4]?.orders ?? [] },
  play: async ({ canvas }) => labelsFit(canvas, STUDIO_NAMES),
};

export const MysteryRailLabelsFit: Story = {
  args: { studio: false, orders: STEPS[3]?.orders ?? [] },
  play: async ({ canvas }) => labelsFit(canvas, PHASE_NAMES),
};
