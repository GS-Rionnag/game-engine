// The Canvas template + adapter in a test build, on the real globalThis (this file owns its worker's globals):
// the bridge, register.ts, the bot's main.ts and the kit's `start` in `ce:entry` order, drawing on a fake 2D context.
import type { CeTestV1, Route } from "@ce/contracts";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { LoadRouteOptions } from "../src/runtime/tester";
import { won } from "../templates/shared/src/game/rules";
import type { Sim } from "../templates/shared/src/game/sim";
import { STARTER_CONTROLS } from "./fixtures/starter";

type G = { __CE_MODE__?: string; __CE_TEST__?: CeTestV1 };
const g = globalThis as unknown as G;

/** A fake CanvasRenderingContext2D: records every draw call; its prototype gets the bridge's text hook. */
class Fake2D {
  canvas = { width: 640, height: 360 };
  fillStyle = "";
  strokeStyle = "";
  font = "";
  textBaseline = "";
  calls: string[] = [];
  fillText(text: string, _x: number, _y: number): void {
    this.calls.push(`text:${text}`);
  }
  strokeText(text: string, _x: number, _y: number): void {
    this.calls.push(`stroke:${text}`);
  }
  measureText(text: string) {
    return { width: text.length * 8, actualBoundingBoxAscent: 12, actualBoundingBoxDescent: 4 };
  }
  clearRect(): void {
    this.calls.push("clear");
  }
  fillRect(): void {
    this.calls.push("rect");
  }
  strokeRect(): void {
    this.calls.push("outline");
  }
  save(): void {}
  restore(): void {}
  setTransform(): void {}
}

const GAME = {
  engine: "canvas",
  physics: "none",
  viewport: { width: 640, height: 360 },
  controls: STARTER_CONTROLS,
};

type Api = CeTestV1 & { input: { loadRoute(r: Route, o?: LoadRouteOptions): void } };

/** Boots the template exactly as `ce:entry` does: register, main, then the adapter's start. Once per file: the
 * bridge's globals are non-configurable. */
async function bootTemplate() {
  vi.resetModules();
  g.__CE_MODE__ = "test";
  const bridge = await import("../src/runtime/bridge");
  bridge.installBridge(globalThis, { marker: () => {}, canvasPrototypes: [Fake2D.prototype] });
  await import("../src/runtime/register");
  await import("../templates/canvas/src/main");
  const adapter = await import("../adapters/canvas");
  const ctx = new Fake2D();
  await adapter.start(
    GAME,
    { winCheck: won as (s: unknown) => boolean },
    {
      context: () => ctx as unknown as CanvasRenderingContext2D,
    },
  );
  return { api: g.__CE_TEST__ as Api, ctx, adapter };
}

/** Steer the box onto the goal through the tester: line up, then run right. */
function playToGoal(api: Api): Route {
  for (let guard = 0; guard < 20 && !api.win.check(); guard++) {
    const { box, goal } = api.state().sim as Sim;
    const dy = goal.y - box.y;
    if (Math.abs(dy) >= 4) api.input.hold([dy > 0 ? "down" : "up"], Math.floor(Math.abs(dy) / 4));
    else api.input.hold(["right"], 60);
  }
  return api.input.route();
}

function stepTo(api: Api, end: number): void {
  while (api.time.frame() < end) api.time.step(Math.min(600, end - api.time.frame()));
}

let booted: Awaited<ReturnType<typeof bootTemplate>>;
beforeAll(async () => {
  booted = await bootTemplate();
});

describe("Canvas template + adapter (test build)", () => {
  it("the kit boots the game main.ts defined; fuzz-style steps never draw", async () => {
    const { api, ctx } = booted;
    ctx.calls.length = 0;
    expect(api.ready()).toBe(true);
    api.reset(5);
    const route = playToGoal(api);
    expect(route.won).toBe(true);
    expect(ctx.calls).toEqual([]); // no rAF driver in test builds, and steps/holds don't render
    expect(api.textLog(0)).toEqual([]);
    // Bot code has no way to boot: the public API is defineGame + ce only.
    const index = await import("../src/runtime/index");
    expect(Object.keys(index).sort()).toEqual(["ce", "defineGame"]);
  });

  it("HUD text drawn with fillText reaches the text log in a capture window, frame by frame", () => {
    const { api, ctx } = booted;
    ctx.calls.length = 0;
    api.reset(9);
    const route = playToGoal(api);

    api.reset(route.seed);
    api.input.loadRoute(route, { capture: true });
    stepTo(api, route.endFrame);
    expect(api.win.check()).toBe(true);

    const log = api.textLog(0).filter((e) => e.source === "canvas");
    const texts = new Set(log.map((e) => e.text));
    expect(texts).toContain("Box Goal");
    expect(texts).toContain("Steps: 0");
    expect(texts).toContain("Move the box to the goal with the arrow keys");
    expect(texts).toContain("Goal reached!");
    // Steps advance once per tick, so each count is its own run: sim-frame resolution.
    const steps = log.filter((e) => e.text.startsWith("Steps: "));
    expect(steps.length).toBeGreaterThan(20);
    const title = log.find((e) => e.text === "Box Goal");
    expect(title).toMatchObject({ f: 0 });
    expect(title?.until).toBeGreaterThanOrEqual(route.endFrame - 1);
    expect(ctx.calls.filter((c) => c === "clear").length).toBe(route.endFrame + 1);

    // A plain replay (no capture) draws nothing more.
    const drawn = ctx.calls.length;
    api.reset(route.seed);
    api.input.loadRoute(route);
    stepTo(api, route.endFrame);
    expect(ctx.calls.length).toBe(drawn);
  });

  it("refuses a game for another engine, and a page whose main.ts defined nothing", async () => {
    vi.resetModules();
    g.__CE_MODE__ = "play";
    const adapter = await import("../adapters/canvas");
    const env = { context: () => new Fake2D() as unknown as CanvasRenderingContext2D };
    await expect(
      adapter.start({ ...GAME, engine: "phaser" }, { winCheck: () => false }, env),
    ).rejects.toThrow(/cannot boot a phaser game/);
    await expect(adapter.start(GAME, { winCheck: () => false }, env)).rejects.toThrow(
      /must call defineGame/,
    );
  });

  it("render clears and draws the game's view; a game without a canvas view only clears", () => {
    return import("../adapters/canvas").then(({ canvasAdapter }) => {
      const ctx = new Fake2D();
      const a = canvasAdapter(ctx as unknown as CanvasRenderingContext2D, {
        width: 10,
        height: 10,
      });
      a.render?.(); // before boot: nothing
      expect(ctx.calls).toEqual([]);
      const store = { n: 1 };
      const view = { frame: () => 3, store: () => store } as never;
      a.boot({ init: () => store, update: () => {} }, view);
      a.render?.();
      expect(ctx.calls).toEqual(["clear"]);
      a.boot(
        {
          init: () => store,
          update: () => {},
          view: { canvas: (s, d) => d.ctx.fillText(`n=${s.n} f=${d.frame}`, 0, 0) },
        },
        view,
      );
      a.render?.();
      expect(ctx.calls).toEqual(["clear", "clear", "text:n=1 f=3"]);
      expect(a.bodies?.()).toEqual([]);
    });
  });
});
