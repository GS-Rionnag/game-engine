/**
 * Window helpers for the engine's own replays (Q2: proof, fuzz, evidence). Each replay opens a **fresh** hidden window
 * on the dist, waits for `ready()`, and drives it through the fixed op table. Every answer is parsed with the contract
 * schemas (never a cast); anything else is a `ReplayError`. A pool that is momentarily full (`busy`) is retried a few
 * times before the open fails.
 */
import { type GameJson, type Route, StepResult, TESTER_LIMITS } from "@ce/contracts";
import { z } from "zod";
import type { CeOp, DistRef, PlayPort, PlayPurpose, PlayWindow } from "./port";
import { PlayWindowError } from "./port";

/** A replay step that could not go on: the window failed, or answered something the op does not return. */
export class ReplayError extends Error {
  constructor(
    readonly code: "window" | "invalid" | "stalled" | "not-ready",
    message: string,
    readonly windowCode?: PlayWindowError["code"],
  ) {
    super(message);
    this.name = "ReplayError";
  }
}

export interface OpenOptions {
  /** How long the page may take to report `ready()` (default 20 s). */
  readyTimeoutMs?: number;
  /** Retries of an open the pool answered `busy` (default 5, 1 s apart). */
  busyRetries?: number;
  busyDelayMs?: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const READY_POLL_MS = 100;

/** One op, its answer parsed with `schema`. Window failures become `ReplayError("window")`. */
export async function callAs<T>(w: PlayWindow, op: CeOp, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await w.call(op);
  } catch (e) {
    if (e instanceof PlayWindowError) {
      throw new ReplayError("window", `${op.op}: ${e.code}`, e.code);
    }
    throw new ReplayError("window", `${op.op}: the call failed`);
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new ReplayError("invalid", `${op.op}: not what the test API returns`);
  return r.data;
}

/** Opens a fresh window for `purpose` and waits until the game is ready. Closes it again on any failure. */
export async function openReady(
  port: PlayPort,
  d: DistRef,
  game: GameJson,
  purpose: PlayPurpose,
  o: OpenOptions = {},
): Promise<PlayWindow> {
  let w: PlayWindow | undefined;
  const retries = o.busyRetries ?? 5;
  for (let i = 0; ; i++) {
    try {
      w = await port.open(d, { purpose, viewport: game.viewport });
      break;
    } catch (e) {
      if (e instanceof PlayWindowError && e.code === "busy" && i < retries) {
        await sleep(o.busyDelayMs ?? 1000);
        continue;
      }
      throw new ReplayError(
        "window",
        `the ${purpose} window could not open${e instanceof PlayWindowError ? ` (${e.code})` : ""}`,
        e instanceof PlayWindowError ? e.code : undefined,
      );
    }
  }
  try {
    const deadline = Date.now() + (o.readyTimeoutMs ?? 20_000);
    while (!(await callAs(w, { op: "ready" }, z.boolean()))) {
      if (Date.now() > deadline) throw new ReplayError("not-ready", "the game never became ready");
      await sleep(READY_POLL_MS);
    }
    return w;
  } catch (e) {
    w.close();
    throw e;
  }
}

/** Steps from `from` to `target` in chunks of ≤ 600 frames; answers the frame reached. A step that stalls throws. */
async function stepTo(w: PlayWindow, from: number, target: number): Promise<number> {
  let at = from;
  while (at < target) {
    const r = await callAs(
      w,
      { op: "step", n: Math.min(TESTER_LIMITS.stepMax, target - at) },
      StepResult,
    );
    if (r.to <= at) throw new ReplayError("stalled", "the game did not advance");
    at = r.to;
  }
  return at;
}

/** The part of `route` before `frame`, as a route that ends at `frame` (never a win: a replay reads the outcome). */
export function routePrefix(route: Route, frame: number): Route {
  return {
    v: 1,
    seed: route.seed,
    endFrame: frame,
    won: false,
    events: route.events.filter((e) => e.f < frame),
    checkpoints: route.checkpoints.filter((c) => c.f < frame),
  };
}

/**
 * `reset(seed)` + `loadRoute(route)` (optionally the capture pass) + steps to `route.endFrame`, in `w`. Answers the
 * frame reached.
 */
export async function replay(w: PlayWindow, route: Route, capture = false): Promise<number> {
  await callAs(w, { op: "reset", seed: route.seed }, z.null());
  await callAs(w, { op: "loadRoute", route, ...(capture ? { capture: true } : {}) }, z.null());
  return stepTo(w, 0, route.endFrame);
}
