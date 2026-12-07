/**
 * A play session (Q1 C24): one tester's or critic's game, in one hidden window, through the `game_*` tools.
 *
 * - **Seed.** The engine picks it (`randomInt(2³²)`) and calls `reset(seed)` at open; `game_reset` and `game_rewind`
 *   reuse it, so every route the session records carries the seed the engine issued (the proof's `engineSeed` guard).
 * - **Serial.** Calls run one at a time, in order; a crashed window ends the session (every later call: `crashed`).
 * - **Recording.** After every call the session reads the state. At the **first** win while proof-eligible it freezes
 *   `route()` into the blob store as `r-<n>`; later wins change nothing. `game_investigate` taints the session until
 *   `game_reset` (the page's own taint clears on any reset, so the session keeps its own).
 * - **Untrusted answers.** Every window answer is parsed with the contract schemas (caps: entities ≤ 1000,
 *   textBounds ≤ 256, events/textLog ≤ 2000, N3); a mismatch is the game's error, never a cast.
 * - **Shots.** `game_look` renders, captures (≤ 640 px wide) and keeps the PNG in the shot store (`shotId`).
 */
import { randomInt } from "node:crypto";
import {
  type ActionId,
  EntityBox,
  GameEvent,
  type GameJson,
  Route,
  type RouteId,
  type Sha256,
  type ShotRegion,
  Snapshot,
  StepResult,
  TESTER_LIMITS,
  TextEntry,
} from "@ce/contracts";
import { z } from "zod";
import type { BlobStore } from "../project/blob-store";
import { type CeOp, type DistRef, type PlayPort, type PlayWindow, PlayWindowError } from "./port";
import { regionInside, shotStore } from "./shots";
import { quote, stateText } from "./state-text";

export type PlaySessionErrorCode =
  | "game-error"
  | "crashed"
  | "bad-frame"
  | "invalid-input"
  | "closed";

export class PlaySessionError extends Error {
  constructor(
    readonly code: PlaySessionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PlaySessionError";
  }
}

/** @public */
export interface ActIn {
  /** 0..8 game.json actions held together; none = just let time pass. */
  actions: ActionId[];
  frames: number;
  rePress?: boolean;
}
/** @public */
export interface SeqIn {
  steps: ActIn[];
  stopOn?: ("death" | "win" | "lose")[];
}
/** @public */
export type InvIn =
  | { kind: "teleport"; id: string; x: number; y: number }
  | { kind: "give"; item: string; n: number }
  | { kind: "setFlag"; name: string; value: boolean | number | string };

/** @public */
export interface LookOut {
  text: string;
  png: Uint8Array;
  shotId: string;
  frame: number;
}

/** The route of the session's first proof-eligible win, kept in the blob store. @public */
export interface FrozenRoute {
  id: RouteId;
  route: Route;
  /** The blob hash of the route's JSON. */
  hash: Sha256;
}

export interface PlaySession {
  readonly seed: number;
  readonly route?: FrozenRoute;
  /** False after any `game_investigate`, until `game_reset`. */
  readonly tainted: boolean;
  readonly closed: boolean;
  act(i: ActIn): Promise<string>;
  sequence(i: SeqIn): Promise<string>;
  wait(frames: number): Promise<string>;
  rewind(frame: number): Promise<string>;
  reset(): Promise<string>;
  look(r?: ShotRegion): Promise<LookOut>;
  investigate(i: InvIn): Promise<string>;
  /**
   * The inputs of the current timeline (since the last reset or rewind) as the game recorded them, up to the current
   * frame (Q2: evidence replays a prefix of it). Not a tool: the engine reads it.
   */
  timeline(): Promise<Route>;
  close(): void;
}

export interface PlaySessionOptions {
  purpose?: "tester" | "critic";
  /** Tests only; the engine otherwise picks a fresh uint32. */
  seed?: number;
  /** The build's route id source (unique per project); default `r-1`, `r-2`, … per session. */
  nextRouteId?: () => RouteId;
  /** Called once, when the first proof-eligible win is frozen. */
  onRoute?(r: FrozenRoute): void;
  /** How long the page may take to report `ready()` (default 20 s). */
  readyTimeoutMs?: number;
}

const READY_POLL_MS = 100;
const SEQUENCE_FRAMES_MAX = 600;
const SEQUENCE_STEPS_MAX = 30;
const ERRORS_SHOWN = 3;

const Frames = z.int().min(0).max(TESTER_LIMITS.frameMax);
const Entities = z.array(EntityBox).max(1000);
const Events = z.array(GameEvent).max(2000);
const Texts = z.array(TextEntry).max(2000);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A multiset of keys: what the previous answer already showed. */
function keyCounts(keys: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1);
  return m;
}

function unseen<T>(items: readonly T[], key: (t: T) => string, seen: Map<string, number>): T[] {
  const left = new Map(seen);
  const out: T[] = [];
  for (const it of items) {
    const k = key(it);
    const n = left.get(k) ?? 0;
    if (n > 0) left.set(k, n - 1);
    else out.push(it);
  }
  return out;
}

const eventKey = (e: GameEvent) =>
  `${e.f}|${e.type}|${e.data === undefined ? "" : JSON.stringify(e.data)}`;
const textKey = (t: TextEntry) => `${t.f}|${t.source}|${t.text}`;

export async function openPlaySession(
  port: PlayPort,
  d: DistRef,
  game: GameJson,
  store: Pick<BlobStore, "put" | "has">,
  o: PlaySessionOptions = {},
): Promise<PlaySession> {
  const seed = o.seed ?? randomInt(0, 2 ** 32);
  const actions = new Set(game.controls.actions.map((a) => a.id));
  const shots = shotStore(store);
  let routeN = 0;
  const nextRouteId = o.nextRouteId ?? ((): RouteId => `r-${++routeN}`);

  const win: PlayWindow = await port.open(d, {
    purpose: o.purpose ?? "tester",
    viewport: game.viewport,
  });

  let dead: string | undefined;
  let closed = false;
  let tainted = false;
  let frozen: FrozenRoute | undefined;
  let seenEvents = new Map<string, number>();
  let seenText = new Map<string, number>();
  let errorsShown = 0;
  let chain: Promise<unknown> = Promise.resolve();

  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(() => {
      if (closed) throw new PlaySessionError("closed", "This play session is closed.");
      if (dead !== undefined) throw new PlaySessionError("crashed", dead);
      return fn();
    });
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function call<T>(op: CeOp, schema: z.ZodType<T>): Promise<T> {
    let raw: unknown;
    try {
      raw = await win.call(op);
    } catch (e) {
      if (e instanceof PlayWindowError) {
        if (e.code === "threw") {
          throw new PlaySessionError(
            "game-error",
            `The game refused ${op.op}: ${quote(e.message, 200)}`,
          );
        }
        if (e.code === "too-large" || e.code === "invalid") {
          throw new PlaySessionError(
            "game-error",
            `The game's answer to ${op.op} was unusable (${e.code}).`,
          );
        }
        dead =
          e.code === "no-api"
            ? "The game page has no test API (__CE_TEST__): this play session is over."
            : e.code === "memory"
              ? "The game used too much memory (over 1 GiB): this play session is over."
              : "The game window crashed or hung: this play session is over.";
        win.close();
        throw new PlaySessionError("crashed", dead);
      }
      throw e;
    }
    const r = schema.safeParse(raw);
    if (!r.success) {
      throw new PlaySessionError(
        "game-error",
        `The game's answer to ${op.op} does not match the test API.`,
      );
    }
    return r.data;
  }

  const checkActions = (list: readonly string[]): void => {
    const bad = list.filter((a) => !actions.has(a));
    if (bad.length > 0) {
      throw new PlaySessionError(
        "invalid-input",
        `Not a game action: ${bad.map((a) => JSON.stringify(a)).join(", ")}. Actions: ${[...actions].join(", ")}.`,
      );
    }
  };

  async function freeze(): Promise<FrozenRoute | undefined> {
    const route = await call({ op: "route" }, Route);
    if (route.seed !== seed || !route.won) return undefined;
    const { hash } = await store.put(new TextEncoder().encode(JSON.stringify(route)));
    const f: FrozenRoute = { id: nextRouteId(), route, hash };
    frozen = f;
    try {
      o.onRoute?.(f);
    } catch {
      // A listener failure never affects the game.
    }
    return f;
  }

  /** Reads the state after a call and renders it; `since` is the frame the call started at. */
  async function observe(head: string, since: number): Promise<string> {
    const snap = await call({ op: "state" }, Snapshot);
    const eligible = (await call({ op: "proofEligible" }, z.boolean())) && !tainted;
    const notes: string[] = [];
    if (snap.won) {
      if (frozen === undefined && eligible) {
        const f = await freeze();
        if (f !== undefined) {
          notes.push(
            `WIN recorded as route ${f.id} (${f.route.events.length} input events, ends at frame ${f.route.endFrame}).`,
          );
        }
      } else if (frozen === undefined) {
        notes.push(
          "This win is not proof-eligible (game_investigate was used): call game_reset and win without it.",
        );
      }
    }
    const entities = await call({ op: "entities" }, Entities);
    const evAll = await call({ op: "events", since }, Events);
    const txAll = await call({ op: "textLog", since }, Texts);
    const events = unseen(evAll, eventKey, seenEvents);
    const text = unseen(txAll, textKey, seenText);
    seenEvents = keyCounts(evAll.map(eventKey));
    seenText = keyCounts(txAll.map(textKey));
    const errs = win.errors();
    if (errs.length > errorsShown) {
      const fresh = errs.slice(errorsShown);
      errorsShown = errs.length;
      notes.push(
        `page errors (${fresh.length}): ${fresh
          .slice(-ERRORS_SHOWN)
          .map((e) => quote(e, 160))
          .join("; ")}`,
      );
    }
    return stateText({ head, snap, eligible, entities, events, text, notes });
  }

  async function frame(): Promise<number> {
    return call({ op: "frame" }, Frames);
  }

  async function advance(a: ActIn): Promise<StepResult> {
    if (a.actions.length === 0) return call({ op: "step", n: a.frames }, StepResult);
    return call(
      {
        op: "hold",
        a: [...a.actions],
        frames: a.frames,
        ...(a.rePress === true ? { rePress: true } : {}),
      },
      StepResult,
    );
  }

  const describe = (a: ActIn): string =>
    a.actions.length === 0
      ? `Waited ${a.frames} frames`
      : `Held ${a.actions.join("+")}${a.rePress ? " (re-pressed)" : ""} for ${a.frames} frames`;

  const clearSeen = () => {
    seenEvents = new Map();
    seenText = new Map();
  };

  // Open: wait for the page, then the engine's seed.
  try {
    const deadline = Date.now() + (o.readyTimeoutMs ?? 20_000);
    while (!(await call({ op: "ready" }, z.boolean()))) {
      if (Date.now() > deadline)
        throw new PlaySessionError("crashed", "The game never became ready.");
      await sleep(READY_POLL_MS);
    }
    await call({ op: "reset", seed }, z.null());
  } catch (e) {
    win.close();
    throw e;
  }

  return {
    seed,
    get route() {
      return frozen;
    },
    get tainted() {
      return tainted;
    },
    get closed() {
      return closed;
    },

    act: (i) =>
      serial(async () => {
        checkActions(i.actions);
        const r = await advance(i);
        return observe(`${describe(i)} (frame ${r.from} → ${r.to}).`, r.from);
      }),

    sequence: (i) =>
      serial(async () => {
        if (i.steps.length < 1 || i.steps.length > SEQUENCE_STEPS_MAX) {
          throw new PlaySessionError(
            "invalid-input",
            `A sequence has 1-${SEQUENCE_STEPS_MAX} steps.`,
          );
        }
        const total = i.steps.reduce((n, s) => n + s.frames, 0);
        if (total > SEQUENCE_FRAMES_MAX) {
          throw new PlaySessionError(
            "invalid-input",
            `A sequence runs at most ${SEQUENCE_FRAMES_MAX} frames (this one: ${total}).`,
          );
        }
        for (const s of i.steps) checkActions(s.actions);
        const stopOn = new Set(i.stopOn ?? ["death", "win", "lose"]);
        const start = await frame();
        let ran = 0;
        let stop: GameEvent | undefined;
        let end = start;
        for (const s of i.steps) {
          const r = await advance(s);
          ran++;
          end = r.to;
          stop = r.events.find((e) => stopOn.has(e.type as "death" | "win" | "lose"));
          if (stop !== undefined) break;
        }
        const head =
          `Ran ${ran} of ${i.steps.length} steps (frame ${start} → ${end})` +
          (stop !== undefined ? `; stopped on "${stop.type}" at frame ${stop.f}.` : ".");
        return observe(head, start);
      }),

    wait: (frames) =>
      serial(async () => {
        const r = await advance({ actions: [], frames });
        return observe(`Waited ${frames} frames (frame ${r.from} → ${r.to}).`, r.from);
      }),

    rewind: (target) =>
      serial(async () => {
        const now = await frame();
        if (target > now) {
          throw new PlaySessionError(
            "bad-frame",
            `Frame ${target} is ahead of the game (frame ${now}).`,
          );
        }
        const full = await call({ op: "route" }, Route);
        const prefix: Route = {
          v: 1,
          seed,
          endFrame: target,
          won: false,
          events: full.events.filter((e) => e.f < target),
          checkpoints: full.checkpoints.filter((c) => c.f < target),
        };
        await call({ op: "reset", seed }, z.null());
        await call({ op: "loadRoute", route: prefix }, z.null());
        let at = 0;
        while (at < target) {
          const r = await call(
            { op: "step", n: Math.min(TESTER_LIMITS.stepMax, target - at) },
            StepResult,
          );
          if (r.to <= at) throw new PlaySessionError("game-error", "The game did not advance.");
          at = r.to;
        }
        clearSeen();
        return observe(
          `Rewound to frame ${target}: the same inputs replayed from frame 0 (${prefix.events.length} input events).`,
          target,
        );
      }),

    reset: () =>
      serial(async () => {
        await call({ op: "reset", seed }, z.null());
        tainted = false;
        clearSeen();
        return observe("Reset to frame 0 (same seed). The session is proof-eligible again.", 0);
      }),

    look: (region) =>
      serial(async () => {
        if (region !== undefined && !regionInside(region, game.viewport)) {
          throw new PlaySessionError(
            "invalid-input",
            `The region must lie inside the ${game.viewport.width}×${game.viewport.height} viewport.`,
          );
        }
        const f = await call({ op: "render" }, Frames);
        let cap: Awaited<ReturnType<PlayWindow["capture"]>>;
        try {
          cap = await win.capture(f, region);
        } catch (e) {
          if (e instanceof PlayWindowError && e.code !== "crashed" && e.code !== "closed") {
            throw new PlaySessionError("game-error", "The picture could not be taken.");
          }
          dead = "The game window crashed or hung: this play session is over.";
          win.close();
          throw new PlaySessionError("crashed", dead);
        }
        let shotId: string;
        try {
          shotId = await shots.put(cap.png);
        } catch {
          throw new PlaySessionError("game-error", "The picture could not be kept.");
        }
        const where =
          region === undefined
            ? ""
            : ` (region x ${region.x} y ${region.y} w ${region.w} h ${region.h})`;
        const lag = cap.markerOk === false ? " The picture may show an earlier frame." : "";
        const text = await observe(`Picture of frame ${f}${where}: shot ${shotId}.${lag}`, f);
        return { text, png: cap.png, shotId, frame: f };
      }),

    investigate: (i) =>
      serial(async () => {
        const start = await frame();
        const op: CeOp =
          i.kind === "teleport"
            ? { op: "investigate", kind: "teleport", args: [i.id, i.x, i.y] }
            : i.kind === "give"
              ? { op: "investigate", kind: "give", args: [i.item, i.n] }
              : { op: "investigate", kind: "setFlag", args: [i.name, i.value] };
        await call(op, z.null());
        tainted = true;
        return observe(
          `Investigate ${i.kind} done. Proof-ineligible until game_reset: no win counts until then.`,
          start,
        );
      }),

    timeline: () => serial(() => call({ op: "route" }, Route)),

    close() {
      if (closed) return;
      closed = true;
      win.close();
    },
  };
}
