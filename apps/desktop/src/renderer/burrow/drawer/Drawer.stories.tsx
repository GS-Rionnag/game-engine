import { DatasetWorld } from "@ce/contracts";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useCallback, useEffect, useRef, useState } from "react";
import { expect, fn, userEvent, waitFor } from "storybook/test";
import characters from "../../../../../../packages/engine/test/fixtures/mystery-dataset/data/characters.json";
import events from "../../../../../../packages/engine/test/fixtures/mystery-dataset/data/events.json";
import factions from "../../../../../../packages/engine/test/fixtures/mystery-dataset/data/factions.json";
import landmarks from "../../../../../../packages/engine/test/fixtures/mystery-dataset/data/landmarks.json";
import locations from "../../../../../../packages/engine/test/fixtures/mystery-dataset/data/locations.json";
import narrative from "../../../../../../packages/engine/test/fixtures/mystery-dataset/data/narrative.json";
import objects from "../../../../../../packages/engine/test/fixtures/mystery-dataset/data/objects.json";
import relationships from "../../../../../../packages/engine/test/fixtures/mystery-dataset/data/relationships.json";
import world from "../../../../../../packages/engine/test/fixtures/mystery-dataset/data/world.json";
import { StyleB as InkBot } from "../../dev/bot-styles/StyleB";
import { DatasetDrawer } from "./DatasetDrawer";

/* The dataset drawer on a small Burrow stage: the drawer on the left edge, a board that reflows around it, and the
   Archivist. Characters fly to the Archivist; everything else flies to the board. Synthetic world only
   (packages/engine/test/fixtures/mystery-dataset), never the bundled worlds/quillbarrow/data. Play tests run at timeScale 6. */

const WORLD = DatasetWorld.parse({
  world,
  narrative,
  factions,
  locations,
  landmarks,
  characters,
  objects,
  events,
  relationships,
});

interface Cue {
  slug: string;
  field?: string;
  /** ms after mount. */
  at: number;
}

interface StageProps {
  initialOpen?: boolean;
  script?: Cue[];
  timeScale?: number;
  onOpenChange?: (open: boolean) => void;
  onSequenceDone?: (seq: number) => void;
}

const STAGE_W = 980;
const STAGE_H = 600;

const BUTTONS: { label: string; cues: Omit<Cue, "at">[] }[] = [
  { label: "Wren · look", cues: [{ slug: "wren-ostle-character", field: "signatureLook" }] },
  { label: "Tidekey · origin", cues: [{ slug: "tidekey-object", field: "origin" }] },
  {
    label: "Burst of 3",
    cues: [
      { slug: "vault-breach-event", field: "timeline" },
      { slug: "saltwort-market-landmark", field: "summary" },
      { slug: "dorrit-marsh-character", field: "occupationRole" },
    ],
  },
];

function Stage({
  initialOpen = false,
  script = [],
  timeScale = 1,
  onOpenChange,
  onSequenceDone,
}: StageProps) {
  const [open, setOpen] = useState(initialOpen);
  const [opened, setOpened] = useState<{
    slug: string;
    field?: string;
    botId: string;
    seq: number;
  }>();
  const [inset, setInset] = useState(30);
  const [maxFlights, setMaxFlights] = useState(0);
  const seq = useRef(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const botRef = useRef<HTMLDivElement>(null);

  // Each cue in its own task, so every seq reaches a render (as the playout buffer delivers them).
  const fire = useCallback((cues: Omit<Cue, "at">[]) => {
    cues.forEach((c, i) => {
      setTimeout(() => {
        seq.current += 1;
        setOpened({ ...c, botId: "archivist-1", seq: seq.current });
      }, i * 24);
    });
  }, []);

  useEffect(() => {
    const timers = script.map((c) =>
      setTimeout(() => {
        seq.current += 1;
        setOpened({ slug: c.slug, field: c.field, botId: "archivist-1", seq: seq.current });
      }, c.at),
    );
    return () => timers.forEach(clearTimeout);
  }, [script]);

  // The choreography's promise: never more than one card in the air.
  useEffect(() => {
    let max = 0;
    const mo = new MutationObserver(() => {
      const n = document.querySelectorAll("[data-card-flight]").length;
      if (n > max) {
        max = n;
        setMaxFlights(n);
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);

  const flyTo = useCallback((slug: string) => {
    const target = slug.endsWith("-character") ? botRef.current : boardRef.current;
    return target?.getBoundingClientRect();
  }, []);

  return (
    <div style={{ display: "grid", gap: 10, justifyItems: "start" }}>
      <div style={{ display: "flex", gap: 8 }}>
        {BUTTONS.map((b) => (
          <button
            key={b.label}
            type="button"
            onClick={() => fire(b.cues)}
            className="h-8 rounded-md border border-line bg-surface-raised px-3 font-ui text-text text-ui active:scale-[.97]"
          >
            {b.label}
          </button>
        ))}
      </div>
      <div
        ref={stageRef}
        data-stage=""
        data-max-flights={maxFlights}
        style={{ position: "relative", width: STAGE_W, height: STAGE_H }}
        className="overflow-hidden rounded-lg border border-line-soft bg-canvas"
      >
        <DatasetDrawer
          world={WORLD}
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            onOpenChange?.(next);
          }}
          opened={opened}
          flyTo={flyTo}
          onSequenceDone={onSequenceDone}
          onRectChange={(r) => setInset(r.width)}
          timeScale={timeScale}
        />
        {/* The board reflows beside the drawer; it is never covered. */}
        <div
          data-board-host=""
          style={{ position: "absolute", top: 22, bottom: 22, right: 22, left: inset + 22 }}
          className="flex flex-col gap-3"
        >
          <div
            ref={boardRef}
            className="relative flex-1 rounded-lg border border-line-soft bg-board"
            style={{
              backgroundImage:
                "linear-gradient(var(--ce-line-soft) 1px, transparent 1px), linear-gradient(90deg, var(--ce-line-soft) 1px, transparent 1px)",
              backgroundSize: "28px 28px",
            }}
          >
            <span className="absolute top-3 left-4 font-ui text-micro text-muted uppercase tracking-[0.08em]">
              Board
            </span>
          </div>
          <div className="flex h-[118px] items-end justify-end gap-6 pr-6">
            <div ref={botRef} style={{ width: 64 }}>
              <InkBot type="archivist" state="idle" name="Archivist" size={56} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const meta = {
  title: "Burrow/Dataset drawer",
  component: Stage,
  parameters: { layout: "padded" },
  args: { timeScale: 6, onOpenChange: fn(), onSequenceDone: fn() },
} satisfies Meta<typeof Stage>;

export default meta;
type Story = StoryObj<typeof meta>;

const drawerList = (root: HTMLElement) => {
  const list = root.querySelector<HTMLElement>("[data-drawer-list]");
  if (!list) throw new Error("no drawer list");
  return list;
};
const cardEl = (root: HTMLElement, slug: string) => {
  const el = root.querySelector<HTMLElement>(`[data-drawer-list] [data-slug="${slug}"]`);
  if (!el) throw new Error(`no card ${slug}`);
  return el;
};
const inView = (root: HTMLElement, slug: string) => {
  const l = drawerList(root).getBoundingClientRect();
  const c = cardEl(root, slug).getBoundingClientRect();
  return c.top >= l.top - 1 && c.bottom <= l.bottom + 1;
};

export const Closed: Story = {
  args: { initialOpen: false },
  play: async ({ canvas, args }) => {
    const spine = await canvas.findByRole("button", { name: /open the dataset drawer/i });
    await expect(spine).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(spine);
    await expect(args.onOpenChange).toHaveBeenCalledWith(true);
    await expect(
      await canvas.findByRole("button", { name: /close the dataset drawer/i }),
    ).toHaveAttribute("aria-expanded", "true");
  },
};

export const Open: Story = {
  args: { initialOpen: true },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("heading", { name: /^Characters/ })).toBeVisible();
    await expect(canvas.getByText("24 cards")).toBeVisible();
  },
};

export const Search: Story = {
  args: { initialOpen: true },
  play: async ({ canvas, canvasElement }) => {
    const box = canvas.getByRole("searchbox", { name: /search cards by name/i });
    await userEvent.type(box, "vell");
    const slugs = () =>
      [...drawerList(canvasElement).querySelectorAll<HTMLElement>("[data-slug]")].map(
        (e) => e.dataset.slug,
      );
    await waitFor(() =>
      expect(slugs()).toEqual([
        "ansel-vell-character",
        "vell-house-landmark",
        "vell-trading-house-faction",
      ]),
    );
    await expect(canvas.getByText("3 of 24")).toBeVisible();
    await userEvent.type(box, "{Escape}");
    await waitFor(() => expect(slugs()).toHaveLength(24));
  },
};

/** Closed drawer; the Archivist opens Wren Ostle's card at her look: open → scroll → highlight → fly → settle. */
export const OpenedCharacterField: Story = {
  args: {
    initialOpen: false,
    script: [{ slug: "wren-ostle-character", field: "signatureLook", at: 250 }],
  },
  play: async ({ canvas, canvasElement, args }) => {
    await waitFor(() => expect(args.onSequenceDone).toHaveBeenCalledWith(1), { timeout: 6000 });
    await expect(canvas.getByRole("button", { name: /close the dataset drawer/i })).toBeVisible();
    await expect(inView(canvasElement, "wren-ostle-character")).toBe(true);
    const mark = cardEl(canvasElement, "wren-ostle-character").querySelector(
      '[data-field="visualIdentity.signatureLook"] [data-hl-active]',
    );
    await expect(mark).not.toBeNull();
    await expect(document.querySelector("[data-card-flight]")).toBeNull();
  },
};

/** Three opens land within ~60 ms, plus a repeat of a waiting card: they play in order, one card in the air. */
export const BurstOfThree: Story = {
  args: {
    initialOpen: true,
    script: [
      { slug: "tidekey-object", field: "origin", at: 200 },
      { slug: "observatory-signal-event", field: "timeline", at: 230 },
      { slug: "ilse-crane-character", field: "age", at: 260 },
      { slug: "ilse-crane-character", field: "signatureLook", at: 290 },
    ],
  },
  play: async ({ canvasElement, args }) => {
    await waitFor(() => expect(args.onSequenceDone).toHaveBeenCalledTimes(4), { timeout: 9000 });
    const order = (args.onSequenceDone as ReturnType<typeof fn>).mock.calls.map((c) => c[0]);
    await expect(order).toEqual([1, 2, 3, 4]);
    const stage = canvasElement.querySelector<HTMLElement>("[data-stage]");
    await expect(Number(stage?.dataset.maxFlights)).toBe(1);
    // The coalesced repeat won: Ilse's look is marked, not her age.
    await expect(
      cardEl(canvasElement, "ilse-crane-character").querySelector(
        '[data-field="visualIdentity.signatureLook"] [data-hl-active]',
      ),
    ).not.toBeNull();
    await expect(inView(canvasElement, "ilse-crane-character")).toBe(true);
  },
};

export const KeyboardNavigation: Story = {
  args: { initialOpen: true },
  play: async ({ canvas, args }) => {
    const box = canvas.getByRole("searchbox", { name: /search cards by name/i });
    await userEvent.click(box);
    const focused = () => (document.activeElement as HTMLElement | null)?.dataset.slug;
    await userEvent.keyboard("{ArrowDown}");
    await expect(focused()).toBe("ansel-vell-character");
    await userEvent.keyboard("{ArrowDown}");
    await expect(focused()).toBe("dorrit-marsh-character");
    await userEvent.keyboard("{End}");
    await expect(focused()).toBe("tidekey-missing-narrative");
    await userEvent.keyboard("{Home}");
    await expect(focused()).toBe("ansel-vell-character");
    // Only one card is in the tab order (roving tab stop).
    await expect(document.activeElement).toHaveAttribute("tabindex", "0");
    // Enter opens the card's rows in full, and closes them again.
    await userEvent.keyboard("{Enter}");
    await expect(document.activeElement).toHaveAttribute("data-expanded");
    await userEvent.keyboard("{Enter}");
    await expect(document.activeElement).not.toHaveAttribute("data-expanded");
    await userEvent.keyboard("{ArrowUp}");
    await expect(document.activeElement).toBe(box);
    await userEvent.keyboard("{Escape}");
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
    await expect(document.activeElement).toBe(
      canvas.getByRole("button", { name: /open the dataset drawer/i }),
    );
  },
};

export const Dark: Story = {
  globals: { theme: "dark" },
  args: {
    initialOpen: true,
    script: [{ slug: "nell-brack-character", field: "originStory", at: 250 }],
  },
  play: async ({ args }) => {
    await waitFor(() => expect(args.onSequenceDone).toHaveBeenCalledWith(1), { timeout: 6000 });
  },
};

/** Opens instantly, the highlight is static, the flight is a crossfade at the Archivist. */
export const ReducedMotion: Story = {
  globals: { reducedMotion: "on" },
  args: {
    initialOpen: false,
    script: [{ slug: "wren-ostle-character", field: "signatureLook", at: 250 }],
  },
  play: async ({ canvasElement, args }) => {
    await waitFor(() => expect(args.onSequenceDone).toHaveBeenCalledWith(1), { timeout: 6000 });
    await expect(inView(canvasElement, "wren-ostle-character")).toBe(true);
    const mark = cardEl(canvasElement, "wren-ostle-character").querySelector<HTMLElement>(
      "[data-hl-active]",
    );
    await expect(mark).not.toBeNull();
    await expect(mark?.hasAttribute("data-wipe")).toBe(false);
  },
};

/** Full speed, for judging feel: use the buttons. */
export const RealTime: Story = {
  args: { initialOpen: false, timeScale: 1 },
};
