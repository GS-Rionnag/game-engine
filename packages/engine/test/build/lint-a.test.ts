import { Diagnostic } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { lint } from "../../src/build/lint";
import { mapOf } from "./helpers";

async function lintOf(src: string, more: Record<string, string | Uint8Array> = {}) {
  const { map, diagnostics } = await mapOf({ "src/game/x.ts": src, ...more });
  expect(diagnostics).toEqual([]);
  const ds = lint(map);
  for (const d of ds) expect(Diagnostic.safeParse(d).success).toBe(true);
  return ds;
}

/** "rule@line:col" for each diagnostic in src/game/x.ts. */
async function hits(src: string): Promise<string[]> {
  return (await lintOf(src))
    .filter((d) => d.file === "src/game/x.ts")
    .map((d) => `${d.rule ?? d.code}@${d.line}:${d.col}`);
}

describe("lint A: network, cdn-url, eval, worker, nondeterminism", () => {
  it("passes the starter project and never lints src/ce/** (kit code)", async () => {
    const { map } = await mapOf({});
    expect(lint(map)).toEqual([]);
    const kit = await mapOf({});
    expect([...kit.map.keys()].some((k) => k.startsWith("src/ce/"))).toBe(true);
  });

  it("no-network: fetch, XHR, sockets, beacons, through window/globalThis too", async () => {
    expect(
      await hits(
        [
          'fetch("x");',
          "new XMLHttpRequest();",
          'new WebSocket("ws");',
          'window.fetch("y");',
          'globalThis["fetch"]("z");',
          'navigator.sendBeacon("u", "d");',
          "const f = fetch;",
          "export {};",
        ].join("\n"),
      ),
    ).toEqual([
      "no-network@1:1",
      "no-network@2:5",
      "no-network@3:5",
      "no-network@4:1",
      "no-network@5:1",
      "no-network@6:1",
      "no-network@7:11",
    ]);
  });

  it("does not flag names that only look alike: properties, declarations, other objects", async () => {
    const src = [
      "const api = { fetch: 1, random: 2 };",
      "api.fetch;",
      "export function setTimeoutLike(): number { return api.random; }",
      "class Net { fetch(): void {} }",
      "type T = typeof fetch;",
      "export const n: Net = new Net();",
    ].join("\n");
    expect(await hits(src)).toEqual([]);
  });

  it("no-cdn-url: http(s), ws and protocol-relative URLs in strings and templates", async () => {
    const src = [
      'export const a = "https://cdn.example.com/phaser.js";',
      "export const b = `//unpkg.com/x`;",
      "export const c = `wss://$" + "{1}/sock`;",
      'export const ok = "see https docs";',
    ].join("\n");
    expect(await hits(src)).toEqual(["no-cdn-url@1:18", "no-cdn-url@2:18", "no-cdn-url@3:18"]);
  });

  it("no-eval: eval, Function, .constructor(...) and computed dynamic import", async () => {
    const src = [
      'eval("1");',
      'new Function("return 1");',
      'Function("x");',
      'const g = (() => {}).constructor("return this");',
      "const m = 'mod';",
      "import(m);",
      'import("./ok");',
      "export { g };",
    ].join("\n");
    expect(await hits(src)).toEqual([
      "no-eval@1:1",
      "no-eval@2:1",
      "no-eval@3:1",
      "no-eval@4:11",
      "no-eval@6:1",
    ]);
  });

  it("no-worker: workers, service workers and worklets", async () => {
    const src = [
      'new Worker("w.js");',
      'new self.SharedWorker("s.js");',
      'navigator.serviceWorker.register("sw.js");',
      "declare const ctx: { audioWorklet: { addModule(u: string): void } };",
      'ctx.audioWorklet.addModule("p.js");',
      "export {};",
    ].join("\n");
    expect(await hits(src)).toEqual([
      "no-worker@1:5",
      "no-worker@2:5",
      "no-worker@3:1",
      "no-worker@5:1",
    ]);
  });

  it("no-nondeterminism: random, clocks, timers, rAF, crypto; new Date() but not new Date(0)", async () => {
    const src = [
      "Math.random();",
      "window.Math.random();",
      'Math["random"]();',
      "Date.now();",
      "performance.now();",
      "requestAnimationFrame(() => {});",
      "setTimeout(() => {}, 1);",
      "globalThis.setInterval(() => {}, 1);",
      "new Date();",
      "Date();",
      "new Date(0);",
      "crypto.getRandomValues(new Uint8Array(1));",
      "export {};",
    ].join("\n");
    expect(await hits(src)).toEqual([
      "no-nondeterminism@1:1",
      "no-nondeterminism@2:1",
      "no-nondeterminism@3:1",
      "no-nondeterminism@4:1",
      "no-nondeterminism@5:1",
      "no-nondeterminism@6:1",
      "no-nondeterminism@7:1",
      "no-nondeterminism@8:1",
      "no-nondeterminism@9:1",
      "no-nondeterminism@10:1",
      "no-nondeterminism@12:1",
    ]);
  });

  it("no-nondeterminism: engine loops (setAnimationLoop, Phaser loop, Pixi tickers) point to the kit's loop", async () => {
    const src = [
      "declare const r: any, scene: any, app: any, Ticker: any, timer: any;",
      "r.setAnimationLoop(() => {});",
      "scene.game.loop.wake();",
      "scene.game.loop.start(() => {});",
      "scene.game.step(0, 16);",
      "app.start();",
      "app.ticker.start();",
      "Ticker.shared.start();",
      "Ticker.system.start();",
      "timer.start();",
      "scene.start();",
      "r.render(scene, r);",
      "export {};",
    ].join("\n");
    expect(await hits(src)).toEqual(
      [2, 3, 4, 5, 6, 7, 8, 9].map((l) => `no-nondeterminism@${l}:1`),
    );
    const [three] = await lintOf(src.split("\n").slice(0, 2).join("\n"));
    expect(three?.message).toMatch(/usual three\.js loop.*view\.scene\.draw.*update/);
  });

  it("is evadable by design (plan risk 5): the CSP, not the lint, is the boundary", async () => {
    const src = [
      'const k = "ran" + "dom";',
      "export const r = (Math as never as Record<string, () => number>)[k]?.();",
    ].join("\n");
    expect(await hits(src)).toEqual([]);
  });

  it("reports contract diagnostics: source lint, the rule, the project file", async () => {
    const [d] = await lintOf("Math.random();\nexport {};\n");
    expect(d).toEqual({
      source: "lint",
      rule: "no-nondeterminism",
      severity: "error",
      file: "src/game/x.ts",
      line: 1,
      col: 1,
      message: expect.stringContaining("Math.random breaks replays"),
    });
  });
});
