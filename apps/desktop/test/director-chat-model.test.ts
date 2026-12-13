import { SendMessageRequest } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  activityKey,
  type ChatMessage,
  counterMessage,
  draftStatus,
  groupMessages,
  IDLE_COLLAPSE_MS,
  idleCollapseDelay,
  isSendKey,
  isTextEntry,
  lastDirectorLine,
  MAX_MESSAGE_LENGTH,
  occupiedRect,
  panelPlacement,
  pillWidth,
  queuedCount,
  queuedTag,
  rectEquals,
  shouldOpenOnSlash,
} from "../src/renderer/burrow/director/chat-model";

const d = (id: string, text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  from: "director",
  text,
  ...extra,
});
const c = (id: string, text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  from: "customer",
  text,
  ...extra,
});

describe("limits", () => {
  it("takes the message limit from the SendMessageRequest contract", () => {
    expect(MAX_MESSAGE_LENGTH).toBe(2000);
    const ok = { buildId: "b1", text: "x".repeat(MAX_MESSAGE_LENGTH) };
    expect(SendMessageRequest.safeParse(ok).success).toBe(true);
    expect(SendMessageRequest.safeParse({ ...ok, text: `${ok.text}x` }).success).toBe(false);
  });

  it("spring-back is 6 s by default", () => {
    expect(IDLE_COLLAPSE_MS).toBe(6000);
  });
});

describe("message list", () => {
  it("shows the Director's newest non-empty line, and whether it is still streaming", () => {
    expect(lastDirectorLine([])).toBeNull();
    expect(lastDirectorLine([c("1", "hi")])).toBeNull();
    expect(lastDirectorLine([d("1", "first"), c("2", "hi"), d("3", "second")])).toEqual({
      id: "3",
      text: "second",
      provisional: false,
    });
    expect(lastDirectorLine([d("1", "Casting the Captain", { provisional: true })])).toEqual({
      id: "1",
      text: "Casting the Captain",
      provisional: true,
    });
    // A stream that has not typed anything yet does not blank the pill.
    expect(lastDirectorLine([d("1", "kept"), d("2", "", { provisional: true })])?.text).toBe(
      "kept",
    );
  });

  it("groups runs of one sender and leaves the input alone", () => {
    const input = [d("1", "a"), d("2", "b"), c("3", "c"), d("4", "d")];
    const groups = groupMessages(input);
    expect(groups.map((g) => [g.id, g.from, g.messages.map((m) => m.id)])).toEqual([
      ["1", "director", ["1", "2"]],
      ["3", "customer", ["3"]],
      ["4", "director", ["4"]],
    ]);
    expect(input).toHaveLength(4);
    expect(groupMessages([])).toEqual([]);
  });

  it("coalesces queued customer messages into one count per group", () => {
    const groups = groupMessages([
      d("1", "Which Tamsin?"),
      c("2", "make it spooky", { queued: true }),
      c("3", "and short", { queued: true }),
      c("4", "already handled"),
      d("5", "ok"),
      c("6", "later", { queued: true }),
    ]);
    expect(groups.map((g) => g.queued)).toEqual([0, 2, 0, 1]);
    expect(groups[1]?.messages).toHaveLength(3);
    expect(
      queuedCount([c("a", "x", { queued: true }), d("b", "y", { queued: true }), c("c", "z")]),
    ).toBe(1);
  });

  it("words the tag for one or many", () => {
    expect(queuedTag(1)).toBe("queued until you answer the card");
    expect(queuedTag(3)).toBe("3 queued until you answer the card");
  });

  it("changes its activity key when a message arrives, grows or is released", () => {
    const base = [d("1", "Casting", { provisional: true })];
    const keys = new Set([
      activityKey([]),
      activityKey(base),
      activityKey([d("1", "Casting the", { provisional: true })]),
      activityKey([...base, c("2", "hi")]),
      activityKey([...base, c("2", "hi", { queued: true })]),
    ]);
    expect(keys.size).toBe(5);
    expect(activityKey(base)).toBe(activityKey([d("1", "Casting", { provisional: true })]));
  });
});

describe("draft rules", () => {
  it("needs real text and stays within the limit", () => {
    expect(draftStatus("").canSend).toBe(false);
    expect(draftStatus("   \n ").canSend).toBe(false);
    expect(draftStatus("hello").canSend).toBe(true);
    expect(draftStatus("x".repeat(2000)).canSend).toBe(true);
    expect(draftStatus("x".repeat(2001)).canSend).toBe(false);
  });

  it("warns near the limit and says by how much when over", () => {
    expect(draftStatus("x".repeat(1799)).level).toBe("ok");
    expect(draftStatus("x".repeat(1800)).level).toBe("near");
    expect(counterMessage(draftStatus("x".repeat(1990)))).toBe("10 characters left.");
    expect(counterMessage(draftStatus("x".repeat(1999)))).toBe("1 character left.");
    expect(counterMessage(draftStatus("x".repeat(2003)))).toBe(
      "Shorten this by 3 characters to send it.",
    );
    expect(counterMessage(draftStatus("hi"))).toBe("");
  });

  it("sends on Enter, not Shift+Enter, not mid-composition", () => {
    expect(isSendKey({ key: "Enter" })).toBe(true);
    expect(isSendKey({ key: "Enter", shiftKey: true })).toBe(false);
    expect(isSendKey({ key: "Enter", isComposing: true })).toBe(false);
    expect(isSendKey({ key: "a" })).toBe(false);
  });
});

describe("the / hotkey", () => {
  it("opens from the page, not from a text field", () => {
    expect(shouldOpenOnSlash({ key: "/", target: { tagName: "BODY" } })).toBe(true);
    expect(shouldOpenOnSlash({ key: "/", target: null })).toBe(true);
    expect(shouldOpenOnSlash({ key: "/", target: { tagName: "BUTTON" } })).toBe(true);
    expect(shouldOpenOnSlash({ key: "/", target: { tagName: "TEXTAREA" } })).toBe(false);
    expect(shouldOpenOnSlash({ key: "/", target: { tagName: "input" } })).toBe(false);
    expect(
      shouldOpenOnSlash({ key: "/", target: { tagName: "DIV", isContentEditable: true } }),
    ).toBe(false);
    expect(shouldOpenOnSlash({ key: "/", target: { tagName: "DIV", role: "textbox" } })).toBe(
      false,
    );
    expect(isTextEntry({ tagName: "DIV", role: "listbox" })).toBe(false);
  });

  it("ignores other keys, modifiers, handled and composing keystrokes", () => {
    expect(shouldOpenOnSlash({ key: "?" })).toBe(false);
    expect(shouldOpenOnSlash({ key: "/", ctrlKey: true })).toBe(false);
    expect(shouldOpenOnSlash({ key: "/", metaKey: true })).toBe(false);
    expect(shouldOpenOnSlash({ key: "/", altKey: true })).toBe(false);
    expect(shouldOpenOnSlash({ key: "/", defaultPrevented: true })).toBe(false);
    expect(shouldOpenOnSlash({ key: "/", isComposing: true })).toBe(false);
  });
});

describe("idle collapse", () => {
  const idle = { expanded: true, busy: true, hovered: false, focused: false, draft: "" };

  it("springs back after the idle time while bots work", () => {
    expect(idleCollapseDelay(idle)).toBe(6000);
    expect(idleCollapseDelay(idle, 800)).toBe(800);
  });

  it("never runs when closed or when no bots are working", () => {
    expect(idleCollapseDelay({ ...idle, expanded: false })).toBeNull();
    expect(idleCollapseDelay({ ...idle, busy: false })).toBeNull();
  });

  it("is paused while hovered, focused or mid-sentence", () => {
    expect(idleCollapseDelay({ ...idle, hovered: true })).toBeNull();
    expect(idleCollapseDelay({ ...idle, focused: true })).toBeNull();
    expect(idleCollapseDelay({ ...idle, draft: "a" })).toBeNull();
  });
});

describe("placement", () => {
  const stage = { width: 1200, height: 800 };

  it("keeps the thread within 30% of the width and 50% of the height", () => {
    const p = panelPlacement({ x: 600, y: 200 }, stage);
    expect(p.width).toBeLessThanOrEqual(stage.width * 0.3);
    expect(p.maxHeight).toBeLessThanOrEqual(stage.height * 0.5);
    expect(p.left).toBe(600 - p.width / 2);
    expect(p.top).toBe(200);
    expect(p.originX).toBeCloseTo(0.5);
  });

  it("scales down with the stage and caps on a huge one", () => {
    expect(panelPlacement({ x: 400, y: 100 }, { width: 800, height: 600 }).width).toBe(240);
    expect(panelPlacement({ x: 1500, y: 100 }, { width: 3000, height: 2000 }).width).toBe(416);
    expect(panelPlacement({ x: 1500, y: 100 }, { width: 3000, height: 2000 }).maxHeight).toBe(520);
  });

  it("stays on the stage when the Director is near an edge, and the origin follows the pill", () => {
    const left = panelPlacement({ x: 20, y: 100 }, stage);
    expect(left.left).toBe(8);
    expect(left.originX).toBeCloseTo((20 - 8) / left.width);
    const right = panelPlacement({ x: 1190, y: 100 }, stage);
    expect(right.left + right.width).toBe(stage.width - 8);
    expect(right.originX).toBeGreaterThan(0.9);
    expect(right.originX).toBeLessThanOrEqual(1);
  });

  it("never runs past the bottom of the stage", () => {
    const p = panelPlacement({ x: 600, y: 700 }, stage);
    expect(p.top + p.maxHeight).toBeLessThanOrEqual(stage.height);
    expect(panelPlacement({ x: 600, y: 900 }, stage).maxHeight).toBe(0);
  });

  it("makes the pill no wider than the thread it opens into", () => {
    expect(pillWidth(416)).toBe(288);
    expect(pillWidth(240)).toBe(240);
  });

  it("reports the occupied rect for the board to reflow around", () => {
    const anchor = { x: 600, y: 200 };
    const thread = occupiedRect(anchor, stage, true, { width: 999, height: 310.4 });
    expect(thread).toEqual({ x: 420, y: 200, width: 360, height: 310 });
    const pill = occupiedRect(anchor, stage, false, { width: 288, height: 44 });
    expect(pill).toEqual({ x: 456, y: 200, width: 288, height: 44 });
  });

  it("compares rects by value", () => {
    const r = { x: 1, y: 2, width: 3, height: 4 };
    expect(rectEquals(r, { ...r })).toBe(true);
    expect(rectEquals(r, { ...r, height: 5 })).toBe(false);
    expect(rectEquals(r, null)).toBe(false);
    expect(rectEquals(null, null)).toBe(true);
  });
});
