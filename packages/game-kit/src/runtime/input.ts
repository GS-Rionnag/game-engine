// Frame-keyed input for the game runtime (plan item 28; tester API v1 `input.*`).
//
// Every input — tester calls, a replayed route, live keyboard/mouse/gamepad — becomes an `InputEvent` {f, a, d} in one
// queue, and the loop applies frame f's events at the start of tick f, before update (loop.ts). So human play records
// as a Route and replays exactly.
//
// Semantics, per frame f:
// - Events apply in frame order; same-frame events keep their insertion order.
// - `held` is the state after all of frame f's events. A redundant event (press while down, release while up) is a
//   no-op and is not recorded.
// - Edges: `pressed(a)` / `released(a)` are true when an up→down / down→up transition happened during frame f's apply.
//   Press + release in the same frame leaves `a` up but fires both edges, so a fast tap is never lost; release +
//   press in the same frame (back-to-back holds) leaves `a` held and also fires both edges.
// - `hold(as, n)` presses at f0 and releases at f0 + n; `{rePress}` releases at f0, presses at f0 + 1 and releases at
//   f0 + 1 + n, forcing one released frame for edge-triggered actions.
// - The recorder logs each applied transition with the frame it applied at: exactly what reached the sim.
// Uses only captured built-ins (intrinsics.ts), so patched prototypes cannot alter held state, routes or the queue.
// Runs inside the game sandbox: type-only imports, no Node APIs, no DOM (devices are fed in by the template).
import type {
  ActionId,
  ActionMap,
  Checkpoint,
  GamepadInput,
  InputEvent,
  MouseInput,
  Route,
} from "@ce/contracts";
import {
  $freeze,
  $isSafeInteger,
  $keys,
  $String,
  append,
  asciiLower,
  dict,
  sortStrings,
} from "./intrinsics";

export interface ActionLookup {
  /** Action ids in `game.json` order. */
  readonly actions: readonly ActionId[];
  has(a: string): boolean;
  /** A `KeyboardEvent.code`, matched case-insensitively (as `ActionMap` checks for clashes). */
  fromKey(code: string): ActionId | undefined;
  fromMouse(button: MouseInput): ActionId | undefined;
  fromGamepad(input: GamepadInput): ActionId | undefined;
}

/** Lookup tables for `game.json.controls`. */
export function createActionMap(controls: ActionMap): ActionLookup {
  const ids = dict<true>();
  const keys = dict<ActionId>();
  const mouse = dict<ActionId>();
  const pad = dict<ActionId>();
  const order: ActionId[] = [];
  const list = controls.actions;
  for (let i = 0; i < list.length; i++) {
    const b = list[i] as ActionMap["actions"][number];
    ids[b.id] = true;
    append(order, b.id);
    for (let j = 0; j < b.keys.length; j++) keys[asciiLower(b.keys[j] as string)] = b.id;
    const m = b.mouse ?? [];
    for (let j = 0; j < m.length; j++) mouse[m[j] as string] = b.id;
    const g = b.gamepad ?? [];
    for (let j = 0; j < g.length; j++) pad[g[j] as string] = b.id;
  }
  const get = (d: Record<string, ActionId>, k: unknown): ActionId | undefined =>
    typeof k === "string" && k in d ? d[k] : undefined;
  return $freeze({
    actions: $freeze(order),
    has: (a: string) => typeof a === "string" && a in ids,
    fromKey: (code: string) => (typeof code === "string" ? get(keys, asciiLower(code)) : undefined),
    fromMouse: (button: MouseInput) => get(mouse, button),
    fromGamepad: (input: GamepadInput) => get(pad, input),
  });
}

export type DeviceSource = "key" | "mouse" | "pad";

export interface HoldPlan {
  /** First frame of the hold call (the rePress release frame when `rePress`). */
  from: number;
  /** Frame at which the actions go up again. */
  releaseAt: number;
  /** Frames to step to reach `releaseAt` (n, or n + 1 with `rePress`). */
  frames: number;
}

export interface InputQueue {
  readonly map: ActionLookup;
  /** The next frame to apply. Scheduling defaults to it; earlier frames are refused. */
  cursor(): number;
  schedule(a: ActionId, down: boolean, f?: number): void;
  press(a: ActionId, f?: number): void;
  release(a: ActionId, f?: number): void;
  /** Down at f, up at f + 1. */
  tap(a: ActionId, f?: number): void;
  /** Schedules a hold (see the file header); the caller steps `frames`. */
  hold(
    actions: readonly ActionId[],
    frames: number,
    opts?: { rePress?: boolean },
    f?: number,
  ): HoldPlan;
  /**
   * A live device input went down or up; schedules at the cursor. Several inputs bound to one action count as one
   * (the action goes up when the last is released). Returns false when unmapped or while a fed route is pending.
   */
  device(source: DeviceSource, id: string, down: boolean): boolean;
  /** Applies frame f's events (f ≥ cursor); the cursor becomes f + 1. Returns the transitions applied. */
  apply(f: number): readonly InputEvent[];
  isDown(a: ActionId): boolean;
  pressed(a: ActionId): boolean;
  released(a: ActionId): boolean;
  /** Held actions, sorted, no duplicates. */
  held(): ActionId[];
  /** Pending events, in apply order. Never part of a hash. */
  scheduled(): InputEvent[];
  /** Applied transitions, in apply order. */
  recorded(): InputEvent[];
  /** Replay feed: schedules a route's events at their frames; live devices are ignored until the last one applies. */
  feed(events: readonly InputEvent[]): void;
  /**
   * After a rewind: drops pending input and releases every held action now, recorded at the cursor frame (their
   * release edges belong to that frame). A replay applies the same releases first in that frame.
   */
  releaseAllNow(): void;
  /** A Route from the recording: the events before `endFrame` (a replay ticks frames 0..endFrame-1). */
  toRoute(meta: {
    seed: number;
    endFrame: number;
    won: boolean;
    checkpoints: readonly Checkpoint[];
  }): Route;
  /** Back to frame 0: nothing held, pending or recorded. */
  reset(): void;
}

function assertFrame(f: number, what: string): void {
  if (!$isSafeInteger(f) || f < 0) {
    throw new RangeError(`${what} must be an integer >= 0, got ${$String(f)}`);
  }
}

const copyEvent = (e: InputEvent): InputEvent => ({ f: e.f, a: e.a, d: e.d });

export function createInput(controls: ActionMap): InputQueue {
  const map = createActionMap(controls);
  let cursor = 0;
  /** Pending events sorted by f (stable); `head` is the first unapplied index. */
  let pending: InputEvent[] = [];
  let head = 0;
  let down = dict<true>();
  let edgeFrame = -1;
  let pressedNow = dict<true>();
  let releasedNow = dict<true>();
  let recording: InputEvent[] = [];
  /** Live device inputs currently down, per action (input key → true) and their count. */
  let devicesDown = dict<{ inputs: Record<string, true>; n: number }>();
  /** Last frame of a fed route; devices are ignored until it has applied. */
  let feedUntil = -1;

  const checkAction = (a: string): void => {
    if (!map.has(a)) throw new RangeError(`unknown action "${a}"`);
  };
  const checkFutureFrame = (f: number): void => {
    assertFrame(f, "frame");
    if (f < cursor) throw new RangeError(`frame ${f} has already been applied (next is ${cursor})`);
  };

  const enqueue = (e: InputEvent): void => {
    const n = pending.length;
    const last = pending[n - 1];
    append(pending, e);
    if (last === undefined || last.f <= e.f) return;
    // Upper bound: after every event with the same or an earlier frame; shift the tail up by one.
    let lo = head;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((pending[mid] as InputEvent).f <= e.f) lo = mid + 1;
      else hi = mid;
    }
    for (let i = n; i > lo; i--) pending[i] = pending[i - 1] as InputEvent;
    pending[lo] = e;
  };

  const schedule = (a: ActionId, d: boolean, f: number = cursor): void => {
    checkAction(a);
    checkFutureFrame(f);
    enqueue({ f, a, d });
  };

  const startEdges = (f: number): void => {
    if (edgeFrame === f) return;
    edgeFrame = f;
    pressedNow = dict<true>();
    releasedNow = dict<true>();
  };

  /** Applies one event at frame f; records it when it changes `held`. */
  const applyEvent = (f: number, a: ActionId, d: boolean, out: InputEvent[]): void => {
    if (d === a in down) return;
    if (d) {
      down[a] = true;
      pressedNow[a] = true;
    } else {
      delete down[a];
      releasedNow[a] = true;
    }
    const e = { f, a, d };
    append(recording, e);
    append(out, copyEvent(e));
  };

  const compact = (): void => {
    if (head > 1024 && head * 2 > pending.length) {
      const rest: InputEvent[] = [];
      for (let i = head; i < pending.length; i++) append(rest, pending[i] as InputEvent);
      pending = rest;
      head = 0;
    }
  };

  const heldList = (): ActionId[] => {
    const ks = $keys(down);
    const out: ActionId[] = [];
    for (let i = 0; i < ks.length; i++) append(out, ks[i] as ActionId);
    return sortStrings(out);
  };

  return {
    map,
    cursor: () => cursor,
    schedule,
    press: (a, f) => schedule(a, true, f),
    release: (a, f) => schedule(a, false, f),
    tap(a, f = cursor) {
      schedule(a, true, f);
      schedule(a, false, f + 1);
    },
    hold(actions, frames, opts = {}, f = cursor) {
      const n = actions.length;
      if (n === 0) throw new RangeError("hold needs at least one action");
      const seen = dict<true>();
      for (let i = 0; i < n; i++) {
        const a = actions[i] as ActionId;
        if (a in seen) throw new RangeError("hold lists an action twice");
        seen[a] = true;
        checkAction(a);
      }
      if (!$isSafeInteger(frames) || frames < 1) {
        throw new RangeError(`hold frames must be an integer >= 1, got ${$String(frames)}`);
      }
      checkFutureFrame(f);
      const rePress = opts.rePress === true;
      const start = rePress ? f + 1 : f;
      for (let i = 0; i < n; i++) {
        const a = actions[i] as ActionId;
        if (rePress) enqueue({ f, a, d: false });
        enqueue({ f: start, a, d: true });
      }
      for (let i = 0; i < n; i++)
        enqueue({ f: start + frames, a: actions[i] as ActionId, d: false });
      return { from: f, releaseAt: start + frames, frames: start + frames - f };
    },
    device(source, id, isDown) {
      if (feedUntil >= cursor) return false;
      const a =
        source === "key"
          ? map.fromKey(id)
          : source === "mouse"
            ? map.fromMouse(id as MouseInput)
            : map.fromGamepad(id as GamepadInput);
      if (a === undefined) return false;
      let slot = a in devicesDown ? devicesDown[a] : undefined;
      if (slot === undefined) {
        slot = { inputs: dict<true>(), n: 0 };
        devicesDown[a] = slot;
      }
      const key = `${source}:${source === "key" ? asciiLower(id) : id}`;
      const before = slot.n;
      if (isDown && !(key in slot.inputs)) {
        slot.inputs[key] = true;
        slot.n++;
      } else if (!isDown && key in slot.inputs) {
        delete slot.inputs[key];
        slot.n--;
      }
      if (before === 0 && slot.n > 0) enqueue({ f: cursor, a, d: true });
      else if (before > 0 && slot.n === 0) enqueue({ f: cursor, a, d: false });
      return true;
    },
    apply(f) {
      checkFutureFrame(f);
      startEdges(f);
      const out: InputEvent[] = [];
      while (head < pending.length && (pending[head] as InputEvent).f <= f) {
        const e = pending[head++] as InputEvent;
        applyEvent(f, e.a, e.d, out);
      }
      compact();
      cursor = f + 1;
      return out;
    },
    isDown: (a) => a in down,
    pressed: (a) => edgeFrame === cursor - 1 && a in pressedNow,
    released: (a) => edgeFrame === cursor - 1 && a in releasedNow,
    held: heldList,
    scheduled: () => {
      const out: InputEvent[] = [];
      for (let i = head; i < pending.length; i++) append(out, copyEvent(pending[i] as InputEvent));
      return out;
    },
    recorded: () => {
      const out: InputEvent[] = [];
      for (let i = 0; i < recording.length; i++) append(out, copyEvent(recording[i] as InputEvent));
      return out;
    },
    feed(events) {
      const n = events.length;
      for (let i = 0; i < n; i++) {
        const e = events[i] as InputEvent;
        checkAction(e.a);
        checkFutureFrame(e.f);
      }
      for (let i = 0; i < n; i++) {
        const e = events[i] as InputEvent;
        enqueue({ f: e.f, a: e.a, d: e.d });
        if (e.f > feedUntil) feedUntil = e.f;
      }
    },
    releaseAllNow() {
      pending = [];
      head = 0;
      feedUntil = -1;
      devicesDown = dict();
      startEdges(cursor);
      const held = heldList();
      for (let i = 0; i < held.length; i++) applyEvent(cursor, held[i] as ActionId, false, []);
    },
    toRoute({ seed, endFrame, won, checkpoints }) {
      const events: InputEvent[] = [];
      for (let i = 0; i < recording.length; i++) {
        const e = recording[i] as InputEvent;
        if (e.f < endFrame) append(events, copyEvent(e));
      }
      const cks: Checkpoint[] = [];
      for (let i = 0; i < checkpoints.length; i++) {
        const c = checkpoints[i] as Checkpoint;
        append(cks, { f: c.f, h: c.h });
      }
      return { v: 1, seed, endFrame, won, events, checkpoints: cks };
    },
    reset() {
      cursor = 0;
      pending = [];
      head = 0;
      down = dict();
      edgeFrame = -1;
      pressedNow = dict();
      releasedNow = dict();
      recording = [];
      devicesDown = dict();
      feedUntil = -1;
    },
  };
}
