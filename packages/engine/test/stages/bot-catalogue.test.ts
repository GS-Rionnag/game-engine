import type { BotType } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { UnknownRoleError, WRITE_SLOTS } from "../../src/burrow/slots";
import { MERGE_RULES } from "../../src/burrow/workbench";
import { toCliJsonSchema } from "../../src/providers/claude/schema";
import {
  type BotEntry,
  CATALOGUE_SCHEMAS,
  type Catalogue,
  CatalogueEntry,
  entryOf,
  loadCatalogue,
  promptFiles,
  promptPin,
  promptPins,
  resolveRun,
  SHIPPED_ROLES,
  type ShippedRole,
} from "../../src/stages/bots/catalogue";
import {
  ArchivistSelect,
  ArtistArt,
  BOT_SCHEMAS,
  CriticJudge,
  InspectorReport,
  LoreCard,
  PlannerBoard,
  PlannerCase,
  ScribeDialogue,
  TinkerRepair,
  TunerTuning,
  ZOD_ONLY_MINIMUMS,
} from "../../src/stages/bots/schemas";

/** The shipped catalogue with every `SHIPPED_ROLES` entry present (roles added later may have none yet). */
const loadAll = (): Record<ShippedRole, BotEntry> => {
  const cat = loadCatalogue();
  return Object.fromEntries(SHIPPED_ROLES.map((t) => [t, entryOf(cat, t)])) as Record<
    ShippedRole,
    BotEntry
  >;
};


const clue = (n: number) => ({
  id: `clue.glove-${n}`,
  text: "A torn glove lies by the door.",



  claims: [claim],
});
const prov = { kind: "canon", facts: ["queens-castle"] };

const examples = {

  LoreCard: {

    type: "character",


    fields: { occupation: "none" },

  },
  PlannerCase: {



    cast: [


    ],

    motive: "He was hungry.",
    means: "He took them from the tray.",
    opportunity: "The court was empty at noon.",
    clues: [clue(1), clue(2), clue(3)],
    redHerrings: [
      {



        debunkedBy: "clue.glove-1",
        claims: [],
      },
    ],


  },
  PlannerBoard: {
    layout: { startPlaceId: "queens-castle" },
    rooms: [
      {
        id: "queens-castle",
        width: 10,
        height: 8,


        objects: [
          {

            x: 5,
            y: 4,
            interaction: "inspect",
            clueId: "clue.glove-1",
          },
        ],
        provenance: prov,
      },
      {

        width: 12,
        height: 8,
        exits: [{ to: "queens-castle", side: "west" }],
        cast: [],
        objects: [],
        provenance: { kind: "invented", buildsOn: ["queens-castle"], note: "A lawn next door." },
      },
    ],
  },
  ScribeDialogue: {
    voice: "Clipped and nervous.",
    nodes: [
      {
        id: "start",
        text: "Oh! You startled me.",
        choices: [
          { text: "Where were you at noon?", next: "alibi" },
          { text: "Never mind.", next: null },
        ],

        claims: [claim],
      },
      {
        id: "alibi",
        text: "In the garden.",
        choices: [],
        gives: "clue.glove-2",
        cites: [],
        claims: [],
      },
      { id: "end", text: "Good day.", choices: [], cites: [], claims: [] },
    ],
  },
  InspectorReport: {
    verdict: "fail",
    summary: "One warning is a real contradiction.",
    rulings: [
      { issueId: "w-1", ruling: "uphold", reason: "Contradicts the dataset.", route: "scribe" },
      { issueId: "w-2", ruling: "dismiss", reason: "A joke." },
    ],

  },
  TinkerRepair: {



    rationale: "The tray was behind a wall.",
  },
  ArtistArt: {
    style: "flat storybook",
    palette: ["#aa3355", "#112233"],

    asset: { kind: "svg", svg: "<svg viewBox='0 0 10 10'><circle cx='5' cy='5' r='4'/></svg>" },
  },
  TunerTuning: {
    difficulty: "normal",
    hints: [{ clueId: "clue.glove-1", text: "Look at who wears gloves." }],
    params: { hintAfterTurns: 8, maxAccusations: 2 },
  },
  CriticJudge: {
    clusters: [{ findingIds: ["f-1", "f-2"], summary: "The same overflow in two rooms." }],
  },
} as const;

const NAMES = Object.keys(BOT_SCHEMAS);
const MAKERS = [
  "ArchivistSelect",
  "PlannerCase",
  "PlannerBoard",
  "ScribeDialogue",
  "InspectorReport",
  "TinkerRepair",
  "ArtistArt",
  "TunerTuning",
] as const;
// biome-ignore lint/suspicious/noExplicitAny: a loose view of generated JSON Schema
type Json = any;
/** The schemas defined in this work order; the others are the contracts' own. */
const OWN = Object.keys(examples);

describe("bot catalogue", () => {
  it("parses and covers exactly the shipped roles, once each", () => {
    const cat = loadAll();
    expect(Object.keys(cat).sort()).toEqual([...SHIPPED_ROLES].sort());
    expect(Object.keys(loadCatalogue()).sort()).toEqual([...SHIPPED_ROLES].sort());
    for (const type of SHIPPED_ROLES) expect(cat[type].type).toBe(type);
  });

  it("rejects a missing or duplicated type", () => {
    const entries = SHIPPED_ROLES.map((t) => loadAll()[t]);
    expect(() => loadCatalogue(entries.slice(1))).toThrow(/no catalogue entry for director/);
    expect(() => loadCatalogue([...entries, entries[0]])).toThrow(/duplicate catalogue entry/);
  });

  it("every entry names a known schema, has maxTurns >= 3 and matches the model table", () => {
    const cat = loadAll();
    const models = {
      director: "sonnet",
      planner: "sonnet",
      scribe: "sonnet",
      artist: "sonnet",
      critic: "sonnet",
      tinker: "sonnet",
      archivist: "haiku",
      inspector: "haiku",
      tuner: "haiku",
      designer: "sonnet",
      coder: "sonnet",
      sound: "sonnet",
      builder: "sonnet",
      tester: "sonnet",
    } as const;
    for (const type of SHIPPED_ROLES) {
      const e = cat[type];
      expect(e.model).toBe(models[type]);
      for (const run of [
        resolveRun(e),
        ...Object.keys(e.variants ?? {}).map((v) => resolveRun(e, v)),
      ]) {
        expect(Object.keys(CATALOGUE_SCHEMAS)).toContain(run.schema);
        expect(run.maxTurns).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("matches the studio-kit allowlist: plugins, tools, mcp", () => {
    const cat = loadAll();
    const plugins = Object.fromEntries(SHIPPED_ROLES.map((t) => [t, cat[t].plugin]));
    expect(plugins).toEqual({
      director: undefined,
      archivist: undefined,
      planner: "planner",
      scribe: "scribe",
      artist: undefined,
      tinker: "tinker",
      tuner: undefined,
      inspector: "inspector",
      critic: "critic",
      designer: undefined,
      coder: undefined,
      sound: undefined,
      builder: undefined,
      tester: undefined,
    });
    for (const t of SHIPPED_ROLES) {
      expect(cat[t].tools).toBe(cat[t].plugin === undefined ? "" : "Skill,Read");
    }
    expect(cat.scribe.mcp).toEqual(["consult"]);
    expect(cat.critic.mcp).toEqual(["play"]);
    // votes, cross-examination and judging run without tools, plugin or MCP
    for (const v of ["vote", "cross", "judge"]) {
      expect(resolveRun(cat.critic, v)).toMatchObject({ tools: "", mcp: [] });
      expect(resolveRun(cat.critic, v).plugin).toBeUndefined();
    }
    expect(resolveRun(cat.critic, "vote").model).toBe("haiku");
    expect(resolveRun(cat.critic, "judge").model).toBe("haiku");
  });

  it("writes the same slot kinds as the lease table", () => {
    const cat = loadAll();
    for (const t of SHIPPED_ROLES) {
      if (t === "director") expect(cat[t].writes).toEqual([]);
      else if (!Object.hasOwn(WRITE_SLOTS, t))
        continue; // studio-only roles list path globs (studio-catalogue.test.ts)
      else expect([...cat[t].writes]).toEqual([...(WRITE_SLOTS[t] ?? [])]);
    }
  });

  it("planner picks its schema by slot kind, critic by phase", () => {
    const cat = loadAll();
    expect(resolveRun(cat.planner, "case").schema).toBe("PlannerCase");
    expect(resolveRun(cat.planner, "board").schema).toBe("PlannerBoard");
    expect(resolveRun(cat.critic, "report").schema).toBe("CriticReport");
    expect(resolveRun(cat.critic, "vote").schema).toBe("VoteBallot");
    expect(resolveRun(cat.critic, "cross").schema).toBe("CrossExamination");
    expect(resolveRun(cat.critic, "judge").schema).toBe("CriticJudge");
    expect(() => resolveRun(cat.planner, "nope")).toThrow(/no variant/);
  });

  it("rejects bad entries", () => {
    const ok = loadAll().scribe;
    const bad = (patch: Record<string, unknown>) => CatalogueEntry.safeParse({ ...ok, ...patch });
    expect(bad({}).success).toBe(true);
    expect(bad({ maxTurns: 1 }).success).toBe(false);
    expect(bad({ schema: "NoSuchSchema" }).success).toBe(false);
    expect(bad({ tools: "", plugin: "scribe" }).success).toBe(false);
    expect(bad({ model: "gpt" }).success).toBe(false);
    expect(bad({ prompt: "../x.md" }).success).toBe(false);
    expect(bad({ writes: ["dialogue", "dialogue"] }).success).toBe(false);
    expect(bad({ extra: 1 }).success).toBe(false);
  });
});

describe("bot schemas", () => {
  it("has an example for every schema defined here", () => {
    expect(OWN.sort()).toEqual(
      NAMES.filter(
        (n) => !["DirectorTurn", "CriticReport", "VoteBallot", "CrossExamination"].includes(n),
      ).sort(),
    );
  });

  it.each(NAMES)("%s converts to JSON Schema without $ref", (name) => {
    const schema = BOT_SCHEMAS[name as keyof typeof BOT_SCHEMAS];
    const json = z.toJSONSchema(schema);
    expect(JSON.stringify(json)).not.toContain("$ref");
    expect(toCliJsonSchema(schema).type).toBe("object");
  });

  it.each(OWN)("%s parses its valid example", (name) => {
    const schema = BOT_SCHEMAS[name as keyof typeof BOT_SCHEMAS];
    const res = schema.safeParse(examples[name as keyof typeof examples]);
    expect(res.error?.issues ?? []).toEqual([]);
  });

  it.each(OWN)("%s bounds every array and string and describes every field", (name) => {
    const json = toCliJsonSchema(BOT_SCHEMAS[name as keyof typeof BOT_SCHEMAS]);
    const problems: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (Array.isArray(node)) {
        node.forEach((n, i) => {
          walk(n, `${path}[${i}]`);
        });
        return;
      }
      if (node === null || typeof node !== "object") return;
      const n = node as Record<string, unknown>;
      if (n.type === "array" && n.maxItems === undefined) problems.push(`${path}: unbounded array`);
      if (
        n.type === "string" &&
        n.maxLength === undefined &&
        n.enum === undefined &&
        n.const === undefined
      ) {
        problems.push(`${path}: unbounded string`);
      }
      const props = n.properties as Record<string, Record<string, unknown>> | undefined;
      for (const [k, v] of Object.entries(props ?? {})) {
        if (typeof v.description !== "string" || v.description.length === 0) {
          problems.push(`${path}.${k}: no description`);
        }
      }
      for (const [k, v] of Object.entries(n)) walk(v, `${path}.${k}`);
    };
    walk(json, name);
    expect(problems).toEqual([]);
  });

  it("every maker schema allows noop and decline, critic judge does not", () => {
    for (const name of [
      "ArchivistSelect",
      "PlannerCase",
      "PlannerBoard",
      "ScribeDialogue",
      "InspectorReport",
      "TinkerRepair",
      "ArtistArt",
      "TunerTuning",
    ] as const) {
      const shape = BOT_SCHEMAS[name].shape as Record<string, z.ZodType>;
      expect(Object.keys(shape)).toEqual(expect.arrayContaining(["noop", "decline"]));
      expect(shape.noop?.safeParse("x".repeat(200)).success).toBe(true);
      expect(shape.noop?.safeParse("x".repeat(201)).success).toBe(false);
      expect(shape.decline?.safeParse("x".repeat(201)).success).toBe(false);
    }
    expect(Object.keys(CriticJudge.shape)).not.toContain("noop");
  });

  it("puts noop and decline first in every maker schema's JSON Schema", () => {
    for (const name of MAKERS) {
      const json = toCliJsonSchema(BOT_SCHEMAS[name]) as { properties: Record<string, unknown> };
      expect(Object.keys(json.properties).slice(0, 2), name).toEqual(["noop", "decline"]);
    }
  });

  it("states foundAt (one key) and clueLinks (two keys) in the JSON Schema the CLI gets", () => {
    const found = (toCliJsonSchema(PlannerCase) as unknown as Json).properties.clues.items
      .properties.foundAt;
    expect(found).toMatchObject({ minProperties: 1, maxProperties: 1 });
    expect(typeof found.description).toBe("string");
    const link = (toCliJsonSchema(TinkerRepair) as unknown as Json).properties.clueLinks.items;
    expect(link).toMatchObject({ minProperties: 2, maxProperties: 2 });
  });

  it("zod and the JSON Schema agree on foundAt and clueLink key counts", () => {
    const json = toCliJsonSchema(PlannerCase) as unknown as Json;
    const foundJson = json.properties.clues.items.properties.foundAt;
    const linkJson = (toCliJsonSchema(TinkerRepair) as unknown as Json).properties.clueLinks.items;
    const fits = (j: { minProperties: number; maxProperties: number }, o: object) =>
      Object.keys(o).length >= j.minProperties && Object.keys(o).length <= j.maxProperties;
    const foundAt = (o: object) =>
      PlannerCase.safeParse({
        ...examples.PlannerCase,
        clues: [{ ...clue(1), foundAt: o }, clue(2), clue(3)],
      }).success;
    const link = (o: object) =>
      TinkerRepair.safeParse({ ...examples.TinkerRepair, clueLinks: [o] }).success;
    for (const o of [
      {},
      { objectId: "a" },
      { placeId: "p" },
      { objectId: "a", characterId: "b" },
      { objectId: "a", characterId: "b", placeId: "p" },
    ]) {
      expect(foundAt(o), JSON.stringify(o)).toBe(fits(foundJson, o));
    }
    for (const o of [
      { clueId: "clue.a" },
      { clueId: "clue.a", objectId: "a" },
      { clueId: "clue.a", characterId: "b" },
      { clueId: "clue.a", objectId: "a", characterId: "b" },
    ]) {
      expect(link(o), JSON.stringify(o)).toBe(fits(linkJson, o));
    }
  });

  it("declares the zod-only minimums in one table the refinements read", () => {
    expect(ZOD_ONLY_MINIMUMS).toEqual({
      PlannerCase: { cast: 2, clues: 3 },
      PlannerBoard: { rooms: 2 },
      ScribeDialogue: { nodes: 3 },
    });
    const none = { ...examples.PlannerCase, cast: examples.PlannerCase.cast.slice(0, 1) };
    expect(PlannerCase.safeParse(none).error?.issues[0]?.message).toContain("at least 2");
  });

  it("rejects out-of-bounds output", () => {
    const base = examples.PlannerCase;
    const many = Array.from({ length: 9 }, (_, i) => clue(i));
    expect(PlannerCase.safeParse({ ...base, clues: many }).success).toBe(false);
    expect(PlannerCase.safeParse({ ...base, clues: many.slice(0, 8) }).success).toBe(true);
    expect(PlannerCase.safeParse({ ...base, clues: many.slice(0, 2) }).success).toBe(false);
    expect(
      PlannerCase.safeParse({ ...base, clues: [{ ...clue(1), claims: Array(7).fill(claim) }] })
        .success,
    ).toBe(false);
    expect(PlannerCase.safeParse({ ...base, title: "x".repeat(81) }).success).toBe(false);
    expect(PlannerCase.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(
      PlannerCase.safeParse({
        ...base,
        clues: [{ ...clue(1), foundAt: { objectId: "a", characterId: "b" } }, clue(2), clue(3)],
      }).success,
    ).toBe(false);

    const node = examples.ScribeDialogue.nodes[0];
    const dialogue = (n: object) => ({
      ...examples.ScribeDialogue,
      nodes: [n, ...examples.ScribeDialogue.nodes.slice(1)],
    });
    expect(ScribeDialogue.safeParse(dialogue({ ...node, text: "x".repeat(280) })).success).toBe(
      true,
    );
    expect(ScribeDialogue.safeParse(dialogue({ ...node, text: "x".repeat(300) })).success).toBe(
      false,
    );
    expect(
      ScribeDialogue.safeParse(
        dialogue({ ...node, choices: Array(5).fill({ text: "a", next: null }) }),
      ).success,
    ).toBe(false);
    expect(
      ScribeDialogue.safeParse({
        ...examples.ScribeDialogue,
        nodes: Array.from({ length: 25 }, (_, i) => ({ ...node, id: `n${i}` })),
      }).success,
    ).toBe(false);

    expect(
      ArtistArt.safeParse({ ...examples.ArtistArt, asset: { kind: "svg", svg: "x".repeat(12001) } })
        .success,
    ).toBe(false);
    expect(
      ArtistArt.safeParse({ ...examples.ArtistArt, palette: Array(7).fill("#000000") }).success,
    ).toBe(false);
    expect(ArtistArt.safeParse({ ...examples.ArtistArt, palette: ["red"] }).success).toBe(false);
    expect(
      ArtistArt.safeParse({
        ...examples.ArtistArt,
        asset: { kind: "token", glyph: "abc", color: "#000000" },
      }).success,
    ).toBe(false);
    expect(
      ArchivistSelect.safeParse({ ...examples.ArchivistSelect, slugs: Array(17).fill("a") })
        .success,
    ).toBe(false);
    expect(
      InspectorReport.safeParse({
        ...examples.InspectorReport,
        rulings: Array(41).fill(examples.InspectorReport.rulings[1]),
      }).success,
    ).toBe(false);
    expect(
      InspectorReport.safeParse({ ...examples.InspectorReport, verdict: "maybe" }).success,
    ).toBe(false);
    expect(
      TunerTuning.safeParse({ ...examples.TunerTuning, params: { maxAccusations: 4 } }).success,
    ).toBe(false);
    expect(
      TunerTuning.safeParse({
        ...examples.TunerTuning,
        hints: Array(9).fill(examples.TunerTuning.hints[0]),
      }).success,
    ).toBe(false);
    expect(
      TinkerRepair.safeParse({ ...examples.TinkerRepair, clueLinks: [{ clueId: "clue.a" }] })
        .success,
    ).toBe(false);
    expect(
      PlannerBoard.safeParse({ ...examples.PlannerBoard, rooms: [examples.PlannerBoard.rooms[0]] })
        .success,
    ).toBe(false);
    expect(
      CriticJudge.safeParse({ clusters: Array(6).fill(examples.CriticJudge.clusters[0]) }).success,
    ).toBe(false);
    expect(
      LoreCard.safeParse({
        ...examples.LoreCard,
        fields: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`f${i}`, "x"])),
      }).success,
    ).toBe(false);
  });

  it("noop and decline waive the minimum list lengths", () => {
    const empty = { ...examples.PlannerCase, cast: [], clues: [] };
    expect(PlannerCase.safeParse(empty).success).toBe(false);
    expect(PlannerCase.safeParse({ ...empty, noop: "The case is already sound." }).success).toBe(
      true,
    );
    expect(
      PlannerCase.safeParse({ ...empty, decline: "No suspects in the dataset." }).success,
    ).toBe(true);
    const none = { ...examples.ScribeDialogue, nodes: [] };
    expect(ScribeDialogue.safeParse(none).success).toBe(false);
    expect(ScribeDialogue.safeParse({ ...none, noop: "Already done." }).success).toBe(true);
    // the minimums are zod-only: the JSON Schema sent to the CLI has none
    expect(JSON.stringify(toCliJsonSchema(PlannerCase))).not.toContain("minItems");
  });
});

describe("schema fields line up with the slot merge rules", () => {
  const ESCAPE = ["noop", "decline"];
  const keys = (s: z.ZodObject) => Object.keys(s.shape).filter((k) => !ESCAPE.includes(k));
  const ruleKeys = (kind: keyof typeof MERGE_RULES) => Object.keys(MERGE_RULES[kind]);
  /** Fields a schema carries that are not slot fields (to-patch routes them elsewhere), and slot fields it fills under another name. */
  const cases = [
    { schema: PlannerCase, kind: "case", extra: [], alias: {} },
    { schema: PlannerBoard, kind: "board", extra: [], alias: {} },
    { schema: ScribeDialogue, kind: "dialogue", extra: [], alias: {} },
    {
      schema: InspectorReport,
      kind: "report",
      extra: [],
      alias: { rulings: "issues" },
    },
    { schema: ArtistArt, kind: "art", extra: [], alias: {} },
    { schema: TunerTuning, kind: "tuning", extra: [], alias: {} },
  ] as const;

  it.each(cases)(
    "$kind: every slot field is covered and every other field is declared",
    ({ schema, kind, extra, alias }) => {
      const mapped = keys(schema).map((k) => (alias as Record<string, string>)[k] ?? k);
      const rules = ruleKeys(kind);
      for (const field of rules)
        expect(mapped, `${kind}.${field} missing from the schema`).toContain(field);
      const nonSlot = mapped.filter((k) => !rules.includes(k));
      expect(nonSlot.sort()).toEqual([...extra].filter((k) => !(k in alias)).sort());
    },
  );

  it("append fields hold items with an id (the workbench dedupes by id)", () => {
    const itemKeys = (schema: z.ZodObject, field: string) => {
      const shape = schema.shape[field] as unknown as z.ZodType;
      const list = (
        shape instanceof z.ZodOptional ? shape.unwrap() : shape
      ) as z.ZodArray<z.ZodObject>;
      return Object.keys(list.element.shape);
    };
    for (const { schema, kind } of cases) {
      for (const [field, rule] of Object.entries(MERGE_RULES[kind])) {
        if (rule === "append" && field in schema.shape) {
          expect(itemKeys(schema, field), `${kind}.${field}`).toContain("id");
        }
      }
    }
  });

  it("lore cards are the items of the lore slot's append field", () => {
    expect(ruleKeys("lore")).toEqual(["cards"]);
    expect(Object.keys(LoreCard.shape)).toContain("id");
  });
});

describe("promptPins", () => {
  const cat = loadAll();
  const texts = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const t of SHIPPED_ROLES) for (const f of promptFiles(cat[t])) out[f] = `prompt of ${f}`;
    return out;
  };
  const base = promptPins(cat, texts());

  it("is stable and gives each type its own sha256", () => {
    expect(promptPins(cat, texts())).toEqual(base);
    expect(promptPins(loadCatalogue(), texts())).toEqual(base);
    for (const t of SHIPPED_ROLES) expect(base[t]).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(Object.values(base)).size).toBe(SHIPPED_ROLES.length);
  });

  it("does not depend on entry key order", () => {
    const shuffled = JSON.parse(JSON.stringify(Object.values(cat).reverse()), (_k, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).reverse())
        : v,
    );
    expect(promptPins(loadCatalogue(shuffled), texts())).toEqual(base);
  });

  it("changes only that type's pin when its prompt text changes", () => {
    const next = promptPins(cat, { ...texts(), "scribe.md": "a different scribe prompt" });
    for (const t of SHIPPED_ROLES) {
      if (t === "scribe") expect(next[t]).not.toBe(base[t]);
      else expect(next[t]).toBe(base[t]);
    }
  });

  it("changes the critic's pin when any of its four prompts changes", () => {
    for (const f of ["critic.md", "critic-vote.md", "critic-cross.md", "critic-judge.md"]) {
      expect(promptPins(cat, { ...texts(), [f]: "changed" }).critic).not.toBe(base.critic);
    }
  });

  it("changes when the model changes", () => {
    const edited = structuredClone(cat);
    edited.planner.model = "opus";
    const next = promptPins(edited, texts());
    expect(next.planner).not.toBe(base.planner);
    expect(next.scribe).toBe(base.scribe);
  });

  it("changes when a limit, tool or schema name in the entry changes", () => {
    const edited = structuredClone(cat);
    edited.tuner.maxTurns = 4;
    expect(promptPins(edited, texts()).tuner).not.toBe(base.tuner);
    const other = structuredClone(cat);
    other.archivist.schema = "TunerTuning";
    expect(promptPins(other, texts()).archivist).not.toBe(base.archivist);
  });

  it("changes when the output schema changes", () => {
    const changed = {
      ...CATALOGUE_SCHEMAS,
      PlannerCase: PlannerCase.safeExtend({ mood: z.string().max(40).describe("The mood.") }),
    };
    const next = promptPins(cat, texts(), changed);
    expect(next.planner).not.toBe(base.planner);
    expect(next.scribe).toBe(base.scribe);
  });

  it("pins the types whose prompts are present and omits the rest", () => {
    const t = texts();
    delete t["inspector.md"];
    delete t["critic-vote.md"]; // one of the critic's four variants is enough to omit it
    const pins = promptPins(cat, t);
    expect(pins.inspector).toBeUndefined();
    expect(pins.critic).toBeUndefined();
    expect(Object.keys(pins).sort()).toEqual(
      SHIPPED_ROLES.filter((x) => x !== "inspector" && x !== "critic").sort(),
    );
    for (const x of Object.keys(pins) as BotType[]) expect(pins[x]).toBe(base[x]);
  });

  it("promptPin throws naming the missing file, for that type only", () => {
    const t = texts();
    delete t["inspector.md"];
    expect(() => promptPin(cat, "inspector", t)).toThrow(/no prompt text for inspector\.md/);
    expect(promptPin(cat, "scribe", t)).toBe(base.scribe);
    expect(promptPin(cat, "inspector", texts())).toBe(base.inspector);
  });

  it("changes the pin of exactly the types using a schema whose zod-only minimum changed", () => {
    const edit = (schema: keyof typeof ZOD_ONLY_MINIMUMS, field: string, min: number) => ({
      ...ZOD_ONLY_MINIMUMS,
      [schema]: { ...ZOD_ONLY_MINIMUMS[schema], [field]: min },
    });
    const pinsWith = (m: Record<string, Record<string, number>>) =>
      promptPins(cat, texts(), CATALOGUE_SCHEMAS, m);
    const changed = (m: Record<string, Record<string, number>>) =>
      SHIPPED_ROLES.filter((t) => pinsWith(m)[t] !== base[t]);
    expect(changed(edit("PlannerCase", "clues", 4))).toEqual(["planner"]);
    expect(changed(edit("ScribeDialogue", "nodes", 4))).toEqual(["scribe"]);
    expect(changed(ZOD_ONLY_MINIMUMS)).toEqual([]);
  });
});

describe("a role with no catalogue entry yet", () => {
  const coder = "coder" as BotType;

  it("entryOf gives the entry, and refuses a missing one with a typed error", () => {
    const { coder: _dropped, ...withoutCoder } = loadCatalogue(); // B5 gave the coder an entry
    const cat: Catalogue = withoutCoder;
    expect(entryOf(cat, "planner").type).toBe("planner");
    expect(() => entryOf(cat, coder)).toThrow(UnknownRoleError);
    expect(() => entryOf(cat, coder)).toThrow(/role not available yet: coder/);
    expect(() => entryOf(cat, "toString" as BotType)).toThrow(UnknownRoleError);
  });

  it("promptPin refuses it; promptPins skips it", () => {
    const cat: Catalogue = loadCatalogue();
    const all = loadAll();
    const { planner, ...rest } = all;
    expect(planner.type).toBe("planner");
    const partial: Catalogue = rest;
    expect(() => promptPin(partial, "planner", {})).toThrow(UnknownRoleError);
    const texts: Record<string, string> = {};
    for (const t of SHIPPED_ROLES) for (const f of promptFiles(all[t])) texts[f] = `prompt ${f}`;
    const pins = promptPins(partial, texts);
    expect(pins.planner).toBeUndefined();
    expect(pins.scribe).toBe(promptPins(cat, texts).scribe);
  });
});
