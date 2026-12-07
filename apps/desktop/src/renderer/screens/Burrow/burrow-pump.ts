/* Engine events → the Burrow's state and what plays on screen (Burrow spec §6 "Event playout buffer").

   Two buffers, because the reducer and the animation want different things:

   1. The state buffer: every event waits ~300 ms (the jitter buffer), and bursts of `order.progress` deltas for the
      same order and field merge into one. It keeps arrival order: `burrowReducer` drops any event whose seq is at or
      below the last one applied, so an event overtaken by a later one would be lost. Released events fold into
      `burrowReducer`, at most `FOLD_BATCH` a frame.
   2. The presentation: what the reducer has already applied, paced for the eye. New Dots hatch ≥ 120 ms apart, and
      messages fly as Dot couriers: the Director's order to a bot (its first `order.queued`, or a `task` note) and
      every note between two Dots (asks, results, heads-ups). At most `FLIGHT_LANE` fly at once; each holds its slot
      for `FLIGHT_MS` (the courier's whole arc and landing). A send waits until both its Dots are on stage; one that
      waits too long, or a backlog past `MAX_SEND_BACKLOG`, is dropped (the message strip has every note).

   Starting over: another build (its `build.started`) gets a fresh presentation (no hatches or flights held over from
   the old build: the flight lane resets), and `epoch` bumps. Catching up: when the drain falls behind by more than
   `BEHIND_MS` (the window was hidden, so no frames ran), what piled up folds in bounded batches with motion skipped:
   Dots appear without a hatch, old messages don't fly.

   `createBurrowPump` is the pure core (the caller supplies `now`; no DOM); `useBurrowEvents` (./use-burrow-events.ts)
   drives it from rAF.
   Reduced motion: no jitter delay and no hatch stagger (state lands at once); the swarm itself skips flights. */
import type { EngineEvent } from "@ce/contracts";
import {
  type BurrowAction,
  type BurrowState,
  burrowReducer,
  initialBurrowState,
} from "../../burrow/model/burrow-state";
import { notesAfter } from "../../burrow/model/selectors";
import { createPlayoutBuffer, type PlayoutBuffer } from "../../lib/burrow/playout-buffer";

/**
 * Where the Burrow's events come from: a subscribe function, called once per mount. It returns its unsubscribe.
 * `window.ce.onEvent` has this shape already; stories pass a replay's `source`.
 */
export type BurrowEventSource = (onEvent: (event: EngineEvent) => void) => () => void;

const JITTER_MS = 300;
const HATCH_STAGGER_MS = 120;
/** Messages in the air at once (the performance gate flies 3). */
export const FLIGHT_LANE = 3;
/** A courier's arc plus its landing ring (swarm.ts FLIGHT_END ≈ 1.15 s). */
export const FLIGHT_MS = 1150;
const MAX_SEND_BACKLOG = 6;
/** A send whose Dots never both appear is dropped after this long. */
const SEND_PATIENCE_MS = 4000;
/** Events folded per frame at most: a pile-up drains over several short frames, never one long one. */
const FOLD_BATCH = 80;
/** Due events this late mean no frames ran (a hidden window): catch up without motion. */
const BEHIND_MS = 1000;

/** A message flying from one bot to another (bot ids; the screen maps them onto Dots). */
interface Send {
  /** Unique within an epoch. */
  key: string;
  from: string;
  to: string;
}

/** What the build is called: the prompt from `build.started`, the title and pitch from `build.completed`. */
interface BuildMeta {
  prompt?: string;
  title?: string;
  pitch?: string;
}

export interface BurrowView {
  state: BurrowState;
  /** Bots whose hatch has been released (staggered). A bot not in here is not on screen yet. */
  hatched: ReadonlySet<string>;
  /** Bots that appeared while catching up: no hatch animation. */
  quiet: ReadonlySet<string>;
  /** Messages in the air right now (≤ FLIGHT_LANE), oldest first. Each is new exactly once per epoch. */
  flights: readonly Send[];
  meta: BuildMeta;
  /** Bumps whenever the presentation starts over (a new build, a catch-up). */
  epoch: number;
}

export const freshView = (): BurrowView => ({
  state: initialBurrowState,
  hatched: new Set<string>(),
  quiet: new Set<string>(),
  flights: [],
  meta: {},
  epoch: 0,
});

function metaOf(meta: BuildMeta, e: EngineEvent): BuildMeta {
  if (e.type === "build.started") return { prompt: e.prompt };
  if (e.type === "build.completed" && (e.title || e.pitch))
    return {
      ...meta,
      ...(e.title ? { title: e.title } : {}),
      ...(e.pitch ? { pitch: e.pitch } : {}),
    };
  return meta;
}

/** Consecutive deltas of one order's field merge, unless something else about that order came in between. */
function progressCoalescer() {
  const lastForOrder = new Map<string, EngineEvent>();
  const coalesce = (prev: EngineEvent, next: EngineEvent): EngineEvent | undefined => {
    if (
      prev.type !== "order.progress" ||
      next.type !== "order.progress" ||
      prev.orderId !== next.orderId ||
      prev.fieldPath !== next.fieldPath ||
      lastForOrder.get(next.orderId) !== prev
    )
      return undefined;
    const merged: EngineEvent = { ...prev, textDelta: prev.textDelta + next.textDelta };
    lastForOrder.set(next.orderId, merged);
    return merged;
  };
  const pushed = (e: EngineEvent) => {
    if ("orderId" in e && typeof e.orderId === "string") lastForOrder.set(e.orderId, e);
  };
  return { coalesce, pushed };
}

type Hatch = { botId: string };
const hatchBuffer = (): PlayoutBuffer<Hatch> =>
  createPlayoutBuffer<Hatch>({
    delayMs: 0,
    staggerKey: () => "hatch",
    staggerMs: HATCH_STAGGER_MS,
  });

export interface BurrowPump {
  push(e: EngineEvent, now: number): void;
  /** One frame's work. True when the view changed. */
  frame(now: number): boolean;
  /** When the next frame has work (`now` or later), or undefined when idle until the next push. */
  nextDueAt(now: number): number | undefined;
  act(action: BurrowAction): boolean;
  view(): BurrowView;
}

/** The pure core: both buffers, the fold and the pacing. No timers, no DOM; the caller supplies `now`. */
export function createBurrowPump(reduced: () => boolean): BurrowPump {
  let view = freshView();
  const coalescer = progressCoalescer();
  // One FIFO buffer for both modes: switching buffers mid-stream would let new events overtake held ones.
  const events = createPlayoutBuffer<EngineEvent>({
    delayMs: JITTER_MS,
    coalesce: coalescer.coalesce,
  });
  let hatches = hatchBuffer();
  let waiting: { send: Send; since: number }[] = [];
  let flying: { send: Send; until: number }[] = [];
  /** Released but not yet folded (a batch at a time). */
  let backlog: EngineEvent[] = [];
  let catchingUp = false;
  let lastNoteSeq = -1;
  let lastSpawnSeq = -1;
  let buildId: string | null = null;
  /** Orders whose dispatch has flown (the first `order.queued` or the `task` note, whichever came first). */
  let dispatched = new Set<string>();

  /** Drop every held hatch and send; bots already reduced appear (quietly when `keepBots`). */
  const restartPresentation = (keepBots: boolean) => {
    hatches = hatchBuffer();
    waiting = [];
    flying = [];
    const hatched = new Set(keepBots ? view.state.botIds : []);
    const quiet = new Set(keepBots ? [...hatched].filter((id) => !view.hatched.has(id)) : []);
    for (const id of view.quiet) if (keepBots) quiet.add(id);
    view = { ...view, hatched, quiet, flights: [], epoch: view.epoch + 1 };
  };

  const queueSend = (from: string, to: string, key: string, now: number) => {
    if (catchingUp || from === to || from === "customer" || to === "customer") return;
    if (from === "engine") return;
    if (waiting.length >= MAX_SEND_BACKLOG) return; // the strip keeps it; the sky doesn't need it
    waiting.push({ send: { key, from, to }, since: now });
  };

  /** What one applied event should play. */
  const onApplied = (s: BurrowState, e: EngineEvent, now: number) => {
    if (e.type === "order.queued" && !dispatched.has(e.orderId)) {
      dispatched.add(e.orderId);
      queueSend(s.director.id, e.botId, `q:${e.orderId}`, now);
    }
  };

  /** After a batch: new bots hatch, new notes fly. */
  const enqueuePresentation = (s: BurrowState, now: number) => {
    let hatched: Set<string> | null = null;
    let quiet: Set<string> | null = null;
    for (const id of s.botIds) {
      const b = s.bots[id];
      if (!b || b.spawnSeq <= lastSpawnSeq) continue;
      if (catchingUp || reduced()) {
        hatched ??= new Set(view.hatched);
        hatched.add(id);
        if (catchingUp) {
          quiet ??= new Set(view.quiet);
          quiet.add(id);
        }
      } else hatches.push({ botId: id }, now);
    }
    if (hatched || quiet)
      view = { ...view, hatched: hatched ?? view.hatched, quiet: quiet ?? view.quiet };
    for (const id of s.botIds) lastSpawnSeq = Math.max(lastSpawnSeq, s.bots[id]?.spawnSeq ?? -1);
    for (const note of notesAfter(s, lastNoteSeq)) {
      lastNoteSeq = note.seq;
      if (note.flight === null) continue;
      if (note.kind === "task" && note.orderId) {
        if (dispatched.has(note.orderId)) continue;
        dispatched.add(note.orderId);
      }
      queueSend(note.from, note.to, `n:${note.seq}`, now);
    }
  };

  const onStage = (id: string) => id === view.state.director.id || view.hatched.has(id);

  return {
    push(e, now) {
      const size = events.size();
      events.push(e, now);
      if (events.size() > size) coalescer.pushed(e);
    },

    frame(now) {
      let dirty = false;
      // 1. Released engine events fold into the state, a batch at a time. Reduced motion releases at once, in order.
      const due = events.nextDueAt();
      const behind = due !== undefined && now - due > BEHIND_MS;
      backlog.push(...events.drain(reduced() ? Number.POSITIVE_INFINITY : now));
      if (behind && !catchingUp && backlog.length > 0) {
        catchingUp = true;
        restartPresentation(true);
        dirty = true;
      }
      const batch = backlog.length > FOLD_BATCH ? backlog.slice(0, FOLD_BATCH) : backlog;
      backlog = backlog.length > FOLD_BATCH ? backlog.slice(FOLD_BATCH) : [];
      if (batch.length > 0) {
        let { state, meta } = view;
        for (const e of batch) {
          const before = state;
          state = burrowReducer(state, e);
          if (state.buildId !== buildId) {
            // Another build took over: hatches and flights start over too.
            buildId = state.buildId;
            lastNoteSeq = -1;
            lastSpawnSeq = -1;
            dispatched = new Set();
            view = { ...view, state };
            restartPresentation(false);
            meta = {};
          }
          if (state === before) continue; // a duplicate, a late event or another build's
          meta = metaOf(meta, e);
          onApplied(state, e, now);
        }
        view = { ...view, state, meta };
        enqueuePresentation(state, now);
        dirty = true;
      }
      if (catchingUp && backlog.length === 0) catchingUp = false;

      // 2. Hatches.
      const shown = hatches.drain(now);
      if (shown.length > 0) {
        const hatched = new Set(view.hatched);
        for (const h of shown) hatched.add(h.botId);
        view = { ...view, hatched };
        dirty = true;
      }

      // 3. Flights: landed ones free their slot; waiting ones take off once both Dots are on stage.
      const landed = flying.filter((f) => f.until <= now);
      if (landed.length > 0) flying = flying.filter((f) => f.until > now);
      const before = waiting.length;
      waiting = waiting.filter((w) => now - w.since < SEND_PATIENCE_MS);
      let took = false;
      const keep: typeof waiting = [];
      for (const w of waiting) {
        if (flying.length < FLIGHT_LANE && onStage(w.send.from) && onStage(w.send.to)) {
          flying.push({ send: w.send, until: now + FLIGHT_MS });
          took = true;
        } else keep.push(w);
      }
      waiting = keep;
      if (landed.length > 0 || took || waiting.length !== before) {
        view = { ...view, flights: flying.map((f) => f.send) };
        dirty = true;
      }
      return dirty;
    },

    nextDueAt(now) {
      if (backlog.length > 0) return now;
      const held = events.nextDueAt();
      const times = [
        reduced() && held !== undefined ? now : held,
        hatches.nextDueAt(),
        ...flying.map((f) => f.until),
        waiting.length > 0 ? now + 50 : undefined,
      ].filter((t): t is number => t !== undefined);
      return times.length > 0 ? Math.max(now, Math.min(...times)) : undefined;
    },

    act(action) {
      const state = burrowReducer(view.state, action);
      if (state === view.state) return false;
      view = { ...view, state };
      return true;
    },

    view: () => view,
  };
}
