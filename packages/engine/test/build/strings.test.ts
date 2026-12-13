import { StringsReport } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { extractStrings, MAX_STRINGS, readsLikeProse } from "../../src/build/strings";
import { mapOf } from "./helpers";

const KEY = "c".repeat(64);

async function extract(files: Record<string, string>) {
  const { map, diagnostics } = await mapOf(files);
  expect(diagnostics).toEqual([]);
  const r = extractStrings(map, KEY);
  expect(StringsReport.safeParse(r).success).toBe(true);
  return r;
}

const brief = (r: StringsReport) =>
  r.strings.map(
    (s) => `${s.path}:${s.line}:${s.col} ${s.kind}${s.context ? `<${s.context}>` : ""} ${s.text}`,
  );

describe("strings.extract", () => {
  it("keeps prose, sink arguments and src/text/**; ids in (path, line, col) order", async () => {
    const r = await extract({
      "src/text/strings.ts": [
        "export const TEXT = {",
        '  title: "Box Goal",',
        '  hint: "go",',
        "};",
      ].join("\n"),
      "src/render/hud.ts": [
        "declare const ctx: { fillText(t: string, x: number, y: number): void };",
        "declare const scene: { add: { text(x: number, y: number, t: string): unknown } };",
        "declare const label: { text: string };",
        "declare const ce: { ui: { text(id: string, t: string): void } };",
        "export function hud(score: number): void {",
        "  ctx.fillText(`Score: $" + "{score} pts`, 0, 0);",
        '  scene.add.text(0, 0, "ok");',
        '  label.text = "go";',
        '  ce.ui.text("score", "Lives left");',
        '  const mode = "playing";',
        '  if (mode === "playing") console.log("The Copper Heron waves at you");',
        "}",
      ].join("\n"),
    });
    expect(brief(r)).toEqual([
      "src/render/hud.ts:6:16 template-static<fillText> Score: {} pts",
      "src/render/hud.ts:7:24 literal<add.text> ok",
      "src/render/hud.ts:8:16 literal<text> go",
      "src/render/hud.ts:9:23 literal<ce.ui.text> Lives left",
      "src/render/hud.ts:11:39 literal The Copper Heron waves at you",
      "src/text/strings.ts:2:10 literal Box Goal",
      "src/text/strings.ts:3:9 literal go",
    ]);
    expect(r.strings.map((s) => s.id)).toEqual(["s-1", "s-2", "s-3", "s-4", "s-5", "s-6", "s-7"]);
    expect(r.key).toBe(KEY);
    expect(r.truncated).toBe(false);
  });

  it("drops specifiers, types, keys, ce.world arguments, action ids, asset paths, URLs and 1-char strings", async () => {
    const r = await extract({
      "src/game/sim.ts": [
        'import { ce } from "../ce/index";',
        'import hero from "../../assets/hero.png";',
        'type Mood = "Very Happy" | "Quite Sad";',
        'export const m: Mood = "Very Happy";',
        'const o = { "Big Key": 1 } as Record<string, number>;',
        'o["Another Key"] = 2;',
        'ce.world.name("Copper Heron");',
        'export const act = "move-right";',
        'export const keyed = "assets/sprites/hero.png";',
        'export const url = "https://example.com/a b";',
        'export const one = "A";',
        "export { hero };",
      ].join("\n"),
    });
    // "Very Happy" as a value reads like prose; the URL with a space is kept as text (the lint flags it).
    expect(brief(r)).toEqual([
      "src/game/sim.ts:4:24 literal Very Happy",
      "src/game/sim.ts:10:20 literal https://example.com/a b",
    ]);
  });

  it("Pixi-style options objects are sinks, and a capitalised single word is kept", async () => {
    const r = await extract({
      "src/render/view.ts": [
        "declare class Text { constructor(o: { text: string }) }",
        'export const t = new Text({ text: "ok" });',
        'export const name = "Tamsin";',
        'export const id = "PlayerState";',
        'export const c = "#ff00aa";',
      ].join("\n"),
    });
    expect(brief(r)).toEqual([
      "src/render/view.ts:2:35 literal<new Text> ok",
      "src/render/view.ts:3:21 literal Tamsin",
    ]);
  });

  it("never reads src/ce/** and caps the report at 5000 strings", async () => {
    const kitOnly = await extract({});
    expect(kitOnly.strings.filter((s) => s.path.startsWith("src/ce/"))).toEqual([]);
    const many = Array.from({ length: MAX_STRINGS + 3 }, (_, i) => `"Line number ${i}",`).join(
      "\n",
    );
    const r = await extract({ "src/text/many.ts": `export const L = [\n${many}\n];\n` });
    expect(r.strings).toHaveLength(MAX_STRINGS);
    expect(r.truncated).toBe(true);
    expect(r.strings.at(-1)?.id).toBe(`s-${MAX_STRINGS}`);
  });

  it("prose: words or a capitalised word; not ids, constants or camelCase", () => {
    for (const t of ["Game over", "Hello!", "Tamsin", "press space to start", "O’Brien"]) {
      expect(readsLikeProse(t), t).toBe(true);
    }
    for (const t of [
      "jump",
      "move-right",
      "SCORE_MAX",
      "playerState",
      "PlayerState",
      "#ff0",
      "42",
    ]) {
      expect(readsLikeProse(t), t).toBe(false);
    }
  });
});
