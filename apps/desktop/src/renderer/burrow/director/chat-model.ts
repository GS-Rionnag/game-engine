/**
 * Pure logic for the Director chat (Burrow design 4.7 "Customer chat", 6 "Director chat"). No React, no DOM:
 * the message list ops, the "queued until you answer the card" display, the `/` hotkey rule, the idle-collapse
 * rule, the draft rules and where the expanded thread sits. `DirectorChat.tsx` is the thin shell around this.
 */
import { SendMessageRequest } from "@ce/contracts";

type ChatFrom = "director" | "customer";

export interface ChatMessage {
  id: string;
  from: ChatFrom;
  text: string;
  /** A live, unvalidated stream (the Director's `order.progress` text); keeps the caret up. */
  provisional?: boolean;
  /** A customer message sent while a question card is open: held until the card is answered, not taken as the answer. */
  queued?: boolean;
}

/** The customer-message limit, read from the contract so the box and the IPC agree (2000). */
export const MAX_MESSAGE_LENGTH: number = SendMessageRequest.shape.text.maxLength ?? 2000;

/** The thread springs back after this long without activity while bots work (design 6). */
export const IDLE_COLLAPSE_MS = 6000;

// ---------------------------------------------------------------------------------------------------------------
// Message list

export interface LastLine {
  id: string;
  text: string;
  provisional: boolean;
}

/** What the collapsed pill shows: the Director's newest non-empty line (a streaming line counts as it types). */
export function lastDirectorLine(messages: readonly ChatMessage[]): LastLine | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && m.from === "director" && m.text.length > 0) {
      return { id: m.id, text: m.text, provisional: m.provisional === true };
    }
  }
  return null;
}

export function queuedCount(messages: readonly ChatMessage[]): number {
  let n = 0;
  for (const m of messages) if (m.from === "customer" && m.queued) n++;
  return n;
}

export interface ChatGroup {
  /** The first message's id: stable while the group grows at its tail. */
  id: string;
  from: ChatFrom;
  messages: ChatMessage[];
  /** Queued customer messages in this group. They coalesce into one tag, shown once under the group. */
  queued: number;
}

/**
 * Runs of one sender become one group (one stack of bubbles). Queued messages never repeat their tag: the group
 * carries a single count, so three held messages read "3 queued until you answer the card", not three tags.
 */
export function groupMessages(messages: readonly ChatMessage[]): ChatGroup[] {
  const groups: ChatGroup[] = [];
  for (const m of messages) {
    const last = groups[groups.length - 1];
    const held = m.from === "customer" && m.queued === true ? 1 : 0;
    if (last && last.from === m.from) {
      last.messages.push(m);
      last.queued += held;
    } else {
      groups.push({ id: m.id, from: m.from, messages: [m], queued: held });
    }
  }
  return groups;
}

export function queuedTag(count: number): string {
  return count > 1
    ? `${count} queued until you answer the card`
    : "queued until you answer the card";
}

/**
 * A key that changes when the conversation moves: a message arrives, or the newest one grows or is reconciled.
 * The idle timer restarts on it, so a thread the Director is still writing in never springs shut on the reader.
 */
export function activityKey(messages: readonly ChatMessage[]): string {
  const last = messages[messages.length - 1];
  return last ? `${messages.length}:${last.id}:${last.text.length}:${last.queued ? 1 : 0}` : "0";
}

// ---------------------------------------------------------------------------------------------------------------
// Draft

type CounterLevel = "ok" | "near" | "over";

export interface DraftStatus {
  count: number;
  remaining: number;
  level: CounterLevel;
  /** Real text, within the limit. */
  canSend: boolean;
}

const NEAR_RATIO = 0.9;

/** Soft limit like the prompt box: paste is never truncated; going over only disables Send and says by how much. */
export function draftStatus(draft: string, max: number = MAX_MESSAGE_LENGTH): DraftStatus {
  const count = draft.length;
  const level: CounterLevel = count > max ? "over" : count >= max * NEAR_RATIO ? "near" : "ok";
  return {
    count,
    remaining: max - count,
    level,
    canSend: draft.trim().length > 0 && level !== "over",
  };
}

export function counterMessage(status: DraftStatus): string {
  if (status.level === "over") {
    const n = -status.remaining;
    return `Shorten this by ${n} ${n === 1 ? "character" : "characters"} to send it.`;
  }
  if (status.level === "near") {
    const n = status.remaining;
    return `${n} ${n === 1 ? "character" : "characters"} left.`;
  }
  return "";
}

export interface KeyLike {
  key: string;
  shiftKey?: boolean;
  isComposing?: boolean;
}

/** Enter sends, Shift+Enter is a newline, and Enter during IME composition is the IME's. */
export function isSendKey(e: KeyLike): boolean {
  return e.key === "Enter" && !e.shiftKey && !e.isComposing;
}

// ---------------------------------------------------------------------------------------------------------------
// The `/` hotkey

export interface SlashEvent extends KeyLike {
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  defaultPrevented?: boolean;
  /** The event target, reduced to what decides whether the user is typing somewhere. */
  target?: { tagName?: string; isContentEditable?: boolean; role?: string | null } | null;
}

const TEXT_ENTRY_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const TEXT_ENTRY_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);

/** True when the keystroke is going into a text field (or anything that takes typing). */
export function isTextEntry(target: SlashEvent["target"]): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  if (target.tagName && TEXT_ENTRY_TAGS.has(target.tagName.toUpperCase())) return true;
  return target.role != null && TEXT_ENTRY_ROLES.has(target.role);
}

/** `/` opens the chat when focus isn't in another input, nobody already handled the key, and no modifier is held. */
export function shouldOpenOnSlash(e: SlashEvent): boolean {
  if (e.key !== "/" || e.defaultPrevented || e.isComposing) return false;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  return !isTextEntry(e.target);
}

// ---------------------------------------------------------------------------------------------------------------
// Idle collapse

export interface IdleInputs {
  expanded: boolean;
  /** Bots are working: the only time the thread springs back by itself. */
  busy: boolean;
  /** The pointer is over the thread. */
  hovered: boolean;
  /** Focus is anywhere inside the thread (the input, the log, a button). */
  focused: boolean;
  /** What is in the box: someone mid-sentence is never interrupted. */
  draft: string;
}

/**
 * How long to wait before collapsing, or `null` for "no timer". The caller restarts the timer whenever any input
 * or the conversation changes (`activityKey`), so the delay is always measured from the last activity.
 */
export function idleCollapseDelay(
  input: IdleInputs,
  idleMs: number = IDLE_COLLAPSE_MS,
): number | null {
  if (!input.expanded || !input.busy) return null;
  if (input.hovered || input.focused) return null;
  if (input.draft.length > 0) return null;
  return idleMs;
}

// ---------------------------------------------------------------------------------------------------------------
// Where the thread sits

export interface Point {
  x: number;
  y: number;
}

export interface Bounds {
  width: number;
  height: number;
}

export interface ChatRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Design 6: the thread is at most 30% of the stage wide and 50% tall. */
const MAX_WIDTH_RATIO = 0.3;
const MAX_HEIGHT_RATIO = 0.5;
/** Absolute caps, so a huge window doesn't get a huge chat. */
const MAX_PANEL_WIDTH = 416;
const MAX_PANEL_HEIGHT = 520;
const MAX_PILL_WIDTH = 288;
/** Breathing room from the stage edges. */
const EDGE = 8;

export interface Placement {
  /** Left edge in stage coordinates. */
  left: number;
  top: number;
  width: number;
  /** The tallest the thread may be: ≤ 50% of the stage, and never past its bottom edge. */
  maxHeight: number;
  /** Where the pill sits across the thread's top edge (0–1): the spring grows from here. */
  originX: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** The expanded thread hangs from the anchor (the point under the Director) and is kept inside the stage. */
export function panelPlacement(anchor: Point, bounds: Bounds): Placement {
  const width = Math.min(bounds.width * MAX_WIDTH_RATIO, MAX_PANEL_WIDTH);
  const left = clamp(anchor.x - width / 2, EDGE, bounds.width - width - EDGE);
  const maxHeight = Math.max(
    0,
    Math.min(bounds.height * MAX_HEIGHT_RATIO, MAX_PANEL_HEIGHT, bounds.height - anchor.y - EDGE),
  );
  const originX = width > 0 ? clamp((anchor.x - left) / width, 0, 1) : 0.5;
  return { left, top: anchor.y, width, maxHeight, originX };
}

/** The pill never grows wider than the thread it opens into. */
export function pillWidth(panelWidth: number): number {
  return Math.min(MAX_PILL_WIDTH, panelWidth);
}

/** The rect the thread (or the pill) occupies: what the board reflows around. Rounded to whole pixels. */
export function occupiedRect(
  anchor: Point,
  bounds: Bounds,
  expanded: boolean,
  size: { width: number; height: number },
): ChatRect {
  if (expanded) {
    const p = panelPlacement(anchor, bounds);
    return {
      x: Math.round(p.left),
      y: Math.round(p.top),
      width: Math.round(p.width),
      height: Math.round(size.height),
    };
  }
  return {
    x: Math.round(anchor.x - size.width / 2),
    y: Math.round(anchor.y),
    width: Math.round(size.width),
    height: Math.round(size.height),
  };
}

export function rectEquals(a: ChatRect | null, b: ChatRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
