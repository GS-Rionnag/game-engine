/**
 * Proof of play (Q2, R/Q plan C26; Phase N §1.3 + §8 N3). A tester's recorded route is replayed **by the engine** in a
 * fresh hidden window on the current test dist, with player inputs only:
 *
 * Each part runs in its own **fresh** window (a page's top-level variables survive `reset` and aren't hashed).
 *
 * - (a) **Replay:** `reset(seed)` + `loadRoute(route)` + `step(endFrame)` → won, the final hash, and every recorded
 *   checkpoint compared with the replay's own (the game's determinism, for free).
 * - (b) **Control:** the same seed, **no inputs**, the same `endFrame`: it must not win (a win check random or idle play
 *   meets proves nothing).
 * - (c) **Capture:** `reset(seed)` + `loadRoute(route, capture)` renders every frame, so the text the player saw reaches
 *   `textLog(0)`; it goes to the blob store as `capturedText {hash, entries}` for canon (§2.4). Routes past
 *   `CAPTURE_FRAMES_MAX` are not captured (WT risk 4; canon then can't run until a shorter route passes). The capture
 *   is a second, independent replay: it must also win and end on the replay's final hash, or the route is not
 *   eligible. For a route under one checkpoint interval (only frame 0's checkpoint) this is the end-state check.
 *
 * **Why it can't be faked.** The route never comes from a bot: the play session froze it from the game itself, at the
 * first win while proof-eligible (no investigate taint since the last reset), with the seed the **engine** picked. The
 * proof replays it in a window the bot never touched, and the guards trip on a route that wins at frame 0, has no input,
 * uses an action `game.json` doesn't list, or carries another seed than the one the engine issued (`engineSeed`). The
 * control run catches a win check that needs no play.
 *
 * **Builder extras (N §8 N3).** Beyond `proofPasses`, a passed proof also needs `route` present,
 * `replay.checkpointsTotal ≥ 1`, `replay.endFrame === route.endFrame` and `guards.inputEvents === route.events`. The
 * contract's `passed` must equal `proofPasses(…)`, so a route that fails an extra is recorded as **not eligible** (it is
 * not a route a proof can rest on).
 *
 * Never throws: a window that fails mid-way leaves the later parts absent, which fails the proof (fail closed).
 */
import { createHash } from "node:crypto";
import {
  type GameJson,
  type OrderId,
  ProofResult,
  proofPasses,
  type Route,
  type RouteId,
  Snapshot,
  StateHash,
  type TesterVerdict,
  TextEntry,
} from "@ce/contracts";
import { z } from "zod";
import type { BlobStore } from "../project/blob-store";
import type { DistRef, PlayPort, PlayWindow } from "./port";
import { callAs, type OpenOptions, openReady, replay } from "./window";

/** Longest route the capture pass renders (10 min at 60 Hz). `[?]` L measures the cost on long Three routes. */
const CAPTURE_FRAMES_MAX = 36_000;

const Checkpoints = z.array(z.strictObject({ f: z.int().min(0), h: StateHash })).max(20_000);
const Texts = z.array(TextEntry).max(2000);

export interface ProveOptions extends OpenOptions {
  testerOrder?: OrderId;
  recheckOf?: RouteId;
  /** The tester's verdict (default `won`: the route exists because the game was won). */
  verdict?: TesterVerdict;
  /** Whether the session was proof-eligible when the route froze (default true: a frozen route always was). */
  eligible?: boolean;
  /** Where the captured text goes (content-addressed). */
  store: Pick<BlobStore, "put">;
}

/** The route as it rode to the proof: its frozen id, the route, and the seed the engine issued to that session. */
export interface RouteToProve {
  id: RouteId;
  route: Route;
  seed: number;
}

/** The content address of a route (the blob hash of its JSON, as the session stored it). */
export const routeHash = (r: Route): string =>
  createHash("sha256")
    .update(new TextEncoder().encode(JSON.stringify(r)))
    .digest("hex");

type Fields = Omit<ProofResult, "passed">;

/** A finished result: `passed` is `proofPasses(…)` exactly; a result the contract refuses becomes a plain failure. */
function finish(p: Fields): ProofResult {
  const r = ProofResult.safeParse({ ...p, passed: proofPasses(p) });
  if (r.success) return r.data;
  return {
    key: p.key,
    ...(p.testerOrder !== undefined ? { testerOrder: p.testerOrder } : {}),
    ...(p.recheckOf !== undefined ? { recheckOf: p.recheckOf } : {}),
    verdict: p.verdict,
    eligible: false,
    guards: p.guards,
    passed: false,
  };
}

async function partReplay(w: PlayWindow, route: Route): Promise<ProofResult["replay"]> {
  try {
    const endFrame = await replay(w, route);
    const snap = await callAs(w, { op: "state" }, Snapshot);
    const finalHash = await callAs(w, { op: "hash" }, StateHash);
    const got = new Map((await callAs(w, { op: "hashes" }, Checkpoints)).map((c) => [c.f, c.h]));
    let matched = 0;
    let mismatchAt: number | undefined;
    for (const c of route.checkpoints) {
      if (got.get(c.f) === c.h) matched++;
      else mismatchAt ??= c.f;
    }
    return {
      won: snap.won,
      endFrame,
      finalHash,
      checkpointsMatched: matched,
      checkpointsTotal: route.checkpoints.length,
      ...(mismatchAt !== undefined ? { mismatchAt } : {}),
    };
  } catch {
    return undefined;
  }
}

async function partControl(w: PlayWindow, route: Route): Promise<ProofResult["control"]> {
  try {
    const empty: Route = { ...route, won: false, events: [], checkpoints: [] };
    await replay(w, empty);
    const snap = await callAs(w, { op: "state" }, Snapshot);
    return { won: snap.won };
  } catch {
    return undefined;
  }
}

/** The capture pass: the text it logged, and what it saw at the end (the cross-check against the replay). */
interface Capture {
  text: NonNullable<ProofResult["capturedText"]>;
  won: boolean;
  finalHash: string;
}

async function partCapture(
  w: PlayWindow,
  route: Route,
  store: Pick<BlobStore, "put">,
): Promise<Capture | undefined> {
  try {
    await replay(w, route, true);
    const snap = await callAs(w, { op: "state" }, Snapshot);
    const finalHash = await callAs(w, { op: "hash" }, StateHash);
    const entries = await callAs(w, { op: "textLog", since: 0 }, Texts);
    const { hash } = await store.put(new TextEncoder().encode(JSON.stringify(entries)));
    return { text: { hash, entries: entries.length }, won: snap.won, finalHash };
  } catch {
    return undefined;
  }
}

/** Runs `fn` in a FRESH proof window (closed after); undefined when no window opened. */
async function inFresh<T>(
  port: PlayPort,
  d: DistRef,
  game: GameJson,
  o: OpenOptions,
  fn: (w: PlayWindow) => Promise<T>,
): Promise<T | undefined> {
  let w: PlayWindow;
  try {
    w = await openReady(port, d, game, "proof", o);
  } catch {
    return undefined;
  }
  try {
    return await fn(w);
  } catch {
    return undefined;
  } finally {
    w.close();
  }
}

/**
 * Proves `r` on the dist `d` (C26 a, b, c). `o.recheckOf` marks a re-check of the last passed route on a new dist;
 * `o.testerOrder` a tester's own route. Never throws.
 */
export async function proveRoute(
  port: PlayPort,
  d: DistRef,
  game: GameJson,
  r: RouteToProve,
  o: ProveOptions,
): Promise<ProofResult> {
  const { route } = r;
  const actions = new Set(game.controls.actions.map((a) => a.id));
  const guards = {
    wonAtFrame0: route.endFrame === 0,
    inputEvents: route.events.length,
    foreignActions: route.events.filter((e) => !actions.has(e.a)).length,
    engineSeed: route.seed === r.seed,
  };
  const head: Fields = {
    key: d.distKey,
    ...(o.testerOrder !== undefined ? { testerOrder: o.testerOrder } : {}),
    ...(o.recheckOf !== undefined ? { recheckOf: o.recheckOf } : {}),
    verdict: o.verdict ?? "won",
    eligible: o.eligible ?? true,
    route: {
      id: r.id,
      hash: routeHash(route),
      seed: route.seed,
      endFrame: route.endFrame,
      events: route.events.length,
    },
    guards,
  };
  try {
    // Each part in its own fresh window: a page's top-level variables survive `reset` and aren't hashed, so a run
    // never shares a page with another part.
    // (a) A win check that holds before any play proves nothing; then the replay (only game.json actions replay: a
    // foreign route is never replayed).
    const replayed = await inFresh(port, d, game, o, async (w) => {
      try {
        await callAs(w, { op: "reset", seed: route.seed }, z.null());
        if (await callAs(w, { op: "winCheck" }, z.boolean())) guards.wonAtFrame0 = true;
      } catch {
        // the replay below fails the same way
      }
      return guards.foreignActions === 0 ? partReplay(w, route) : undefined;
    });
    // (b) The control: same seed, no inputs.
    const control = await inFresh(port, d, game, o, (w) => partControl(w, route));
    // (c) The capture, a second independent replay: it must also win and end on the replay's final hash (for a
    // route under one checkpoint interval this is the only check of the end state). Past the cap there is no
    // capture; the checkpoints carry the determinism check.
    const capture =
      route.endFrame > CAPTURE_FRAMES_MAX
        ? undefined
        : await inFresh(port, d, game, o, (w) => partCapture(w, route, o.store));
    const crossOk =
      route.endFrame > CAPTURE_FRAMES_MAX ||
      (capture?.won === true && replayed !== undefined && capture.finalHash === replayed.finalHash);
    const extrasOk =
      replayed === undefined ||
      (replayed.checkpointsTotal >= 1 &&
        replayed.endFrame === route.endFrame &&
        guards.inputEvents === route.events.length &&
        crossOk);
    return finish({
      ...head,
      eligible: head.eligible && extrasOk,
      guards,
      ...(replayed !== undefined ? { replay: replayed } : {}),
      ...(control !== undefined ? { control } : {}),
      ...(capture !== undefined && crossOk ? { capturedText: capture.text } : {}),
    });
  } catch {
    return finish(head);
  }
}

/**
 * A tester order's result when no route froze (no win, or only tainted ones): unproven at the dist key. A claimed win
 * without a route is `stuck` (the engine never takes a win from a report).
 */
export function unprovenResult(
  key: string,
  verdict: TesterVerdict | undefined,
  o: { testerOrder?: OrderId; recheckOf?: RouteId } = {},
): ProofResult {
  return finish({
    key,
    ...(o.testerOrder !== undefined ? { testerOrder: o.testerOrder } : {}),
    ...(o.recheckOf !== undefined ? { recheckOf: o.recheckOf } : {}),
    verdict: verdict === undefined || verdict === "won" ? "stuck" : verdict,
    eligible: false,
    guards: { wonAtFrame0: false, inputEvents: 0, foreignActions: 0, engineSeed: false },
  });
}
