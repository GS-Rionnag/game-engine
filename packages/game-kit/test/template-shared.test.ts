// The shared starter template, headless: the sim, its rules and the tester, with no engine and no canvas.
import { describe, expect, it } from "vitest";
import { createGame } from "../src/runtime/game";
import { stateHash } from "../src/runtime/hash";
import { createTester } from "../src/runtime/tester";
import { ASSETS } from "../templates/shared/src/assets/manifest";
import { won } from "../templates/shared/src/game/rules";
import { entities, FIELD, hud, init, type Sim, update } from "../templates/shared/src/game/sim";
import { STRINGS } from "../templates/shared/src/text/strings";
import { STARTER_CONTROLS } from "./fixtures/starter";

function starter(seed = 1) {
  const game = createGame<Sim>({
    def: { init, update, entities, hud },
    checks: { winCheck: won },
    controls: STARTER_CONTROLS,
    seed,
  });
  game.setReady(true);
  const t = createTester(game, { hasher: stateHash, marker: undefined });
  return { game, t };
}

/** Steer the box onto the goal: line up vertically, then run right. */
function playToGoal(t: ReturnType<typeof starter>["t"]) {
  const s = () => t.state().sim as Sim;
  for (let guard = 0; guard < 20 && !t.win.check(); guard++) {
    const { box, goal } = s();
    const dy = goal.y - box.y;
    if (Math.abs(dy) >= 4) t.input.hold([dy > 0 ? "down" : "up"], Math.floor(Math.abs(dy) / 4));
    else t.input.hold(["right"], 60);
  }
}

describe("shared template (headless)", () => {
  it("the starter route wins and replays to the same hash; the control run doesn't win", () => {
    const { game, t } = starter(7);
    t.reset(7);
    playToGoal(t);
    expect(t.win.check()).toBe(true);
    expect(game.won()).toBe(true);
    const route = t.input.route();
    expect(route.won).toBe(true);
    expect(t.events(0).map((e) => e.type)).toEqual(["goal", "win"]);
    const endSim = t.state().sim;

    const replay = () => {
      t.reset(route.seed);
      t.input.loadRoute(route);
      t.time.step(route.endFrame);
      return { hash: t.hash(), checkpoints: t.hashes() };
    };
    const a = replay();
    expect(t.win.check()).toBe(true);
    expect(t.state().sim).toEqual(endSim);
    expect(a.checkpoints).toEqual(route.checkpoints);
    expect(replay()).toEqual(a);

    // Control: the same number of frames with no input never reaches the goal.
    t.reset(route.seed);
    t.time.step(route.endFrame);
    expect(t.win.check()).toBe(false);
    expect((t.state().sim as Sim).steps).toBe(0);
    // Wandering the wrong way doesn't either.
    t.reset(route.seed);
    t.input.hold(["left", "up"], 200);
    expect(t.win.check()).toBe(false);
  });

  it("the sim stays plain JSON in the field, and the rest of the template is data", () => {
    const { t } = starter(3);
    t.reset(3);
    t.input.hold(["right", "down"], 240);
    const sim = t.state().sim as Sim;
    expect(sim.box.x + sim.box.w).toBeLessThanOrEqual(FIELD.width);
    expect(sim.box.y + sim.box.h).toBeLessThanOrEqual(FIELD.height);
    expect(t.entities().map((e) => e.id)).toEqual(["player", "goal"]);
    expect(t.state().hud).toMatchObject({ steps: sim.steps });
    expect(STRINGS.title).toBe("Box Goal");
    expect(ASSETS).toEqual({});
  });

  it("the goal position comes from the seed", () => {
    const ys = new Set(
      [1, 2, 3, 4, 5, 6].map((seed) => (starter(seed).game.store() as Sim).goal.y),
    );
    expect(ys.size).toBeGreaterThan(1);
  });
});
