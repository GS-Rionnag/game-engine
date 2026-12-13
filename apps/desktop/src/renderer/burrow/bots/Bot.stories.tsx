import type { BotType } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { expect, fn, waitFor } from "storybook/test";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { Bot, type BotProps } from "./Bot";
import { BOT_STATES, type BotState, LOOKS, lookOf, PERSONAS } from "./bot-look";

const meta = {
  component: Bot,
  parameters: { layout: "centered" },
  args: {
    type: "scribe",
    variant: 0,
    state: "idle",
    name: "Pip Hollyworth",
    onActivate: fn(),
    onDone: fn(),
  },
  decorators: [
    (Story) => (
      <div style={{ padding: "72px 120px 48px", background: "var(--ce-canvas)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Bot>;
export default meta;
type Story = StoryObj<typeof meta>;

const TYPES = Object.keys(LOOKS) as BotType[];
const NAMES: Partial<Record<BotType, string>> = {
  director: "Marlo Threadwell",
  archivist: "Dot Inkwhistle",
  scribe: "Wren Quillby",
  artist: "Vi Smudgely",
  inspector: "Sage Lookwell",
  critic: "Grit Harrumph",
};
const WORK: Partial<Record<BotType, string>> = {
  director: "Scribe, two lines for Silas Thorne. Keep them rude.",
  archivist: "Card 41: the vault, a drought summer, a jar gone missing.",
  scribe: "“I never touched the jar,” said the clerk, wiping his cuffs.",
  artist: "Painting the pear orchard a slightly guilty green.",
  inspector: "Line 12 says the Mayor sneezed. Canon agrees.",
  critic: "Won in 41 seconds. That is not a mystery.",
};
/** Fallback rule: a role with no entry is named after its look's role label and gets a neutral line of work. */
const nameOf = (t: BotType) => NAMES[t] ?? lookOf(t).role;
const workOf = (t: BotType) => WORK[t] ?? `${lookOf(t).role} is on it.`;

const page: CSSProperties = {
  padding: 16,
  background: "var(--ce-canvas)",
  color: "var(--ce-text)",
  font: "400 13.5px/1.3 var(--font-ui)",
};
const cell: CSSProperties = {
  height: 168,
  display: "flex",
  alignItems: "flex-end",
  justifyContent: "center",
  paddingBottom: 30,
};
const label: CSSProperties = {
  font: "600 12.5px/1.25 var(--font-ui)",
  color: "var(--ce-text-muted)",
};

function sheetBot(type: BotType, state: BotState, extra?: Partial<BotProps>) {
  return (
    <Bot
      type={type}
      variant={0}
      state={state}
      name={nameOf(type)}
      roleLabel={type === "critic" ? "Speedrunner" : undefined}
      waitReason={state === "queued" ? "quota" : undefined}
      bubble={state === "working" ? workOf(type) : undefined}
      {...extra}
    />
  );
}

/** Every type × every state. Hatching and retiring play their own beat once (the wrappers do the rest). */
function Sheet() {
  const [replay, setReplay] = useState(0);
  return (
    <div
      style={{
        ...page,
        display: "grid",
        gridTemplateColumns: `96px repeat(${BOT_STATES.length}, 176px)`,
        alignItems: "center",
      }}
    >
      <button
        type="button"
        onClick={() => setReplay((r) => r + 1)}
        style={{ justifySelf: "start" }}
      >
        Replay
      </button>
      {BOT_STATES.map((s) => (
        <span key={s} style={{ ...label, textAlign: "center", paddingBottom: 64 }}>
          {s}
        </span>
      ))}
      {TYPES.map((t) => (
        <Row key={t} type={t} replay={replay} />
      ))}
    </div>
  );
}
function Row({ type, replay }: { type: BotType; replay: number }) {
  return (
    <>
      <span style={label}>{lookOf(type).role}</span>
      {BOT_STATES.map((s) => (
        <div key={s + (s === "hatching" || s === "retiring" ? replay : "")} style={cell}>
          {sheetBot(type, s)}
        </div>
      ))}
    </>
  );
}
const sheetPlay: Story["play"] = async ({ canvas }) => {
  await expect(
    canvas.getAllByRole("button", {
      name: /, (Director|Archivist|Scribe|Artist|Inspector|Speedrunner), /,
    }),
  ).toHaveLength(TYPES.length * BOT_STATES.length);
  await expect(
    canvas.getByRole("button", { name: "Marlo Threadwell, Director, needs you" }),
  ).toBeVisible();
  await expect(
    canvas.getByRole("button", { name: "Wren Quillby, Scribe, queued: quota" }),
  ).toBeVisible();
};
export const SheetLight: Story = {
  name: "All types × states (light)",
  parameters: { layout: "fullscreen" },
  globals: { theme: "light" },
  render: () => <Sheet />,
  play: sheetPlay,
};
export const SheetDark: Story = {
  name: "All types × states (dark)",
  parameters: { layout: "fullscreen" },
  globals: { theme: "dark" },
  render: () => <Sheet />,
  play: sheetPlay,
};

/** Same-type copies: tone, head accessory and body pattern change; silhouette, prop and face never do. */
function Variants() {
  return (
    <div
      style={{
        ...page,
        display: "grid",
        gridTemplateColumns: "96px repeat(6, 132px)",
        alignItems: "center",
      }}
    >
      <span />
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <span key={i} style={{ ...label, textAlign: "center" }}>
          copy {i}
        </span>
      ))}
      {TYPES.filter((t) => t !== "director").map((t) => (
        <VariantRow key={t} type={t} />
      ))}
    </div>
  );
}
function VariantRow({ type }: { type: BotType }) {
  return (
    <>
      <span style={label}>{lookOf(type).role}</span>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} style={{ ...cell, height: 120, paddingBottom: 12 }}>
          <Bot type={type} variant={i} state="idle" name={`${nameOf(type)} ${i + 1}`} />
        </div>
      ))}
    </>
  );
}
export const VariantsLight: Story = {
  name: "Variants (light)",
  parameters: { layout: "fullscreen" },
  globals: { theme: "light" },
  render: () => <Variants />,
  play: async ({ canvasElement }) => {
    const scribes = canvasElement.querySelectorAll('[data-type="scribe"]');
    await expect(new Set([...scribes].map((el) => el.getAttribute("data-variant"))).size).toBe(6);
  },
};
export const VariantsDark: Story = {
  name: "Variants (dark)",
  parameters: { layout: "fullscreen" },
  globals: { theme: "dark" },
  render: () => <Variants />,
};

/** Leads carry a red-thread flag; critics carry their persona's badge (from the role label). */
function Personas() {
  return (
    <div
      style={{
        ...page,
        display: "flex",
        flexWrap: "wrap",
        gap: 12,
        alignItems: "flex-end",
        maxWidth: 1100,
      }}
    >
      <div style={{ ...cell, width: 150 }}>
        <Bot
          type="scribe"
          variant={0}
          state="idle"
          name="Wren Quillby"
          roleLabel="Wordsmith"
          lead
        />
      </div>
      <div style={{ ...cell, width: 150 }}>
        <Bot type="scribe" variant={1} state="idle" name="Pell Inkpot" roleLabel="Wordsmith" />
      </div>
      <div style={{ ...cell, width: 150 }}>
        <Bot
          type="artist"
          variant={0}
          state="working"
          name="Vi Smudgely"
          lead
          bubble="Palette: tea-stain, jam, a guilty green."
        />
      </div>
      {PERSONAS.map((p, i) => (
        <div key={p.id} style={{ ...cell, width: 150 }}>
          <Bot
            type="critic"
            variant={i}
            state="idle"
            name={`Critic ${i + 1}`}
            roleLabel={p.label}
            lead={i === 0}
          />
        </div>
      ))}
      <div style={{ ...cell, width: 150 }}>
        <Bot
          type="critic"
          variant={3}
          state="idle"
          name="Nan Crumbly"
          roleLabel="Grandma Who Hates Puzzles"
        />
      </div>
    </div>
  );
}
export const LeadsAndCritics: Story = {
  name: "Leads + critic personas",
  parameters: { layout: "fullscreen" },
  render: () => <Personas />,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", { name: "Wren Quillby, Wordsmith lead, idle" }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Critic 7, Grumpy Art Critic, idle" }),
    ).toBeVisible();
  },
};
export const LeadsAndCriticsDark: Story = {
  name: "Leads + critic personas (dark)",
  parameters: { layout: "fullscreen" },
  globals: { theme: "dark" },
  render: () => <Personas />,
};

/** Keyboard: Tab focuses the bot (ring + tag), Enter and Space activate it; the bubble is its description. */
export const KeyboardAndLabel: Story = {
  args: {
    state: "working",
    bubble: "“I never touched the jar,” said the clerk, wiping his cuffs.",
  },
  play: async ({ args, canvas, userEvent }) => {
    const bot = canvas.getByRole("button", { name: "Pip Hollyworth, Scribe, working" });
    await expect(bot).toHaveAccessibleDescription(/I never touched the jar/);
    await userEvent.tab();
    await expect(bot).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onActivate).toHaveBeenCalledTimes(1);
    await userEvent.keyboard(" ");
    await expect(args.onActivate).toHaveBeenCalledTimes(2);
    await userEvent.click(bot);
    await expect(args.onActivate).toHaveBeenCalledTimes(3);
  },
};

export const Queued: Story = {
  args: { state: "queued", waitReason: "waiting on Wren" },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", { name: "Pip Hollyworth, Scribe, queued: waiting on Wren" }),
    ).toBeVisible();
    await expect(canvas.getByText(/waiting on Wren/)).toBeVisible();
  },
};

export const NeedsYou: Story = {
  args: { type: "director", state: "needs-you", name: "Marlo Threadwell" },
};

/** The bot's own beat of hatching ends with onDone (the <Hatch> wrapper sequences around it). */
export const HatchingDone: Story = {
  args: { state: "hatching" },
  play: async ({ args }) => {
    await waitFor(() => expect(args.onDone).toHaveBeenCalledTimes(1), { timeout: 2500 });
  },
};
export const RetiringDone: Story = {
  args: { state: "retiring" },
  play: async ({ args }) => {
    await waitFor(() => expect(args.onDone).toHaveBeenCalledTimes(1), { timeout: 2500 });
  },
};

/** Reduced motion: static poses, no blink, boil, pulse or z drift; one-shot states finish at once. */
function ReducedRow() {
  return (
    <div style={{ ...page, display: "flex", gap: 8, alignItems: "flex-end" }}>
      {BOT_STATES.map((s) => (
        <div key={s} style={{ ...cell, width: 168 }}>
          {sheetBot("scribe", s, { name: `Wren ${s}` })}
        </div>
      ))}
    </div>
  );
}
export const ReducedMotion: Story = {
  parameters: { layout: "fullscreen" },
  globals: { reducedMotion: "on" },
  render: () => <ReducedRow />,
  play: async ({ canvasElement, canvas }) => {
    const roots = canvasElement.querySelectorAll(".ce-bot");
    await expect(roots).toHaveLength(BOT_STATES.length);
    for (const el of roots) await expect(el).toHaveAttribute("data-still", "true");
    await waitFor(() => {
      const running = canvasElement
        .getAnimations({ subtree: true })
        .filter((a) => a.playState === "running");
      expect(running).toHaveLength(0);
    });
    await expect(
      canvas.getByRole("button", { name: "Wren working, Scribe, working" }),
    ).toBeVisible();
  },
};

/* ---------- Crowd of 20: the performance gate (spec §6 "Crowds") ---------- */
interface CrowdBot {
  type: BotType;
  variant: number;
  state: BotState;
  name: string;
  roleLabel?: string;
  lead?: boolean;
  waitReason?: string;
  bubble?: string;
}
const CROWD: CrowdBot[] = [
  { type: "director", variant: 0, state: "needs-you", name: "Marlo Threadwell" },
  {
    type: "archivist",
    variant: 0,
    state: "idle",
    name: "Dot Inkwhistle",
    roleLabel: "Lore Keeper",
  },
  {
    type: "archivist",
    variant: 1,
    state: "sleeping",
    name: "Fen Dustjacket",
    roleLabel: "Lore Keeper",
  },
  {
    type: "designer",
    variant: 0,
    state: "working",
    name: "Pip Hollyworth",
    roleLabel: "Designer",
    bubble: "Drafting the jump arc. Three tiles, one coyote beat.",
  },
  { type: "designer", variant: 1, state: "idle", name: "Mags Cluegrove", roleLabel: "Designer" },
  {
    type: "scribe",
    variant: 0,
    state: "working",
    name: "Wren Quillby",
    roleLabel: "Wordsmith",
    lead: true,
    bubble: WORK.scribe,
  },
  {
    type: "scribe",
    variant: 1,
    state: "queued",
    name: "Pell Inkpot",
    roleLabel: "Wordsmith",
    waitReason: "waiting on Pip",
  },
  {
    type: "scribe",
    variant: 2,
    state: "queued",
    name: "Mo Scrawlish",
    roleLabel: "Wordsmith",
    waitReason: "quota",
  },
  { type: "scribe", variant: 3, state: "idle", name: "Tibbs Jamwright", roleLabel: "Wordsmith" },
  {
    type: "artist",
    variant: 0,
    state: "sleeping",
    name: "Vi Smudgely",
    roleLabel: "Paint Slinger",
  },
  {
    type: "artist",
    variant: 1,
    state: "idle",
    name: "Ochre Dabsworth",
    roleLabel: "Paint Slinger",
  },
  {
    type: "coder",
    variant: 0,
    state: "working",
    name: "Bolt McFiddle",
    roleLabel: "Coder",
    bubble: "Wiring the jump to the input map. Door 3 still sticks.",
  },
  {
    type: "coder",
    variant: 1,
    state: "queued",
    name: "Cog Spanneroo",
    roleLabel: "Coder",
    waitReason: "memory",
  },
  { type: "builder", variant: 0, state: "idle", name: "Knobs Ottoline", roleLabel: "Builder" },
  {
    type: "inspector",
    variant: 0,
    state: "sleeping",
    name: "Sage Lookwell",
    roleLabel: "Lore Cop",
  },
  { type: "inspector", variant: 1, state: "idle", name: "Hawk Squintly", roleLabel: "Lore Cop" },
  { type: "critic", variant: 0, state: "idle", name: "Grit Harrumph", roleLabel: "Speedrunner" },
  {
    type: "critic",
    variant: 1,
    state: "sleeping",
    name: "Prue Footnote",
    roleLabel: "Lore Pedant",
  },
  {
    type: "critic",
    variant: 2,
    state: "sleeping",
    name: "Gub Gremlinson",
    roleLabel: "Chaos Gremlin",
  },
  {
    type: "critic",
    variant: 3,
    state: "idle",
    name: "Ada Squintwell",
    roleLabel: "Accessibility Advocate",
  },
];
const STAGE = { w: 1080, h: 560 } as const;

/** 20 bots, one rAF loop writing transforms through the forwarded refs (a stand-in for the real crowd loop):
 *  idle bots drift, the rest hold their spot. Reduced motion: no drift. */
function Crowd() {
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  const reduced = useMotionReduced();
  const [picked, setPicked] = useState<string | null>(null);
  const homes = CROWD.map((_, i) => ({
    x: 60 + (i % 5) * 200 + (Math.floor(i / 5) % 2) * 60,
    y: 150 + Math.floor(i / 5) * 105,
  }));
  useEffect(() => {
    // Parked bots are written once; only drifting ones are written per frame (as the real loop should).
    const place = (t: number, all = false) => {
      CROWD.forEach((b, i) => {
        const el = refs.current[i];
        const home = homes[i];
        if (!el || !home) return;
        const drift = b.state === "idle" && !reduced;
        if (!drift && !all) return;
        const x = home.x + (drift ? Math.sin(t / 2300 + i * 1.7) * 26 : 0);
        const y = home.y + (drift ? Math.cos(t / 3100 + i) * 8 : 0);
        el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
      });
    };
    place(0, true);
    if (reduced) return;
    let id = requestAnimationFrame(function loop(t) {
      place(t);
      id = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(id);
  });
  return (
    <div
      style={{ ...page, position: "relative", width: STAGE.w, height: STAGE.h, overflow: "hidden" }}
    >
      <p style={{ ...label, margin: 0 }} aria-live="polite">
        {picked ? `Peek: ${picked}` : "Crowd of 20 · 3 working · 3 queued · 1 needs you · 5 asleep"}
      </p>
      {CROWD.map((b, i) => (
        <Bot
          key={b.name}
          ref={(el) => {
            refs.current[i] = el;
          }}
          {...b}
          style={{ position: "absolute", left: 0, top: 0 }}
          onActivate={() => setPicked(b.name)}
        />
      ))}
    </div>
  );
}
export const CrowdOf20: Story = {
  name: "Crowd of 20",
  parameters: { layout: "fullscreen" },
  render: () => <Crowd />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(canvasElement.querySelectorAll(".ce-bot")).toHaveLength(20);
    await expect(canvasElement.querySelectorAll('.ce-bot[data-state="working"]')).toHaveLength(3);
    await userEvent.click(canvas.getByRole("button", { name: /^Bolt McFiddle, Coder, working$/ }));
    await expect(canvas.getByText("Peek: Bolt McFiddle")).toBeVisible();
  },
};
export const CrowdOf20Dark: Story = {
  name: "Crowd of 20 (dark)",
  parameters: { layout: "fullscreen" },
  globals: { theme: "dark" },
  render: () => <Crowd />,
};

/** Eyes follow the pointer (the parent computes gaze; the face springs to it without re-rendering the body). */
function Follow() {
  const box = useRef<HTMLDivElement>(null);
  const [gaze, setGaze] = useState<{ x: number; y: number } | null>(null);
  return (
    <div
      ref={box}
      style={{
        ...page,
        display: "flex",
        gap: 28,
        padding: "80px 40px 48px",
        alignItems: "flex-end",
      }}
      onPointerMove={(e) => {
        const r = box.current?.getBoundingClientRect();
        if (!r) return;
        const dx = e.clientX - (r.left + r.width / 2);
        const dy = e.clientY - (r.top + r.height * 0.6);
        const k = Math.min(1, Math.hypot(dx, dy) / 200) / (Math.hypot(dx, dy) || 1);
        setGaze({ x: dx * k, y: dy * k });
      }}
      onPointerLeave={() => setGaze(null)}
    >
      {TYPES.map((t) => (
        <Bot key={t} type={t} variant={0} state="idle" name={nameOf(t)} gaze={gaze} />
      ))}
    </div>
  );
}
export const Interactive: Story = {
  parameters: { layout: "fullscreen" },
  render: () => <Follow />,
  play: async ({ canvas, userEvent }) => {
    const artist = canvas.getByRole("button", { name: "Vi Smudgely, Artist, idle" });
    await userEvent.hover(artist);
    await expect(artist).toBeVisible();
    await userEvent.unhover(artist);
  },
};
