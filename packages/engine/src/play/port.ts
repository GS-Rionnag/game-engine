/**
 * The play server's engine side (Q1, R/Q plan C21–C25). A `PlayPort` opens hidden game windows on a test dist; desktop
 * main implements it with its render pool (`main/render-pool.ts`) over the engine host's parentPort
 * (`main/play-protocol.ts`, `main/play-bridge.ts`). Tests use in-memory ports.
 *
 * - **Calls** are a fixed op table over `__CE_TEST__` (`CeOp`); main turns each into one `executeJavaScript` with its
 *   arguments as JSON literals. A window answers `unknown`: the caller parses it with the contract schemas.
 * - **Failures** reject with `PlayWindowError`. `crashed` (crash, hang, call timeout) and `memory` (over the
 *   pool's per-window cap) end the window for good.
 * - **Pins.** `pinDists` wraps a port so every dist with an open window is pinned: the project's GC adds
 *   `pinned(ref)` to its `keepDists` (C12), so a dist never disappears under a window that serves it.
 */
import type { ActionId, JsonValue, ProjectRef, Route, Sha256, ShotRegion } from "@ce/contracts";

/** A test (or play) dist of one game: `<gamesRoot>/<worldId>/<gameId>/dist/<distKey>/`. */
export type DistRef = ProjectRef & { distKey: Sha256 };

/** Who a window is for; the pool admits ≤ 3 tester/critic windows, 1 proof and 1 fuzz (C21). @public */
export type PlayPurpose = "tester" | "critic" | "proof" | "fuzz";

/** Arguments of `investigate.*`: teleport(id, x, y), give(item, n), setFlag(name, value). @public */
export type InvestigateOp =
  | { op: "investigate"; kind: "teleport"; args: [string, number, number] }
  | { op: "investigate"; kind: "give"; args: [string, number] }
  | { op: "investigate"; kind: "setFlag"; args: [string, boolean | number | string] };

/** One `__CE_TEST__` call. `loadRoute.capture` opens the proof capture pass (render every tick, C26 (c)). */
export type CeOp =
  | {
      op:
        | "ready"
        | "seed"
        | "frame"
        | "state"
        | "hash"
        | "hashes"
        | "entities"
        | "level"
        | "route"
        | "held"
        | "proofEligible"
        | "winCheck"
        | "loseCheck"
        | "render"
        | "textBounds";
    }
  | { op: "reset"; seed: number }
  | { op: "step"; n: number }
  | { op: "press" | "release" | "tap"; a: ActionId }
  | { op: "hold"; a: ActionId[]; frames: number; rePress?: boolean }
  | { op: "loadRoute"; route: Route; capture?: boolean }
  | { op: "events" | "textLog"; since: number }
  | InvestigateOp;

/**
 * Why a window call failed: `crashed` the window is gone (render process gone, unresponsive, a call over its time,
 * the pool shut down) and every later call fails the same way; `threw` the game's API threw (message capped, the
 * game's own words: untrusted); `no-api` the page has no `__CE_TEST__`; `too-large` the result passed 256 KiB;
 * `invalid` the answer was not what the op returns; `busy` the pool had no free window; `closed` the window was closed.
 */
export type PlayWindowErrorCode =
  | "crashed"
  | "memory"
  | "threw"
  | "no-api"
  | "too-large"
  | "invalid"
  | "busy"
  | "closed";

export class PlayWindowError extends Error {
  constructor(
    readonly code: PlayWindowErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PlayWindowError";
  }
}

/** A captured picture: a PNG at most 640 px wide (S3 risk 9), its content address, and whether the frame marker matched. @public */
export interface PlayCapture {
  png: Uint8Array;
  shotId: string;
  /** False when the hidden window had not composited `frame` yet: the picture may show an earlier frame. */
  markerOk?: boolean;
}

/** One hidden game window serving one dist for one session; never reused across games (C21). */
export interface PlayWindow {
  /** One call at a time per window (the port serialises). Resolves to the parsed JSON the frame answered. */
  call(o: CeOp): Promise<unknown>;
  /** A picture of the viewport (or `region` of it, in CSS px) after `render()` committed `frame`. */
  capture(frame: number, region?: ShotRegion): Promise<PlayCapture>;
  /** Page errors seen so far (capped, the game's own words: untrusted). */
  errors(): string[];
  close(): void;
}

export interface PlayOpenOptions {
  purpose: PlayPurpose;
  /** The game's viewport (game.json); the window's content size. */
  viewport?: { width: number; height: number };
}

export interface PlayPort {
  open(d: DistRef, o: PlayOpenOptions): Promise<PlayWindow>;
}

/** A `PlayPort` that keeps the set of dists with an open window (C12: GC keeps them). */
export interface PinnedPlayPort extends PlayPort {
  /** The dist keys of `ref` with at least one open (or opening) window. */
  pinned(ref: ProjectRef): ReadonlySet<Sha256>;
}

/** The JSON value type a window call may answer (re-exported for callers' schemas). @public */
export type PlayJson = JsonValue;

/**
 * Wraps `port` so every dist with an open window is pinned. The pin is taken before the window opens and dropped
 * once when it closes (or fails to open), so GC between "open requested" and "window ready" cannot remove the dist.
 */
export function pinDists(port: PlayPort): PinnedPlayPort {
  const counts = new Map<string, number>();
  const keyOf = (d: DistRef) => `${d.worldId}/${d.gameId}/${d.distKey}`;
  const pin = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1);
  const unpin = (k: string) => {
    const n = (counts.get(k) ?? 0) - 1;
    if (n <= 0) counts.delete(k);
    else counts.set(k, n);
  };
  return {
    async open(d, o) {
      const k = keyOf(d);
      pin(k);
      let w: PlayWindow;
      try {
        w = await port.open(d, o);
      } catch (e) {
        unpin(k);
        throw e;
      }
      let open = true;
      return {
        call: (op) => w.call(op),
        capture: (f, r) => w.capture(f, r),
        errors: () => w.errors(),
        close() {
          if (open) {
            open = false;
            unpin(k);
          }
          w.close();
        },
      };
    },
    pinned(ref) {
      const prefix = `${ref.worldId}/${ref.gameId}/`;
      const out = new Set<Sha256>();
      for (const k of counts.keys()) if (k.startsWith(prefix)) out.add(k.slice(prefix.length));
      return out;
    },
  };
}
