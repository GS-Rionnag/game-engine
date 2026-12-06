import { z } from "zod";
import { OrderId } from "./orchestrator";
import { ActionId, RouteId, Sha256 } from "./project";

/**
 * `__CE_TEST__` v1: the deterministic test API every game template implements (S3 + S3b), the routes a tester
 * records, and the proof and fuzz results the engine derives from them (Phase N §1.3).
 *
 * Everything a game page returns is untrusted: the host caps the raw size (256 KiB per call) and parses each value
 * with these schemas — never `JSON.parse` + cast. The `CeTestV1` interface types what templates implement; it is not
 * validated here (the host validates each call's result with the schema for its return type).
 */

/**
 * Cross-field refines run only on data that is otherwise valid: zod 4 still runs an object's refines after a field's
 * own (non-aborting) check failed, so a refine could otherwise see a half-valid value.
 */
const ONLY_IF_VALID = {
  when: (payload: { issues: readonly unknown[] }) => payload.issues.length === 0,
};

// ── constants ──────────────────────────────────────────────────────────────────

/** Name of the global a test build exposes (`window.__CE_TEST__`). */
export const CE_TEST_GLOBAL = "__CE_TEST__";

/** Frames between state checkpoints. Checkpoints sit on multiples of this, taken AFTER the frame's inputs apply. */
export const CHECKPOINT_EVERY = 60;

/** Bounds of the `CeTestV1` call arguments and of the data shapes below. */
export const TESTER_LIMITS = {
  /** Highest frame number anywhere (≈ 4.6 h at 60 Hz). */
  frameMax: 1_000_000,
  /** `time.step(n)`: n ∈ [1, stepMax]. */
  stepMax: 600,
  /** `input.hold(actions, frames)`: frames ∈ [1, holdFramesMax]. */
  holdFramesMax: 240,
  /** `input.hold(actions, …)`: 1..holdActionsMax actions at once. */
  holdActionsMax: 8,
  /** `time.scale(x)`: x ∈ [scaleMin, scaleMax]; live play only. */
  scaleMin: 0.1,
  scaleMax: 4,
  /** Route events and route checkpoints. */
  routeEventsMax: 20_000,
  routeCheckpointsMax: 20_000,
  /** `Snapshot.sim`, `level()` (default `BoundedJson`). */
  simBytes: 64 * 1024,
  /** `GameEvent.data`. */
  eventDataBytes: 2 * 1024,
  /** Nesting depth of any `BoundedJson` value (a root object or array is depth 1). */
  jsonDepth: 32,
  /** Events in one `StepResult`. */
  stepEventsMax: 200,
} as const;

/**
 * What `hash()` and every checkpoint hash cover (frozen; each template implements it and the `tester-api` skill
 * documents it). Hashed over the FULL canonical state — never over the size-capped `Snapshot`.
 */
export const HASH_COVERS: readonly string[] = Object.freeze([
  "frame: the committed sim frame number",
  "every RNG state: the game's seeded RNG and each engine/physics RNG the template seeds",
  "held actions",
  "won and lost",
  "the template-listed entities from the scene graph AND the physics world: pose, velocity, body state",
  "the whole sim store",
  "NOT the pending input queue: checkpoints are taken after the frame's inputs apply, so scheduled input is excluded",
]);

/** `GameEvent.type`s with a fixed meaning; games may add their own. */
export const RESERVED_GAME_EVENTS = [
  "win",
  "lose",
  "death",
  "pickup",
  "jump",
  "land",
  "checkpoint",
  "level",
] as const;

// ── BoundedJson ────────────────────────────────────────────────────────────────

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

/** UTF-8 bytes `JSON.stringify` writes for `s`, quotes and escapes included; stops counting past `budget`. */
function jsonStringBytes(s: string, budget: number): number {
  let n = 2;
  for (let i = 0; i < s.length && n <= budget; i++) {
    const c = s.charCodeAt(i);
    if (
      c === 0x22 ||
      c === 0x5c ||
      c === 0x08 ||
      c === 0x0c ||
      c === 0x0a ||
      c === 0x0d ||
      c === 0x09
    )
      n += 2;
    else if (c < 0x20) n += 6;
    else if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        n += 4;
        i++;
      } else n += 6; // lone high surrogate: written as \udXXX
    } else if (c >= 0xdc00 && c <= 0xdfff)
      n += 6; // lone low surrogate
    else n += 3;
  }
  return n;
}

/**
 * Serialised size of `v` in UTF-8 bytes, or -1 when `v` is not plain JSON, nests deeper than `maxDepth`, or would
 * exceed `maxBytes`. Counting stops at the cap, so cycles and shared-reference blow-ups end early. Never throws.
 */
function boundedJsonSize(v: unknown, maxBytes: number, maxDepth: number): number {
  let total = 0;
  const walk = (x: unknown, depth: number): boolean => {
    if (x === null) total += 4;
    else if (typeof x === "boolean") total += x ? 4 : 5;
    else if (typeof x === "number") {
      if (!Number.isFinite(x)) return false;
      total += String(x).length;
    } else if (typeof x === "string") {
      if (x.length + 2 > maxBytes - total) return false;
      total += jsonStringBytes(x, maxBytes - total);
    } else if (typeof x === "object") {
      if (depth >= maxDepth) return false;
      if (Array.isArray(x)) {
        if (Object.getPrototypeOf(x) !== Array.prototype) return false;
        total += 2 + Math.max(0, x.length - 1);
        if (total > maxBytes) return false;
        for (let i = 0; i < x.length; i++) {
          if (!(i in x) || !walk(x[i], depth + 1)) return false;
        }
      } else {
        const proto = Object.getPrototypeOf(x);
        if (proto !== Object.prototype && proto !== null) return false;
        if (Object.getOwnPropertySymbols(x).length > 0) return false;
        const keys = Object.keys(x);
        total += 2 + Math.max(0, keys.length - 1);
        for (const k of keys) {
          if (total > maxBytes) return false;
          total += jsonStringBytes(k, maxBytes - total) + 1;
          if (!walk((x as Record<string, unknown>)[k], depth + 1)) return false;
        }
      }
    } else return false; // undefined, function, symbol, bigint
    return total <= maxBytes;
  };
  try {
    return walk(v, 0) ? total : -1;
  } catch {
    return -1; // hostile getters or proxies
  }
}

/**
 * A plain JSON value whose `JSON.stringify` is at most `maxBytes` UTF-8 bytes and that nests at most 32 deep.
 * Rejects NaN/Infinity, undefined, functions, symbols, bigints, class instances, sparse arrays and cycles.
 */
export function boundedJson(maxBytes: number) {
  return z.custom<JsonValue>(
    (v) => boundedJsonSize(v, maxBytes, TESTER_LIMITS.jsonDepth) >= 0,
    `Expected a plain JSON value of at most ${maxBytes} bytes, nested at most ${TESTER_LIMITS.jsonDepth} deep`,
  );
}

/** JSON value ≤ 64 KiB (`Snapshot.sim`, `level()`). */
export const BoundedJson = boundedJson(TESTER_LIMITS.simBytes);
export type BoundedJson = JsonValue;

// ── primitives ─────────────────────────────────────────────────────────────────

const Uint32 = z.int().min(0).max(0xffff_ffff);
const Frame = z.int().min(0).max(TESTER_LIMITS.frameMax);
const Coord = z.number();
const Size = z.number().min(0);

/** `hash()` / checkpoint hash: lowercase hex, 16–64 chars. */
export const StateHash = z.string().regex(/^[0-9a-f]{16,64}$/);
export type StateHash = z.infer<typeof StateHash>;

// ── inputs and routes ──────────────────────────────────────────────────────────

/** Action `a` goes down (`d`) or up at the start of frame `f`. Only actions in `game.json`. */
export const InputEvent = z.strictObject({ f: Frame, a: ActionId, d: z.boolean() });
export type InputEvent = z.infer<typeof InputEvent>;

/** State hash at frame `f` (a multiple of CHECKPOINT_EVERY), taken after that frame's inputs apply. */
export const Checkpoint = z.strictObject({
  f: Frame.refine((f) => f % CHECKPOINT_EVERY === 0, {
    message: `A checkpoint frame is a multiple of ${CHECKPOINT_EVERY}`,
  }),
  h: StateHash,
});
export type Checkpoint = z.infer<typeof Checkpoint>;

/**
 * A recorded run: replaying `events` from `reset(seed)` to `endFrame` reproduces `checkpoints`. Events are sorted by
 * frame (same-frame events keep their recorded order); checkpoints are strictly increasing; nothing lies past `endFrame`.
 */
export const Route = z
  .strictObject({
    v: z.literal(1),
    seed: Uint32,
    endFrame: Frame,
    won: z.boolean(),
    events: z.array(InputEvent).max(TESTER_LIMITS.routeEventsMax),
    checkpoints: z.array(Checkpoint).max(TESTER_LIMITS.routeCheckpointsMax),
  })
  .superRefine((r, ctx) => {
    let prevEvent = 0;
    for (const [i, e] of r.events.entries()) {
      if (e.f < prevEvent) {
        ctx.addIssue({
          code: "custom",
          path: ["events", i, "f"],
          message: "Route events are sorted by frame",
        });
        break;
      }
      prevEvent = e.f;
    }
    const last = r.events.at(-1);
    if (last !== undefined && last.f > r.endFrame) {
      ctx.addIssue({
        code: "custom",
        path: ["endFrame"],
        message: `endFrame ${r.endFrame} is before the last event (frame ${last.f})`,
      });
    }
    let prevCheckpoint = -1;
    for (const [i, { f }] of r.checkpoints.entries()) {
      if (f <= prevCheckpoint) {
        ctx.addIssue({
          code: "custom",
          path: ["checkpoints", i, "f"],
          message: "Route checkpoints are strictly increasing",
        });
        break;
      }
      if (f > r.endFrame) {
        ctx.addIssue({
          code: "custom",
          path: ["checkpoints", i, "f"],
          message: `Checkpoint at frame ${f} is past endFrame ${r.endFrame}`,
        });
        break;
      }
      prevCheckpoint = f;
    }
  }, ONLY_IF_VALID);
export type Route = z.infer<typeof Route>;

// ── state ──────────────────────────────────────────────────────────────────────

/** An axis-aligned box in world units (2D: pixels, y down). `z`/`d` are depth position/extent in 3D. */
export const EntityBox = z.strictObject({
  id: z.string().min(1).max(40),
  type: z.string().min(1).max(40),
  x: Coord,
  y: Coord,
  w: Size,
  h: Size,
  vx: Coord.optional(),
  vy: Coord.optional(),
  z: Coord.optional(),
  d: Size.optional(),
});
export type EntityBox = z.infer<typeof EntityBox>;

const HudValue = z.union([z.string().max(80), z.number(), z.boolean()]);

/** A timed hazard or event and the absolute frame of its next change (S3b rec. 3). */
const SnapshotTimer = z.strictObject({ id: z.string().min(1).max(40), nextChangeFrame: Frame });

/** What a tester sees of the state; a view only (the hash covers the full canonical state, see HASH_COVERS). */
export const Snapshot = z.strictObject({
  v: z.literal(1),
  frame: Frame,
  seed: Uint32,
  held: z.array(ActionId).max(24),
  won: z.boolean(),
  lost: z.boolean(),
  hud: z
    .record(z.string().min(1).max(40), HudValue)
    .refine((h) => Object.keys(h).length <= 32, { message: "At most 32 HUD entries" }),
  player: EntityBox.extend({ grounded: z.boolean().optional() }).optional(),
  timers: z.array(SnapshotTimer).max(32),
  sim: BoundedJson,
});
export type Snapshot = z.infer<typeof Snapshot>;

/** Something that happened at frame `f`. See RESERVED_GAME_EVENTS. */
export const GameEvent = z.strictObject({
  f: Frame,
  type: z.string().regex(/^[a-z][a-z0-9.-]{0,31}$/),
  data: boundedJson(TESTER_LIMITS.eventDataBytes).optional(),
});
export type GameEvent = z.infer<typeof GameEvent>;

/** Result of `time.step` / `input.hold`: the frames advanced and the events in them (`from ≤ e.f ≤ to`). */
export const StepResult = z
  .strictObject({
    from: Frame,
    to: Frame,
    events: z.array(GameEvent).max(TESTER_LIMITS.stepEventsMax),
  })
  .superRefine((s, ctx) => {
    if (s.to < s.from || s.to - s.from > TESTER_LIMITS.stepMax) {
      ctx.addIssue({
        code: "custom",
        path: ["to"],
        message: `A step advances 0..${TESTER_LIMITS.stepMax} frames`,
      });
      return;
    }
    const i = s.events.findIndex((e) => e.f < s.from || e.f > s.to);
    if (i >= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["events", i, "f"],
        message: "A step's events lie within its frames",
      });
    }
  }, ONLY_IF_VALID);
export type StepResult = z.infer<typeof StepResult>;

// ── text ───────────────────────────────────────────────────────────────────────

/** Where text was drawn, and whether it was cut off. */
export const TextBox = z.strictObject({
  x: Coord,
  y: Coord,
  w: Size,
  h: Size,
  text: z.string().max(500),
  clipped: z.boolean(),
});
export type TextBox = z.infer<typeof TextBox>;

/** Text first drawn at sim frame `f` and shown through consecutive sim frame `until`. */
export const TextEntry = z
  .strictObject({
    f: Frame,
    until: Frame,
    text: z.string().min(1).max(500),
    source: z.enum(["canvas", "engine", "dom"]),
    box: TextBox.optional(),
  })
  .refine((t) => t.until >= t.f, {
    message: "until is on or after f",
    path: ["until"],
    ...ONLY_IF_VALID,
  });
export type TextEntry = z.infer<typeof TextEntry>;

// ── the interface templates implement ──────────────────────────────────────────

/**
 * `window.__CE_TEST__` in a test build. The sim starts paused at frame 0 and advances only through `time.step`
 * (or `input.hold`); nothing in the sim is async once `ready()`. Inputs are queued by frame and applied at the start
 * of that frame; only `game.json` actions are accepted. Not validated here — the host parses each result.
 */
export interface CeTestV1 {
  readonly version: 1;
  /** Assets loaded and the sim at frame 0. */
  ready(): boolean;
  /** Frame 0, paused; clears the investigate taint. The ENGINE picks proof seeds. `seed` is a uint32. */
  reset(seed: number): void;
  seed(): number;
  readonly time: {
    frame(): number;
    /** Synchronous; n ∈ [1, 600]. The only way the sim advances in test builds. */
    step(n: number): StepResult;
    pause(): void;
    resume(): void;
    /** x ∈ [0.1, 4]; live play only. */
    scale(x: number): void;
  };
  readonly input: {
    press(a: ActionId): void;
    release(a: ActionId): void;
    /** Down for one frame, up the next. */
    tap(a: ActionId): void;
    /**
     * Holds 1–8 actions for 1–240 frames (released at `f0 + frames`) and steps through them. `rePress` forces one
     * released frame first, for edge-triggered actions.
     */
    hold(a: readonly ActionId[], frames: number, opts?: { rePress?: boolean }): StepResult;
    held(): ActionId[];
    scheduled(): InputEvent[];
    route(): Route;
    loadRoute(r: Route): void;
  };
  state(): Snapshot;
  /** Over the full canonical state (HASH_COVERS); matches StateHash. */
  hash(): string;
  hashes(): Checkpoint[];
  entities(): EntityBox[];
  level(): JsonValue;
  events(sinceFrame: number): GameEvent[];
  textLog(sinceFrame: number): TextEntry[];
  textBounds(): TextBox[];
  readonly win: { check(): boolean };
  readonly lose: { check(): boolean };
  /** Draws, writes the committed sim frame to the marker pixel and returns it. */
  render(): number;
  /** Debug moves; each taints the session (not proof-eligible) until `reset()`. */
  readonly investigate: {
    teleport(id: string, x: number, y: number): void;
    give(item: string, n: number): void;
    setFlag(name: string, v: boolean | number | string): void;
  };
  proofEligible(): boolean;
}

// ── verdicts, proof, fuzz ──────────────────────────────────────────────────────

/** From the tester's `game_report`; a run that ends with neither a win nor a report is `stuck`. */
export const TesterVerdict = z.enum(["won", "unwinnable", "stuck"]);
export type TesterVerdict = z.infer<typeof TesterVerdict>;

const Count = z.int().min(0).max(TESTER_LIMITS.routeEventsMax);

const ProofReplay = z
  .strictObject({
    won: z.boolean(),
    endFrame: Frame,
    finalHash: StateHash,
    checkpointsMatched: Count,
    checkpointsTotal: Count,
    /** First checkpoint frame that differed; present exactly when not all matched. */
    mismatchAt: Checkpoint.shape.f.optional(),
  })
  .superRefine((r, ctx) => {
    if (r.checkpointsMatched > r.checkpointsTotal) {
      ctx.addIssue({
        code: "custom",
        path: ["checkpointsMatched"],
        message: "More checkpoints matched than compared",
      });
    } else if ((r.mismatchAt !== undefined) !== r.checkpointsMatched < r.checkpointsTotal) {
      ctx.addIssue({
        code: "custom",
        path: ["mismatchAt"],
        message: "mismatchAt is set exactly when a checkpoint differed",
      });
    }
  }, ONLY_IF_VALID);

const ProofFields = z.strictObject({
  /** Hash of the test dist the proof ran against. */
  key: Sha256,
  testerOrder: OrderId.optional(),
  recheckOf: RouteId.optional(),
  verdict: TesterVerdict,
  /** `proofEligible()` at the end of the tester's run (no investigate taint). */
  eligible: z.boolean(),
  route: z
    .strictObject({ id: RouteId, hash: Sha256, seed: Uint32, endFrame: Frame, events: Count })
    .optional(),
  /** The route replayed in a fresh window with the same seed. */
  replay: ProofReplay.optional(),
  /** Same seed, NO inputs, same endFrame: must NOT win. */
  control: z.strictObject({ won: z.boolean() }).optional(),
  guards: z.strictObject({
    wonAtFrame0: z.boolean(),
    inputEvents: Count,
    /** Route actions not in `game.json`. */
    foreignActions: Count,
    /** The seed is the one the engine picked. */
    engineSeed: z.boolean(),
  }),
  /** `textLog(0)` from the fresh replay window, captured for canon. */
  capturedText: z.strictObject({ hash: Sha256, entries: z.int().min(0).max(100_000) }).optional(),
  passed: z.boolean(),
});

/** Whether a proof passes: the tester won, the replay reproduced it, and no guard tripped. */
export function proofPasses(p: Omit<z.infer<typeof ProofFields>, "passed">): boolean {
  return (
    p.verdict === "won" &&
    p.eligible &&
    p.replay?.won === true &&
    p.replay.checkpointsMatched === p.replay.checkpointsTotal &&
    p.control?.won === false &&
    !p.guards.wonAtFrame0 &&
    p.guards.inputEvents >= 1 &&
    p.guards.foreignActions === 0 &&
    p.guards.engineSeed
  );
}

/** `passed` ⇔ verdict won ∧ eligible ∧ replay.won ∧ all checkpoints matched ∧ ¬control.won ∧ guards clean. */
export const ProofResult = ProofFields.refine((p) => p.passed === proofPasses(p), {
  message: "passed must equal proofPasses(…)",
  path: ["passed"],
  ...ONLY_IF_VALID,
});
export type ProofResult = z.infer<typeof ProofResult>;

const FuzzFrame = z.int().min(0).max(TESTER_LIMITS.frameMax);

const FuzzFields = z.strictObject({
  /** Hash of the test dist fuzzed. */
  key: Sha256,
  runs: z.int().min(1).max(10_000),
  /** Frames each run lasted at most. */
  frames: z.int().min(1).max(TESTER_LIMITS.frameMax),
  crashes: z
    .array(z.strictObject({ seed: Uint32, frame: FuzzFrame, message: z.string().max(300) }))
    .max(20),
  stuck: z
    .array(z.strictObject({ seed: Uint32, frame: FuzzFrame, reason: z.string().max(200) }))
    .max(20),
  /** Random play that won: the win check is suspect. A finding for the Director, NOT a failure. */
  wins: z.array(z.strictObject({ seed: Uint32, frame: FuzzFrame })).max(20),
  passed: z.boolean(),
});

/** No crashes and no stuck runs. Wins do not fail a fuzz (they are findings). */
export function fuzzPasses(f: Omit<z.infer<typeof FuzzFields>, "passed">): boolean {
  return f.crashes.length === 0 && f.stuck.length === 0;
}

export const FuzzResult = FuzzFields.superRefine((f, ctx) => {
  if (f.passed !== fuzzPasses(f)) {
    ctx.addIssue({
      code: "custom",
      path: ["passed"],
      message: "passed must equal fuzzPasses(…)",
    });
  }
  for (const key of ["crashes", "stuck", "wins"] as const) {
    const i = f[key].findIndex((x) => x.frame > f.frames);
    if (i >= 0) {
      ctx.addIssue({
        code: "custom",
        path: [key, i, "frame"],
        message: `Frame is past the run length (${f.frames})`,
      });
    }
  }
}, ONLY_IF_VALID);
export type FuzzResult = z.infer<typeof FuzzResult>;
