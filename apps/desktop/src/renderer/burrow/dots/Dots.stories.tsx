import type { BotType } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { DotStage, type DotStageHandle, type StageDot } from "./DotStage";
import { type DotState, dotLookOf } from "./dot-look";
import { SWARM_STYLES, type SwarmStyle } from "./swarm";

type Density = keyof typeof SWARM_STYLES;
interface Args {
  density: Density;
  working: SwarmStyle["working"];
  state: DotState;
}

const meta = {
  title: "Burrow/Dots",
  parameters: { layout: "fullscreen" },
  args: { density: "dust", working: "projector", state: "idle" },
  argTypes: {
    density: { control: "inline-radio", options: Object.keys(SWARM_STYLES) },
    working: { control: "inline-radio", options: ["projector", "morph"] },
    state: {
      control: "select",
      options: [
        "idle",
        "working",
        "queued",
        "needs-you",
        "sleeping",
        "done",
        "failed",
        "hatching",
        "retiring",
      ],
    },
  },
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<Args>;

const ROLES: BotType[] = [
  "director",
  "archivist",
  "designer",
  "coder",
  "artist",
  "sound",
  "scribe",
  "inspector",
  "builder",
  "tester",
  "critic",
];
const NAMES: Partial<Record<BotType, string>> = {
  director: "Marlo Threadwell",
  archivist: "Dot Inkwhistle",
  designer: "Ada Gridley",
  coder: "Bit McByte",
  artist: "Vi Smudgely",
  sound: "Hum Bellweather",
  scribe: "Wren Quillby",
  inspector: "Sage Lookwell",
  builder: "Bolt McFiddle",
  tester: "Joy Padsworth",
  critic: "Grit Harrumph",
};

const styleOf = (a: Args): SwarmStyle => ({ ...SWARM_STYLES[a.density], working: a.working });

const page: CSSProperties = {
  position: "relative",
  background: "var(--ce-canvas)",
  color: "var(--ce-text)",
  font: "400 13.5px/1.3 var(--font-ui)",
};
const caption: CSSProperties = {
  position: "absolute",
  transform: "translateX(-50%)",
  textAlign: "center",
  font: "600 12px/1.25 var(--font-ui)",
  color: "var(--ce-text-muted)",
  pointerEvents: "none",
  whiteSpace: "nowrap",
};

/** A labelled grid of Dots on one stage. */
function Grid({
  cells,
  look,
  cols,
  cellW = 150,
  cellH = 190,
}: {
  cells: { dot: Omit<StageDot, "x" | "y">; label: string }[];
  look: SwarmStyle;
  cols: number;
  cellW?: number;
  cellH?: number;
}) {
  const rows = Math.ceil(cells.length / cols);
  const w = cols * cellW;
  const h = rows * cellH;
  const dots = useMemo(
    () =>
      cells.map((c, i) => ({
        ...c.dot,
        x: (i % cols) * cellW + cellW / 2,
        y: Math.floor(i / cols) * cellH + cellH * 0.62,
      })),
    [cells, cols, cellW, cellH],
  );
  return (
    <div style={{ ...page, width: w, height: h }}>
      <DotStage dots={dots} look={look} style={{ position: "absolute", inset: 0 }} />
      {cells.map((c, i) => (
        <div
          key={c.dot.id}
          style={{
            ...caption,
            left: (i % cols) * cellW + cellW / 2,
            top: Math.floor(i / cols) * cellH + cellH - 30,
          }}
        >
          {c.label}
        </div>
      ))}
    </div>
  );
}

/** Every studio role, all in one state (pick it in Controls). */
export const Gallery: Story = {
  render: (a) => {
    const cells = ROLES.map((type) => ({
      dot: {
        id: `g-${type}`,
        type,
        variant: 0,
        state: a.state,
        name: NAMES[type] ?? dotLookOf(type).label,
      },
      label: dotLookOf(type).label,
    }));
    return (
      <div style={{ ...page, padding: 24, minHeight: "100vh", boxSizing: "border-box" }}>
        <Grid cells={cells} look={styleOf(a)} cols={6} cellH={210} />
      </div>
    );
  },
};

/** Every role at work: the symbol each swarm builds. */
export const Working: Story = { ...Gallery, args: { state: "working" } };

const STATES: DotState[] = ["idle", "working", "queued", "needs-you", "sleeping", "done", "failed"];

/** One role through every state, plus hatch and retire on a loop. */
export const States: Story = {
  render: (a) => <StatesSheet args={a} />,
};
function StatesSheet({ args }: { args: Args }) {
  // Hatch and retire replay every 3.2 s (a fresh id hatches; the retiring one comes back).
  const [cycle, setCycle] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setCycle((c) => c + 1), 3200);
    return () => window.clearInterval(t);
  }, []);
  const cells = useMemo(
    () => [
      ...STATES.map((state) => ({
        dot: { id: `s-${state}`, type: "coder" as BotType, variant: 0, state, name: "Bit McByte" },
        label: state,
      })),
      {
        dot: {
          id: `s-hatch-${cycle}`,
          type: "coder" as BotType,
          variant: 0,
          state: "hatching" as DotState,
          name: "Bit McByte",
        },
        label: "hatching",
      },
      {
        dot: {
          id: `s-retire-${Math.floor(cycle / 1)}`,
          type: "coder" as BotType,
          variant: 0,
          state: (cycle % 2 === 0 ? "retiring" : "idle") as DotState,
          name: "Bit McByte",
        },
        label: "retiring",
      },
    ],
    [cycle],
  );
  return (
    <div style={{ ...page, padding: 24, minHeight: "100vh", boxSizing: "border-box" }}>
      <Grid cells={cells} look={styleOf(args)} cols={9} cellW={130} cellH={210} />
    </div>
  );
}

/** Same-role copies: shade and trait (none, antenna, tuft, moons), a lead (red satellites), the Director. */
export const Variants: Story = {
  render: (a) => {
    const cells = [
      ...Array.from({ length: 8 }, (_, i) => ({
        dot: {
          id: `v-${i}`,
          type: "artist" as BotType,
          variant: i,
          state: a.state,
          name: `Vi ${i}`,
        },
        label: `artist #${i}`,
      })),
      {
        dot: {
          id: "v-lead",
          type: "coder" as BotType,
          variant: 0,
          state: a.state,
          lead: true,
          name: "Bit McByte",
        },
        label: "coder lead",
      },
      {
        dot: {
          id: "v-dir",
          type: "director" as BotType,
          variant: 0,
          state: a.state,
          name: "Marlo Threadwell",
        },
        label: "director",
      },
    ];
    return (
      <div style={{ ...page, padding: 24, minHeight: "100vh", boxSizing: "border-box" }}>
        <Grid cells={cells} look={styleOf(a)} cols={5} cellH={170} />
      </div>
    );
  },
};

/** Full morph vs projector, side by side, for three working roles. */
export const MorphVsProjector: Story = {
  render: (a) => {
    const cells = (["coder", "sound", "builder"] as BotType[]).map((type) => ({
      dot: { id: `m-${type}`, type, variant: 0, state: "working" as DotState, name: "x" },
      label: dotLookOf(type).label,
    }));
    return (
      <div style={{ ...page, padding: 24, display: "flex", gap: 32, minHeight: "100vh" }}>
        {(["projector", "morph"] as const).map((working) => (
          <div key={working}>
            <div style={{ font: "600 13px/1 var(--font-ui)", marginBottom: 8 }}>{working}</div>
            <Grid
              cells={cells}
              look={{ ...SWARM_STYLES[a.density], working }}
              cols={3}
              cellH={210}
            />
          </div>
        ))}
      </div>
    );
  },
};

const CROWD: BotType[] = [
  "director",
  "archivist",
  "designer",
  "coder",
  "coder",
  "coder",
  "artist",
  "artist",
  "sound",
  "scribe",
  "inspector",
  "builder",
  "tester",
  "tester",
  "critic",
  "critic",
  "critic",
  "coder",
  "scribe",
  "builder",
];
const CROWD_STATES: DotState[] = ["idle", "working", "working", "idle", "queued", "sleeping"];

/** Twenty Dots roaming, working and messaging (≤ 3 flights at once), with a live frame-rate readout. */
export const Crowd20: Story = {
  render: (a) => <CrowdScene args={a} />,
};
function CrowdScene({ args }: { args: Args }) {
  const W = 1180;
  const H = 700;
  const stage = useRef<DotStageHandle>(null);
  const fps = useRef<HTMLSpanElement>(null);
  const [tick, setTick] = useState(0);
  const base = useMemo(() => {
    const counts = new Map<BotType, number>();
    return CROWD.map((type, i) => {
      const n = counts.get(type) ?? 0;
      counts.set(type, n + 1);
      return {
        id: `c-${i}`,
        type,
        variant: n,
        lead: n === 0 && type === "coder",
        name: NAMES[type] ?? type,
      };
    });
  }, []);
  // Every 1.4 s a few Dots pick a new spot and maybe a new state.
  const [spots, setSpots] = useState(() =>
    base.map((_, i) => ({
      x: 90 + ((i * 197) % (W - 180)),
      y: 110 + ((i * 131) % (H - 200)),
      state: (i === 0 ? "needs-you" : CROWD_STATES[i % CROWD_STATES.length]) as DotState,
    })),
  );
  useEffect(() => {
    let seed = 7;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const t = window.setInterval(() => {
      setTick((k) => k + 1);
      setSpots((prev) =>
        prev.map((p, i) => {
          if (i === 0 || rnd() > 0.3) return p;
          return {
            x: 90 + rnd() * (W - 180),
            y: 120 + rnd() * (H - 220),
            state: CROWD_STATES[Math.floor(rnd() * CROWD_STATES.length)] ?? "idle",
          };
        }),
      );
      const from = 1 + Math.floor(rnd() * (base.length - 1));
      const to = Math.floor(rnd() * base.length);
      if (from !== to) stage.current?.send(`c-${from}`, `c-${to}`);
    }, 1400);
    return () => window.clearInterval(t);
  }, [base]);
  useEffect(() => {
    let raf = 0;
    let frames = 0;
    let since = performance.now();
    const loop = (now: number) => {
      frames++;
      if (now - since >= 1000) {
        if (fps.current)
          fps.current.textContent = `${Math.round((frames * 1000) / (now - since))} fps`;
        frames = 0;
        since = now;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  const dots = useMemo(
    () =>
      base.map((b, i) => {
        const s = spots[i] ?? { x: 0, y: 0, state: "idle" as DotState };
        return { ...b, x: s.x, y: s.y, state: s.state };
      }),
    [base, spots],
  );
  return (
    <div style={{ ...page, width: W, height: H }} data-tick={tick}>
      <DotStage
        ref={stage}
        dots={dots}
        look={styleOf(args)}
        style={{ position: "absolute", inset: 0 }}
      />
      <span
        ref={fps}
        data-testid="fps"
        style={{ position: "absolute", right: 12, top: 10, font: "600 12px/1 var(--font-ui)" }}
      >
        – fps
      </span>
    </div>
  );
}

/** Hover a Dot (it leans in and brightens, eyes follow the pointer); click it (a burst, a bounce, its symbol). */
export const Playground: Story = {
  render: (a) => <PlaygroundScene args={a} />,
};
function PlaygroundScene({ args }: { args: Args }) {
  const stage = useRef<DotStageHandle>(null);
  const dots: StageDot[] = useMemo(
    () => [
      {
        id: "p-dir",
        type: "director",
        variant: 0,
        state: "idle",
        name: "Marlo Threadwell",
        x: 160,
        y: 200,
      },
      {
        id: "p-coder",
        type: "coder",
        variant: 0,
        state: "idle",
        name: "Bit McByte",
        x: 360,
        y: 210,
      },
      {
        id: "p-sound",
        type: "sound",
        variant: 0,
        state: "idle",
        name: "Hum Bellweather",
        x: 540,
        y: 200,
      },
      {
        id: "p-test",
        type: "tester",
        variant: 1,
        state: "idle",
        name: "Joy Padsworth",
        x: 720,
        y: 210,
      },
    ],
    [],
  );
  return (
    <div style={{ ...page, width: 880, height: 360 }}>
      <DotStage
        ref={stage}
        dots={dots}
        look={styleOf(args)}
        style={{ position: "absolute", inset: 0 }}
      />
      <button
        type="button"
        style={{ position: "absolute", left: 16, bottom: 16 }}
        onClick={() => stage.current?.send("p-dir", "p-test")}
      >
        Send a message
      </button>
    </div>
  );
}

const WORK_TYPES: BotType[] = ["coder", "sound", "builder", "artist", "scribe"];

/** Idle ↔ working every 5 s: the still icon wakes into its animation (the coder's opens a typing window). */
export const WorkToggle: Story = {
  render: (a) => <WorkToggleScene args={a} />,
};
function WorkToggleScene({ args }: { args: Args }) {
  const [working, setWorking] = useState(false);
  useEffect(() => {
    const t = window.setInterval(() => setWorking((w) => !w), 5000);
    return () => window.clearInterval(t);
  }, []);
  const dots: StageDot[] = useMemo(
    () =>
      WORK_TYPES.map((type, i) => ({
        id: `w-${type}`,
        type,
        variant: 0,
        state: working ? "working" : "idle",
        name: NAMES[type] ?? type,
        x: 110 + i * 170,
        y: 230,
      })),
    [working],
  );
  return (
    <div style={{ ...page, width: 920, height: 330 }}>
      <DotStage dots={dots} look={styleOf(args)} style={{ position: "absolute", inset: 0 }} />
      <div style={{ ...caption, left: 460, top: 290 }}>{working ? "working" : "idle"}</div>
    </div>
  );
}

const CREW: BotType[] = ["coder", "artist", "sound", "builder"];

/**
 * A crew's life on a 12 s loop: the Director hatches four Dots (they stream out of it), hands each its work by
 * paper plane, they message each other while working, three finish (happy, then home into the Director) and one
 * fails (X X eyes) and retires. Then it starts over.
 */
export const Lifecycle: Story = {
  render: (a) => <LifecycleScene args={a} />,
};
function LifecycleScene({ args }: { args: Args }) {
  const stage = useRef<DotStageHandle>(null);
  const [cycle, setCycle] = useState(0);
  const [states, setStates] = useState<Record<string, DotState>>({});
  const [gone, setGone] = useState<Set<string>>(new Set());
  const ids = useMemo(() => CREW.map((_, i) => `l${cycle}-${i}`), [cycle]);
  useEffect(() => {
    const at = (ms: number, f: () => void) => window.setTimeout(f, ms);
    const set = (id: string, s: DotState) => setStates((m) => ({ ...m, [id]: s }));
    const send = (a: string, b: string) => stage.current?.send(a, b);
    const timers = [
      ...ids.map((id, i) => at(150 * i, () => set(id, "hatching"))),
      ...ids.map((id, i) =>
        at(1800 + 320 * i, () => {
          send("l-dir", id);
          at(620, () => set(id, "working"));
        }),
      ),
      at(4300, () => send(ids[0] ?? "", ids[1] ?? "")),
      at(5000, () => send(ids[2] ?? "", ids[3] ?? "")),
      at(5600, () => send(ids[1] ?? "", ids[0] ?? "")),
      at(6200, () => send(ids[3] ?? "", "l-dir")),
      ...ids.slice(0, 3).map((id, i) => at(7200 + 450 * i, () => set(id, "done"))),
      at(7600, () => set(ids[3] ?? "", "failed")),
      at(10400, () => set(ids[3] ?? "", "retiring")),
      at(12500, () => setCycle((c) => c + 1)),
    ];
    return () => {
      for (const t of timers) window.clearTimeout(t);
    };
  }, [ids]);
  const dots: StageDot[] = useMemo(
    () => [
      {
        id: "l-dir",
        type: "director",
        variant: 0,
        state: "idle",
        name: "Marlo Threadwell",
        x: 150,
        y: 250,
      },
      ...ids.flatMap((id, i): StageDot[] => {
        const state = states[id];
        if (!state || gone.has(id)) return [];
        const type = CREW[i] ?? "coder";
        return [
          { id, type, variant: 0, state, name: NAMES[type] ?? type, x: 400 + i * 150, y: 250 },
        ];
      }),
    ],
    [ids, states, gone],
  );
  return (
    <div style={{ ...page, width: 1000, height: 360 }}>
      <DotStage
        ref={stage}
        dots={dots}
        look={styleOf(args)}
        style={{ position: "absolute", inset: 0 }}
        onSettled={(id) => {
          const s = states[id];
          if (s === "hatching") setStates((m) => ({ ...m, [id]: "idle" }));
          if (s === "done" || s === "retiring") setGone((g) => new Set(g).add(id));
        }}
      />
    </div>
  );
}

const MSG_TYPES: BotType[] = ["director", "designer", "coder", "tester", "critic"];

/** Five Dots passing messages: paper planes on dotted trails, watched by sender and receiver, a ring on landing. */
export const Messages: Story = {
  render: (a) => <MessagesScene args={a} />,
};
function MessagesScene({ args }: { args: Args }) {
  const stage = useRef<DotStageHandle>(null);
  const dots: StageDot[] = useMemo(
    () =>
      MSG_TYPES.map((type, i) => {
        const a = (i / MSG_TYPES.length) * Math.PI * 2 - Math.PI / 2;
        return {
          id: `m-${i}`,
          type,
          variant: 0,
          state: (i === 2 ? "working" : "idle") as DotState,
          name: NAMES[type] ?? type,
          x: 420 + Math.cos(a) * 260,
          y: 250 + Math.sin(a) * 150,
        };
      }),
    [],
  );
  useEffect(() => {
    let k = 0;
    const pairs = [
      [0, 2],
      [2, 3],
      [3, 4],
      [4, 0],
      [1, 2],
      [0, 1],
    ] as const;
    const t = window.setInterval(() => {
      const [a, b] = pairs[k++ % pairs.length] ?? [0, 1];
      stage.current?.send(`m-${a}`, `m-${b}`);
    }, 900);
    return () => window.clearInterval(t);
  }, []);
  return (
    <div style={{ ...page, width: 840, height: 470 }}>
      <DotStage
        ref={stage}
        dots={dots}
        look={styleOf(args)}
        style={{ position: "absolute", inset: 0 }}
      />
    </div>
  );
}
