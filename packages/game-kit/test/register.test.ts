// register.ts + bootGame in a test build, on the real globalThis (this file owns its worker's globals).
import type { CeTestV1 } from "@ce/contracts";
import { describe, expect, it, vi } from "vitest";
import { CONTROLS, type ToyStore } from "./fixtures/toy-game";

type G = { __CE_MODE__?: string; __CE_TEST__?: CeTestV1; __CE_REGISTER__?: () => unknown };
const g = globalThis as unknown as G;

const toyDef = (index: typeof import("../src/runtime/index")) =>
  index.defineGame<ToyStore>({
    init: (rng) => ({ x: 0, coins: [rng.int(0, 9)], jumps: 0, flags: {}, big: "" }),
    update(s, input) {
      if (input.isDown("right")) s.x += 1;
      // The `ce` facade works inside update.
      s.coins.push(index.ce.rng.int(0, 3));
      if (s.x === 3) index.ce.events.emit("pickup", { x: s.x });
    },
  });

describe("register.ts and bootGame (test build)", () => {
  it("does nothing in a play build", async () => {
    vi.resetModules();
    g.__CE_MODE__ = "play";
    await import("../src/runtime/register");
    const game = await import("../src/runtime/game");
    expect(game.takeBridgeLink()).toBeUndefined();
  });

  it("refuses a test build without the bridge", async () => {
    vi.resetModules();
    g.__CE_MODE__ = "test";
    await expect(import("../src/runtime/register")).rejects.toThrow(/without ce-bridge.js/);
  });

  it("takes the single-use registration before bot code and boots a paused, silent, steppable game", async () => {
    vi.resetModules();
    g.__CE_MODE__ = "test";
    const bridge = await import("../src/runtime/bridge");
    bridge.installBridge(globalThis, { marker: () => {}, canvasPrototypes: [] });
    await import("../src/runtime/register"); // ce:entry's first import
    // Bot code that tries to register later is refused.
    expect(() => g.__CE_REGISTER__?.()).toThrow(/single-use/);

    const index = await import("../src/runtime/index");
    const boot = await import("../src/runtime/boot");
    const api = g.__CE_TEST__ as CeTestV1;
    expect(api.ready()).toBe(false);
    const rendered: number[] = [];
    let bootArg: unknown;
    let rafs = 0;
    const host = {
      requestAnimationFrame: () => ++rafs,
      cancelAnimationFrame: () => {},
      addEventListener: vi.fn(),
    };
    const def = toyDef(index);
    expect(() => toyDef(index)).toThrow(/once per game/);
    expect(boot.takeDefinedGame()).toBe(def);
    expect(boot.takeDefinedGame()).toBeUndefined();
    const game = await boot.bootGame({
      def,
      checks: { winCheck: (s) => s.x >= 10 },
      controls: CONTROLS,
      adapter: {
        boot: async (_def, g) => {
          bootArg = g;
          await Promise.resolve();
        },
        render: () => {
          rendered.push(index.ce.time.frame());
        },
      },
      host,
      audio: {
        destination: {},
        createBuffer: () => {
          throw new Error("test builds are silent");
        },
        createBufferSource: () => {
          throw new Error("test builds are silent");
        },
        createGain: () => {
          throw new Error("test builds are silent");
        },
      },
    });
    expect(api.ready()).toBe(true);
    expect(rafs).toBe(0); // test builds run no rAF driver: nothing redraws behind the tester's back
    expect(rendered).toEqual([]);
    // Bot code only ever holds the frozen view: no hasher, checkpoints, readiness, driver, loop or input internals.
    expect(bootArg).toBe(game);
    expect(Object.isFrozen(game)).toBe(true);
    for (const k of [
      "setHasher",
      "attachTester",
      "checkpoints",
      "setReady",
      "setDriverRender",
      "loop",
      "input",
      "reset",
      "render",
      "investigate",
      "hashedState",
    ]) {
      expect(k in game, k).toBe(false);
    }
    expect(() => {
      (game as unknown as { setHasher: unknown }).setHasher = () => "0".repeat(16);
    }).toThrow(TypeError);
    // The kit-internal hooks are single-use and already consumed.
    const internals = await import("../src/runtime/game");
    expect(internals.takeBridgeLink()).toBeUndefined();
    expect(() => internals.activate(game)).toThrow(/already active/);
    expect(host.addEventListener).not.toHaveBeenCalled(); // no live input in test builds
    index.ce.sound.zzfx(1, 0, 220); // muted: no audio calls

    api.reset(42);
    api.input.hold(["right"], 10);
    expect(api.state()).toMatchObject({ frame: 10, seed: 42, won: true });
    expect(api.events(0).map((e) => e.type)).toEqual(["pickup", "win"]);
    const hs = api.hashes();
    expect(hs).toHaveLength(1);
    expect(hs[0]?.h).toMatch(/^[0-9a-f]{16}$/);
    expect(hs[0]?.h).not.toBe("0".repeat(16));
    expect(index.ce.time.frame()).toBe(10);
    expect(() => index.ce.rng.next()).toThrow(/sim RNG/);
    await expect(index.ce.assets.image(new Uint8Array([1]), "image/png")).rejects.toThrow(
      /before frame 0/,
    );
    await expect(
      boot.bootGame({
        def,
        checks: { winCheck: () => false },
        controls: CONTROLS,
        adapter: { boot: () => {} },
      }),
    ).rejects.toThrow(/once per page/);
  });

  it("a boot after bot code stole the bridge link fails loudly", async () => {
    vi.resetModules();
    g.__CE_MODE__ = "test";
    const internals = await import("../src/runtime/game");
    internals.setBridgeLink({ attach: () => {} });
    expect(() => internals.setBridgeLink({ attach: () => {} })).toThrow(/already set/);
    internals.takeBridgeLink(); // the theft
    const index = await import("../src/runtime/index");
    const boot = await import("../src/runtime/boot");
    await expect(
      boot.bootGame({
        def: toyDef(index),
        checks: { winCheck: () => false },
        controls: CONTROLS,
        adapter: { boot: () => {} },
      }),
    ).rejects.toThrow(/register.ts did not run/);
  });

  it("a boot after bot code activated its own game fails loudly", async () => {
    vi.resetModules();
    g.__CE_MODE__ = "play";
    const internals = await import("../src/runtime/game");
    const fake = internals.createGame({
      def: { init: () => ({}), update: () => {} },
      checks: { winCheck: () => false },
      controls: CONTROLS,
    });
    internals.activate(fake.view);
    const index = await import("../src/runtime/index");
    const boot = await import("../src/runtime/boot");
    await expect(
      boot.bootGame({
        def: toyDef(index),
        checks: { winCheck: () => false },
        controls: CONTROLS,
        adapter: { boot: () => {} },
      }),
    ).rejects.toThrow(/already active/);
  });
});
