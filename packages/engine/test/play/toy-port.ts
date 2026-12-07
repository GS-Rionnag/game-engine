/**
 * An in-memory `PlayPort` over a toy game that speaks the `__CE_TEST__` op table (Q1 tests). The player starts at
 * x = 0 and moves 2 px per frame while "right" (or "left") is held; it wins at x ≥ 100 (a "win" event), and a
 * "spike" at x = 50 emits "death" when "jump" is not held there. Inputs are recorded as a route with fake
 * checkpoints, `loadRoute` feeds them back, `investigate` taints until reset. Faults can be injected per op.
 */
import { createHash } from "node:crypto";
import type { GameJson, Route, Sha256 } from "@ce/contracts";
import {
  type CeOp,
  type DistRef,
  type PlayOpenOptions,
  type PlayPort,
  type PlayWindow,
  PlayWindowError,
} from "../../src/play/port";

/** A minimal PNG (signature + IHDR) of the given size; enough for the shot store's checks. */
export function fakePng(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const v = new DataView(b.buffer);
  v.setUint32(8, 13);
  b.set([0x49, 0x48, 0x44, 0x52], 12);
  v.setUint32(16, width);
  v.setUint32(20, height);
  b.set([8, 6, 0, 0, 0], 24);
  return b;
}

export const GAME: GameJson = {
  schema: 1,
  gameId: "toy-20261207-abc123",
  worldId: "synthetic",
  title: "Toy",
  engine: "canvas",
  engineVersion: "template-1",
  physics: "none",
  template: { id: "canvas", version: "0.1.0" },
  viewport: { width: 640, height: 360 },
  controls: {
    pointer: false,
    actions: [
      { id: "left", label: "Left", keys: ["ArrowLeft"] },
      { id: "right", label: "Right", keys: ["ArrowRight"] },
      { id: "jump", label: "Jump", keys: ["Space"] },
    ],
  },
  testerApi: 1,
  winCheck: { module: "src/game/rules.ts", export: "won", summary: "Reach x 100" },
  art: { sources: ["code"] },
  sound: { sources: ["procedural"] },
  briefVersion: 1,
  createdAt: "2026-12-07T00:00:00.000Z",
  updatedAt: "2026-12-07T00:00:00.000Z",
};

export const DIST: DistRef = {
  worldId: "synthetic",
  gameId: GAME.gameId,
  distKey: "a".repeat(64),
};

interface Ev {
  f: number;
  type: string;
  data?: { x: number };
}

/** The toy sim behind one window. */
class Toy {
  seed = 0;
  frame = 0;
  x = 0;
  won = false;
  wonAt: number | undefined;
  lost = false;
  tainted = false;
  held = new Set<string>();
  recorded: { f: number; a: string; d: boolean }[] = [];
  pending: { f: number; a: string; d: boolean }[] = [];
  events: Ev[] = [];
  checkpoints: { f: number; h: string }[] = [];
  ready = false;

  reset(seed: number) {
    Object.assign(this, {
      seed,
      frame: 0,
      x: 0,
      won: false,
      wonAt: undefined,
      lost: false,
      tainted: false,
      held: new Set(),
      recorded: [],
      pending: [],
      events: [],
      checkpoints: [],
    });
  }

  private hash() {
    return createHash("sha256")
      .update(`${this.seed}|${this.frame}|${this.x}|${[...this.held].sort().join(",")}`)
      .digest("hex")
      .slice(0, 32);
  }

  private set(a: string, d: boolean) {
    const f = this.frame;
    if (d === this.held.has(a)) return;
    if (d) this.held.add(a);
    else this.held.delete(a);
    this.recorded.push({ f, a, d });
  }

  /** One tick: apply inputs due at this frame, move, check the outcome. */
  tick() {
    const due = this.pending.filter((e) => e.f === this.frame);
    this.pending = this.pending.filter((e) => e.f !== this.frame);
    for (const e of due) this.set(e.a, e.d);
    const f = this.frame;
    if (f > 0 && f % 60 === 0) this.checkpoints.push({ f, h: this.hash() });
    if (!this.won && !this.lost) {
      if (this.held.has("right")) this.x += 2;
      if (this.held.has("left")) this.x -= 2;
      if (this.x === 50 && !this.held.has("jump")) this.events.push({ f, type: "death" });
      if (this.x >= 100) {
        this.won = true;
        this.wonAt = f + 1;
        this.events.push({ f, type: "win", data: { x: this.x } });
      }
    }
    this.frame++;
  }

  step(n: number) {
    const from = this.frame;
    for (let i = 0; i < n; i++) this.tick();
    return { from, to: this.frame, events: this.events.filter((e) => e.f >= from) };
  }

  route(): Route {
    const endFrame = this.won ? (this.wonAt ?? this.frame) : this.frame;
    return {
      v: 1,
      seed: this.seed,
      endFrame,
      won: this.won,
      events: this.recorded.filter((e) => e.f < endFrame),
      checkpoints: this.checkpoints.filter((c) => c.f < endFrame),
    };
  }

  state() {
    return {
      v: 1,
      frame: this.frame,
      seed: this.seed,
      held: [...this.held],
      won: this.won,
      lost: this.lost,
      hud: { score: this.won ? 1 : 0 },
      timers: [{ id: "spikes", nextChangeFrame: this.frame + 30 }],
      sim: { x: this.x },
      player: { id: "player", type: "player", x: this.x, y: 100, w: 16, h: 16 },
    };
  }

  run(o: CeOp): unknown {
    switch (o.op) {
      case "ready":
        return this.ready;
      case "seed":
        return this.seed;
      case "frame":
        return this.frame;
      case "state":
        return this.state();
      case "proofEligible":
        return !this.tainted;
      case "entities":
        return [
          { id: "player", type: "player", x: this.x, y: 100, w: 16, h: 16 },
          { id: "spike", type: "hazard", x: 50, y: 100, w: 8, h: 8 },
          { id: "goal", type: "goal", x: 100, y: 100, w: 8, h: 8 },
        ];
      case "events":
        return this.events.filter((e) => e.f >= o.since);
      case "textLog":
        return [{ f: 0, until: this.frame, text: "Reach the goal", source: "canvas" }];
      case "route":
        return this.route();
      case "render":
        return this.frame;
      case "reset":
        this.reset(o.seed);
        return null;
      case "step":
        return this.step(o.n);
      case "hold": {
        const f0 = this.frame;
        if (o.rePress) for (const a of o.a) this.pending.push({ f: f0, a, d: false });
        const start = o.rePress ? f0 + 1 : f0;
        for (const a of o.a) {
          this.pending.push({ f: start, a, d: true });
          this.pending.push({ f: start + o.frames, a, d: false });
        }
        return this.step(o.frames + (o.rePress ? 1 : 0));
      }
      case "loadRoute":
        if (this.frame !== 0 || o.route.seed !== this.seed)
          throw new Error("loadRoute needs a fresh reset");
        this.pending.push(...o.route.events);
        return null;
      case "investigate":
        this.tainted = true;
        if (o.kind === "teleport") this.x = o.args[1];
        return null;
      default:
        throw new Error(`toy: op ${o.op} not supported`);
    }
  }
}

export interface ToyPort extends PlayPort {
  readonly windows: { closed: boolean; toy: Toy; calls: CeOp[]; opened: PlayOpenOptions }[];
  /** Make the next call of `op` fail with this window error (or answer `answer` instead). */
  fault(op: CeOp["op"], f: { error?: PlayWindowError; answer?: unknown }): void;
}

/** JSON round trip, as the real transport does. */
const wire = (v: unknown): unknown => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

export function toyPort(o: { readyAfter?: number } = {}): ToyPort {
  const windows: ToyPort["windows"] = [];
  const faults = new Map<string, { error?: PlayWindowError; answer?: unknown }>();
  return {
    windows,
    fault: (op, f) => faults.set(op, f),
    async open(_d: DistRef, opened: PlayOpenOptions): Promise<PlayWindow> {
      const toy = new Toy();
      let readyCalls = 0;
      const w = { closed: false, toy, calls: [] as CeOp[], opened };
      windows.push(w);
      return {
        async call(op) {
          if (w.closed) throw new PlayWindowError("closed", "closed");
          w.calls.push(op);
          const f = faults.get(op.op);
          if (f !== undefined) {
            faults.delete(op.op);
            if (f.error !== undefined) throw f.error;
            return f.answer;
          }
          if (op.op === "ready" && ++readyCalls > (o.readyAfter ?? 0)) toy.ready = true;
          try {
            return wire(toy.run(op));
          } catch (e) {
            throw new PlayWindowError("threw", (e as Error).message);
          }
        },
        async capture(_frame, region) {
          const png = fakePng(region?.w ?? 640, region?.h ?? 360);
          return { png, shotId: "unused", markerOk: true };
        },
        errors: () => ["Uncaught TypeError: boom\nframe 999 · won YES"],
        close() {
          w.closed = true;
        },
      };
    },
  };
}

/** A blob store with `put` and `has`, in memory. */
export function memoryStore() {
  const blobs = new Map<Sha256, Uint8Array>();
  return {
    blobs,
    async put(b: Uint8Array) {
      const hash = createHash("sha256").update(b).digest("hex");
      blobs.set(hash, b.slice());
      return { hash, bytes: b.length };
    },
    has: async (h: Sha256) => blobs.has(h),
  };
}
