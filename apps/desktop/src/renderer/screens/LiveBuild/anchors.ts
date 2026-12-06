/**
 * The hook for the thread overlay (DESIGN.md 6 "Threads"). Every quote span carries `data-quote-span="<factId>"`
 * and `data-footnote`; every board element carries `data-board-anchor="<kind:id>"`. This registry answers the
 * same questions without the overlay knowing either pane: which threads exist, and where both ends sit on screen.
 * Geometry is read on demand (after `subscribe` fires), never per frame.
 */
import { createContext, useContext } from "react";
import type { QuoteCardHandle } from "../../components/QuoteCard";
import type { ThreadHover } from "../../lib/live-build/threads";
import type { ThreadSpec } from "../../lib/live-build/view";

export interface ViewportPoint {
  x: number;
  y: number;
  /** The point is already where the knot goes (a sketch's edge), not a piece's centre. */
  exact?: boolean;
}

/** @public The thread overlay (ThreadOverlay.tsx) reads this through `ThreadAnchorsContext`; tests through `anchorsRef`. */
export interface ThreadAnchors {
  /** Threads at the current presentation cursor, in the order they were tied. */
  threads(): readonly ThreadSpec[];
  /** Viewport rect of the quote's last line box (a thread starts there), or null when not rendered. */
  quoteRect(factId: string): DOMRect | null;
  /** Viewport point of a board element's anchor, or null when it is not on the board. */
  boardPoint(elementKey: string): ViewportPoint | null;
  bookPaneRect(): DOMRect | null;
  boardPaneRect(): DOMRect | null;
  /** Fires after anything that moves an anchor: a new step, a resize, a pane scroll. Returns unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** The quote or board element the user points at or focuses (its threads light up, the rest drop back). */
  hover(): ThreadHover;
  /** Fires when the hover or "show all threads" changes (no geometry moves). Returns unsubscribe. */
  subscribeHover(listener: () => void): () => void;
  /** Every thread keeps its path (the "Show all threads" toggle), not only the newest and the pointed-at. */
  showAll(): boolean;
}

/** The mutable side the panes write to. */
export class AnchorRegistry implements ThreadAnchors {
  private quotes = new Map<string, QuoteCardHandle>();
  private listeners = new Set<() => void>();
  private threadList: readonly ThreadSpec[] = [];
  private board: ((key: string) => ViewportPoint | null) | null = null;
  bookEl: HTMLElement | null = null;
  boardEl: HTMLElement | null = null;
  private queued = false;
  private hovered: ThreadHover = null;
  private hoverListeners = new Set<() => void>();
  private all = false;

  threads = () => this.threadList;
  quoteRect = (factId: string) => this.quotes.get(factId)?.getAnchorRect(factId) ?? null;
  boardPoint = (key: string) => this.board?.(key) ?? null;
  bookPaneRect = () => this.bookEl?.getBoundingClientRect() ?? null;
  boardPaneRect = () => this.boardEl?.getBoundingClientRect() ?? null;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  hover = () => this.hovered;
  subscribeHover = (listener: () => void) => {
    this.hoverListeners.add(listener);
    return () => {
      this.hoverListeners.delete(listener);
    };
  };
  setHover(next: ThreadHover) {
    if (JSON.stringify(next) === JSON.stringify(this.hovered)) return;
    this.hovered = next;
    for (const l of this.hoverListeners) l();
  }

  showAll = () => this.all;
  setShowAll(on: boolean) {
    if (on === this.all) return;
    this.all = on;
    for (const l of this.hoverListeners) l();
  }

  setQuote(factId: string, handle: QuoteCardHandle | null) {
    if (handle) this.quotes.set(factId, handle);
    else this.quotes.delete(factId);
  }
  setBoard(fn: ((key: string) => ViewportPoint | null) | null) {
    this.board = fn;
  }
  setThreads(list: readonly ThreadSpec[]) {
    this.threadList = list;
  }
  /** rAF-coalesced change notification. */
  notify() {
    if (this.queued || this.listeners.size === 0) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      for (const l of this.listeners) l();
    });
  }
}

export const ThreadAnchorsContext = createContext<AnchorRegistry | null>(null);

export function useAnchorRegistry(): AnchorRegistry | null {
  return useContext(ThreadAnchorsContext);
}
