import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { expect, fn, waitFor } from "storybook/test";
import type { ChatMessage } from "./chat-model";
import { DirectorChat, type DirectorChatProps, type DirectorChatRect } from "./DirectorChat";

const STAGE_W = 1000;
const STAGE_H = 560;
const ANCHOR = { x: STAGE_W / 2, y: 140 } as const;

const meta = {
  title: "Burrow/Director chat",
  component: DirectorChat,
  parameters: { layout: "padded" },
  args: {
    messages: [],
    onSend: fn(),
    onRectChange: fn(),
    anchor: ANCHOR,
  },
} satisfies Meta<typeof DirectorChat>;
export default meta;

type Story = StoryObj<typeof meta>;

// ---------------------------------------------------------------------------------------------------------------
// A stand-in stage: the Director's place, a "board" that reflows around the thread, and a few stray controls.

function DirectorStandIn() {
  return (
    <div
      aria-hidden
      className="absolute top-6 flex flex-col items-center gap-1"
      style={{ left: ANCHOR.x, transform: "translateX(-50%)" }}
    >
      <div
        className="h-[78px] w-[64px] border-[1.5px] border-text/70"
        style={{ background: "#efe4cc", borderRadius: "50% 50% 46% 46% / 58% 58% 42% 42%" }}
      />
      <span className="font-text text-ui-sm italic text-muted">Director</span>
    </div>
  );
}

function Stage({
  rect,
  children,
  theme,
}: {
  rect: DirectorChatRect | null;
  children: ReactNode;
  theme?: "light" | "dark";
}) {
  // The board takes what the thread leaves: it moves right of an expanded thread (the real board reflows the same way).
  const boardLeft = rect?.expanded ? rect.x + rect.width + 16 : 24;
  return (
    <div
      data-theme={theme}
      data-testid="stage"
      className="relative overflow-hidden rounded-lg border border-line-soft bg-canvas text-text"
      style={{ width: STAGE_W, height: STAGE_H, maxWidth: "100%" }}
    >
      <DirectorStandIn />
      <div
        data-testid="board"
        className="absolute rounded-lg border border-line-soft bg-board"
        style={{ left: boardLeft, right: 24, top: ANCHOR.y + 80, bottom: 24 }}
      >
        <p className="m-0 p-4 font-text text-read italic text-muted">The board</p>
      </div>
      {children}
    </div>
  );
}

interface HarnessProps extends DirectorChatProps {
  /** A stream the Director types into a provisional line, then settles. */
  stream?: string;
  streamCps?: number;
  theme?: "light" | "dark";
}

/** Owns the message list the way the Burrow will: appends customer messages (queued while a card is open). */
function Harness({ messages: seed, onSend, stream, streamCps = 36, theme, ...rest }: HarnessProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([...seed]);
  const [rect, setRect] = useState<DirectorChatRect | null>(null);
  const next = useRef(1);

  useEffect(() => {
    if (!stream) return;
    const id = "stream";
    let n = 0;
    const per = Math.max(1, Math.round((streamCps * 50) / 1000));
    const timer = setInterval(() => {
      n = Math.min(stream.length, n + per);
      const done = n >= stream.length;
      setMessages((prev) => {
        const line: ChatMessage = {
          id,
          from: "director",
          text: stream.slice(0, n),
          provisional: !done,
        };
        const at = prev.findIndex((m) => m.id === id);
        return at === -1 ? [...prev, line] : prev.map((m) => (m.id === id ? line : m));
      });
      if (done) clearInterval(timer);
    }, 50);
    return () => clearInterval(timer);
  }, [stream, streamCps]);

  return (
    <Stage rect={rect} theme={theme}>
      <DirectorChat
        {...rest}
        messages={messages}
        onSend={(text) => {
          onSend(text);
          setMessages((prev) => [
            ...prev,
            {
              id: `c${next.current++}`,
              from: "customer",
              text,
              queued: rest.questionOpen === true,
            },
          ]);
        }}
        onRectChange={(r) => {
          rest.onRectChange?.(r);
          setRect(r);
        }}
      />
    </Stage>
  );
}

const CONVERSATION: ChatMessage[] = [
  {
    id: "d1",
    from: "director",
    text: "I have the brief: a stolen-storm mystery for the Quillbarrow fair. Casting the clerk and the Mayor first.",
  },
  { id: "c1", from: "customer", text: "Can Silas Thorne be a witness instead of the culprit?" },
  {
    id: "d2",
    from: "director",
    text: "Yes. I'll make him a witness and give the clerk his motive.",
  },
  { id: "c2", from: "customer", text: "Love it. Keep the fair scene short." },
  {
    id: "d3",
    from: "director",
    text: "Noted. The Scribe will keep it to three lines a character.",
  },
];

const LATEST_LINE =
  "The Archivist found the missing ledger page in chapter five. Now the Scribe is writing Silas Thorne's testimony.";

const longThread = (n: number): ChatMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    from: i % 2 === 0 ? "director" : "customer",
    text:
      i % 2 === 0
        ? `Step ${i / 2 + 1}: the crew finished another order and I am folding it into the case file.`
        : `Sounds good, carry on with step ${(i + 1) / 2}.`,
  }));

const typedText = (root: HTMLElement) =>
  root.querySelector<HTMLElement>('[data-testid="type-on-text"]')?.textContent ?? "";

const pillOf = (canvas: { getByTestId: (id: string) => HTMLElement }) =>
  canvas.getByTestId("director-chat-pill");

// ---------------------------------------------------------------------------------------------------------------

/** Collapsed: the pill under the Director, with its last line typing in (caret up while it streams). */
export const CollapsedStreaming: Story = {
  render: (args) => <Harness {...args} stream={LATEST_LINE} />,
  play: async ({ canvas }) => {
    const pill = await canvas.findByTestId("director-chat-pill");
    await waitFor(() => expect(typedText(pill).length).toBeGreaterThan(8));
    await expect(canvas.getByTestId("type-on")).toHaveAttribute("data-provisional", "true");
    await waitFor(() => expect(typedText(pill)).toBe(LATEST_LINE), { timeout: 8000 });
    await waitFor(() =>
      expect(canvas.getByTestId("type-on")).toHaveAttribute("data-provisional", "false"),
    );
    await expect(canvas.queryByTestId("director-chat-thread")).toBeNull();
  },
};

/** Expanded: the thread under the Director, at most 30% of the stage wide and 50% tall; the board reflows. */
export const ExpandedConversation: Story = {
  args: { messages: CONVERSATION, defaultExpanded: true },
  render: (args) => <Harness {...args} />,
  play: async ({ canvas, args }) => {
    const thread = await canvas.findByTestId("director-chat-thread");
    await expect(canvas.getByRole("log", { name: /conversation/i })).toBeInTheDocument();
    await expect(canvas.getByLabelText("Message the Director")).toHaveFocus();
    await waitFor(() => expect(args.onRectChange).toHaveBeenCalled());
    await waitFor(() => {
      const last = (args.onRectChange as ReturnType<typeof fn>).mock.calls.at(-1)?.[0];
      expect(last?.expanded).toBe(true);
      expect(last?.width).toBeLessThanOrEqual(STAGE_W * 0.3);
      expect(last?.height).toBeLessThanOrEqual(STAGE_H * 0.5);
    });
    // The thread never overlaps the board.
    const board = canvas.getByTestId("board").getBoundingClientRect();
    await waitFor(() =>
      expect(thread.getBoundingClientRect().right).toBeLessThanOrEqual(board.left + 1),
    );
  },
};

/** A question card is open: sending still works, and the message waits, tagged, until the card is answered. */
export const QueuedWhileCardOpen: Story = {
  args: {
    messages: [
      ...CONVERSATION.slice(0, 3),
      {
        id: "d4",
        from: "director",
        text: "Quick question before I go on: should the trial be set in the daytime or at night?",
      },
    ],
    defaultExpanded: true,
    questionOpen: true,
  },
  render: (args) => <Harness {...args} />,
  play: async ({ canvas, userEvent, args }) => {
    const input = await canvas.findByTestId("director-chat-input");
    await expect(canvas.getByTestId("director-chat-hint")).toHaveTextContent(
      /wait until you answer/i,
    );
    await userEvent.type(input, "also, please add a talking cat{Enter}");
    await userEvent.type(input, "and make the cat rude{Enter}");
    await expect(args.onSend).toHaveBeenCalledWith("also, please add a talking cat");
    await waitFor(() => expect(canvas.getAllByTestId("director-chat-customer")).toHaveLength(3));
    // Two held messages coalesce into one tag, not two.
    const tags = await canvas.findAllByTestId("director-chat-queued");
    await expect(tags).toHaveLength(1);
    await expect(tags[0]).toHaveTextContent("2 queued until you answer the card");
  },
};

/** Bots are working and nobody is touching the thread: it springs back to the pill (here after 1.2 s, not 6 s). */
export const IdleAutoCollapse: Story = {
  args: { messages: CONVERSATION, defaultExpanded: true, busy: true, idleMs: 1200 },
  render: (args) => <Harness {...args} />,
  play: async ({ canvas }) => {
    const input = await canvas.findByTestId("director-chat-input");
    // Focus in the box pauses the timer.
    await expect(input).toHaveFocus();
    await new Promise((r) => setTimeout(r, 1700));
    await expect(canvas.getByTestId("director-chat-thread")).toBeInTheDocument();
    // Leave, and the clock starts.
    input.blur();
    await waitFor(() => expect(canvas.queryByTestId("director-chat-thread")).toBeNull(), {
      timeout: 4000,
    });
    await waitFor(() => expect(pillOf(canvas)).toBeVisible());
  },
};

/** Forty messages: the thread follows the newest; scroll up and "↓ latest" appears. */
export const LongThreadWithLatestPill: Story = {
  args: { messages: longThread(40), defaultExpanded: true },
  render: (args) => <Harness {...args} />,
  play: async ({ canvas, userEvent }) => {
    const log = await canvas.findByRole("log", { name: /conversation/i });
    await waitFor(() => expect(log.scrollHeight).toBeGreaterThan(log.clientHeight));
    await waitFor(() =>
      expect(log.scrollHeight - log.clientHeight - log.scrollTop).toBeLessThanOrEqual(2),
    );
    log.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
    log.scrollTop = 0;
    const latest = await canvas.findByRole("button", { name: /latest/i });
    await waitFor(() => expect(latest).toBeVisible());
    await userEvent.click(latest);
    await waitFor(
      () => expect(log.scrollHeight - log.clientHeight - log.scrollTop).toBeLessThanOrEqual(2),
      { timeout: 4000 },
    );
  },
};

/** Both themes side by side: ink and wash on porcelain, and on the night glaze. */
export const LightAndDark: Story = {
  args: { messages: CONVERSATION, defaultExpanded: true },
  parameters: { layout: "fullscreen" },
  render: (args) => (
    <div className="flex flex-col gap-4 p-4">
      <Harness {...args} theme="light" />
      <Harness {...args} theme="dark" />
    </div>
  ),
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getAllByTestId("director-chat-thread")).toHaveLength(2));
  },
};

/** The collapsed pill in both themes. */
export const CollapsedLightAndDark: Story = {
  args: { messages: CONVERSATION },
  parameters: { layout: "fullscreen" },
  render: (args) => (
    <div className="flex flex-col gap-4 p-4">
      <Harness {...args} theme="light" />
      <Harness {...args} theme="dark" />
    </div>
  ),
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getAllByTestId("director-chat-pill")).toHaveLength(2));
  },
};

/** Reduced motion: the thread opens and closes instantly, and the Director's lines appear without typing. */
export const ReducedMotion: Story = {
  args: { messages: CONVERSATION },
  globals: { reducedMotion: "on" },
  render: (args) => <Harness {...args} stream={LATEST_LINE} />,
  play: async ({ canvas, userEvent }) => {
    const pill = await canvas.findByTestId("director-chat-pill");
    await waitFor(() => expect(typedText(pill)).toBe(LATEST_LINE), { timeout: 3000 });
    await userEvent.click(pill);
    const thread = await canvas.findByTestId("director-chat-thread");
    await waitFor(() => expect(thread).toBeVisible(), { timeout: 300 });
    await expect(thread.getAnimations()).toHaveLength(0);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByTestId("director-chat-thread")).toBeNull(), {
      timeout: 300,
    });
    await expect(pill).toHaveFocus();
  },
};

// ---------------------------------------------------------------------------------------------------------------
// Interaction tests

/** `/` (focus not in another input) expands the thread and puts the cursor in the box. */
export const SlashExpandsAndFocuses: Story = {
  args: { messages: CONVERSATION },
  render: (args) => <Harness {...args} />,
  play: async ({ canvas, userEvent }) => {
    await canvas.findByTestId("director-chat-pill");
    await expect(canvas.queryByTestId("director-chat-thread")).toBeNull();
    await userEvent.keyboard("/");
    await canvas.findByTestId("director-chat-thread");
    const input = canvas.getByLabelText("Message the Director");
    await waitFor(() => expect(input).toHaveFocus());
    // The slash was the hotkey, not text.
    await expect(input).toHaveValue("");
  },
};

/** `/` typed into some other field stays text there. */
export const SlashIgnoredInOtherInputs: Story = {
  args: { messages: CONVERSATION },
  render: (args) => (
    <>
      <label className="mb-3 flex w-72 flex-col gap-1 text-ui-sm text-muted">
        Some other field
        <input
          data-testid="other-input"
          className="rounded-md border border-line bg-surface-raised px-2 py-1.5 text-ui text-text"
        />
      </label>
      <Harness {...args} />
    </>
  ),
  play: async ({ canvas, userEvent }) => {
    const other = await canvas.findByTestId("other-input");
    await userEvent.click(other);
    await userEvent.keyboard("a/b");
    await expect(other).toHaveValue("a/b");
    await expect(canvas.queryByTestId("director-chat-thread")).toBeNull();
  },
};

/** Enter sends (trimmed) and clears the box; Shift+Enter adds a line; an empty box can't send. */
export const EnterSends: Story = {
  args: { messages: CONVERSATION, defaultExpanded: true },
  render: (args) => <Harness {...args} />,
  play: async ({ canvas, userEvent, args }) => {
    const input = await canvas.findByTestId("director-chat-input");
    const send = canvas.getByTestId("director-chat-send");
    await expect(send).toBeDisabled();
    await userEvent.keyboard("{Enter}");
    await expect(args.onSend).not.toHaveBeenCalled();

    await userEvent.type(input, "first line{Shift>}{Enter}{/Shift}second line");
    await expect(input).toHaveValue("first line\nsecond line");
    await expect(send).toBeEnabled();
    await expect(args.onSend).not.toHaveBeenCalled();

    await userEvent.keyboard("{Enter}");
    await expect(args.onSend).toHaveBeenCalledTimes(1);
    await expect(args.onSend).toHaveBeenCalledWith("first line\nsecond line");
    await expect(input).toHaveValue("");
    await expect(input).toHaveFocus();
    await waitFor(() => expect(canvas.getAllByTestId("director-chat-customer")).toHaveLength(3));
    await expect(send).toBeDisabled();
  },
};

/** Past 2000 characters the box says by how much, and Send stays off. */
export const OverTheLimit: Story = {
  args: { messages: CONVERSATION, defaultExpanded: true },
  render: (args) => <Harness {...args} />,
  play: async ({ canvas, userEvent, args }) => {
    const input = await canvas.findByTestId("director-chat-input");
    await userEvent.click(input);
    await userEvent.paste("x".repeat(2003));
    await expect(canvas.getByTestId("director-chat-send")).toBeDisabled();
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Shorten this by 3 characters to send it.",
    );
    await userEvent.keyboard("{Enter}");
    await expect(args.onSend).not.toHaveBeenCalled();
  },
};

/** Esc collapses the thread and puts focus back on the pill. */
export const EscCollapsesAndRestoresFocus: Story = {
  args: { messages: CONVERSATION },
  render: (args) => <Harness {...args} />,
  play: async ({ canvas, userEvent }) => {
    const pill = await canvas.findByTestId("director-chat-pill");
    await userEvent.click(pill);
    await canvas.findByTestId("director-chat-thread");
    await waitFor(() => expect(canvas.getByLabelText("Message the Director")).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByTestId("director-chat-thread")).toBeNull(), {
      timeout: 3000,
    });
    await waitFor(() => expect(pill).toHaveFocus());
    await expect(pill).toHaveAttribute("aria-expanded", "false");
  },
};
