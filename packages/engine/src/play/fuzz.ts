/**
 * Fuzz (Q2, R/Q plan C27; Phase N §1.3): random play on the current test dist, with no render.
 *
 * - **Runs.** 6 seeds the engine picks (after the seeds of open fuzz-win findings) × 3600 frames of random holds
 *   (1–30 frames each, picked by a PRNG seeded by the run's seed: a seed always plays the same inputs) over `game.json` actions
 *   (0–2 held at once; none = time passes), in one hidden fuzz window; a run that kills the window gets a fresh one for
 *   the next seed.
 * - **Crash** = a throw from the game's API, a new page error, or the window gone (crash, hang, memory).
 * - **Stuck** = 600 frames that took longer than 10 s of wall time, a step that does not advance, or a state the hash
 *   can't cover (NaN, non-JSON: the hash call fails). `[?]` Q2 tunes the 10 s on templates (L measures).
 * - **Win** = random play reached the win (a `win` event or `won` at the end): a **finding** for the Director (the win
 *   check is suspect), not a failure (§2.4; the reducer turns it into the fuzz `FindingRecord`).
 *
 * Never throws: whatever happens becomes the result.
 */
import { randomInt } from "node:crypto";
import {
  type ActionId,
  FuzzResult,
  fuzzPasses,
  type GameJson,
  Snapshot,
  StateHash,
  StepResult,
} from "@ce/contracts";
import { z } from "zod";
import type { DistRef, PlayPort, PlayWindow } from "./port";
import { callAs, type OpenOptions, openReady, ReplayError } from "./window";

const FUZZ_SEEDS = 6;
const FUZZ_FRAMES = 3600;
/** Wall time 600 frames may take before the run counts as stuck. */
const FUZZ_STUCK_MS = 10_000;
const HOLD_MAX = 30;
const LIST_MAX = 20;

export interface FuzzOptions extends OpenOptions {
  /** Tests only: the seeds (default: 6 the engine picks). */
  seeds?: number[];
  frames?: number;
  /**
   * The seeds of open fuzz-win findings: run first, before the fresh seeds (Q2: a finding clears only when its own
   * seeds no longer win).
   */
  replaySeeds?: readonly number[];
  /** Tests only: the hold picker's randomness in [0, 1) per run (default: a PRNG seeded by the run's seed). */
  random?: (seed: number) => () => number;
  /** Tests only: wall time. */
  now?: () => number;
  stuckMs?: number;
}

const clip = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
};

/**
 * The hold picker of one run, seeded by the run's seed (mulberry32): a seed always plays the same inputs, so a fuzz
 * win can be re-run exactly.
 */
function seededRandom(seed: number): () => number {
  let a = (seed ^ 0x6d2b79f5) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type RunEnd =
  | { kind: "ok" }
  | { kind: "won"; frame: number }
  | { kind: "crash"; frame: number; message: string }
  | { kind: "stuck"; frame: number; reason: string };

/** Why a window call failed, in the words of a crash entry. */
function crashMessage(e: unknown): string {
  if (e instanceof ReplayError && e.code === "window") {
    switch (e.windowCode) {
      case "threw":
        return "the game's test API threw";
      case "memory":
        return "the game used too much memory";
      case "crashed":
      case "closed":
        return "the game window crashed or hung";
      default:
        return `the game window failed (${e.windowCode ?? "unknown"})`;
    }
  }
  if (e instanceof ReplayError && e.code === "invalid")
    return "the game answered something unusable";
  return "the game failed";
}

/** The window can't be used again after this failure. */
const windowGone = (e: unknown): boolean =>
  e instanceof ReplayError &&
  e.code === "window" &&
  e.windowCode !== "threw" &&
  e.windowCode !== "too-large" &&
  e.windowCode !== "invalid";

export async function fuzz(
  port: PlayPort,
  d: DistRef,
  game: GameJson,
  o: FuzzOptions = {},
): Promise<FuzzResult> {
  const fresh = o.seeds ?? Array.from({ length: FUZZ_SEEDS }, () => randomInt(0, 2 ** 32));
  const seeds = [...new Set([...(o.replaySeeds ?? []), ...fresh])];
  const frames = o.frames ?? FUZZ_FRAMES;
  const randomFor = o.random ?? seededRandom;
  let random: () => number = () => 0;
  const now = o.now ?? (() => Date.now());
  const stuckMs = o.stuckMs ?? FUZZ_STUCK_MS;
  const actions: ActionId[] = game.controls.actions.map((a) => a.id);
  const crashes: FuzzResult["crashes"] = [];
  const stuck: FuzzResult["stuck"] = [];
  const wins: FuzzResult["wins"] = [];
  let w: PlayWindow | undefined;

  const pick = (): ActionId[] => {
    const n = actions.length === 0 ? 0 : Math.floor(random() * 3);
    const out = new Set<ActionId>();
    for (let i = 0; i < n; i++) {
      const a = actions[Math.floor(random() * actions.length) % actions.length];
      if (a !== undefined) out.add(a);
    }
    return [...out];
  };

  async function oneRun(win: PlayWindow, seed: number): Promise<RunEnd> {
    random = randomFor(seed);
    let frame = 0;
    const errorsBefore = win.errors().length;
    const pageError = (): string | undefined => {
      const errs = win.errors();
      return errs.length > errorsBefore ? clip(errs.at(-1) ?? "page error", 280) : undefined;
    };
    try {
      await callAs(win, { op: "reset", seed }, z.null());
      let windowFrames = 0;
      let windowStart = now();
      while (frame < frames) {
        const n = Math.min(frames - frame, 1 + Math.floor(random() * HOLD_MAX));
        const held = pick();
        const r = await callAs(
          win,
          held.length === 0 ? { op: "step", n } : { op: "hold", a: held, frames: n },
          StepResult,
        );
        const err = pageError();
        if (err !== undefined)
          return { kind: "crash", frame: Math.min(r.to, frames), message: err };
        if (r.to <= r.from) {
          return { kind: "stuck", frame, reason: "the game did not advance" };
        }
        frame = Math.min(r.to, frames);
        const won = r.events.find((e) => e.type === "win");
        if (won !== undefined) return { kind: "won", frame: Math.min(won.f, frames) };
        windowFrames += r.to - r.from;
        if (windowFrames >= 600) {
          const took = now() - windowStart;
          if (took > stuckMs) {
            return {
              kind: "stuck",
              frame,
              reason: `600 frames took ${(took / 1000).toFixed(1)} s (over ${stuckMs / 1000} s)`,
            };
          }
          windowFrames = 0;
          windowStart = now();
        }
      }
      try {
        await callAs(win, { op: "hash" }, StateHash);
      } catch (e) {
        if (windowGone(e)) throw e;
        return {
          kind: "stuck",
          frame,
          reason: "the state hash failed (NaN or non-JSON values in the state)",
        };
      }
      const snap = await callAs(win, { op: "state" }, Snapshot);
      if (snap.won) return { kind: "won", frame };
      const err = pageError();
      return err !== undefined ? { kind: "crash", frame, message: err } : { kind: "ok" };
    } catch (e) {
      const err = pageError();
      return { kind: "crash", frame, message: err ?? crashMessage(e) };
    }
  }

  try {
    for (const seed of seeds) {
      if (w === undefined) {
        try {
          w = await openReady(port, d, game, "fuzz", o);
        } catch (e) {
          if (crashes.length < LIST_MAX) {
            crashes.push({
              seed,
              frame: 0,
              message:
                e instanceof ReplayError && e.code === "not-ready"
                  ? "the game never became ready"
                  : "the game window could not open",
            });
          }
          continue;
        }
      }
      const end = await oneRun(w, seed);
      if (end.kind === "won" && wins.length < LIST_MAX) wins.push({ seed, frame: end.frame });
      if (end.kind === "crash") {
        if (crashes.length < LIST_MAX) {
          crashes.push({ seed, frame: end.frame, message: clip(end.message, 300) });
        }
        // A crash may have broken the page: the next seed gets a fresh window.
        w.close();
        w = undefined;
      }
      if (end.kind === "stuck" && stuck.length < LIST_MAX) {
        stuck.push({ seed, frame: end.frame, reason: clip(end.reason, 200) });
      }
    }
  } finally {
    w?.close();
  }
  const fields = { key: d.distKey, runs: Math.max(1, seeds.length), frames, crashes, stuck, wins };
  const parsed = FuzzResult.safeParse({ ...fields, passed: fuzzPasses(fields) });
  if (parsed.success) return parsed.data;
  return {
    key: d.distKey,
    runs: Math.max(1, seeds.length),
    frames,
    crashes: [{ seed: 0, frame: 0, message: "the fuzz result was unusable" }],
    stuck: [],
    wins: [],
    passed: false,
  };
}
