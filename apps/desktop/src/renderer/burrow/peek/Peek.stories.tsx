import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useState } from "react";
import { expect, fn, waitFor } from "storybook/test";
import { Bot } from "../bots/Bot";
import type { DrawerCard } from "../drawer/drawer-model";
import type { LoadFileText, PeekFileWrite } from "./FileDiff";
import type { FileContent } from "./file-diff";
import { PeekPanel, type PeekPanelProps } from "./PeekPanel";
import { diffPatch } from "./patch-diff";

/* The Peek panel on a stand-in Burrow stage: a board placeholder, the bot that opens the sheet, and the sheet docked
   to the right edge (30 % of 1100 px). Synthetic data only. Streaming is scripted here (the real feed is D6). */

interface StageProps extends PeekPanelProps {
  startOpen?: boolean;
  /** A field typed in live (50 ms batches), appended to `output` as provisional. */
  stream?: { fieldPath: string; text: string };
  /** The opener bot's own state on the board. */
  boardState?: PeekPanelProps["bot"]["state"];
}

function useStream(full: string, on: boolean) {
  const [n, setN] = useState(on ? 0 : full.length);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setN((v) => Math.min(full.length, v + 7)), 50);
    return () => clearInterval(t);
  }, [on, full]);
  return full.slice(0, n);
}

function Stage({ startOpen = true, stream, boardState, ...panel }: StageProps) {
  const [open, setOpen] = useState(startOpen);
  // Storybook applies the Motion toolbar flag in an effect: mount the sheet a tick later so its first render sees it.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const typed = useStream(stream?.text ?? "", stream !== undefined);
  const output = stream
    ? [...panel.output, { fieldPath: stream.fieldPath, text: typed, provisional: true }]
    : panel.output;
  return (
    <div
      style={{
        position: "relative",
        width: 1100,
        height: 640,
        overflow: "hidden",
        background: "var(--ce-board)",
        border: "1px solid var(--ce-line)",
        borderRadius: 12,
        color: "var(--ce-text)",
        font: "400 13.5px/1.3 var(--font-ui)",
      }}
    >
      <p
        style={{
          position: "absolute",
          left: 20,
          top: 16,
          margin: 0,
          color: "var(--ce-text-muted)",
        }}
      >
        The board (stand-in). The sheet leaves the left 70% alone.
      </p>
      <div style={{ position: "absolute", left: 130, top: 330 }}>
        <Bot
          type={panel.bot.type}
          variant={panel.bot.variant}
          state={boardState ?? panel.bot.state}
          name={panel.bot.name}
          roleLabel={panel.bot.roleLabel}
          onActivate={() => setOpen(true)}
        />
      </div>
      <PeekPanel
        {...panel}
        output={output}
        open={open && ready}
        onClose={() => {
          setOpen(false);
          panel.onClose();
        }}
      />
    </div>
  );
}

const meta = {
  title: "Burrow/Peek panel",
  component: Stage,
  parameters: { layout: "centered" },
  args: {
    bot: {
      id: "scribe-1",
      type: "scribe",
      name: "Wren Quillby",
      roleLabel: "Scribe",
      variant: 0,
      state: "working",
    },
    output: [],
    loreCards: [],
    onStop: fn(),
    onRedo: fn(),
    onAsk: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof Stage>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The scroller is at the top on every one of the next 30 animation frames: the invariant, not a timer. */
async function expectStaysAtTop(scroller: HTMLElement) {
  for (let i = 0; i < 30; i++) {
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    await expect(scroller.scrollTop).toBe(0);
  }
}

/* ---------- synthetic data ---------- */

const LORE: DrawerCard[] = [
  {
    slug: "wren-ostle-character",
    type: "character",
    kind: "character",
    name: "Wren Ostle",
    typeLabel: "Character",
    gist: "A salt-stained ferry clerk who counts everyone twice.",
    gistKey: "characterOverview.characterDescription",
    fields: [
      { key: "characterOverview.occupationRole", label: "Role", value: "Ferry clerk" },
      {
        key: "visualIdentity.signatureLook",
        label: "Look",
        value: "Oilskin coat, ledger under one arm",
      },
    ],
    relations: 3,
  },
  {
    slug: "tidekey-object",
    type: "object",
    kind: "object",
    name: "The Tidekey",
    typeLabel: "Object",
    gist: "A brass key that only turns at low water.",
    gistKey: "objectOverview.summary",
    fields: [{ key: "history.origin", label: "Origin", value: "Cast for the first harbour lock" }],
    relations: 2,
  },
  {
    slug: "saltwort-market-landmark",
    type: "landmark",
    kind: "place",
    name: "Saltwort Market",
    typeLabel: "Landmark",
    gist: "Stalls of pickled samphire under a leaning clock tower.",
    gistKey: "landmarkOverview.summary",
    fields: [],
    relations: 5,
  },
];

const FINAL_LINE =
  "“Twice I counted them, and twice they were one short. The tide does that, miss.”";
const LIVE_LINE =
  "“Low water, you say? Then the Tidekey was already turning when the bell rang, and nobody on the quay was where they swore they were. Ask the clerk what she counted the second time.”";

const PIP = {
  id: "scribe-1",
  type: "scribe",
  name: "Wren Quillby",
  roleLabel: "Scribe",
  variant: 0,
  state: "working",
} as const;

const SCRIBE_ORDER = {
  id: "dlg-wren",
  task: "Write Wren Ostle's four lines for the ferry office. Keep her dry and exact, and let her contradict the log once. Cite only what the lore cards say.",
  state: "running",
  slot: "dialogue/wren-ostle",
} as const;

const TINKER_DIFF = diffPatch(
  {
    slot: "blueprint",
    ops: [
      {
        op: "set",
        field: "meta",
        value: { title: "The Missing Tidekey", rooms: 5, difficulty: "normal", hintBudget: 3 },
      },
      {
        op: "set",
        field: "places",
        value: ["ferry-office", "quay", "market", "lock-house", "vault"],
      },
      { op: "set", field: "logic", value: { win: "accuse-culprit" } },
      { op: "remove", field: "cast", ids: ["spare-clerk"] },
    ],
  },
  {
    meta: { title: "The Missing Tidekey", rooms: 4, difficulty: "normal", draft: true },
    places: ["ferry-office", "quay", "market", "lock-house"],
    logic: { win: "accuse-culprit" },
    cast: [
      { id: "wren", name: "Wren Ostle" },
      { id: "spare-clerk", name: "A spare clerk" },
    ],
  },
);

/* ---------- stories ---------- */

/** The Scribe mid-sentence: one field settled, one streaming (caret, "draft"), lore cards in a row. */
export const ScribeWriting: Story = {
  args: {
    order: SCRIBE_ORDER,
    loreCards: LORE,
    output: [{ fieldPath: "nodes[0].line", text: FINAL_LINE, provisional: false }],
    stream: { fieldPath: "nodes[1].line", text: LIVE_LINE },
  },
  play: async ({ canvas }) => {
    const panel = await canvas.findByRole("dialog");
    await expect(panel).toHaveAccessibleName(/Wren Quillby/);
    await waitFor(() => expect(canvas.getAllByTestId("peek-field")).toHaveLength(2));
    await expect(canvas.getByTestId("peek-state")).toHaveTextContent("Working");
    const [settled, live] = canvas.getAllByTestId("peek-field-status");
    await expect(settled).toHaveTextContent("final");
    await expect(live).toHaveTextContent("draft");
    await waitFor(() =>
      expect(canvas.getAllByTestId("type-on-text")[1]?.textContent?.length).toBeGreaterThan(8),
    );
    // The width stays out of the board's way.
    await expect(panel.getBoundingClientRect().width).toBeLessThanOrEqual(1100 * 0.3 + 1);
  },
};

/** The Tinker's finished patch as a structured diff, with the report it typed. */
export const TinkerWithDiff: Story = {
  args: {
    bot: {
      id: "tinker-1",
      type: "tinker",
      name: "Bolt McFiddle",
      roleLabel: "Tinker",
      variant: 1,
      state: "idle",
    },
    order: {
      id: "assemble-1",
      task: "Assemble the blueprint from the case file, the board and the four dialogue graphs. Run the tester.",
      state: "completed",
      slot: "blueprint",
    },
    output: [
      {
        fieldPath: "report.summary",
        text: "Added the vault as room five, dropped the spare clerk (nobody speaks to her), kept the win rule. Tester: 14 of 14 passed.",
        provisional: false,
      },
    ],
    loreCards: LORE.slice(0, 2),
    diff: TINKER_DIFF,
  },
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    const rows = await canvas.findAllByTestId("diff-row");
    await expect(rows.map((r) => r.getAttribute("data-kind"))).toEqual([
      "changed",
      "added",
      "removed",
      "changed",
      "removed",
    ]);
    await expect(canvas.getByTestId("patch-diff")).toHaveTextContent(
      "1 added · 2 changed · 2 removed",
    );
    await expect(canvas.getByTestId("peek-result")).toHaveTextContent("blueprint");
    // A finished order opens at the top (task first) and stays there while its text types in.
    await expectStaysAtTop(canvas.getByTestId("peek-scroll"));
  },
};

/** Queued: no output yet, and it says why it waits. The Stop button is there; Redo is too (the order exists). */
export const QueuedWithWaitReason: Story = {
  args: {
    bot: {
      id: "artist-2",
      type: "artist",
      name: "Vi Smudgely",
      roleLabel: "Artist",
      variant: 2,
      state: "queued",
    },
    order: {
      id: "art-lock-house",
      task: "Paint the lock-house exterior: wet slate, one lit window, the Tidekey glinting on the sill.",
      state: "queued",
      slot: "art/lock-house",
      waitReason: "quota",
    },
    output: [],
    loreCards: [LORE[1] as DrawerCard],
  },
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await expect(canvas.getByTestId("peek-state")).toHaveTextContent("Queued");
    await expect(canvas.getByTestId("peek-wait")).toHaveTextContent("quota");
    await expect(canvas.getByTestId("peek-stop")).toBeVisible();
  },
};

/** Failed: what it had typed is marked unfinished (no caret), and the reason is in words. No Stop, but Redo. */
export const FailedOrder: Story = {
  args: {
    bot: { ...PIP, id: "scribe-2", name: "Quill Haverstock", variant: 1, state: "idle" },
    order: {
      ...SCRIBE_ORDER,
      state: "failed",
      reason: "The model returned invalid JSON three times in a row (retry limit reached).",
    },
    loreCards: LORE.slice(0, 1),
    output: [{ fieldPath: "nodes[2].line", text: LIVE_LINE.slice(0, 64), provisional: true }],
  },
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await expect(canvas.getByTestId("peek-state")).toHaveTextContent("Failed");
    await expect(canvas.getByTestId("peek-failed")).toHaveTextContent("invalid JSON");
    await expect(canvas.getByTestId("peek-field-status")).toHaveTextContent("unfinished");
    await expect(canvas.queryByTestId("peek-stop")).toBeNull();
    await expect(canvas.getByTestId("peek-redo")).toBeVisible();
  },
};

/** Finished, but a slot it read has since changed; and a no-op completion for comparison. */
export const DoneButStale: Story = {
  args: {
    order: { ...SCRIBE_ORDER, state: "completed", stale: true },
    bot: { ...PIP, state: "idle" },
    loreCards: LORE,
    output: [{ fieldPath: "nodes[0].line", text: FINAL_LINE, provisional: false }],
  },
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await expect(canvas.getByTestId("peek-stale")).toHaveTextContent("Out of date");
  },
};

export const NothingToChange: Story = {
  args: {
    order: {
      ...SCRIBE_ORDER,
      state: "completed",
      noop: "The four lines already match Wren's card; nothing to rewrite.",
    },
    bot: { ...PIP, state: "idle" },
    output: [],
  },
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await expect(canvas.getByTestId("peek-noop")).toHaveTextContent("nothing to rewrite");
  },
};

/** Night glaze. */
export const Dark: Story = {
  ...ScribeWriting,
  globals: { theme: "dark" },
};

/** Reduced motion: the sheet is simply there, text appears whole, nothing springs. */
export const ReducedMotion: Story = {
  ...ScribeWriting,
  globals: { reducedMotion: "on" },
  play: async ({ canvas }) => {
    const panel = await canvas.findByRole("dialog");
    await expect(document.documentElement.dataset.reducedMotion).toBe("true");
    // No travel: the sheet is already at rest on the first frame.
    await expect(panel.getBoundingClientRect().right).toBeLessThanOrEqual(
      (panel.parentElement?.getBoundingClientRect().right ?? 0) + 1,
    );
    await expect(canvas.getAllByTestId("type-on-text")[0]?.textContent).toBe(FINAL_LINE);
  },
};

/* ---------- play tests ---------- */

/** Ask opens an inline input; Send hands the text to onAsk (the parent tags it with the bot) and says so. */
export const AskSendsText: Story = {
  args: { order: SCRIBE_ORDER, loreCards: [], output: [] },
  play: async ({ args, canvas, userEvent }) => {
    await canvas.findByRole("dialog");
    await userEvent.click(canvas.getByRole("button", { name: "Ask" }));
    const field = await canvas.findByRole("textbox", {
      name: /Ask the Director about Wren Quillby/,
    });
    await expect(field).toHaveFocus();
    await expect(canvas.getByTestId("peek-ask-send")).toBeDisabled();
    await userEvent.type(field, "Why did she count twice?");
    await userEvent.click(canvas.getByTestId("peek-ask-send"));
    await expect(args.onAsk).toHaveBeenCalledTimes(1);
    await expect(args.onAsk).toHaveBeenCalledWith("Why did she count twice?");
    await expect(canvas.getByTestId("peek-sent")).toHaveTextContent("Sent to the Director");
    await waitFor(() => expect(canvas.queryByRole("textbox")).toBeNull());
  },
};

/** Redo opens an inline textarea; the note goes to onRedo. */
export const RedoSendsNote: Story = {
  args: { order: { ...SCRIBE_ORDER, state: "completed" }, loreCards: [], output: [] },
  play: async ({ args, canvas, userEvent }) => {
    await canvas.findByRole("dialog");
    await userEvent.click(canvas.getByRole("button", { name: "Redo with note" }));
    const note = await canvas.findByRole("textbox", { name: "What should it do differently?" });
    await expect(note).toHaveFocus();
    await userEvent.type(note, "Make Wren ruder.");
    await userEvent.click(canvas.getByRole("button", { name: "Redo with this note" }));
    await expect(args.onRedo).toHaveBeenCalledTimes(1);
    await expect(args.onRedo).toHaveBeenCalledWith("Make Wren ruder.");
    await waitFor(() => expect(canvas.queryByRole("textbox")).toBeNull());
  },
};

/** Stop asks first, in place: no dialog. Esc backs out of the confirm; the confirm button stops it. */
export const StopConfirmsInline: Story = {
  args: { order: SCRIBE_ORDER, loreCards: [], output: [] },
  play: async ({ args, canvas, userEvent }) => {
    await canvas.findByRole("dialog");
    await userEvent.click(canvas.getByTestId("peek-stop"));
    const confirm = await canvas.findByRole("button", { name: "Stop order" });
    await expect(confirm).toHaveFocus();
    await expect(args.onStop).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByRole("button", { name: "Stop order" })).toBeNull());
    await expect(canvas.getByRole("dialog")).toBeVisible(); // the first Esc only cancelled the confirm
    await expect(args.onClose).not.toHaveBeenCalled();
    await expect(canvas.getByTestId("peek-stop")).toHaveFocus();
    await userEvent.click(canvas.getByTestId("peek-stop"));
    await userEvent.click(await canvas.findByRole("button", { name: "Stop order" }));
    await expect(args.onStop).toHaveBeenCalledTimes(1);
  },
};

/** Click the bot: the sheet opens and takes focus. Esc: it closes, and the bot has focus again. */
export const EscClosesAndRestoresFocus: Story = {
  args: { startOpen: false, order: SCRIBE_ORDER, loreCards: LORE.slice(0, 1), output: [] },
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.queryByRole("dialog")).toBeNull();
    const bot = canvas.getByRole("button", { name: /Wren Quillby, Scribe, working/ });
    await userEvent.click(bot);
    const panel = await canvas.findByRole("dialog");
    await waitFor(() => expect(panel).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await expect(args.onClose).toHaveBeenCalledTimes(1);
    await expect(bot).toHaveFocus();
    await waitFor(() => expect(canvas.queryByRole("dialog")).toBeNull());
    await expect(bot).toHaveFocus();
  },
};

/** The close button does the same as Esc. */
export const CloseButtonRestoresFocus: Story = {
  args: { startOpen: false, order: SCRIBE_ORDER, loreCards: [], output: [] },
  play: async ({ args, canvas, userEvent }) => {
    const bot = canvas.getByRole("button", { name: /Wren Quillby/ });
    await userEvent.click(bot);
    await canvas.findByRole("dialog");
    await userEvent.click(canvas.getByRole("button", { name: "Close peek" }));
    await expect(args.onClose).toHaveBeenCalledTimes(1);
    await expect(bot).toHaveFocus();
  },
};

/* ---------- studio file writes: the line diff (Phase U wires `loadText` to `readProjectFile`) ---------- */

const CODER = {
  id: "coder-1",
  type: "coder",
  name: "Nib Sprocket",
  roleLabel: "Coder",
  variant: 0,
  state: "idle",
} as const;

const SOURCE_BEFORE = `import { Player } from "./player";

const SPEED = 120;
const JUMP = 340;
const GRAVITY = 900;

export function stepWorld(dt: number, input: Input, p: Player) {
  p.vx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  p.vx *= SPEED;
  if (input.jump && p.grounded) {
    p.vy = -JUMP;
    p.grounded = false;
  }
  p.vy += GRAVITY * dt;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  if (p.y > FLOOR) {
    p.y = FLOOR;
    p.vy = 0;
    p.grounded = true;
  }
  return p;
}

export function reset(p: Player) {
  p.x = 40;
  p.y = FLOOR;
}
`;
const SOURCE_AFTER = SOURCE_BEFORE.replace("const SPEED = 120;", "const SPEED = 150;")
  .replace("const JUMP = 340;", "const JUMP = 360; // a little floatier")
  .replace(
    "  p.x = 40;\n  p.y = FLOOR;\n",
    "  p.x = 40;\n  p.y = FLOOR;\n  p.vx = 0;\n  p.vy = 0;\n",
  );

const NEW_FILE = `# Tidekey rules

Collect the key before the tide turns.
Each lap the water rises one row.
`;

const HOSTILE = [
  `<img src=x onerror="document.title='pwned'">`,
  `<script>document.title = "pwned"</script>`,
  "",
].join("\n");

const LONG_LINE = `const hint = "${"the tide keeps its own time, and the ferry clerk counts everyone twice ".repeat(4)}";`;
const LONG_TOKEN = `const blob = "${"QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo".repeat(9)}";`;

const texts: Record<string, FileContent> = {
  "h-before": { kind: "text", text: SOURCE_BEFORE },
  "h-after": { kind: "text", text: SOURCE_AFTER },
  "h-new": { kind: "text", text: NEW_FILE },
  "h-huge": { kind: "text", text: Array.from({ length: 6000 }, (_, i) => `row ${i}`).join("\n") },
  "h-huge-2": { kind: "text", text: "row 0\n" },
  "h-png": { kind: "binary", bytes: 48213, mime: "image/png" },
  "h-evil": { kind: "text", text: HOSTILE },
  "h-long-before": { kind: "text", text: "const a = 1;\nconst b = 2;\nconst c = 3;\n" },
  "h-long-after": {
    kind: "text",
    text: `const a = 1;\n${LONG_LINE}\n${LONG_TOKEN}\nconst c = 3;\n`,
  },
  "h-lf": { kind: "text", text: "alpha\nbeta\n" },
  "h-crlf": { kind: "text", text: "alpha\r\nbeta\r\n" },
  "h-nonl": { kind: "text", text: "alpha\nbeta" },
  "h-trim": { kind: "text", text: "const speed = 150;\nconst jump = 360;\n" },
  "h-pad": { kind: "text", text: "const speed = 150;   \nconst jump = 360;\t\n" },
  "h-3000": { kind: "text", text: Array.from({ length: 3000 }, (_, i) => `line ${i}`).join("\n") },
};
const loadText: LoadFileText = async (_path, hash) => {
  const t = texts[hash];
  if (!t) throw new Error(`no text for ${hash}`);
  return t;
};

const FILE_ORDER = {
  id: "code-player",
  task: "Make the player a touch faster and floatier, and zero the velocity on reset.",
  state: "completed",
} as const;
const fileArgs = (file: PeekFileWrite) =>
  ({
    bot: CODER,
    order: FILE_ORDER,
    output: [],
    loreCards: [],
    file,
    loadText,
  }) satisfies Partial<StageProps>;

/** A small edit to a source file: two hunks, the quiet stretch between them collapsed. */
export const FileSmallEdit: Story = {
  args: fileArgs({ path: "src/world.ts", hash: "h-after", prevHash: "h-before" }),
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await expect(await canvas.findByTestId("file-diff-summary")).toHaveTextContent(
      "4 added · 2 removed",
    );
    const rows = canvas.getAllByTestId("file-diff-row");
    const kinds = (k: string) => rows.filter((r) => r.getAttribute("data-kind") === k);
    await expect(kinds("add")).toHaveLength(4);
    await expect(kinds("del")).toHaveLength(2);
    // Colour is never the only signal: each changed line carries its sign and a word for screen readers.
    await expect(kinds("add")[0]).toHaveTextContent("+");
    await expect(kinds("del")[0]).toHaveTextContent("−");
    await expect(kinds("add")[0]).toHaveTextContent("added:");
    await expect(canvas.getByTestId("file-diff-gap")).toHaveTextContent("unchanged lines");
    // The sheet fades in (instantly under reduced motion, but still on a frame of its own): wait for it.
    await waitFor(() =>
      expect(canvas.getByRole("group", { name: "Diff of src/world.ts" })).toBeVisible(),
    );
    // A finished order opens at the top, even though its text arrived after the sheet opened. (Make sure there is
    // somewhere to scroll to, or the check below says nothing.)
    const scroller = canvas.getByTestId("peek-scroll");
    await waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight));
    await expectStaysAtTop(scroller);
  },
};

/** A new file: no earlier version, every line added. */
export const FileNewFile: Story = {
  args: fileArgs({ path: "docs/rules.md", hash: "h-new", created: true }),
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await expect(await canvas.findByTestId("file-diff-summary")).toHaveTextContent(
      "new file · 4 added · 0 removed",
    );
    await expect(
      canvas.getAllByTestId("file-diff-row").every((r) => r.getAttribute("data-kind") === "add"),
    ).toBe(true);
  },
};

/** A deleted file: a plain note, no text fetched. */
export const FileDeleted: Story = {
  args: fileArgs({ path: "src/old-menu.ts", hash: "h-gone", deleted: true }),
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    const note = await canvas.findByTestId("file-diff-note");
    await expect(note).toHaveTextContent("deleted");
    await expect(note).toHaveAttribute("data-kind", "deleted");
  },
};

/** Over the 5000-line cap: it says so instead of comparing. */
export const FileTooLarge: Story = {
  args: fileArgs({ path: "data/levels.json", hash: "h-huge", prevHash: "h-huge-2" }),
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await expect(await canvas.findByTestId("file-diff-note")).toHaveTextContent("too large");
    await expect(canvas.queryAllByTestId("file-diff-row")).toHaveLength(0);
  },
};

/** A binary file: a plain note with its type and size. */
export const FileBinary: Story = {
  args: fileArgs({ path: "assets/key.png", hash: "h-png", created: true }),
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    const note = await canvas.findByTestId("file-diff-note");
    await expect(note).toHaveTextContent("binary file");
    await expect(note).toHaveTextContent("image/png");
  },
};

/** An earlier version that cannot be read: the panel says so and does not guess. */
export const FileUnreadable: Story = {
  args: fileArgs({ path: "src/world.ts", hash: "h-after", prevHash: "h-lost" }),
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await expect(await canvas.findByTestId("file-diff-note")).toHaveTextContent("Could not load");
  },
};

/** The same text as the earlier version: "no changes". */
export const FileUnchanged: Story = {
  args: fileArgs({ path: "src/world.ts", hash: "h-before", prevHash: "h-before" }),
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await expect(await canvas.findByTestId("file-diff-note")).toHaveTextContent("No changes");
  },
};

/** Bot output is text, never markup: a hostile file shows verbatim and injects nothing. */
export const FileMarkupStaysText: Story = {
  args: fileArgs({ path: "src/evil.html", hash: "h-evil", created: true }),
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    const rows = await canvas.findAllByTestId("file-diff-row");
    await expect(rows[0]).toHaveTextContent(`<img src=x onerror="document.title='pwned'">`);
    await expect(canvas.getByTestId("file-diff").querySelectorAll("img, script")).toHaveLength(0);
    await expect(document.title).not.toBe("pwned");
  },
};

/** A 300-character line and an unbroken 300-character token wrap inside the panel: no sideways scroll, and the
 *  line numbers, signs and tints stay with their rows. */
export const FileLongLines: Story = {
  args: fileArgs({ path: "src/hints.ts", hash: "h-long-after", prevHash: "h-long-before" }),
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await canvas.findByTestId("file-diff-rows");
    const added = canvas.getAllByTestId("file-diff-row").filter((r) => r.dataset.kind === "add");
    await expect(added[0]?.textContent?.length).toBeGreaterThan(300);
    for (const el of [canvas.getByTestId("file-diff-rows"), canvas.getByTestId("peek-scroll")]) {
      await expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth);
    }
    // Every row is as wide as the box (the tint reaches the edge), and its sign is still in view at the left.
    const box = canvas.getByTestId("file-diff-rows").getBoundingClientRect();
    for (const row of canvas.getAllByTestId("file-diff-row")) {
      const r = row.getBoundingClientRect();
      await expect(Math.abs(r.width - (box.width - 2))).toBeLessThan(2);
    }
    await expect(added[0]).toHaveTextContent("+");
    // The wrapped line really took several visual lines.
    await expect(added[0]?.getBoundingClientRect().height).toBeGreaterThan(60);
  },
};

/** An edit whose earlier version is not known: the new text whole, unmarked, and it says why. Never "new file". */
export const FileNoEarlierVersion: Story = {
  args: fileArgs({ path: "src/world.ts", hash: "h-after" }),
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await expect(await canvas.findByTestId("file-diff-summary")).toHaveTextContent(
      "earlier version not available",
    );
    await expect(canvas.getByTestId("file-diff")).not.toHaveTextContent("new file");
    await expect(canvas.getByTestId("file-diff-banner")).toHaveTextContent(
      "Earlier version not available",
    );
    const rows = canvas.getAllByTestId("file-diff-row");
    await expect(rows.every((r) => r.dataset.kind === "ctx")).toBe(true);
  },
};

/** Only the line endings differ (CRLF vs LF): said so, not "no changes". */
export const FileLineEndingsOnly: Story = {
  args: fileArgs({ path: "src/a.ts", hash: "h-crlf", prevHash: "h-lf" }),
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await expect(await canvas.findByTestId("file-diff-note")).toHaveTextContent(
      "Only line endings changed",
    );
  },
};

/** Only the final newline differs. */
export const FileFinalNewlineOnly: Story = {
  args: fileArgs({ path: "src/a.ts", hash: "h-nonl", prevHash: "h-lf" }),
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await expect(await canvas.findByTestId("file-diff-note")).toHaveTextContent(
      "Only the final newline changed",
    );
  },
};

/** Trailing spaces and tabs added: the changed rows show them (· for a space, → for a tab) so the pair differs. */
export const FileTrailingWhitespace: Story = {
  args: fileArgs({ path: "src/speed.ts", hash: "h-pad", prevHash: "h-trim" }),
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    const rows = await canvas.findAllByTestId("file-diff-row");
    const added = rows.filter((r) => r.dataset.kind === "add");
    await expect(added[0]).toHaveTextContent("const speed = 150;···");
    await expect(added[1]).toHaveTextContent("→");
    const removed = rows.filter((r) => r.dataset.kind === "del");
    await expect(removed[0]).not.toHaveTextContent("·");
  },
};

/** More than 2000 rows: it renders 2000 and counts the rest. */
export const FileRowCap: Story = {
  args: fileArgs({ path: "data/rows.txt", hash: "h-3000", created: true }),
  play: async ({ canvas }) => {
    await canvas.findByRole("dialog");
    await expect(await canvas.findByTestId("file-diff-more")).toHaveTextContent(
      "1,000 more lines not shown",
    );
    await expect(canvas.getAllByTestId("file-diff-row")).toHaveLength(2000);
  },
};

const DARK = { theme: "dark" } as const;
const REDUCED = { reducedMotion: "on" } as const;
export const FileSmallEditDark: Story = { ...FileSmallEdit, globals: DARK };
export const FileSmallEditReduced: Story = { ...FileSmallEdit, globals: REDUCED };
export const FileNewFileDark: Story = { ...FileNewFile, globals: DARK };
export const FileNewFileReduced: Story = { ...FileNewFile, globals: REDUCED };
export const FileDeletedDark: Story = { ...FileDeleted, globals: DARK };
export const FileDeletedReduced: Story = { ...FileDeleted, globals: REDUCED };
export const FileTooLargeDark: Story = { ...FileTooLarge, globals: DARK };
export const FileTooLargeReduced: Story = { ...FileTooLarge, globals: REDUCED };
export const FileBinaryDark: Story = { ...FileBinary, globals: DARK };
export const FileBinaryReduced: Story = { ...FileBinary, globals: REDUCED };
