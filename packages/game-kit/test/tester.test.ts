import { Route, Snapshot, StepResult, TESTER_LIMITS, TextEntry } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { frozenClone } from "../src/runtime/game";
import { stateHash } from "../src/runtime/hash";
import { createTester, TESTER_CAPS } from "../src/runtime/tester";
import { hookCanvasText } from "../src/runtime/text-log";
import { FakeCtx, type ToyOptions, toyGame } from "./fixtures/toy-game";

function setup(o: ToyOptions = {}) {
  const toy = toyGame(o);
  const markers: number[] = [];
  const t = createTester(toy.game, { hasher: stateHash, marker: (f) => markers.push(f) });
  const unhook = hookCanvasText([FakeCtx.prototype], (d) => t.canvasText(d));
  t.reset(toy.game.seed());
  return { ...toy, t, markers, unhook };
}

/** A short winning session: right for 25 frames with a jump tap. */
function play(t: ReturnType<typeof setup>["t"]): void {
  t.time.step(3);
  t.input.tap("jump");
  t.input.hold(["right"], 25);
  t.time.step(5);
}

describe("CeTestV1 over the game host", () => {
  it("caps agree with the contract limits", () => {
    expect(TESTER_CAPS.stepEvents).toBe(TESTER_LIMITS.stepEventsMax);
    expect(TESTER_CAPS.routeEvents).toBe(TESTER_LIMITS.routeEventsMax);
    expect(TESTER_CAPS.frameMax).toBe(TESTER_LIMITS.frameMax);
    expect(TESTER_CAPS.jsonBytes).toBe(TESTER_LIMITS.simBytes);
  });

  it("steps synchronously, returns contract-valid results and checkpoints every 60 frames", () => {
    const { t, unhook } = setup({ goal: 1000 });
    const r = t.time.step(130);
    expect(StepResult.parse(r)).toEqual(r);
    expect([r.from, r.to]).toEqual([0, 130]);
    expect(t.hashes().map((c) => c.f)).toEqual([0, 60, 120]);
    expect(t.hash()).toMatch(/^[0-9a-f]{16}$/);
    expect(Snapshot.parse(t.state()).frame).toBe(130);
    unhook();
  });

  it("hold presses, steps through and releases at f0 + frames; events stay inside the step", () => {
    const { t, unhook } = setup({ goal: 1000 });
    t.input.tap("jump");
    const r = t.input.hold(["right"], 10);
    expect([r.from, r.to]).toEqual([0, 10]);
    expect(r.events).toEqual([{ f: 0, type: "jump", data: { at: 0 } }]);
    expect(t.input.held()).toEqual(["right"]); // the release applies at the start of frame 10
    expect(t.input.scheduled()).toEqual([{ f: 10, a: "right", d: false }]);
    t.time.step(1);
    expect(t.input.held()).toEqual([]);
    expect(() => t.input.press("fly")).toThrow(/not a game.json action/);
    unhook();
  });

  it("records a winning route and replays it to the same checkpoints and the win", () => {
    const { t, unhook } = setup();
    play(t);
    expect(t.state().won).toBe(true);
    const route = Route.parse(t.input.route());
    expect(route.won).toBe(true);
    expect(route.endFrame).toBe(23); // x reaches 20 in the tick of frame 22 (pressed at 3)
    expect(route.events.every((e) => e.f < route.endFrame)).toBe(true);

    t.reset(route.seed);
    t.input.loadRoute(route);
    t.time.step(route.endFrame);
    expect(t.state().won).toBe(true);
    expect(t.hashes().filter((c) => c.f < route.endFrame)).toEqual(route.checkpoints);
    unhook();
  });

  it("caps: entities 1000, events 2000, step events 200, HUD 32 × 80 chars, sim 64 KiB", () => {
    const { t, unhook } = setup({
      entityCount: 1500,
      eventsPerTick: 30,
      hudEntries: 40,
      bigStore: true,
    });
    const r = t.time.step(100);
    expect(r.events).toHaveLength(200);
    expect(t.events(0)).toHaveLength(2000);
    expect(t.entities()).toHaveLength(1000);
    const s = t.state();
    expect(Object.keys(s.hud)).toHaveLength(32);
    expect(s.hud.long).toHaveLength(80);
    expect(s.sim).toEqual({ $truncated: expect.any(Number) });
    expect(Snapshot.parse(s).v).toBe(1);
    unhook();
  });

  it("taint: investigate makes the session proof-ineligible until reset", () => {
    const { t, game, unhook } = setup();
    expect(t.proofEligible()).toBe(true);
    t.investigate.teleport("player", 15, 0);
    expect((game.store() as { x: number }).x).toBe(15);
    expect(t.proofEligible()).toBe(false);
    t.reset(7);
    expect(t.proofEligible()).toBe(true);
    expect(() => t.investigate.give("key", 1)).toThrow(/not supported/);
    expect(t.proofEligible()).toBe(false); // even a refused debug move taints
    unhook();
  });

  it("an engine loop bypass the adapter saw makes the page proof-ineligible for good", () => {
    let bypassed = false;
    const { t, unhook } = setup({ bypassed: () => bypassed });
    expect(t.proofEligible()).toBe(true);
    bypassed = true;
    expect(t.proofEligible()).toBe(false);
    t.reset(7);
    expect(t.proofEligible()).toBe(false);
    unhook();
  });

  it("frozen clones: checks and views cannot write the store; outputs are copies", () => {
    const { t, game, unhook } = setup();
    const view = frozenClone(game.store());
    expect(Object.isFrozen(view)).toBe(true);
    expect(() => {
      (view as { x: number }).x = 99;
    }).toThrow(TypeError);
    expect(() => frozenClone({ f: () => 1 })).toThrow(TypeError);
    const ownProto = frozenClone(JSON.parse('{"__proto__": {"x": 1}}'));
    expect(Object.getPrototypeOf(ownProto)).toBe(Object.prototype);

    t.time.step(2);
    const h = t.hash();
    const s = t.state();
    (s.sim as { x: number }).x = 500;
    s.held.push("left");
    const ents = t.entities();
    (ents[0] as { x: number }).x = 77;
    t.events(0).push({ f: 0, type: "fake" });
    t.textLog(0).push({ f: 0, until: 0, text: "fake", source: "dom" });
    expect(t.hash()).toBe(h);
    expect(t.entities()[0]?.x).toBe(0);
    expect(t.events(0)).toEqual([]);
    unhook();
  });

  it("only the capture pass renders: per tick through endFrame; fuzz steps never render", () => {
    const { t, counters, ctx, markers, unhook } = setup();
    // Fuzz-style stepping: random presses, no render.
    for (let i = 0; i < 20; i++) {
      t.input.tap(i % 2 ? "jump" : "right");
      t.time.step(3);
    }
    expect(counters.renders).toBe(0);

    t.reset(7);
    play(t);
    const route = t.input.route();
    t.reset(route.seed);
    expect(t.textLog(0)).toEqual([]);
    t.input.loadRoute(route, { capture: true });
    expect(counters.renders).toBe(1); // frame 0
    t.time.step(route.endFrame);
    expect(counters.renders).toBe(route.endFrame + 1);
    expect(markers.at(-1)).toBe(route.endFrame);
    expect(t.textBounds()[0]).toMatchObject({
      text: "x=20",
      x: 10,
      y: 12,
      w: 24,
      h: 10,
      clipped: false,
    });
    // The window is closed: further steps do not render.
    t.time.step(10);
    expect(counters.renders).toBe(route.endFrame + 1);

    const log = t.textLog(0).map((e) => TextEntry.parse(e));
    expect(log.length).toBe(new Set(ctx.drawn).size); // one run per distinct text (x=0 spans frames 0-3)
    expect(log[0]).toMatchObject({ f: 0, until: 3, text: "x=0", source: "canvas" });
    expect(log.at(-1)).toMatchObject({ text: "x=20", until: route.endFrame });
    unhook();
  });

  it("render never changes a hash: capture replay and plain replay agree; a writing renderer throws", () => {
    const a = setup();
    play(a.t);
    const route = a.t.input.route();
    a.t.reset(route.seed);
    a.t.input.loadRoute(route, { capture: true });
    a.t.time.step(route.endFrame);
    expect(a.counters.renders).toBe(route.endFrame + 1);
    const captured = a.t.hashes();
    const capturedHash = a.t.hash();
    a.unhook();

    const b = setup();
    b.t.reset(route.seed);
    b.t.input.loadRoute(route); // a hash replay: no capture, so no renders
    b.t.time.step(route.endFrame);
    expect(b.counters.renders).toBe(0);
    expect(b.t.hashes()).toEqual(captured);
    expect(b.t.hash()).toBe(capturedHash);
    b.t.render();
    b.t.render();
    expect(b.t.hash()).toBe(capturedHash);
    b.unhook();

    const bad = setup({ renderMutates: true });
    bad.t.render();
    expect(() => bad.t.render()).toThrow(/render changed the sim state/);
    bad.unhook();
  });

  it("loadRoute guards: fresh reset, matching seed, game.json actions only", () => {
    const { t, unhook } = setup();
    play(t);
    const route = t.input.route();
    expect(() => t.input.loadRoute(route)).toThrow(/fresh reset/);
    t.reset(8);
    expect(() => t.input.loadRoute(route)).toThrow(/seed 7/);
    t.reset(7);
    expect(() => t.input.loadRoute({ ...route, events: [{ f: 1, a: "fly", d: true }] })).toThrow(
      /not a game.json action/,
    );
    unhook();
  });

  it("a plain loadRoute (rewind, hash replay, recheck) never renders", () => {
    const { t, counters, markers, unhook } = setup();
    play(t);
    const route = t.input.route();
    t.reset(7);
    t.input.loadRoute(route);
    expect(t.capturing()).toBe(false);
    t.time.step(route.endFrame);
    expect(counters.renders).toBe(0);
    expect(markers).toEqual([]);
    expect(t.state().won).toBe(true);
    // A rewind: replay a prefix of the route, still without rendering.
    t.reset(7);
    t.input.loadRoute({
      ...route,
      endFrame: 10,
      events: route.events.filter((e) => e.f < 10),
      checkpoints: [],
    });
    t.time.step(10);
    expect(counters.renders).toBe(0);
    t.reset(7);
    expect(() =>
      t.input.loadRoute({ ...route, events: [{ f: route.endFrame, a: "right", d: true }] }),
    ).toThrow(/before endFrame/);
    unhook();
  });

  it("lose and the sim RNG guard", () => {
    const { t, game, unhook } = setup();
    t.input.hold(["left"], 6);
    expect(t.state().lost).toBe(true);
    expect(t.lose.check()).toBe(true);
    expect(t.win.check()).toBe(false);
    expect(t.events(0).map((e) => e.type)).toEqual(["lose"]);
    expect(() => game.view.rng.next()).toThrow(/sim RNG/);
    expect(() => game.emit("pickup")).toThrow(/inside update/);
    expect(typeof game.cosmetic.next()).toBe("number");
    unhook();
  });
});
