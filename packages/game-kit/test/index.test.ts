// bootGame in a play build: live rAF loop, recordable keyboard/pointer input, sound on, assets before frame 0.

import type { ActionMap } from "@ce/contracts";
import { describe, expect, it, vi } from "vitest";
import { CONTROLS as TOY_CONTROLS, type ToyStore } from "./fixtures/toy-game";

const CONTROLS: ActionMap = {
  ...TOY_CONTROLS,
  actions: TOY_CONTROLS.actions.map((a) =>
    a.id === "jump" ? { ...a, mouse: ["left" as const] } : a,
  ),
};

(globalThis as { __CE_MODE__?: string }).__CE_MODE__ = "play";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

function fakeHost() {
  const listeners = new Map<string, (e: never) => void>();
  let cb: ((t: number) => void) | undefined;
  return {
    host: {
      requestAnimationFrame: (f: (t: number) => void) => {
        cb = f;
        return 1;
      },
      cancelAnimationFrame: () => {},
      addEventListener: (type: string, fn: (e: never) => void) => listeners.set(type, fn),
    },
    frame: (t: number) => cb?.(t),
    fire: (type: string, e: unknown) => listeners.get(type)?.(e as never),
  };
}

function fakeAudio() {
  const played: number[] = [];
  return {
    played,
    audio: {
      destination: {},
      createBuffer: (_c: number, length: number) => {
        played.push(length);
        return { getChannelData: () => new Float32Array(length) };
      },
      createBufferSource: () => ({ buffer: null as unknown, connect: () => ({}), start: () => {} }),
      createGain: () => ({ gain: { value: 0 }, connect: () => ({}) }),
    },
  };
}

describe("bootGame (play build)", () => {
  it("runs live: assets settle before frame 0, keys go through the recorder, sound plays", async () => {
    vi.resetModules();
    const index = await import("../src/runtime/index");
    const boot = await import("../src/runtime/boot");
    const h = fakeHost();
    const a = fakeAudio();
    const credits = vi.fn();
    let image: unknown;
    const decoded: string[] = [];
    const bootP = boot.bootGame<ToyStore>({
      def: index.defineGame<ToyStore>({
        init: () => ({ x: 0, coins: [], jumps: 0, flags: {}, big: "" }),
        update(s, input) {
          if (input.isDown("right")) s.x += 1;
          if (input.pressed("jump")) s.jumps += 1;
        },
      }),
      checks: { winCheck: () => false },
      controls: CONTROLS,
      adapter: {
        boot: () => {
          void index.ce.assets.image(PNG, "image/png").then((i) => {
            image = i;
          });
        },
        render: () => index.ce.ui.text("hud", `x=${index.ce.time.frame()}`),
      },
      host: h.host,
      audio: a.audio,
      assets: {
        decodeImage: async (_b, mime) => {
          await new Promise((r) => setTimeout(r, 5));
          decoded.push(mime);
          return { bitmap: true };
        },
        decodeAudio: async () => ({}),
        loadFont: async () => {},
      },
      showCredits: credits,
    });
    const game = await bootP;
    expect(decoded).toEqual(["image/png"]);
    expect(image).toEqual({ bitmap: true });
    expect(Object.isFrozen(game)).toBe(true);
    for (const k of ["loop", "input", "setReady", "reset", "attachTester", "render"]) {
      expect(k in game).toBe(false);
    }

    h.frame(0);
    h.fire("keydown", { code: "ArrowRight", preventDefault: () => {} });
    h.frame(50); // 3 ticks
    h.fire("keydown", { code: "ArrowRight", repeat: true }); // auto-repeat ignored
    h.fire("pointerdown", { button: 0 }); // mouse left → jump
    h.frame(100);
    h.fire("pointerup", { button: 0 });
    h.fire("keyup", { code: "ArrowRight" });
    h.frame(150);
    expect(game.frame()).toBe(9); // the live loop runs unpaused
    // right held over frames 0-5 (released at 6), one jump edge at frame 3
    expect(game.store()).toMatchObject({ x: 6, jumps: 1 });
    h.fire("keydown", { code: "ArrowLeft" });
    h.fire("blur", {}); // drops the pending press
    h.frame(200);
    expect(game.store()).toMatchObject({ x: 6 });

    index.ce.sound.zzfx(1, 0, 440, 0, 0.01, 0.01);
    expect(a.played).toHaveLength(1);
    index.ce.credits.show();
    expect(credits).toHaveBeenCalledOnce();
    index.ce.ui.clear("hud");
    expect(index.ce.world.slugs()).toEqual([]);
    await expect(index.ce.assets.font(PNG, "Late")).rejects.toThrow(/before frame 0/);
  });

  it("a failing asset fails the boot; facades refuse before boot", async () => {
    vi.resetModules();
    const index = await import("../src/runtime/index");
    const boot = await import("../src/runtime/boot");
    expect(() => index.ce.time.frame()).toThrow(/no game is running/);
    expect(() => index.ce.sound.zzfx()).toThrow(/once bootGame has started/);
    expect(() => index.defineGame({} as never)).toThrow(/init/);
    await expect(
      boot.bootGame<ToyStore>({
        def: index.defineGame<ToyStore>({
          init: () => ({ x: 0, coins: [], jumps: 0, flags: {}, big: "" }),
          update: () => {},
        }),
        checks: { winCheck: () => false },
        controls: CONTROLS,
        adapter: {
          boot: () => {
            index.ce.assets.image(PNG, "image/png").catch(() => {});
          },
        },
      }),
    ).rejects.toThrow(/no image decoder/);
  });
});
