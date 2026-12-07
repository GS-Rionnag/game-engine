import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatasetWorld } from "@ce/contracts";
import { loadDataset } from "@ce/world";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import {
  renderWorldModule,
  WORLD_MODULE_LIMITS,
  type WorldModuleEntity,
  worldModuleInput,
} from "../../src/build/world-module";

/** The synthetic mystery world (Lanternwick); never a real world's data. */
const FIXTURE = fileURLToPath(new URL("../fixtures/mystery-dataset", import.meta.url));
const RUNTIME_WORLD_DATA = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "game-kit",
  "src",
  "runtime",
  "world-data.ts",
);

let world: DatasetWorld;
beforeAll(async () => {
  world = (await loadDataset(FIXTURE)).world;
});

type World = {
  v: 1;
  entities: Record<string, { type: string; name: string; summary: string }>;
  relations: { from: string; type: string; to: string }[];
};

/** Transpile the module and evaluate it: what a game bundle would see. */
async function evaluate(text: string): Promise<Record<string, unknown>> {
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
}

const ent = (slug: string, over: Partial<WorldModuleEntity> = {}): WorldModuleEntity => ({
  slug,
  type: "character",
  name: `Name ${slug}`,
  summary: "",
  ...over,
});

describe("renderWorldModule", () => {
  it("declares exactly the runtime's world-data interfaces", () => {
    const runtime = readFileSync(RUNTIME_WORLD_DATA, "utf8");
    const block = (s: string) =>
      s.slice(s.search(/^export interface WorldEntity/m), s.search(/^export const WORLD/m));
    const out = renderWorldModule({ entities: [], relations: [] }).text;
    expect(block(out)).toBe(block(runtime));
    expect(out).toContain("export const WORLD = {\n  v: 1,\n  entities: {},\n  relations: [],\n}");
  });

  it("renders the synthetic world's picks with the relations among them, in a stable order", async () => {
    const picks = [
      "wren-ostle-character",
      "vell-house-landmark",
      "canal-district-location",
      "ansel-vell-character",
      "no-such-slug",
    ];
    const input = worldModuleInput(world, picks);
    expect(input.missing).toEqual(["no-such-slug"]);
    const m = renderWorldModule(input);
    expect(m.dropped).toEqual([]);
    expect(m.slugs).toEqual([...picks.slice(0, 4)].sort());
    const W = (await evaluate(m.text)).WORLD as World;
    expect(Object.keys(W.entities)).toEqual(m.slugs);
    expect(W.entities["wren-ostle-character"]).toMatchObject({
      type: "character",
      name: "Wren Ostle",
    });
    expect(W.entities["wren-ostle-character"]?.summary).toMatch(/^A quick-footed apprentice/);
    // Only relations whose both ends are listed; sorted by (from, type, to).
    expect(W.relations.length).toBeGreaterThan(0);
    for (const r of W.relations) {
      expect(m.slugs).toContain(r.from);
      expect(m.slugs).toContain(r.to);
    }
    const keys = W.relations.map((r) => `${r.from} ${r.type} ${r.to}`);
    expect(keys).toEqual([...keys].sort());
    expect(keys).toContain("wren-ostle-character lives_in canal-district-location");

    // Any order of the same picks (and duplicated relations) renders the same bytes.
    const shuffled = worldModuleInput(world, [...picks].reverse());
    const again = renderWorldModule({
      entities: shuffled.entities,
      relations: [...shuffled.relations, ...shuffled.relations].reverse(),
    });
    expect(again.text).toBe(m.text);
    expect(m.text.endsWith("} as const satisfies WorldData;\n")).toBe(true);
    expect(m.text).not.toContain("\r");
  });

  /** Comment and template-literal breakouts, built from parts (it is data, not a template). */
  const TEMPLATE_BREAKOUT = ["*/ /* `$", "{globalThis}` \\ </script>"].join("");

  it("escapes hostile dataset text so it stays one string literal", async () => {
    const nasty = [
      'Bob"; } as const; export const PWNED = 1; //',
      TEMPLATE_BREAKOUT,
      "line\nbreak\u2028sep\u2029par\u0000nul",
      "lone \ud800 surrogate",
    ].join(" | ");
    const m = renderWorldModule({
      entities: [ent("bob-character", { name: nasty, summary: nasty })],
      relations: [{ from: "bob-character", type: "knows", to: "bob-character" }],
    });
    const mod = await evaluate(m.text);
    expect(Object.keys(mod).sort()).toEqual(["WORLD"]);
    const bob = (mod.WORLD as World).entities["bob-character"];
    expect(bob?.name).toContain('Bob"; } as const; export const PWNED = 1; //');
    expect(bob?.name).toContain(TEMPLATE_BREAKOUT);
    expect(bob?.name).toContain("line break sep par\u0000nul");
    expect(bob?.summary).toContain("lone \ufffd surrogate");
    expect(m.text).not.toMatch(/[\u2028\u2029]/);
  });

  it("drops invalid slugs, types, duplicates and relation types instead of emitting them", async () => {
    const m = renderWorldModule({
      entities: [
        ent("ok-one"),
        ent("Bad Slug"),
        ent("__proto__"),
        ent("ok-one", { name: "Again" }),
        ent("blank", { name: "   " }),
        ent("odd-type", { type: "Char acter" }),
        ent("ok-two"),
      ],
      relations: [
        { from: "ok-one", type: "knows", to: "ok-two" },
        { from: "ok-one", type: "x; alert(1)", to: "ok-two" },
        { from: "ok-one", type: "knows", to: "bad-slug" },
      ],
    });
    expect(m.slugs).toEqual(["ok-one", "ok-two"]);
    expect(m.dropped).toEqual(["Bad Slug", "__proto__", "ok-one", "blank", "odd-type"]);
    const W = (await evaluate(m.text)).WORLD as World;
    expect(W.relations).toEqual([{ from: "ok-one", type: "knows", to: "ok-two" }]);
    expect(W.entities["ok-one"]?.name).toBe("Name ok-one");
  });

  it("caps summaries at 300 characters and the module at 200 entities, keeping the highest priority", async () => {
    const many = Array.from({ length: 250 }, (_, i) =>
      ent(`e-${String(i).padStart(3, "0")}`, { summary: i === 0 ? "s".repeat(400) : "short" }),
    );
    const m = renderWorldModule({ entities: many, relations: [] });
    expect(m.slugs).toHaveLength(WORLD_MODULE_LIMITS.entities);
    expect(m.slugs.at(-1)).toBe("e-199");
    expect(m.dropped).toEqual(many.slice(200).map((e) => e.slug));
    const W = (await evaluate(m.text)).WORLD as World;
    const s = W.entities["e-000"]?.summary ?? "";
    expect([...s]).toHaveLength(300);
    expect(s.endsWith("…")).toBe(true);
  });

  it("stays within 64 KiB by dropping the lowest-priority entities whole", () => {
    const big = Array.from({ length: 200 }, (_, i) =>
      ent(`e-${String(i).padStart(3, "0")}`, { name: `N${i}`, summary: "é".repeat(300) }),
    );
    const m = renderWorldModule({ entities: big, relations: [] });
    expect(new TextEncoder().encode(m.text).length).toBeLessThanOrEqual(WORLD_MODULE_LIMITS.bytes);
    expect(m.dropped.length).toBeGreaterThan(0);
    // Whatever was dropped is the tail of the priority list, never something before a kept entity.
    expect(m.dropped).toEqual(
      big
        .slice(m.slugs.length)
        .map((e) => e.slug)
        .reverse(),
    );
    expect(m.text).not.toContain(`"${m.dropped[0]}"`);
  });
});
