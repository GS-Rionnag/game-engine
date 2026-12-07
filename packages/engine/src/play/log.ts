/**
 * What the engine keeps of play sessions (Q2):
 *
 * - **`PlaySessionLog`**: per tester order, the dist it played, the seed the engine issued and the route the session
 *   froze at its first proof-eligible win. The tester runner writes it; `play-checks.ts` reads it to prove the order
 *   (`testerProof`). The route never comes from the bot's report.
 * - **`recordingSession`**: wraps a critic's (or tester's) `PlaySession` so the engine also keeps every timeline it
 *   played (the inputs before each reset or rewind, and at the end), the shots it took and the routes it froze: the
 *   `SessionLog` that evidence verification replays (C29).
 */
import type { GameJson, OrderId, Route, RouteId, Sha256 } from "@ce/contracts";
import type { FrozenRoute, PlaySession } from "./session";

/** One tester order's play, as the engine recorded it. */
interface TesterRecord {
  orderId: OrderId;
  /** The test dist the session played. */
  dist: Sha256;
  /** The seed the engine issued to the session. */
  seed: number;
  /** The session's frozen route (its first proof-eligible win), if any. */
  route?: FrozenRoute;
}

export interface PlaySessionLog {
  record(r: TesterRecord): void;
  tester(orderId: OrderId): TesterRecord | undefined;
  /** A route id unused in this build: past every id the log and `known` name. */
  nextRouteId(known?: Iterable<RouteId | undefined>): RouteId;
}

const routeN = (id: string | undefined): number => {
  const m = id === undefined ? null : /^r-(\d{1,6})$/.exec(id);
  return m ? Number(m[1]) : 0;
};

/** Keeps the latest `max` tester records (in memory: a proof runs right after its order completes). */
export function createPlaySessionLog(max = 64): PlaySessionLog {
  const byOrder = new Map<OrderId, TesterRecord>();
  let last = 0;
  return {
    record(r) {
      byOrder.delete(r.orderId);
      byOrder.set(r.orderId, r);
      while (byOrder.size > max) {
        const first = byOrder.keys().next().value;
        if (first === undefined) break;
        byOrder.delete(first);
      }
    },
    tester: (id) => byOrder.get(id),
    nextRouteId(known = []) {
      let n = last;
      for (const id of known) n = Math.max(n, routeN(id));
      for (const r of byOrder.values()) n = Math.max(n, routeN(r.route?.id));
      last = Math.min(n + 1, 999_999);
      return `r-${last}`;
    },
  };
}

/** What evidence verification replays: one session's played timelines, shots and frozen routes (C29). */
export interface SessionLog {
  seed: number;
  viewport: GameJson["viewport"];
  /** Every timeline the session played, oldest first (each starts at frame 0 with the session's seed). */
  timelines: Route[];
  /** The shot ids the session's `game_look` calls kept. */
  shots: ReadonlySet<string>;
  /** Routes the session froze. */
  routes: ReadonlyMap<RouteId, Route>;
}

/** A play session that keeps its own `SessionLog`. */
export interface RecordingSession extends PlaySession {
  /** The log so far, the current timeline included. Never throws (a dead session keeps what it had). */
  log(): Promise<SessionLog>;
}

const TIMELINES_MAX = 20;

export function recordingSession(
  inner: PlaySession,
  viewport: GameJson["viewport"],
): RecordingSession {
  const timelines: Route[] = [];
  const shots = new Set<string>();
  const routes = new Map<RouteId, Route>();
  const keepRoute = () => {
    const r = inner.route;
    if (r !== undefined && !routes.has(r.id)) routes.set(r.id, r.route);
  };
  /** Keeps the current timeline (before a reset or rewind replaces it). */
  async function keepTimeline(): Promise<boolean> {
    try {
      const t = await inner.timeline();
      if (t.endFrame === 0 && t.events.length === 0) return false;
      timelines.push(t);
      if (timelines.length > TIMELINES_MAX) timelines.shift();
      return true;
    } catch {
      return false; // a dead session keeps what it had
    }
  }
  const after = async <T>(p: Promise<T>): Promise<T> => {
    try {
      return await p;
    } finally {
      keepRoute();
    }
  };
  return {
    get seed() {
      return inner.seed;
    },
    get route() {
      return inner.route;
    },
    get tainted() {
      return inner.tainted;
    },
    get closed() {
      return inner.closed;
    },
    act: (i) => after(inner.act(i)),
    sequence: (i) => after(inner.sequence(i)),
    wait: (f) => after(inner.wait(f)),
    async rewind(frame) {
      await keepTimeline();
      return after(inner.rewind(frame));
    },
    async reset() {
      await keepTimeline();
      return after(inner.reset());
    },
    async look(r) {
      const out = await after(inner.look(r));
      shots.add(out.shotId);
      return out;
    },
    investigate: (i) => after(inner.investigate(i)),
    timeline: () => inner.timeline(),
    close: () => inner.close(),
    async log() {
      const borrowed = await keepTimeline();
      keepRoute();
      const out: SessionLog = {
        seed: inner.seed,
        viewport,
        timelines: [...timelines],
        shots: new Set(shots),
        routes: new Map(routes),
      };
      // The current timeline was only borrowed for the snapshot.
      if (borrowed) timelines.pop();
      return out;
    },
  };
}
