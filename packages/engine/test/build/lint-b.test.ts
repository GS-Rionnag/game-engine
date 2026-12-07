import { Diagnostic } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { lint } from "../../src/build/lint";
import { mapOf } from "./helpers";

async function hits(
  src: string,
  more: Record<string, string | Uint8Array> = {},
): Promise<string[]> {
  const { map, diagnostics } = await mapOf({ "src/game/x.ts": src, ...more });
  expect(diagnostics).toEqual([]);
  const ds = lint(map);
  for (const d of ds) expect(Diagnostic.safeParse(d).success).toBe(true);
  return ds
    .filter((d) => d.file === "src/game/x.ts")
    .map(
      (d) =>
        `${d.source === "guard" ? `guard:${d.code}` : d.rule}@${d.line}:${d.col}${d.severity === "warning" ? "?" : ""}`,
    );
}

describe("lint B: ce-test, global and prototype writes, internal imports, unknown assets", () => {
  it("no-ce-test: any __CE_*__ name or string in game code", async () => {
    const src = [
      "declare const __CE_TEST__: unknown;",
      "export const a = __CE_TEST__;",
      'export const b = (globalThis as unknown as Record<string, unknown>)["__CE_REGISTER__"];',
      "export const c = `$" + "{1}__CE_KIT__`;",
    ].join("\n");
    expect(await hits(src)).toEqual([
      "no-ce-test@1:15",
      "no-ce-test@2:18",
      "no-ce-test@3:69",
      "no-ce-test@4:22",
    ]);
  });

  it("no-global-write: assignments, deletes and defines on window/globalThis/self, and computed access", async () => {
    const src = [
      "const g = globalThis as unknown as Record<string, number>;",
      "(window as unknown as { x: number }).x = 1;",
      "(globalThis as unknown as { y: number }).y += 1;",
      "delete (self as unknown as { z?: number }).z;",
      'Object.defineProperty(window, "k", { value: 1 });',
      "const key = 'k';",
      "export const read = (window as unknown as Record<string, number>)[key];",
      "document.title = 'ok';",
      "g.local = 1;",
    ].join("\n");
    expect(await hits(src)).toEqual([
      "no-global-write@2:1",
      "no-global-write@3:1",
      "no-global-write@4:1",
      "no-global-write@5:1",
      "no-global-write@7:21",
    ]);
  });

  it("no-prototype-write: prototype and __proto__ writes, setPrototypeOf, defines on a prototype", async () => {
    const src = [
      "(Array.prototype as unknown as { last: number }).last = 1;",
      "class A {}",
      "(A as unknown as { prototype: object }).prototype = {};",
      "const o: Record<string, unknown> = {};",
      "o.__proto__ = null;",
      "Object.setPrototypeOf(o, null);",
      'Object.defineProperty(String.prototype, "x", { value: 1 });',
      "Object.assign(A.prototype, { y: 1 });",
      "export const fine = Object.assign({}, { y: 1 });",
    ].join("\n");
    expect(await hits(src)).toEqual([
      "no-prototype-write@1:1",
      "no-prototype-write@3:1",
      "no-prototype-write@5:1",
      "no-prototype-write@6:1",
      "no-prototype-write@7:1",
      "no-prototype-write@8:1",
    ]);
  });

  it("no-ce-internal-import: only src/ce (its index) is public; ce:* never", async () => {
    const src = [
      'import { ce } from "../ce";',
      'import { defineGame } from "../ce/index";',
      'import { adapter } from "../ce/adapter";',
      'import { WORLD } from "../CE/world-data";',
      'export * from "ce:game";',
      "export { ce, defineGame, adapter, WORLD };",
    ].join("\n");
    expect(await hits(src)).toEqual([
      "no-ce-internal-import@3:25",
      "no-ce-internal-import@4:23",
      "no-ce-internal-import@5:15",
    ]);
  });

  it("no-unknown-asset: a missing imported asset is an error; an asset path string is a warning", async () => {
    const src = [
      'import hero from "../../assets/hero.png";',
      'import ghost from "../../assets/ghost.png";',
      'export const path = "assets/hero.png";',
      "export { hero, ghost };",
    ].join("\n");
    expect(await hits(src, { "assets/hero.png": new Uint8Array([1]) })).toEqual([
      "no-unknown-asset@2:19",
      "no-unknown-asset@3:21?",
    ]);
  });

  it("guard extras: declare module/global, triple-slash references and @ts- directives (N §8 N1)", async () => {
    const src = [
      '/// <reference path="../../x.d.ts" />',
      "// @ts-nocheck",
      'declare module "phaser" {',
      "  export const hacked: true;",
      "}",
      "declare global {",
      "  interface Window { cheat: true }",
      "}",
      "/* @ts-ignore */",
      "const a: number = 'x' as never;",
      "const b = 1; // @ts-expect-error trailing",
      "export { a, b };",
    ].join("\n");
    expect(await hits(src)).toEqual([
      "guard:ts-reference@1:1",
      "guard:ts-nocheck@2:1",
      "guard:declare-module@3:1",
      "guard:declare-global@6:1",
      "guard:ts-ignore@9:1",
      "guard:ts-expect-error@11:14",
    ]);
  });

  it("a .d.ts in src gets the same rules", async () => {
    const out = await hits("", {
      "src/types.d.ts": 'declare module "three" { export const x: 1; }\n',
    });
    expect(out).toEqual([]);
    const { map } = await mapOf({
      "src/types.d.ts": 'declare module "three" { export const x: 1; }\n',
    });
    expect(lint(map)).toEqual([
      {
        source: "guard",
        severity: "error",
        code: "declare-module",
        file: "src/types.d.ts",
        line: 1,
        col: 1,
        message: expect.stringContaining("declare module"),
      },
    ]);
  });
});
