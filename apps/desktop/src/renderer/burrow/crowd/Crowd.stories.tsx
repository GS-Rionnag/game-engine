import type { Meta, StoryObj } from "@storybook/react-vite";
import { useMemo, useRef, useState } from "react";
import { expect, userEvent, waitFor } from "storybook/test";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import {
  type Agent,
  atRest,
  type Behaviour,
  createRng,
  type Rect,
  step,
  type Vec,
  type World,
} from "./crowd-sim";
import { useCrowdLoop, writeTransforms } from "./useCrowdLoop";

// Placeholder circles only: the real Bot component is built separately and is deliberately not imported here.

const BOARD: Rect = { x: 300, y: 170, w: 300, h: 210 };
const CHAT: Rect = { x: 700, y: 0, w: 200, h: 560 };
const WORLD: World = {
  bounds: { x: 0, y: 0, w: 900, h: 560 },
  avoid: [BOARD, CHAT],
  napArea: { x: 24, y: 430, w: 250, h: 106 },
  seed: 7,
};

const GROUP_HUE: Record<string, number> = {
  scribe: 28,
  tinker: 205,
  critic: 330,
  archivist: 150,
  director: 265,
};

type Mode = "mixed" | "bed" | "wander";

/** 20 bots: 6 wander, 4 work on the board, 3 queue, 3 asleep, 2 gather, 2 hold. */
const CREW: { group: string; mixed: Behaviour }[] = [
  ...["scribe", "scribe", "tinker", "tinker", "critic", "critic"].map((group) => ({
    group,
    mixed: { kind: "wander" } as Behaviour,
  })),
  ...(
    [
      ["tinker", { x: 380, y: 235 }],
      ["tinker", { x: 520, y: 235 }],
      ["scribe", { x: 380, y: 325 }],
      ["scribe", { x: 520, y: 325 }],
    ] as [string, Vec][]
  ).map(([group, target]) => ({ group, mixed: { kind: "work", target } as Behaviour })),
  ...["scribe", "tinker", "tinker"].map((group) => ({
    group,
    mixed: { kind: "queue", spot: { x: 640, y: 470 } } as Behaviour,
  })),
  ...["critic", "critic", "critic"].map((group) => ({
    group,
    mixed: { kind: "sleep" } as Behaviour,
  })),
  ...["archivist", "archivist"].map((group) => ({
    group,
    mixed: { kind: "gather", around: BOARD } as Behaviour,
  })),
  { group: "director", mixed: { kind: "hold", at: { x: 640, y: 50 } } },
  { group: "director", mixed: { kind: "hold", at: { x: 640, y: 100 } } },
];

/** Where the crew starts: the free strip left of the board. Deterministic. */
function spawn(count: number, near?: Rect): Vec[] {
  const rng = createRng(3);
  return Array.from({ length: count }, () =>
    near
      ? { x: near.x + rng() * near.w, y: near.y - 90 + rng() * 80 }
      : { x: 40 + rng() * 220, y: 40 + rng() * 350 },
  );
}

function makeCrew(mode: Mode): Agent[] {
  const spots = spawn(CREW.length, mode === "bed" ? WORLD.napArea : undefined);
  return CREW.map((c, i) => ({
    id: `bot-${String(i).padStart(2, "0")}`,
    group: c.group,
    pos: spots[i] ?? { x: 100, y: 100 },
    vel: { x: 0, y: 0 },
    radius: 14 + (i % 3),
    behaviour: mode === "mixed" ? c.mixed : mode === "bed" ? { kind: "sleep" } : { kind: "wander" },
  }));
}

function CrowdStage({ mode, startReduced, paused }: StageProps) {
  const refs = useRef(new Map<string, HTMLElement>()).current;
  const [reducedPicked, setReducedPicked] = useState(startReduced);
  const [chosen, setChosen] = useState<Mode>(mode);
  const osReduced = useMotionReduced();
  const reduced = reducedPicked || osReduced;
  const agents = useMemo(() => makeCrew(chosen), [chosen]);

  useCrowdLoop({ agents, world: WORLD, refs, reduced, paused });

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2 text-ui-sm text-muted">
        <button
          type="button"
          aria-pressed={reducedPicked}
          onClick={() => setReducedPicked((v) => !v)}
          className="rounded-md border border-line-soft bg-surface px-3 py-1.5 text-text aria-pressed:bg-accent-wash"
        >
          Reduced motion
        </button>
        {(["mixed", "wander", "bed"] as Mode[]).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={chosen === m}
            onClick={() => setChosen(m)}
            className="rounded-md border border-line-soft bg-surface px-3 py-1.5 text-text aria-pressed:bg-accent-wash"
          >
            {m === "mixed" ? "Mixed work" : m === "wander" ? "Everyone idle" : "All to bed"}
          </button>
        ))}
        <span>{reduced ? "rows" : "roaming"}</span>
      </div>
      <div
        data-testid="stage"
        className="relative overflow-hidden rounded-md border border-line-soft bg-canvas"
        style={{ width: WORLD.bounds.w, height: WORLD.bounds.h }}
      >
        <Zone rect={BOARD} label="board" />
        <Zone rect={CHAT} label="chat" />
        <Zone rect={WORLD.napArea} label="nap area" dashed />
        {agents.map((a) => (
          <div
            key={a.id}
            ref={(el) => {
              if (el) refs.set(a.id, el);
              else refs.delete(a.id);
            }}
            data-testid="bot"
            data-id={a.id}
            data-group={a.group}
            data-radius={a.radius}
            className="absolute top-0 left-0 grid place-items-center rounded-full text-[10px] font-semibold text-white"
            style={{
              width: a.radius * 2,
              height: a.radius * 2,
              margin: -a.radius,
              background: `hsl(${GROUP_HUE[a.group] ?? 0} 55% 48%)`,
              transform: "translate3d(-100px, -100px, 0)",
            }}
          >
            {a.id.slice(-2)}
          </div>
        ))}
      </div>
    </div>
  );
}

function Zone({ rect, label, dashed }: { rect: Rect; label: string; dashed?: boolean }) {
  return (
    <div
      className={`absolute grid place-items-center rounded-sm border text-ui-sm text-muted ${
        dashed ? "border-dashed border-line-soft" : "border-line-soft bg-surface"
      }`}
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
    >
      {label}
    </div>
  );
}

type StageProps = { mode: Mode; startReduced: boolean; paused?: boolean };

const meta = {
  title: "Burrow/Crowd",
  component: CrowdStage,
  parameters: { layout: "fullscreen" },
  args: { mode: "mixed", startReduced: false, paused: false },
  argTypes: { mode: { control: "inline-radio", options: ["mixed", "wander", "bed"] } },
} satisfies Meta<typeof CrowdStage>;
export default meta;

type Story = StoryObj<typeof meta>;

const POS = /translate3d\((-?[\d.]+)px, (-?[\d.]+)px, 0(?:px)?\)/;

/** Parse the transform each bot element carries (the only thing the loop writes). */
function readBots(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>('[data-testid="bot"]')].map((el) => {
    const m = POS.exec(el.style.transform);
    return {
      el,
      id: el.dataset.id ?? "",
      r: Number(el.dataset.radius),
      x: m ? Number(m[1]) : Number.NaN,
      y: m ? Number(m[2]) : Number.NaN,
    };
  });
}

/** Resolves once no inline style has changed for `quietMs`: the loop has stopped writing. */
function whenQuiet(root: HTMLElement, quietMs: number, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    let changes = 0;
    let quiet = window.setTimeout(done, quietMs);
    const obs = new MutationObserver(() => {
      changes++;
      window.clearTimeout(quiet);
      quiet = window.setTimeout(done, quietMs);
    });
    const hard = window.setTimeout(() => {
      obs.disconnect();
      window.clearTimeout(quiet);
      reject(new Error(`still writing after ${timeoutMs} ms`));
    }, timeoutMs);
    function done() {
      obs.disconnect();
      window.clearTimeout(hard);
      resolve(changes);
    }
    obs.observe(root, { attributes: true, attributeFilter: ["style"], subtree: true });
  });
}

function expectNoOverlap(bots: ReturnType<typeof readBots>) {
  for (let i = 0; i < bots.length; i++)
    for (let j = i + 1; j < bots.length; j++) {
      const a = bots[i];
      const b = bots[j];
      if (a && b) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(a.r + b.r - 1);
    }
}

/** Twenty placeholder bots, every behaviour at once: they walk, pace, sway, sleep and gather around the board. */
export const Mixed: Story = {
  play: async ({ canvasElement }) => {
    const stage = await waitFor(() => {
      const el = canvasElement.querySelector<HTMLElement>('[data-testid="stage"]');
      if (!el) throw new Error("no stage");
      return el;
    });
    await waitFor(() => expect(readBots(stage).filter((b) => b.x >= 0)).toHaveLength(20));
    const before = readBots(stage).map((b) => `${b.x},${b.y}`);
    await waitFor(() => expect(readBots(stage).map((b) => `${b.x},${b.y}`)).not.toEqual(before), {
      timeout: 4000,
    });
    // Nothing is inside the board or chat, and everything is inside the stage.
    for (const b of readBots(stage)) {
      expect(b.x).toBeGreaterThanOrEqual(b.r - 0.5);
      expect(b.x).toBeLessThanOrEqual(WORLD.bounds.w - b.r + 0.5);
      for (const rect of WORLD.avoid) {
        const inside =
          b.x > rect.x - b.r &&
          b.x < rect.x + rect.w + b.r &&
          b.y > rect.y - b.r &&
          b.y < rect.y + rect.h + b.r;
        expect(inside).toBe(false);
      }
    }
  },
};

/** Reduced motion: no roaming. Bots sit in tidy rows, written once; the loop never runs. */
export const ReducedMotion: Story = {
  args: { startReduced: true },
  play: async ({ canvasElement }) => {
    const stage = await waitFor(() => {
      const el = canvasElement.querySelector<HTMLElement>('[data-testid="stage"]');
      if (!el) throw new Error("no stage");
      return el;
    });
    await waitFor(() => expect(readBots(stage).every((b) => b.x >= 0)).toBe(true));
    const rows = readBots(stage);
    expectNoOverlap(rows);
    for (const b of rows) {
      expect(b.x).toBeGreaterThanOrEqual(b.r - 0.5);
      expect(b.y).toBeLessThanOrEqual(WORLD.bounds.h - b.r + 0.5);
    }
    // Idle costs nothing: no style writes at all once the rows are laid out.
    expect(await whenQuiet(stage, 400, 3000)).toBe(0);
  },
};

/** Toggling reduced motion mid-flight snaps the roaming crowd into rows and stops the loop. */
export const ToggleReducedMotion: Story = {
  play: async ({ canvasElement, canvas }) => {
    const stage = await waitFor(() => {
      const el = canvasElement.querySelector<HTMLElement>('[data-testid="stage"]');
      if (!el) throw new Error("no stage");
      return el;
    });
    await waitFor(() => expect(readBots(stage).every((b) => b.x >= 0)).toBe(true));
    await userEvent.click(canvas.getByRole("button", { name: "Reduced motion" }));
    await waitFor(() => expect(canvas.getByText("rows")).toBeVisible());
    expectNoOverlap(readBots(stage));
    expect(await whenQuiet(stage, 400, 3000)).toBe(0);
  },
};

/** Everyone to bed: the crowd drifts into the nap area, piles up without overlap, and the loop stops by itself. */
export const AllAsleep: Story = {
  args: { mode: "bed" },
  parameters: { testTimeout: 30000 },
  play: async ({ canvasElement }) => {
    const stage = await waitFor(() => {
      const el = canvasElement.querySelector<HTMLElement>('[data-testid="stage"]');
      if (!el) throw new Error("no stage");
      return el;
    });
    await waitFor(() => expect(readBots(stage).every((b) => b.x >= 0)).toBe(true));
    await whenQuiet(stage, 800, 25000);
    const pile = readBots(stage);
    expectNoOverlap(pile);
    const nap = WORLD.napArea;
    for (const b of pile) {
      expect(b.x).toBeGreaterThanOrEqual(nap.x - 1);
      expect(b.x).toBeLessThanOrEqual(nap.x + nap.w + 1);
      expect(b.y).toBeGreaterThanOrEqual(nap.y - 1);
      expect(b.y).toBeLessThanOrEqual(nap.y + nap.h + 1);
    }
  },
};

const percentile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;

/**
 * Measures the per-frame main-thread cost of 20 bots: `step` plus the transform writes, and the same with a forced
 * style and layout flush on top (an upper bound for what the browser adds before paint). The numbers print to the
 * console and into the story. The loop inside the stage is paused so only this measurement runs.
 */
export const FrameCost: Story = {
  args: { paused: true },
  parameters: { testTimeout: 30000 },
  play: async ({ canvasElement }) => {
    const stage = await waitFor(() => {
      const el = canvasElement.querySelector<HTMLElement>('[data-testid="stage"]');
      if (!el) throw new Error("no stage");
      return el;
    });
    const refs = new Map<string, HTMLElement>();
    for (const el of stage.querySelectorAll<HTMLElement>('[data-testid="bot"]'))
      if (el.dataset.id) refs.set(el.dataset.id, el);
    expect(refs.size).toBe(20);

    const rng = createRng(WORLD.seed);
    const written = new WeakMap<HTMLElement, string>();
    let agents = makeCrew("mixed");
    const frames = 360;
    const warmup = 60;
    const work: number[] = [];
    const flushed: number[] = [];
    const interval: number[] = [];
    let lastTs = 0;

    await new Promise<void>((resolve) => {
      let n = 0;
      const tick = (ts: number) => {
        const t0 = performance.now();
        agents = step(agents, WORLD, ts - lastTs || 16.7, rng);
        writeTransforms(agents, refs, written);
        const t1 = performance.now();
        void stage.offsetHeight; // force style + layout for what we just wrote
        const t2 = performance.now();
        if (n >= warmup) {
          work.push(t1 - t0);
          flushed.push(t2 - t0);
          interval.push(ts - lastTs);
        }
        lastTs = ts;
        if (++n < frames) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame((ts) => {
        lastTs = ts;
        requestAnimationFrame(tick);
      });
    });

    const stat = (xs: number[]) => {
      const s = [...xs].sort((a, b) => a - b);
      return { p50: percentile(s, 0.5), p95: percentile(s, 0.95), max: s.at(-1) ?? 0 };
    };
    const w = stat(work);
    const f = stat(flushed);
    const i = stat(interval);
    const fmt = (x: { p50: number; p95: number; max: number }) =>
      `p50 ${x.p50.toFixed(3)} ms, p95 ${x.p95.toFixed(3)} ms, max ${x.max.toFixed(3)} ms`;
    const line = `[crowd] 20 bots, ${frames - warmup} frames | step+writes: ${fmt(w)} | +style/layout flush: ${fmt(f)} | frame interval: ${fmt(i)} | at rest: ${atRest(agents)}`;
    console.info(line);
    stage.setAttribute("data-frame-cost", line);

    // DESIGN.md 4.4: main-thread work stays well inside the 16.7 ms frame; the sim should be a small slice of it.
    expect(w.p95).toBeLessThan(4);
    expect(f.p95).toBeLessThan(8);
  },
};
