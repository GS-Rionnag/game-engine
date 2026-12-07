/**
 * Q2 (R/Q plan C26, C27): the proof and the fuzz on the REAL game-kit runtime, headless (`kit-port.ts`). A route is
 * recorded by a real play session, then replayed in a fresh window: replay + control + capture, every guard, and
 * the N3 builder extras; the fuzz finds wins, crashes and stuck runs.
 */
import { ProofResult, type Route, TextEntry } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { fuzz } from "../../src/play/fuzz";
import { PlayWindowError } from "../../src/play/port";
import { proveRoute, routeHash } from "../../src/play/proof";
import { openPlaySession } from "../../src/play/session";
import { KIT_DIST, KIT_GAME, type KitGameOptions, kitPort, memoryBlobs } from "./kit-port";

const SEED = 4242;

/** A real route: a tester session that walks right to the gate (and taps jump once). */
async function recorded(o: KitGameOptions = {}) {
  const port = kitPort(o);
  const store = memoryBlobs();
  const s = await openPlaySession(port, KIT_DIST, KIT_GAME, store, { seed: SEED });
  await s.act({ actions: ["jump"], frames: 2 });
  let text = await s.act({ actions: ["right"], frames: 70 });
  for (let i = 0; i < 3 && s.route === undefined; i++) {
    text = await s.act({ actions: ["right"], frames: 240 });
  }
  s.close();
  return { port, store, route: s.route, text };
}

async function prove(o: KitGameOptions, route: Route, seed = SEED, id = "r-1") {
  const port = kitPort(o);
  const store = memoryBlobs();
  const r = await proveRoute(port, KIT_DIST, KIT_GAME, { id, route, seed }, { store });
  return { r, port, store };
}

describe("proof (C26)", () => {
  it("replays a recorded route in a fresh window: won, every checkpoint, the control doesn't win, text captured", async () => {
    const rec = await recorded();
    expect(rec.text).toContain("WIN recorded as route r-1");
    const frozen = rec.route;
    if (!frozen) throw new Error("no route");
    const { r, port, store } = await prove({}, frozen.route);
    expect(ProofResult.safeParse(r).success).toBe(true);
    expect(r.passed).toBe(true);
    expect(r.verdict).toBe("won");
    expect(r.eligible).toBe(true);
    expect(r.route).toEqual({
      id: "r-1",
      hash: frozen.hash,
      seed: SEED,
      endFrame: frozen.route.endFrame,
      events: frozen.route.events.length,
    });
    expect(routeHash(frozen.route)).toBe(frozen.hash);
    expect(r.replay?.won).toBe(true);
    expect(r.replay?.endFrame).toBe(frozen.route.endFrame);
    expect(r.replay?.checkpointsTotal).toBeGreaterThanOrEqual(1);
    expect(r.replay?.checkpointsMatched).toBe(r.replay?.checkpointsTotal);
    expect(r.control).toEqual({ won: false });
    expect(r.guards).toEqual({
      wonAtFrame0: false,
      inputEvents: frozen.route.events.length,
      foreignActions: 0,
      engineSeed: true,
    });
    // Three fresh proof windows (replay, control, capture), each closed after.
    expect(port.windows.map((w) => [w.purpose, w.closed])).toEqual([
      ["proof", true],
      ["proof", true],
      ["proof", true],
    ]);
    // The capture pass rendered every frame: the canvas text is in the blob canon reads.
    const blob = store.blobs.get(r.capturedText?.hash ?? "");
    const entries = TextEntry.array().parse(JSON.parse(new TextDecoder().decode(blob)));
    expect(entries.length).toBe(r.capturedText?.entries);
    expect(entries.map((e) => e.text)).toEqual(
      expect.arrayContaining(["Reach the gate", "Halfway there"]),
    );
    const half = entries.find((e) => e.text === "Halfway there");
    expect(half?.f).toBeGreaterThan(0);
    // Only player inputs replay: one loadRoute per window (the recorded events; the control's empty route; the
    // capture), never a teleport.
    const loads = port.windows.map((w) => w.calls.filter((c) => c.op === "loadRoute"));
    expect(port.windows.flatMap((w) => w.calls).some((c) => c.op === "investigate")).toBe(false);
    expect(loads.map((l) => l.length)).toEqual([1, 1, 1]);
    expect(loads[1]?.[0]).toMatchObject({ route: { events: [] } });
    expect(loads[2]?.[0]).toMatchObject({ capture: true });
  });

  it("a seed other than the one the engine issued fails engineSeed", async () => {
    const frozen = (await recorded()).route;
    if (!frozen) throw new Error("no route");
    const { r } = await prove({}, frozen.route, SEED + 1);
    expect(r.guards.engineSeed).toBe(false);
    expect(r.passed).toBe(false);
  });

  it("an action game.json doesn't list is never replayed", async () => {
    const frozen = (await recorded()).route;
    if (!frozen) throw new Error("no route");
    const forged: Route = {
      ...frozen.route,
      events: [{ f: 0, a: "teleport", d: true }, ...frozen.route.events],
    };
    const { r, port } = await prove({}, forged);
    expect(r.guards.foreignActions).toBe(1);
    expect(r.replay).toBeUndefined();
    expect(r.passed).toBe(false);
    // No replay with it: the replay window never loads it; the capture's load is refused.
    expect(port.windows[0]?.calls.filter((c) => c.op === "loadRoute")).toHaveLength(0);
    expect(r.capturedText).toBeUndefined();
  });

  it("a win check idle play meets fails the control run", async () => {
    const frozen = (await recorded({ idleWinAt: 50 })).route;
    if (!frozen) throw new Error("no route");
    const { r } = await prove({ idleWinAt: 50 }, frozen.route);
    expect(r.control).toEqual({ won: true });
    expect(r.passed).toBe(false);
  });

  it("a win check that holds at frame 0 trips wonAtFrame0", async () => {
    const frozen = (await recorded()).route;
    if (!frozen) throw new Error("no route");
    const { r } = await prove({ winAtStart: true }, frozen.route);
    expect(r.guards.wonAtFrame0).toBe(true);
    expect(r.passed).toBe(false);
  });

  it("a nondeterministic sim fails the checkpoint comparison (mismatchAt)", async () => {
    let frozen: Route | undefined;
    for (let i = 0; i < 5 && frozen === undefined; i++) {
      // A long route: several checkpoints (every 60 frames) to compare.
      frozen = (await recorded({ nondeterministic: true, goal: 900 })).route?.route;
    }
    if (!frozen) throw new Error("no route");
    // Replays until one diverges (each replay rolls Math.random again).
    let r: ProofResult | undefined;
    for (let i = 0; i < 10; i++) {
      r = (await prove({ nondeterministic: true, goal: 900 }, frozen)).r;
      if (r.replay?.mismatchAt !== undefined) break;
    }
    expect(r?.replay?.mismatchAt).toBeDefined();
    expect(r?.passed).toBe(false);
  });

  it("a short route (one checkpoint) whose second replay ends elsewhere is not eligible: the final hash is compared", async () => {
    let frozen: Route | undefined;
    for (let i = 0; i < 5 && frozen === undefined; i++) {
      frozen = (await recorded({ nondeterministic: true })).route?.route;
    }
    if (!frozen) throw new Error("no route");
    expect(frozen.endFrame).toBeLessThan(60);
    let r: ProofResult | undefined;
    for (let i = 0; i < 10; i++) {
      r = (await prove({ nondeterministic: true }, frozen)).r;
      if (!r.eligible) break;
    }
    // The single frame-0 checkpoint matches; only the capture pass's final hash shows the divergence.
    expect(r?.replay?.checkpointsTotal).toBe(1);
    expect(r?.replay?.checkpointsMatched).toBe(1);
    expect(r?.eligible).toBe(false);
    expect(r?.passed).toBe(false);
    expect(r?.capturedText).toBeUndefined();
  });

  it("a route without checkpoints is not eligible (N3 extra), whatever else held", async () => {
    const frozen = (await recorded()).route;
    if (!frozen) throw new Error("no route");
    const bare: Route = { ...frozen.route, checkpoints: [] };
    const { r } = await prove({}, bare);
    expect(r.replay?.won).toBe(true);
    expect(r.replay?.checkpointsTotal).toBe(0);
    expect(r.eligible).toBe(false);
    expect(r.passed).toBe(false);
  });

  it("a window that never opens fails the proof without throwing", async () => {
    const frozen = (await recorded()).route;
    if (!frozen) throw new Error("no route");
    const port = kitPort();
    port.failOpen(new PlayWindowError("crashed", "gone"));
    const r = await proveRoute(
      port,
      KIT_DIST,
      KIT_GAME,
      { id: "r-1", route: frozen.route, seed: SEED },
      { store: memoryBlobs(), testerOrder: "t-1" },
    );
    expect(r).toMatchObject({ passed: false, testerOrder: "t-1", key: KIT_DIST.distKey });
    expect(r.replay).toBeUndefined();
  });

  it("a session tainted by investigate never freezes a route", async () => {
    const port = kitPort();
    const s = await openPlaySession(port, KIT_DIST, KIT_GAME, memoryBlobs(), { seed: SEED });
    await s.investigate({ kind: "teleport", id: "player", x: 110, y: 100 });
    const t = await s.act({ actions: ["right"], frames: 10 });
    expect(t).toContain("not proof-eligible");
    expect(s.route).toBeUndefined();
    s.close();
  });
});

describe("fuzz (C27)", () => {
  const seq = (values: number[]) => {
    let i = 0;
    return () => values[i++ % values.length] as number;
  };

  it("random play that never wins, crashes or sticks passes", async () => {
    const port = kitPort({ goal: 1e9 });
    const r = await fuzz(port, KIT_DIST, KIT_GAME, { seeds: [1, 2], frames: 600 });
    expect(r).toMatchObject({
      key: KIT_DIST.distKey,
      runs: 2,
      frames: 600,
      crashes: [],
      stuck: [],
      wins: [],
      passed: true,
    });
    expect(port.windows).toHaveLength(1);
    expect(port.windows[0]).toMatchObject({ purpose: "fuzz", closed: true });
    // No render in a fuzz.
    expect(port.windows[0]?.calls.some((c) => c.op === "render" || c.op === "loadRoute")).toBe(
      false,
    );
  });

  it("a random win is recorded (a finding, not a failure)", async () => {
    const port = kitPort({ goal: 20 });
    // Mostly holds of "right".
    const r = await fuzz(port, KIT_DIST, KIT_GAME, {
      seeds: [7],
      frames: 600,
      random: () => seq([0.5, 0.4, 0.5]),
    });
    expect(r.wins).toHaveLength(1);
    expect(r.wins[0]?.seed).toBe(7);
    expect(r.passed).toBe(true);
  });

  it("a seed always plays the same inputs: a replayed seed re-runs the win, and stops winning once fixed", async () => {
    const first = await fuzz(kitPort({ goal: 40 }), KIT_DIST, KIT_GAME, {
      seeds: [5],
      frames: 600,
    });
    expect(first.wins).toHaveLength(1);
    const again = await fuzz(kitPort({ goal: 40 }), KIT_DIST, KIT_GAME, {
      replaySeeds: [5],
      seeds: [],
      frames: 600,
    });
    expect(again.wins).toEqual(first.wins);
    const fixed = await fuzz(kitPort({ goal: 1e9 }), KIT_DIST, KIT_GAME, {
      replaySeeds: [5],
      seeds: [6],
      frames: 600,
    });
    expect(fixed).toMatchObject({ runs: 2, wins: [], passed: true });
  });

  it("a game that throws is a crash, and the next seed gets a fresh window", async () => {
    const port = kitPort({ throwAtX: 10, goal: 1e9 });
    const r = await fuzz(port, KIT_DIST, KIT_GAME, {
      seeds: [1, 2],
      frames: 600,
      random: () => seq([0.5, 0.4, 0.5]),
    });
    expect(r.crashes).toHaveLength(2);
    expect(r.crashes[0]?.message).toBe("the game's test API threw");
    expect(r.passed).toBe(false);
    expect(port.windows).toHaveLength(2);
    expect(port.windows.every((w) => w.closed)).toBe(true);
  });

  it("600 frames slower than 10 s count as stuck", async () => {
    let t = 0;
    const port = kitPort({ goal: 1e9 });
    const r = await fuzz(port, KIT_DIST, KIT_GAME, {
      seeds: [3],
      frames: 1200,
      now: () => (t += 20_000),
    });
    expect(r.stuck).toHaveLength(1);
    expect(r.stuck[0]?.reason).toMatch(/^600 frames took/);
    expect(r.passed).toBe(false);
  });

  it("a pool that can't open a window records it and never throws", async () => {
    const port = kitPort();
    port.failOpen(new PlayWindowError("crashed", "gone"));
    const r = await fuzz(port, KIT_DIST, KIT_GAME, { seeds: [1], frames: 60 });
    expect(r.crashes).toEqual([{ seed: 1, frame: 0, message: "the game window could not open" }]);
  });

  it("picks 6 engine seeds × 3600 frames by default", async () => {
    const r = await fuzz(kitPort({ goal: 1e9 }), KIT_DIST, KIT_GAME, {
      random: () => () => 0.99,
    });
    expect(r.runs).toBe(6);
    expect(r.frames).toBe(3600);
    expect(r.passed).toBe(true);
  }, 30_000);
});
