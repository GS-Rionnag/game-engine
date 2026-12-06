import { BotType } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { WRITE_SLOTS } from "../../src/burrow/slots";
import { MERGE_RULES } from "../../src/burrow/workbench";
import { toCliJsonSchema } from "../../src/providers/claude/schema";
import {
  type Catalogue,
  CatalogueEntry,
  loadCatalogue,
  promptFiles,
  promptPins,
  resolveRun,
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
} from "../../src/stages/bots/schemas";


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
/** The schemas defined in this work order; the others are the contracts' own. */
const OWN = Object.keys(examples);

describe("bot catalogue", () => {
  it("parses and covers every bot type exactly once", () => {
    const cat = loadCatalogue();
    expect(Object.keys(cat).sort()).toEqual([...BotType.options].sort());
    for (const type of BotType.options) expect(cat[type].type).toBe(type);
  });

  it("rejects a missing or duplicated type", () => {
    const entries = BotType.options.map((t) => loadCatalogue()[t]);
    expect(() => loadCatalogue(entries.slice(1))).toThrow(/no catalogue entry for director/);
    expect(() => loadCatalogue([...entries, entries[0]])).toThrow(/duplicate catalogue entry/);
  });

  it("every entry names a known schema, has maxTurns >= 3 and matches the model table", () => {
    const cat = loadCatalogue();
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
    } as const;
    for (const type of BotType.options) {
      const e = cat[type];
      expect(e.model).toBe(models[type]);
      for (const run of [
        resolveRun(e),
        ...Object.keys(e.variants ?? {}).map((v) => resolveRun(e, v)),
      ]) {
        expect(NAMES).toContain(run.schema);
        expect(run.maxTurns).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("matches the studio-kit allowlist: plugins, tools, mcp", () => {
    const cat = loadCatalogue();
    const plugins = Object.fromEntries(BotType.options.map((t) => [t, cat[t].plugin]));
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
    });
    for (const t of BotType.options) {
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
    const cat = loadCatalogue();
    for (const t of BotType.options) {
      if (t === "director") expect(cat[t].writes).toEqual([]);
      else expect([...cat[t].writes]).toEqual([...(WRITE_SLOTS[t] ?? [])]);
    }
  });

  it("planner picks its schema by slot kind, critic by phase", () => {
    const cat = loadCatalogue();
    expect(resolveRun(cat.planner, "case").schema).toBe("PlannerCase");
    expect(resolveRun(cat.planner, "board").schema).toBe("PlannerBoard");
    expect(resolveRun(cat.critic, "report").schema).toBe("CriticReport");
    expect(resolveRun(cat.critic, "vote").schema).toBe("VoteBallot");
    expect(resolveRun(cat.critic, "cross").schema).toBe("CrossExamination");
    expect(resolveRun(cat.critic, "judge").schema).toBe("CriticJudge");
    expect(() => resolveRun(cat.planner, "nope")).toThrow(/no variant/);
  });

  it("rejects bad entries", () => {
    const ok = loadCatalogue().scribe;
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
    {
      schema: PlannerCase,
      kind: "case",
      extra: ["title", "logline", "playerCharacter", "art"],
      alias: {},
    },
    { schema: PlannerBoard, kind: "board", extra: [], alias: {} },
    { schema: ScribeDialogue, kind: "dialogue", extra: [], alias: {} },
    {
      schema: InspectorReport,
      kind: "report",
      extra: ["rulings", "suspicions"],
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
      const list = schema.shape[field] as unknown as z.ZodArray<z.ZodObject>;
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
  const cat = loadCatalogue();
  const texts = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const t of BotType.options) for (const f of promptFiles(cat[t])) out[f] = `prompt of ${f}`;
    return out;
  };
  const base = promptPins(cat, texts());

  it("is stable and gives each type its own sha256", () => {
    expect(promptPins(cat, texts())).toEqual(base);
    expect(promptPins(loadCatalogue(), texts())).toEqual(base);
    for (const t of BotType.options) expect(base[t]).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(Object.values(base)).size).toBe(BotType.options.length);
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
    for (const t of BotType.options) {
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
    const edited: Catalogue = structuredClone(cat);
    edited.tuner.maxTurns = 4;
    expect(promptPins(edited, texts()).tuner).not.toBe(base.tuner);
    const other: Catalogue = structuredClone(cat);
    other.archivist.schema = "TunerTuning";
    expect(promptPins(other, texts()).archivist).not.toBe(base.archivist);
  });

  it("changes when the output schema changes", () => {
    const changed = {
      ...BOT_SCHEMAS,
      PlannerCase: PlannerCase.safeExtend({ mood: z.string().max(40).describe("The mood.") }),
    };
    const next = promptPins(cat, texts(), changed);
    expect(next.planner).not.toBe(base.planner);
    expect(next.scribe).toBe(base.scribe);
  });

  it("throws on a missing prompt text", () => {
    const t = texts();
    delete t["inspector.md"];
    expect(() => promptPins(cat, t)).toThrow(/no prompt text for inspector\.md/);
  });
});
