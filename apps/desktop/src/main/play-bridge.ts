import { createHash } from "node:crypto";
import {
  type CeOpWire,
  type DistRefWire,
  FrameEnvelope,
  messageKind,
  PLAY_ERRORS_MAX,
  PLAY_PNG_MAX_CHARS,
  PlayErrorCode,
  type PlayMessage,
  type PlayPurpose,
  type PlayRequest,
  type PlayResultMessage,
  parsePlayMessage,
  parsePlayResult,
  type Viewport,
  type WindowId,
} from "./play-protocol";
import type { RenderPool } from "./render-pool";

/**
 * Both ends of the play transport (Q1, R/Q plan C23). No Electron imports: main wires the pool in, the engine host
 * wires its parentPort in, and tests wire the two ends to each other.
 *
 * - **Main** (`createPlayBridge`): parses every `{kind: "play"}` message from the host (`main/play-protocol.ts`),
 *   drops an invalid one with a kind-only log line, runs it on the render pool and posts one `playResult` per request.
 *   Only windows this host opened are reachable. `hostExited` destroys the pool (a restarted host inherits nothing).
 * - **Host** (`createPlayPortClient`): the engine's `PlayPort` over those messages. It parses every answer: the
 *   result message with the protocol schema, the frame's string with `JSON.parse` + the envelope schema, and hands
 *   the value on as `unknown` for the session to parse with the contract schemas. It never casts.
 */

// ── main ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface PlayBridge {
  /** Handles `raw` when it is a play message (answers true, valid or not); false for anything else. */
  handle(raw: unknown): boolean;
  /** The engine host exited: destroy every pool window. */
  hostExited(): void;
}

export function createPlayBridge(o: {
  pool: RenderPool;
  post(m: PlayResultMessage): void;
  log?(line: string): void;
}): PlayBridge {
  const owned = new Set<WindowId>();
  /** Windows of this host that ended (crash, memory, idle): dropped from `owned`; the pool still answers their code. */
  const ended = new Set<WindowId>();
  o.pool.onGone((w) => {
    if (!owned.delete(w)) return;
    ended.add(w);
    if (ended.size > ENDED_REMEMBERED) {
      const first = ended.values().next().value;
      if (first !== undefined) ended.delete(first);
    }
  });
  const reachable = (w: WindowId) => owned.has(w) || ended.has(w);
  const log = (l: string) => {
    try {
      o.log?.(l);
    } catch {
      // never affects play
    }
  };
  const post = (m: PlayResultMessage) => {
    try {
      o.post(m);
    } catch {
      log("play: could not post a result");
    }
  };
  const fail = (id: number, e: unknown, window?: WindowId) => {
    const c = PlayErrorCode.safeParse(
      typeof e === "object" && e !== null ? (e as { code?: unknown }).code : undefined,
    );
    const errors = window === undefined ? [] : o.pool.takeErrors(window);
    post({
      kind: "playResult",
      id,
      ok: false,
      code: c.success ? c.data : "crashed",
      ...(errors.length > 0 ? { errors } : {}),
    });
  };
  const errorsOf = (w: WindowId) => {
    const errors = o.pool.takeErrors(w);
    return errors.length > 0 ? { errors } : {};
  };

  function run(req: PlayRequest): void {
    switch (req.type) {
      case "open":
        o.pool.open(req.dist, req.purpose, req.viewport).then(
          (window) => {
            owned.add(window);
            post({ kind: "playResult", id: req.id, ok: true, window });
          },
          (e: unknown) => fail(req.id, e),
        );
        return;
      case "call":
        if (!reachable(req.window)) {
          fail(req.id, { code: "closed" });
          return;
        }
        o.pool.call(req.window, req.op).then(
          (json) =>
            post({ kind: "playResult", id: req.id, ok: true, json, ...errorsOf(req.window) }),
          (e: unknown) => fail(req.id, e, req.window),
        );
        return;
      case "capture":
        if (!reachable(req.window)) {
          fail(req.id, { code: "closed" });
          return;
        }
        o.pool.capture(req.window, req.frame, req.region).then(
          ({ png, markerOk }) => {
            const b64 = Buffer.from(png).toString("base64");
            // Checked here, not only by the host's schema: an oversized answer would be dropped there, unanswered.
            if (b64.length > PLAY_PNG_MAX_CHARS) {
              fail(req.id, { code: "too-large" }, req.window);
              return;
            }
            post({
              kind: "playResult",
              id: req.id,
              ok: true,
              png: b64,
              markerOk,
              ...errorsOf(req.window),
            });
          },
          (e: unknown) => fail(req.id, e, req.window),
        );
        return;
      case "close":
        if (owned.delete(req.window)) o.pool.close(req.window);
        return;
    }
  }

  return {
    handle(raw) {
      if (messageKind(raw) !== "play") return false;
      const m = parsePlayMessage(raw);
      if (m === undefined) {
        log("play: dropped an invalid play message");
        return true;
      }
      try {
        run(m.req);
      } catch {
        log("play: a play request failed");
      }
      return true;
    },
    hostExited() {
      owned.clear();
      ended.clear();
      o.pool.destroyAll();
    },
  };
}

// ── host ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Structurally the engine's `PlayWindow` (play/port.ts); R5 types the host wiring against the engine's own. @public */
export interface ClientWindow {
  call(op: CeOpWire): Promise<unknown>;
  capture(
    frame: number,
    region?: { x: number; y: number; w: number; h: number },
  ): Promise<{ png: Uint8Array; shotId: string; markerOk: boolean }>;
  errors(): string[];
  close(): void;
}

/** Structurally the engine's `PlayPort`. @public */
export interface ClientPort {
  open(d: DistRefWire, o: { purpose: PlayPurpose; viewport?: Viewport }): Promise<ClientWindow>;
}

export interface PlayPortClient {
  port: ClientPort;
  /** Handles `raw` when it is a play result (answers true, valid or not); false for anything else. */
  handle(raw: unknown): boolean;
  /** Main went away: every pending call fails `crashed`. */
  mainGone(): void;
}

/** A backstop only: main answers every call within its own 5 s call timeout (opens within ≤ 80 s). */
const CLIENT_TIMEOUT_MS = 120_000;
const ENDED_REMEMBERED = 1000;
const DEFAULT_VIEWPORT: Viewport = { width: 640, height: 360 };
const WINDOW_ERRORS_KEPT = 200;

type Answer = Extract<PlayResultMessage, { ok: true }>;
type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;

export function createPlayPortClient(o: {
  post(m: PlayMessage): void;
  /** Builds the engine's error (`new PlayWindowError(code, message)`), so sessions can tell it apart. */
  error(code: PlayErrorCode, message: string): Error;
  timeoutMs?: number;
}): PlayPortClient {
  let seq = 0;
  const pending = new Map<
    number,
    {
      resolve(a: Answer): void;
      reject(e: Error): void;
      timer: ReturnType<typeof setTimeout>;
      onErrors?(e: string[]): void;
    }
  >();

  function request(
    req: WithoutId<Exclude<PlayRequest, { type: "close" }>>,
    onErrors?: (e: string[]) => void,
  ): Promise<Answer> {
    const id = ++seq;
    return new Promise<Answer>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(o.error("crashed", "the play server did not answer"));
      }, o.timeoutMs ?? CLIENT_TIMEOUT_MS);
      pending.set(id, { resolve, reject, timer, ...(onErrors !== undefined ? { onErrors } : {}) });
      try {
        o.post({ kind: "play", req: { ...req, id } as PlayRequest });
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        reject(o.error("crashed", "the play server is not reachable"));
      }
    });
  }

  function openWindow(window: WindowId): ClientWindow {
    const errors: string[] = [];
    let closed = false;
    const keep = (e: string[]) => {
      for (const x of e) if (errors.length < WINDOW_ERRORS_KEPT) errors.push(x);
    };
    const closedError = () => o.error("closed", "the game window was closed");
    return {
      async call(op) {
        if (closed) throw closedError();
        const a = await request({ type: "call", window, op }, keep);
        if (!("json" in a)) throw o.error("invalid", "the play server answered the wrong kind");
        let parsed: unknown;
        try {
          parsed = JSON.parse(a.json);
        } catch {
          throw o.error("invalid", "the game answered something that is not JSON");
        }
        const env = FrameEnvelope.safeParse(parsed);
        if (!env.success) throw o.error("invalid", "the game answered outside the envelope");
        if (!env.data.ok) throw o.error(env.data.error, env.data.message ?? env.data.error);
        return env.data.v;
      },
      async capture(frame, region) {
        if (closed) throw closedError();
        const a = await request(
          { type: "capture", window, frame, ...(region !== undefined ? { region } : {}) },
          keep,
        );
        if (!("png" in a)) throw o.error("invalid", "the play server answered the wrong kind");
        const png = new Uint8Array(Buffer.from(a.png, "base64"));
        return {
          png,
          shotId: createHash("sha256").update(png).digest("hex"),
          markerOk: a.markerOk,
        };
      },
      errors: () => [...errors],
      close() {
        if (closed) return;
        closed = true;
        try {
          o.post({ kind: "play", req: { type: "close", window } });
        } catch {
          // main is gone; its pool went with it
        }
      },
    };
  }

  return {
    port: {
      async open(d, opts) {
        const a = await request({
          type: "open",
          dist: { worldId: d.worldId, gameId: d.gameId, distKey: d.distKey },
          purpose: opts.purpose,
          viewport: opts.viewport ?? DEFAULT_VIEWPORT,
        });
        if (!("window" in a)) throw o.error("invalid", "the play server answered the wrong kind");
        return openWindow(a.window);
      },
    },
    handle(raw) {
      if (messageKind(raw) !== "playResult") return false;
      const m = parsePlayResult(raw);
      if (m === undefined) {
        // Off-schema: answer its call at once (invalid) rather than let it wait for the backstop.
        const id = (raw as { id?: unknown }).id;
        const p = typeof id === "number" ? pending.get(id) : undefined;
        if (p !== undefined && typeof id === "number") {
          pending.delete(id);
          clearTimeout(p.timer);
          p.reject(o.error("invalid", "the play server sent an unreadable answer"));
        }
        return true;
      }
      const p = pending.get(m.id);
      if (p === undefined) return true;
      pending.delete(m.id);
      clearTimeout(p.timer);
      if ("errors" in m && m.errors !== undefined) p.onErrors?.(m.errors.slice(0, PLAY_ERRORS_MAX));
      if (m.ok) p.resolve(m);
      else p.reject(o.error(m.code, m.message ?? m.code));
      return true;
    },
    mainGone() {
      for (const [id, p] of [...pending]) {
        pending.delete(id);
        clearTimeout(p.timer);
        p.reject(o.error("crashed", "the play server went away"));
      }
    },
  };
}
