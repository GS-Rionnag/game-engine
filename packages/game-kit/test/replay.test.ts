// Loop + input + RNG + hash together: the determinism guarantees the tester's proof replay relies on.
import type { ActionMap, InputEvent } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { stateHash } from "../src/runtime/hash";
import { createInput } from "../src/runtime/input";
import { createLoop, isCheckpointFrame, manualDriver } from "../src/runtime/loop";
import { createRng } from "../src/runtime/rng";

const CONTROLS: ActionMap = {
  pointer: false,
  actions: [
    { id: "left", label: "Left", keys: ["ArrowLeft"] },
    { id: "right", label: "Right", keys: ["ArrowRight"] },
    { id: "jump", label: "Jump", keys: ["Space"] },
  ],
};

interface Store {
  x: number;
  y: number;
  vy: number;
  jumps: number;
  coins: number[];
}

/** A toy game: walk, edge-triggered jump with gravity, RNG-spawned coins. Records the hash after inputs each frame. */
function game(seed: number, opts: { renderMutates?: boolean } = {}) {
  const input = createInput(CONTROLS);
  const rng = createRng(seed);
  let store: Store = { x: 0, y: 0, vy: 0, jumps: 0, coins: [] };
  const hashes: string[] = [];
  const cosmetic = { particles: 0 };
  const loop = createLoop({
    applyInputs: (f) => input.apply(f),
    afterInputs: (f) => {
      hashes[f] = stateHash({
        frame: f,
        rng: { game: rng.getState() },
        held: input.held(),
        won: false,
        lost: false,
        entities: [],
        bodies: [],
        store: store as never,
      });
    },
    update: (dt) => {
      const s = store;
      if (input.isDown("left")) s.x -= 120 * dt;
      if (input.isDown("right")) s.x += 120 * dt;
      if (input.pressed("jump") && s.y === 0) {
        s.vy = 300;
        s.jumps++;
      }
      s.vy -= 900 * dt;
      s.y = Math.max(0, s.y + s.vy * dt);
      if (s.y === 0) s.vy = 0;
      if (rng.next() < 0.05) s.coins.push(rng.int(0, 999));
    },
    render: () => {
      cosmetic.particles++;
      // A misbehaving renderer that tried to write the store would be caught by the "render never changes a hash" test.
      if (opts.renderMutates) store = { ...store, x: store.x + 1 };
    },
  });
  return { input, loop, hashes, cosmetic, store: () => store };
}

const ROUTE: InputEvent[] = [
  { f: 3, a: "right", d: true },
  { f: 10, a: "jump", d: true },
  { f: 10, a: "jump", d: false },
  { f: 50, a: "right", d: false },
  { f: 50, a: "left", d: true },
  { f: 61, a: "jump", d: true },
  { f: 125, a: "jump", d: false },
  { f: 125, a: "jump", d: true },
  { f: 200, a: "jump", d: false },
  { f: 300, a: "left", d: false },
  { f: 300, a: "right", d: true },
  { f: 301, a: "jump", d: true },
  { f: 302, a: "jump", d: false },
  { f: 479, a: "right", d: false },
];
const END = 480;

function replay(batch: number, events: readonly InputEvent[] = ROUTE): string[] {
  const g = game(1234);
  g.input.feed(events);
  while (g.loop.frame() < END) g.loop.step(Math.min(batch, END - g.loop.frame()));
  return g.hashes;
}

describe("deterministic replay", () => {
  it("the same route stepped in batches of 1, 7, 60 and 240 gives identical per-frame hashes", () => {
    const base = replay(1);
    expect(base).toHaveLength(END);
    expect(new Set(base).size).toBe(END); // the frame number alone makes every hash differ
    for (const batch of [7, 60, 240]) expect(replay(batch)).toEqual(base);
  });

  it("the route actually drives the game (a different route changes the hashes)", () => {
    const other = ROUTE.map((e) => (e.f === 3 ? { ...e, f: 4 } : e));
    const a = replay(1);
    const b = replay(1, other);
    expect(b.slice(0, 3)).toEqual(a.slice(0, 3));
    // Frame 3's hash is taken after frame 3's inputs apply, so the moved press already shows in it.
    expect(b[3]).not.toBe(a[3]);
  });

  it("live play recorded from keyboard events replays to identical hashes", () => {
    const driver = manualDriver();
    const live = game(1234);
    live.loop.setDriver(driver);
    live.loop.resume();
    live.loop.start();
    let t = 0;
    driver.fire(t);
    // A scripted "player": key events arrive between callbacks at uneven times.
    const keys: [ms: number, code: string, down: boolean][] = [
      [40, "ArrowRight", true],
      [120, "Space", true],
      [125, "Space", false],
      [700, "ArrowRight", false],
      [700, "ArrowLeft", true],
      [1500, "Space", true],
      [3100, "Space", false],
      [3110, "Space", true],
      [3120, "Space", false],
      [5000, "ArrowLeft", false],
    ];
    for (const [ms, code, down] of keys) {
      while (t + 13 <= ms) {
        t += 13;
        driver.fire(t);
      }
      live.input.device("key", code, down);
    }
    while (live.loop.frame() < 400) {
      t += 13;
      driver.fire(t);
    }
    live.loop.pause();
    const end = live.loop.frame();
    const recorded = live.input.recorded();
    expect(recorded.length).toBeGreaterThanOrEqual(8);
    expect(recorded.at(-1)?.f).toBeLessThan(end);

    const again = game(1234);
    again.input.feed(recorded);
    again.loop.step(end);
    expect(again.hashes).toEqual(live.hashes);
    expect(again.store()).toEqual(live.store());
    expect(again.store().jumps).toBeGreaterThanOrEqual(2);
  });

  it("render never changes a hash: rendering every tick or never gives the same hashes", () => {
    const quiet = replay(60);
    const g = game(1234);
    g.input.feed(ROUTE);
    while (g.loop.frame() < END) {
      g.loop.step(1);
      g.loop.render();
      g.loop.render();
    }
    expect(g.cosmetic.particles).toBe(END * 2);
    expect(g.hashes).toEqual(quiet);

    // The harness itself catches a renderer that writes sim state.
    const bad = game(1234, { renderMutates: true });
    bad.input.feed(ROUTE);
    bad.loop.step(1);
    bad.loop.render();
    bad.loop.step(1);
    const clean = game(1234);
    clean.input.feed(ROUTE);
    clean.loop.step(2);
    expect(bad.hashes[1]).not.toBe(clean.hashes[1]);
  });

  it("pause stops frames, and checkpoint frames are hashed after that frame's inputs apply", () => {
    const driver = manualDriver();
    const g = game(1234);
    g.loop.setDriver(driver);
    g.input.feed(ROUTE);
    g.loop.start();
    g.loop.resume();
    driver.fire(0);
    driver.fire(50);
    expect(g.loop.frame()).toBe(3);
    g.loop.pause();
    for (let t = 100; t < 2000; t += 16) driver.fire(t);
    expect(g.loop.frame()).toBe(3);
    expect(g.hashes).toHaveLength(3);
    g.loop.step(61); // still steppable while paused
    expect(g.loop.frame()).toBe(64);
    const checkpoints = g.hashes.flatMap((h, f) => (isCheckpointFrame(f) ? [{ f, h }] : []));
    expect(checkpoints.map((c) => c.f)).toEqual([0, 60]);
    // Frame 3's checkpoint-time state already holds "right" (pressed at frame 3), before frame 3's update ran.
    const probe = game(1234);
    probe.input.feed(ROUTE);
    probe.loop.step(3);
    probe.input.apply(3);
    expect(probe.input.held()).toEqual(["right"]);
    expect(probe.store().x).toBe(0);
  });
});
