/**
 * An in-memory `PlayPort` running the REAL game-kit runtime headless (Q2 tests): each window is a fresh `createGame`
 * + `createTester` (the bridge's hasher, the canvas text hook on a fresh 2D-context class), answering the
 * `__CE_TEST__` op table with JSON round trips, as the render pool's `executeJavaScript` would.
 *
 * The game: walk right ("right" +2 px a frame, "left" −2) to `goal` (default 120) to win; the sim RNG drops coins;
 * the renderer draws "Reach the gate" (and "Halfway there" past x 60) on the canvas. Options make it misbehave the
 * ways the proof and fuzz must catch.
 */
import { createHash } from "node:crypto";
import type { ActionMap, EntityBox, GameJson, JsonValue, Sha256 } from "@ce/contracts";
import { createGame, type GameDef, type JsonObject } from "../../../game-kit/src/runtime/game";
import { stateHash } from "../../../game-kit/src/runtime/hash";
import { createTester, type Tester } from "../../../game-kit/src/runtime/tester";
import { hookCanvasText } from "../../../game-kit/src/runtime/text-log";
import {
  type CeOp,
  type DistRef,
  type PlayOpenOptions,
  type PlayPort,
  type PlayWindow,
  PlayWindowError,
} from "../../src/play/port";
import { fakePng } from "./toy-port";

const CONTROLS: ActionMap = {
  pointer: false,
  actions: [
    { id: "left", label: "Left", keys: ["ArrowLeft"] },
    { id: "right", label: "Right", keys: ["ArrowRight"] },
    { id: "jump", label: "Jump", keys: ["Space"] },
  ],
};

export const KIT_GAME: GameJson = {
  schema: 1,
  gameId: "walk-20261207-abc123",
  worldId: "synthetic",
  title: "Walk",
  engine: "canvas",
  engineVersion: "template-1",
  physics: "none",
  template: { id: "canvas", version: "0.1.0" },
  viewport: { width: 640, height: 360 },
  controls: CONTROLS,
  testerApi: 1,
  winCheck: { module: "src/game/rules.ts", export: "won", summary: "Reach the gate" },
  art: { sources: ["code"] },
  sound: { sources: ["procedural"] },
  briefVersion: 1,
  createdAt: "2026-12-07T00:00:00.000Z",
  updatedAt: "2026-12-07T00:00:00.000Z",
};

export const KIT_DIST: DistRef = {
  worldId: "synthetic",
  gameId: KIT_GAME.gameId,
  distKey: "b".repeat(64),
};

export interface KitGameOptions {
  goal?: number;
  /** The win check also holds once this many frames passed (an idle win: the control run catches it). */
  idleWinAt?: number;
  /** The win check holds before any play. */
  winAtStart?: boolean;
  /** `Math.random` in the sim: replays diverge (checkpoints mismatch). */
  nondeterministic?: boolean;
  /** `update` throws once x reaches this (a crash). */
  throwAtX?: number;
}

interface Store extends JsonObject {
  x: number;
  t: number;
  coins: number;
  jumps: number;
}

class Ctx2d {
  fillText(_text: string, _x: number, _y: number): void {}
  strokeText(_text: string, _x: number, _y: number): void {}
  measureText(text: string) {
    return { width: text.length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 };
  }
}

/** One window's game: the runtime's host and tester, the canvas hook on its own context class. */
function kitWindow(o: KitGameOptions): { t: Tester; unhook: () => void } {
  const goal = o.goal ?? 120;
  class WindowCtx extends Ctx2d {}
  const ctx = new WindowCtx();
  const def: GameDef<Store> = {
    init: () => ({ x: 0, t: 0, coins: 0, jumps: 0 }),
    update(s, input, c) {
      s.t += 1;
      if (input.isDown("right")) s.x += 2;
      if (input.isDown("left")) s.x -= 2;
      if (input.pressed("jump")) {
        s.jumps += 1;
        c.emit("jump");
      }
      if (c.rng.next() < 0.1) s.coins += 1;
      if (o.nondeterministic && Math.random() < 0.5) s.x += 1;
      if (o.throwAtX !== undefined && s.x >= o.throwAtX) throw new Error("boom at the bridge");
    },
    entities: (s) => [
      { id: "player", type: "player", x: s.x, y: 100, w: 16, h: 16 } satisfies EntityBox,
      { id: "gate", type: "goal", x: goal, y: 100, w: 8, h: 32 },
    ],
    hud: (s) => ({ x: s.x, coins: s.coins }),
    investigate: {
      teleport: (s, _id, x) => {
        s.x = x;
      },
    },
  };
  let game: ReturnType<typeof createGame<Store>> | undefined;
  const g = createGame<Store>({
    def,
    checks: {
      winCheck: (s) =>
        o.winAtStart === true || s.x >= goal || (o.idleWinAt !== undefined && s.t >= o.idleWinAt),
    },
    controls: CONTROLS,
    adapter: {
      render: () => {
        const s = game?.store() as Store | undefined;
        ctx.fillText("Reach the gate", 10, 20);
        if (s !== undefined && s.x >= 60) ctx.fillText("Halfway there", 10, 40);
      },
      bodies: () => [] as JsonValue,
    },
    seed: 1,
  });
  game = g;
  const t = createTester(g, { hasher: stateHash, marker: undefined });
  const unhook = hookCanvasText([WindowCtx.prototype], (d) => t.canvasText(d));
  g.setReady(true);
  return { t, unhook };
}

/** JSON round trip, as the real transport does. */
const wire = (v: unknown): unknown => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

function run(t: Tester, op: CeOp): unknown {
  switch (op.op) {
    case "ready":
      return t.ready();
    case "seed":
      return t.seed();
    case "frame":
      return t.time.frame();
    case "state":
      return t.state();
    case "hash":
      return t.hash();
    case "hashes":
      return t.hashes();
    case "entities":
      return t.entities();
    case "level":
      return t.level();
    case "route":
      return t.input.route();
    case "held":
      return t.input.held();
    case "proofEligible":
      return t.proofEligible();
    case "winCheck":
      return t.win.check();
    case "loseCheck":
      return t.lose.check();
    case "render":
      return t.render();
    case "textBounds":
      return t.textBounds();
    case "reset":
      return t.reset(op.seed);
    case "step":
      return t.time.step(op.n);
    case "press":
      return t.input.press(op.a);
    case "release":
      return t.input.release(op.a);
    case "tap":
      return t.input.tap(op.a);
    case "hold":
      return t.input.hold(op.a, op.frames, op.rePress === true ? { rePress: true } : undefined);
    case "loadRoute":
      return t.input.loadRoute(op.route, op.capture === true ? { capture: true } : undefined);
    case "events":
      return t.events(op.since);
    case "textLog":
      return t.textLog(op.since);
    case "investigate":
      if (op.kind === "teleport") return t.investigate.teleport(...op.args);
      if (op.kind === "give") return t.investigate.give(...op.args);
      return t.investigate.setFlag(...op.args);
  }
}

export interface KitPort extends PlayPort {
  readonly windows: { purpose: PlayOpenOptions["purpose"]; closed: boolean; calls: CeOp[] }[];
  /** Fail the next `open` with this error. */
  failOpen(e: PlayWindowError, times?: number): void;
}

/** The port: every `open` is a fresh game (options per call of `game`). */
export function kitPort(game: KitGameOptions = {}): KitPort {
  const windows: KitPort["windows"] = [];
  let openFault: PlayWindowError | undefined;
  let faults = 0;
  return {
    windows,
    failOpen: (e, times = 1) => {
      openFault = e;
      faults = times;
    },
    async open(_d: DistRef, o: PlayOpenOptions): Promise<PlayWindow> {
      if (openFault) {
        const e = openFault;
        if (--faults <= 0) openFault = undefined;
        throw e;
      }
      const { t, unhook } = kitWindow(game);
      const w = { purpose: o.purpose, closed: false, calls: [] as CeOp[] };
      windows.push(w);
      return {
        async call(op) {
          if (w.closed) throw new PlayWindowError("closed", "closed");
          w.calls.push(op);
          try {
            return wire(run(t, op));
          } catch (e) {
            throw new PlayWindowError("threw", (e as Error).message);
          }
        },
        async capture(_frame, region) {
          return { png: fakePng(region?.w ?? 640, region?.h ?? 360), shotId: "x", markerOk: true };
        },
        errors: () => [],
        close() {
          if (!w.closed) unhook();
          w.closed = true;
        },
      };
    },
  };
}

/** A blob store with `put`, `get` and `has`, in memory. */
export function memoryBlobs() {
  const blobs = new Map<Sha256, Uint8Array>();
  return {
    blobs,
    async put(b: Uint8Array) {
      const hash = createHash("sha256").update(b).digest("hex");
      blobs.set(hash, b.slice());
      return { hash, bytes: b.length };
    },
    async get(h: Sha256) {
      const b = blobs.get(h);
      if (!b) throw new Error("missing");
      return b.slice();
    },
    has: async (h: Sha256) => blobs.has(h),
  };
}
