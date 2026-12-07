import type { BotType } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { expect, waitFor } from "storybook/test";
import {
  assignRest,
  assignSpots,
  type BubbleSide,
  bubbleHeight,
  bubbleRect,
  DOT_BOX,
  DOT_BOX_DY,
  DOT_REACH,
  dotBoxAt,
  type Place,
  placeBubbles,
  placeOf,
  resolveStage,
  sideOf,
  wanderField,
} from "../../screens/Burrow/layout";
import { checkBurrowLayout, checkBurrowLayoutOverFrames } from "../../screens/Burrow/layout-check";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { DotStage, type DotStageHandle, type StageDot } from "../dots/DotStage";
import type { Rect, Vec } from "./crowd-sim";
import { useDotWander } from "./useDotWander";
import type { WanderDot } from "./wander";

/* Idle Dots wandering (U7) on a Burrow-shaped stage: the real stage layout (resolveStage), the board, the Director's
   corner, working Dots with bubbles, and idle and napping Dots drifting in their private cells. The same wiring the
   Burrow screen uses: `useDotWander` writes the `positions` map `DotStage` reads each frame, and the keep-out rects
   come from `wanderField` (working spots + the bubbles as placed). The layout check runs over several frames. */

interface Args {
  width: number;
  height: number;
  /** Dots working at the board (each with a bubble). */
  working: number;
  /** Idle Dots, every third one napping. */
  idle: number;
  /** After this many ms the first idle Dot gets an order and goes to work (0: never). */
  orderAtMs: number;
}

const TYPES: BotType[] = [
  "coder",
  "scribe",
  "artist",
  "sound",
  "designer",
  "archivist",
  "inspector",
  "builder",
  "tester",
  "critic",
];
const SAYS = [
  "Pinning the jump arc to the platform edges.",
  "Three palettes drafted, picking the warmest.",
  "The tune loops cleanly now.",
  "Level two is longer than it looks.",
  "Swapping the sprite sheet for the lantern.",
];
const HEADER_H = 72;
const STRIP_H = 36;

const CSS = `
.ws-bubble-host{position:absolute;left:0;top:0;width:0;height:0}
.ws-bubble{position:absolute;box-sizing:border-box;width:172px;padding:7px 11px 8px;border:1px solid var(--ce-line);border-radius:12px;background:var(--ce-surface-raised);color:var(--ce-text);font:italic 400 12.5px/16.5px var(--font-text);opacity:0}
.ws-bubble-host[data-bside]:not([data-bside=none]) .ws-bubble{opacity:1}
`;

/** Where each side puts the bubble relative to the Dot's centre (the same rule `bubbleRect` uses). */
function bubbleStyle(side: BubbleSide, at: Vec, h: number) {
  const r = bubbleRect(side, { x: at.x, y: at.y - DOT_BOX_DY }, DOT_BOX, h);
  return { left: r.x - at.x, top: r.y - at.y, height: h };
}

function WanderStage({ width, height, working, idle, orderAtMs }: Args) {
  const reduced = useMotionReduced();
  const stageH = height - HEADER_H - STRIP_H;
  const layout = useMemo(
    () =>
      resolveStage({
        w: width,
        h: stageH,
        drawer: "closed",
        panel: null,
        chatOpen: false,
        pillBottom: null,
        stripW: 260,
        criticsOn: false,
        criticsAuto: true,
        stamps: { drawer: 0, chat: 0, panel: 0 },
      }).layout,
    [width, stageH],
  );
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<DotStageHandle>(null);
  const positions = useRef(new Map<string, Vec>()).current;

  const [ordered, setOrdered] = useState<string[]>([]);
  useEffect(() => {
    if (orderAtMs <= 0) return;
    const t = setTimeout(() => setOrdered(["i0"]), orderAtMs);
    return () => clearTimeout(t);
  }, [orderAtMs]);
  const workIds = useMemo(
    () => [...Array.from({ length: working }, (_, i) => `w${i}`), ...ordered],
    [working, ordered],
  );
  const idleIds = useMemo(
    () => Array.from({ length: idle }, (_, i) => `i${i}`).filter((id) => !ordered.includes(id)),
    [idle, ordered],
  );
  const spotOf = useMemo(
    () => assignSpots(new Map(), workIds, layout.workSpots.length),
    [workIds, layout.workSpots.length],
  );
  const used = useMemo(() => [...new Set(spotOf.values())], [spotOf]);
  // The same order of rest places the Burrow screen uses.
  const places = useMemo<Place[]>(() => {
    const { board } = layout;
    const open = (p: Vec) => p.y > board.y + board.h || p.x > board.x + board.w;
    const sideRank: Record<string, number> = { s: 0, e: 1, n: 2, w: 3 };
    const free = layout.workSpots
      .filter((_, i) => !used.includes(i))
      .sort((a, b) => (sideRank[a.side] ?? 4) - (sideRank[b.side] ?? 4));
    return [
      ...layout.restSpots.filter(open).map(placeOf),
      ...free.map(placeOf),
      ...layout.restSpots.filter((p) => !open(p)).map(placeOf),
    ];
  }, [layout, used]);
  // A Dot keeps the rest place it had, as on the Burrow screen.
  const restRef = useRef(new Map<string, string>());
  const rest = useMemo(() => {
    const a = assignRest(restRef.current, [], idleIds, places, layout.director);
    restRef.current = new Map([...a].map(([id, p]) => [id, p.key]));
    return a;
  }, [idleIds, places, layout.director]);

  const [bubbleRects, setBubbleRects] = useState<Rect[]>([]);
  const field = useMemo(() => wanderField(layout, used, bubbleRects), [layout, used, bubbleRects]);
  const wanderers = useMemo<WanderDot[]>(
    () =>
      idleIds.flatMap((id, i) => {
        const p = rest.get(id);
        return p
          ? [{ id, home: p.at, mood: i % 3 === 2 ? ("nap" as const) : ("idle" as const) }]
          : [];
      }),
    [idleIds, rest],
  );
  useDotWander({ dots: wanderers, field, reach: DOT_REACH, positions, reduced });

  const dots = useMemo<StageDot[]>(() => {
    const out: StageDot[] = [
      {
        id: "director",
        type: "director",
        variant: 0,
        state: "idle",
        name: "Marlo",
        x: layout.director.x,
        y: layout.director.y,
      },
    ];
    workIds.forEach((id, i) => {
      const spot = layout.workSpots[spotOf.get(id) ?? 0] ?? layout.queueSpot;
      out.push({
        id,
        type: TYPES[i % TYPES.length] as BotType,
        variant: i,
        state: "working",
        name: `Worker ${i + 1}`,
        x: spot.x,
        y: spot.y,
      });
    });
    idleIds.forEach((id, i) => {
      const p = rest.get(id);
      if (!p) return;
      out.push({
        id,
        type: TYPES[(i + 3) % TYPES.length] as BotType,
        variant: i + 7,
        state: i % 3 === 2 ? "sleeping" : "idle",
        name: `Idler ${i + 1}`,
        x: p.at.x,
        y: p.at.y,
      });
    });
    return out;
  }, [layout, workIds, idleIds, spotOf, rest]);

  // Dots the hook does not drive stand at their own spot (the Burrow screen writes these from its targets).
  useEffect(() => {
    for (const d of dots)
      if (d.id === "director" || workIds.includes(d.id)) positions.set(d.id, { x: d.x, y: d.y });
  }, [dots, positions, workIds]);

  // Bubbles, placed as the Burrow screen does: each takes the first side clear of the board, the corner and every Dot.
  const lines = useRef(new Map<string, string>()).current;
  const renderFollower = useCallback(
    (d: StageDot) => {
      if (!workIds.includes(d.id)) return null;
      const text = SAYS[workIds.indexOf(d.id) % SAYS.length] as string;
      lines.set(d.id, text);
      return (
        <div className="ws-bubble-host bw-follow">
          <div className="ws-bubble bw-bubble">{text}</div>
        </div>
      );
    },
    [lines, workIds],
  );
  useEffect(() => {
    const run = () => {
      const obstacles: Rect[] = [
        layout.board,
        ...(layout.criticsStrip ? [layout.criticsStrip] : []),
        layout.zone,
      ];
      const boxes = new Map<string, Rect>();
      for (const d of dots) {
        const c = stage.current?.centre(d.id);
        if (c) boxes.set(d.id, stage.current?.extent(d.id) ?? dotBoxAt(c));
      }
      const asks = workIds.flatMap((id) => {
        const c = stage.current?.centre(id);
        if (!c) return [];
        const own = boxes.get(id);
        return [
          {
            id,
            at: { x: c.x, y: c.y - DOT_BOX_DY },
            box: DOT_BOX,
            h: bubbleHeight(lines.get(id) ?? ""),
            side: sideOf(c, layout.board),
            ...(own ? { own } : {}),
          },
        ];
      });
      const bounds = layout.world.bounds;
      const placed = placeBubbles(asks, [...obstacles, ...boxes.values()], bounds);
      const rects: Rect[] = [];
      for (const [id, side] of placed) {
        const el = host.current?.querySelector<HTMLElement>(
          `[data-follow="${id}"] .ws-bubble-host`,
        );
        const c = stage.current?.centre(id);
        const ask = asks.find((a) => a.id === id);
        if (!el || !c || !ask) continue;
        el.dataset.bside = side ?? "none";
        const bubble = el.firstElementChild as HTMLElement | null;
        if (side && bubble) {
          const s = bubbleStyle(side, { x: c.x, y: c.y }, ask.h);
          bubble.style.left = `${s.left}px`;
          bubble.style.top = `${s.top}px`;
          bubble.style.height = `${s.height}px`;
          rects.push(bubbleRect(side, ask.at, DOT_BOX, ask.h));
        }
      }
      setBubbleRects((was) => (JSON.stringify(was) === JSON.stringify(rects) ? was : rects));
    };
    run();
    const t = setInterval(run, 250);
    return () => clearInterval(t);
  }, [dots, workIds, layout, lines]);

  const pillBottom = layout.anchor.y + 40;
  return (
    <div
      ref={host}
      style={{ width, height }}
      className="relative flex flex-col overflow-hidden bg-surface text-text"
    >
      <style>{CSS}</style>
      <header
        data-testid="burrow-header"
        className="flex shrink-0 items-center border-b border-line px-6"
        style={{ height: HEADER_H }}
      >
        <div className="font-ui text-ui-sm" style={{ height: 40, lineHeight: "40px" }}>
          Sample world
        </div>
      </header>
      <div data-testid="burrow-stage" className="relative flex-1 overflow-hidden">
        <div
          data-testid="burrow-board"
          className="absolute rounded-lg border border-line bg-surface-raised"
          style={{
            left: layout.board.x,
            top: layout.board.y,
            width: layout.board.w,
            height: layout.board.h,
          }}
        />
        <div
          data-testid="director-chat-pill"
          className="absolute rounded-full border border-line bg-surface-raised"
          style={{ left: layout.zone.x + 8, top: layout.anchor.y, width: 288, height: 40 }}
        />
        <div
          data-testid="burrow-status"
          className="absolute rounded-md border border-line bg-surface-raised"
          style={{ left: layout.zone.x + 8, top: pillBottom + 8, width: 260, height: 26 }}
        />
        <DotStage
          ref={stage}
          dots={dots}
          positions={positions}
          renderFollower={renderFollower}
          passThrough
          className="!absolute left-0 top-0 z-[5]"
          style={{ width, height: stageH }}
        />
      </div>
      <footer
        data-testid="message-strip"
        className="shrink-0 border-t border-line"
        style={{ height: STRIP_H }}
      />
    </div>
  );
}

const meta = {
  title: "Burrow/Idle wander",
  component: WanderStage,
  parameters: { layout: "fullscreen" },
  args: { width: 1280, height: 800, working: 4, idle: 9, orderAtMs: 0 },
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

type Play = NonNullable<Story["play"]>;
const SMALL = { width: 1100, height: 720 };
const dark = { theme: "dark" };

/** Idle Dots drift about 12 px/s over a few seconds: sample 9 s of frames, a half-second apart. */
const wanders: Play = async ({ canvasElement }) => {
  await waitFor(
    () =>
      expect(
        canvasElement.querySelectorAll("[data-testid=burrow-stage] .ce-dots__hit").length,
      ).toBeGreaterThan(6),
    { timeout: 8000 },
  );
  // Settled: every Dot has flown to where it stands, and the bubbles have been placed.
  await new Promise((r) => setTimeout(r, 2500));
  const { problems, moved, frames } = await checkBurrowLayoutOverFrames(canvasElement, {
    frames: 18,
    everyMs: 500,
  });
  if (problems.length > 0)
    throw new Error(`Layout problems while wandering:\n${problems.join("\n")}`);
  if (moved < 15)
    throw new Error(
      `Nobody wandered: the furthest any Dot moved was ${moved.toFixed(1)} px in ${frames} frames`,
    );
};

/** Reduced motion: nobody wanders. The Dots stand at their rest places and the layout is tidy. */
const still: Play = async ({ canvasElement }) => {
  await waitFor(
    () =>
      expect(
        canvasElement.querySelectorAll("[data-testid=burrow-stage] .ce-dots__hit").length,
      ).toBeGreaterThan(6),
    { timeout: 8000 },
  );
  await new Promise((r) => setTimeout(r, 1500));
  const { problems, moved } = await checkBurrowLayoutOverFrames(canvasElement, {
    frames: 8,
    everyMs: 450,
  });
  if (problems.length > 0) throw new Error(`Layout problems:\n${problems.join("\n")}`);
  if (moved > 1)
    throw new Error(`Reduced motion must not wander, but a Dot moved ${moved.toFixed(1)} px`);
};

/** The 1280 × 800 baseline: four Dots at work with bubbles, nine idle or napping, drifting. */
export const Wander: Story = { play: wanders };
export const WanderDark: Story = { globals: dark, play: wanders };
export const WanderMinimum: Story = { args: SMALL, play: wanders };
export const WanderMinimumDark: Story = { args: SMALL, globals: dark, play: wanders };

/** A busy Burrow: eight at work, twelve idle (20 Dots with the Director's room to spare is the frame-rate gate). */
export const Crowded: Story = { args: { working: 8, idle: 12 }, play: wanders };

/** Reduced motion: no wandering at all. */
export const ReducedMotion: Story = {
  globals: { reducedMotion: "on" },
  play: still,
};

/** An order arrives: the first idle Dot stops drifting and glides to a work spot; the rest keep drifting, tidily. */
export const OrderArrives: Story = {
  args: { orderAtMs: 4000 },
  play: async ({ canvasElement }) => {
    await waitFor(
      () =>
        expect(
          canvasElement.querySelector(".ce-dots__hit[data-dot=i0][data-state=working]"),
        ).toBeTruthy(),
      { timeout: 12000 },
    );
    // The Dot glides over (the swarm's spring), its bubble appears, and the layout stays tidy over time.
    await new Promise((r) => setTimeout(r, 3500));
    const { problems, moved } = await checkBurrowLayoutOverFrames(canvasElement, {
      frames: 12,
      everyMs: 500,
    });
    if (problems.length > 0)
      throw new Error(`Layout problems after the order:\n${problems.join("\n")}`);
    if (moved < 6) throw new Error("The idle Dots stopped drifting after the order");
  },
};

/** Nobody idle: nothing to drift, the plain one-shot layout check still passes. */
export const NoIdle: Story = {
  args: { idle: 0 },
  play: async ({ canvasElement }) => {
    await new Promise((r) => setTimeout(r, 2500));
    const problems = checkBurrowLayout(canvasElement);
    if (problems.length > 0) throw new Error(`Layout problems:\n${problems.join("\n")}`);
  },
};
