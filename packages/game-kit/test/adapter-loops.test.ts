// The Phaser, Pixi and Three adapters against engine stand-ins (test/fakes, the Vitest aliases): after boot, every
// engine loop entry game code could reach through the raw engine objects is a no-op that taints the page, and
// Phaser's scenes (tweens, timers, animations) advance with the fixed delta on every tick, physics or not.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Adapter } from "../src/runtime/boot";
import type { CeGame, GameDef, JsonObject } from "../src/runtime/game";

// A computed specifier keeps tsc out of the engine adapters (their engine types are not repo dependencies).
const load = (name: string): Promise<Record<string, (o: unknown) => Adapter>> =>
  import(/* @vite-ignore */ `../adapters/${name}.ts`);

const VIEWPORT = { width: 640, height: 360 };
const CONTROLS = { pointer: false, actions: [] };
const fakeGame = (frame = 0) =>
  ({ frame: () => frame, seed: () => 1, store: () => ({}) }) as unknown as CeGame;

/** Boots `adapter` and returns the engine handle `view.scene.create` received. */
async function boot(adapter: Adapter, game = fakeGame()): Promise<Record<string, unknown>> {
  let engine: unknown;
  const def: GameDef<JsonObject> = {
    init: () => ({}),
    update: () => {},
    view: {
      scene: {
        create: (e) => {
          engine = e;
        },
        draw: () => {},
      },
    },
  };
  await adapter.boot(def, game);
  return engine as Record<string, unknown>;
}

type Fn = (...a: unknown[]) => unknown;
const call = (o: unknown, path: string): void => {
  const parts = path.split(".");
  const name = parts.pop() as string;
  let t = o as Record<string, unknown>;
  for (const p of parts) t = t[p] as Record<string, unknown>;
  (t[name] as Fn).call(t, () => {});
};

beforeEach(() => {
  vi.resetModules(); // fresh engine stand-ins: the traps lock their methods for good
});

describe("Phaser adapter", () => {
  const make = async (physics = "none") =>
    (await load("phaser")).phaserAdapter?.({
      game: { engine: "phaser", physics, viewport: VIEWPORT, controls: CONTROLS },
      parent: {},
    }) as Adapter;

  it.each([
    "game.loop.wake",
    "game.loop.start",
    "game.loop.step",
    "game.loop.stepLimitFPS",
    "game.loop.raf.start",
    "game.step",
    "game.headlessStep",
  ])("%s after boot is a no-op that taints the page", async (path) => {
    const a = await make();
    const scene = await boot(a);
    const loop = (scene.game as { loop: { running: boolean } }).loop;
    expect(loop.running).toBe(false); // slept by the adapter
    expect(a.bypassed?.()).toBe(false);
    call(scene, path);
    expect(loop.running).toBe(false);
    expect(a.bypassed?.()).toBe(true);
  });

  it.each(["none", "arcade"])(
    "steps the scenes with the fixed delta every tick (physics %s)",
    async (physics) => {
      const a = await make(physics);
      const scene = await boot(a, fakeGame(30));
      a.step?.();
      a.step?.();
      expect((scene.game as { updates: [number, number][] }).updates).toEqual([
        [500, 1000 / 60],
        [500, 1000 / 60],
      ]);
      expect(a.bypassed?.()).toBe(false);
    },
  );
});

describe("Pixi adapter", () => {
  const make = async () =>
    (await load("pixi")).pixiAdapter?.({
      game: { engine: "pixi", viewport: VIEWPORT, controls: CONTROLS },
      mount: () => {},
    }) as Adapter;

  it("leaves every ticker stopped after boot", async () => {
    const a = await make();
    const app = await boot(a);
    const { Ticker } = await import("./fakes/pixi");
    expect(Ticker.shared.started).toBe(false);
    expect(Ticker.system.started).toBe(false);
    expect((app.ticker as { started: boolean }).started).toBe(false);
    expect(a.bypassed?.()).toBe(false);
  });

  it.each([
    ["app.start", (app: Record<string, unknown>) => call(app, "start")],
    ["app.ticker.start", (app: Record<string, unknown>) => call(app, "ticker.start")],
    ["Ticker.shared.start", async () => (await import("./fakes/pixi")).Ticker.shared.start()],
    ["Ticker.system.start", async () => (await import("./fakes/pixi")).Ticker.system.start()],
    ["new Ticker().start", async () => new (await import("./fakes/pixi")).Ticker().start()],
  ] as const)("%s after boot is a no-op that taints the page", async (_name, run) => {
    const a = await make();
    const app = await boot(a);
    await run(app);
    const { Ticker } = await import("./fakes/pixi");
    expect(Ticker.shared.started || (app.ticker as { started: boolean }).started).toBe(false);
    expect(a.bypassed?.()).toBe(true);
  });
});

describe("Three adapter", () => {
  const make = async () =>
    (await load("three")).threeAdapter?.({
      game: { engine: "three", viewport: VIEWPORT, controls: CONTROLS },
      mount: () => {},
    }) as Adapter;

  it.each(["renderer.setAnimationLoop", "renderer.xr.setAnimationLoop"])(
    "%s after boot is a no-op that taints the page",
    async (path) => {
      const a = await make();
      const stage = await boot(a);
      expect(a.bypassed?.()).toBe(false);
      call(stage, path);
      expect((stage.renderer as { loop: unknown }).loop).toBeNull();
      expect(a.bypassed?.()).toBe(true);
    },
  );
});
