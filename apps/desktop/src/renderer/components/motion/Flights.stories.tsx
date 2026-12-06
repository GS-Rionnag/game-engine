import type { Meta, StoryObj } from "@storybook/react-vite";
import { type CSSProperties, useState } from "react";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import { BOT, type BotState, type BotTypeId, svgWidth, VIEW } from "../../dev/bot-styles/catalogue";
import { StyleB as InkBot } from "../../dev/bot-styles/StyleB";
import { Flight } from "./Flight";
import type { Point } from "./flight-path";
import { FallIn, Hatch, IrisHole, Retire } from "./Transitions";

/* The Burrow's motion primitives on a small stage with real Ink & wash bots (Burrow spec §6).
   Stories run at timeScale ~14 so the play tests are quick; the "Real time" story plays at full speed. */

type Scene =
  | "note"
  | "plane"
  | "envelope"
  | "muted"
  | "three"
  | "kinds"
  | "interrupt"
  | "hatch"
  | "retire"
  | "fall"
  | "iris";

interface DemoProps {
  scene: Scene;
  timeScale?: number;
  onArrive?: () => void;
  onDone?: () => void;
  onSettle?: () => void;
  theme?: "light" | "dark";
}

const STAGE_W = 560;
const STAGE_H = 250;
const FLOOR = 30;
const SIZE = 48;
const W = svgWidth(BOT.scribe, SIZE);
const H = (W * VIEW.h) / VIEW.w;
const slotX = (i: number) => 60 + i * ((STAGE_W - 120 - W) / 2);
const centre = (i: number, up = 0.38): Point => ({
  x: slotX(i) + W / 2,
  y: STAGE_H - FLOOR - H * (1 - up),
});
const feet = (i: number): Point => ({ x: slotX(i) + W / 2, y: STAGE_H - FLOOR - H * 0.06 });

const CREW: { type: BotTypeId; name: string; color: string }[] = [
  { type: "director", name: "Director", color: "#e8b0a4" },
  { type: "scribe", name: "Scribe", color: "#9cc3d8" },
  { type: "artist", name: "Artist", color: "#b4d6a8" },
];

const stageStyle: CSSProperties = {
  position: "relative",
  width: STAGE_W,
  height: STAGE_H,
  background: "var(--ce-canvas)",
  color: "var(--ce-text)",
  border: "1px solid var(--ce-line-soft)",
  borderRadius: 12,
  overflow: "hidden",
};

function Bot({
  i,
  state = "idle",
  children,
}: {
  i: number;
  state?: BotState;
  children?: (bot: React.ReactNode) => React.ReactNode;
}) {
  const c = CREW[i] ?? CREW[0] ?? { type: "scribe" as const, name: "Bot", color: "#999" };
  const bot = <InkBot type={c.type} state={state} name={c.name} size={SIZE} />;
  return (
    <div style={{ position: "absolute", left: slotX(i), bottom: FLOOR, width: W }}>
      {children ? children(bot) : bot}
    </div>
  );
}

const floor = (
  <svg
    aria-hidden
    viewBox={`0 0 ${STAGE_W} 6`}
    width={STAGE_W}
    height="6"
    style={{ position: "absolute", left: 0, bottom: FLOOR - 4 - H * 0.002 }}
  >
    <path
      d={`M14 3 C120 1 220 5 ${STAGE_W / 2} 3 S470 2 ${STAGE_W - 14} 3.5`}
      fill="none"
      strokeLinecap="round"
      style={{ stroke: "var(--ce-line-soft)", strokeWidth: 1.4 }}
    />
  </svg>
);

function Scene({ scene, timeScale = 1, onArrive, onDone, onSettle }: DemoProps) {
  const [settled, setSettled] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const common = { timeScale, onArrive, onDone };
  switch (scene) {
    case "note":
      return (
        <>
          <Bot i={0} />
          <Bot i={1} />
          <Flight kind="note" from={centre(0)} to={centre(1)} color={CREW[1]?.color} {...common} />
        </>
      );
    case "plane":
      return (
        <>
          <Bot i={0} />
          <Bot i={2} />
          <Flight
            kind="plane"
            from={centre(0, 0.5)}
            to={centre(2, 0.5)}
            color={CREW[2]?.color}
            {...common}
          />
        </>
      );
    case "envelope":
      return (
        <>
          <Bot i={1} />
          <Bot i={2} />
          <Flight
            kind="envelope"
            from={centre(1, 0.45)}
            to={feet(2)}
            color={CREW[2]?.color}
            {...common}
          />
        </>
      );
    case "muted":
      return (
        <>
          <Bot i={0} />
          <Bot i={2} />
          <Flight
            kind="plane"
            muted
            from={centre(0, 0.5)}
            to={centre(2, 0.5)}
            color={CREW[2]?.color}
            {...common}
          />
        </>
      );
    case "three":
      // The spec's cap: at most three notes in the air at once.
      return (
        <>
          <Bot i={0} />
          <Bot i={1} />
          <Bot i={2} />
          <Flight
            kind="note"
            from={centre(0)}
            to={centre(1)}
            color={CREW[1]?.color}
            delay={0}
            {...common}
          />
          <Flight
            kind="note"
            from={centre(0, 0.3)}
            to={centre(2, 0.3)}
            color={CREW[2]?.color}
            delay={0.12}
            {...common}
          />
          <Flight
            kind="note"
            from={centre(1, 0.45)}
            to={centre(2, 0.45)}
            color={CREW[2]?.color}
            delay={0.24}
            {...common}
          />
        </>
      );
    case "kinds":
      return (
        <>
          <Bot i={0} />
          <Bot i={1} />
          <Bot i={2} />
          <Flight kind="note" from={centre(0)} to={centre(1)} color={CREW[1]?.color} {...common} />
          <Flight
            kind="plane"
            from={centre(0, 0.55)}
            to={centre(2, 0.55)}
            color={CREW[2]?.color}
            delay={0.15}
            {...common}
          />
          <Flight
            kind="envelope"
            from={centre(1, 0.45)}
            to={feet(2)}
            color={CREW[2]?.color}
            delay={0.3}
            {...common}
          />
        </>
      );
    case "interrupt":
      return (
        <>
          <Bot i={0} />
          <Bot i={1} />
          {!cancelled && (
            <Flight
              kind="note"
              from={centre(0)}
              to={centre(1)}
              color={CREW[1]?.color}
              {...common}
            />
          )}
          <button
            type="button"
            onClick={() => setCancelled(true)}
            style={{ position: "absolute", right: 12, top: 12, font: "500 12px var(--font-ui)" }}
          >
            Cancel mid-flight
          </button>
        </>
      );
    case "hatch":
      return (
        <>
          {[0, 1, 2].map((i) => (
            <Bot key={i} i={i}>
              {(bot) => (
                <Hatch
                  delay={i * 0.12}
                  color={CREW[i]?.color}
                  timeScale={timeScale}
                  onDone={onDone}
                >
                  {bot}
                </Hatch>
              )}
            </Bot>
          ))}
        </>
      );
    case "retire":
      return (
        <>
          <Bot i={0} />
          <Bot i={1}>
            {(bot) => (
              <Retire color={CREW[1]?.color} timeScale={timeScale} onDone={onDone}>
                {bot}
              </Retire>
            )}
          </Bot>
          <Bot i={2} />
        </>
      );
    case "fall":
      return (
        <Bot i={1} state={settled ? "blink" : "idle"}>
          {(bot) => (
            <FallIn
              distance={STAGE_H - FLOOR - 10}
              timeScale={timeScale}
              onSettle={() => {
                setSettled(true);
                onSettle?.();
              }}
              onDone={() => {
                setSettled(false);
                onDone?.();
              }}
            >
              {bot}
            </FallIn>
          )}
        </Bot>
      );
    case "iris":
      return (
        <>
          <Bot i={0}>
            {(bot) => (
              <IrisHole dx={1.1} color={CREW[0]?.color} timeScale={timeScale} onDone={onDone}>
                {bot}
              </IrisHole>
            )}
          </Bot>
          <Bot i={2} />
        </>
      );
  }
}

function Demo(props: DemoProps) {
  const [run, setRun] = useState(0);
  const { theme } = props;
  return (
    <div data-theme={theme} style={{ display: "grid", gap: 8, justifyItems: "start" }}>
      <div style={stageStyle}>
        {floor}
        <Scene key={`${props.scene}-${run}`} {...props} />
      </div>
      <button
        type="button"
        onClick={() => setRun((r) => r + 1)}
        style={{ font: "500 12px var(--font-ui)", padding: "4px 10px" }}
      >
        Replay
      </button>
    </div>
  );
}

const meta = {
  title: "Burrow/Motion primitives",
  component: Demo,
  parameters: { layout: "padded" },
  argTypes: { scene: { control: "select" } },
  args: {
    scene: "note",
    timeScale: 14,
    onArrive: fn(),
    onDone: fn(),
    onSettle: fn(),
  },
} satisfies Meta<typeof Demo>;
export default meta;
type Story = StoryObj<typeof meta>;

const done =
  (n: number) =>
  async ({ args }: { args: { onDone?: () => void } }) => {
    await waitFor(() => expect(args.onDone).toHaveBeenCalledTimes(n), { timeout: 4000 });
  };

export const NoteFlight: Story = {
  args: { scene: "note" },
  play: async (ctx) => {
    await done(1)(ctx);
    expect(ctx.args.onArrive).toHaveBeenCalledTimes(1);
  },
};
export const PlaneFlight: Story = {
  args: { scene: "plane" },
  play: async (ctx) => {
    await done(1)(ctx);
    expect(ctx.args.onArrive).toHaveBeenCalledTimes(1);
  },
};
export const EnvelopeDrop: Story = {
  args: { scene: "envelope" },
  play: async (ctx) => {
    await done(1)(ctx);
    expect(ctx.args.onArrive).toHaveBeenCalledTimes(1);
  },
};
/** A muted thread: "shh" puff and the plane drops. It never arrives, but it still finishes. */
export const MutedThread: Story = {
  args: { scene: "muted" },
  play: async (ctx) => {
    await done(1)(ctx);
    expect(ctx.args.onArrive).not.toHaveBeenCalled();
  },
};
/** The spec's ceiling: three notes in the air at once, staggered. */
export const ThreeNotesAtOnce: Story = {
  args: { scene: "three" },
  play: async (ctx) => {
    await done(3)(ctx);
    expect(ctx.args.onArrive).toHaveBeenCalledTimes(3);
  },
};
/** Unmounting mid-flight stops the animation silently: no arrive, no done. */
export const InterruptedFlight: Story = {
  args: { scene: "interrupt", timeScale: 0.5 },
  play: async ({ args, canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /cancel mid-flight/i }));
    await new Promise((r) => setTimeout(r, 600));
    expect(args.onDone).not.toHaveBeenCalled();
    expect(args.onArrive).not.toHaveBeenCalled();
  },
};
/** Staggered hatching: each bot pops with a ring burst 120 ms after the last. */
export const HatchStaggered: Story = {
  args: { scene: "hatch" },
  play: done(3),
};
export const RetireThroughHole: Story = {
  args: { scene: "retire" },
  play: done(1),
};
/** The Director drops in: fall, squash, settle (the bot blinks), done. */
export const DirectorFallIn: Story = {
  args: { scene: "fall" },
  play: async (ctx) => {
    await done(1)(ctx);
    expect(ctx.args.onSettle).toHaveBeenCalledTimes(1);
  },
};
export const HopIntoIrisHole: Story = {
  args: { scene: "iris" },
  play: done(1),
};

/** Full speed, for judging feel. Replay with the button. */
export const RealTime: Story = {
  args: { scene: "kinds", timeScale: 1 },
  play: done(3),
};
export const LightAndDark: Story = {
  args: { scene: "kinds" },
  render: (args) => (
    <div style={{ display: "grid", gap: 16 }}>
      <Demo {...args} theme="light" />
      <Demo {...args} theme="dark" />
    </div>
  ),
  play: done(6),
};
/** Reduced motion: flights become crossfades at the destination, and onDone still fires. */
export const ReducedFlights: Story = {
  args: { scene: "kinds" },
  globals: { reducedMotion: "on" },
  play: async (ctx) => {
    await done(3)(ctx);
    expect(ctx.args.onArrive).toHaveBeenCalledTimes(3);
  },
};
/** Reduced motion: hatching is a fade-in with no pop or burst; retiring a fade-out. */
export const ReducedHatch: Story = {
  args: { scene: "hatch" },
  globals: { reducedMotion: "on" },
  play: done(3),
};
export const ReducedRetire: Story = {
  args: { scene: "retire" },
  globals: { reducedMotion: "on" },
  play: done(1),
};
export const ReducedFallIn: Story = {
  args: { scene: "fall" },
  globals: { reducedMotion: "on" },
  play: async (ctx) => {
    await done(1)(ctx);
    expect(ctx.args.onSettle).toHaveBeenCalledTimes(1);
  },
};
