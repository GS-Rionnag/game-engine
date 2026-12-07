import type { BotType } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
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
  UnknownRoleError,
} from "../../src/stages/bots/catalogue";
import { CriticJudge } from "../../src/stages/bots/role-schemas";

/** The shipped catalogue with every `SHIPPED_ROLES` entry present. */
const loadAll = (): Record<ShippedRole, BotEntry> => {
  const cat = loadCatalogue();
  return Object.fromEntries(SHIPPED_ROLES.map((t) => [t, entryOf(cat, t)])) as Record<
    ShippedRole,
    BotEntry
  >;
};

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
      scribe: "sonnet",
      artist: "sonnet",
      critic: "sonnet",
      archivist: "haiku",
      inspector: "haiku",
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

  it("matches the studio-kit allowlist: only the critic has a plugin and tools", () => {
    const cat = loadAll();
    for (const t of SHIPPED_ROLES) {
      expect(cat[t].plugin, t).toBe(t === "critic" ? "critic" : undefined);
      expect(cat[t].tools).toBe(cat[t].plugin === undefined ? "" : "Skill,Read");
    }
    expect(cat.critic.mcp).toEqual(["play"]);
    // votes, cross-examination and judging run without tools, plugin or MCP
    for (const v of ["vote", "cross", "judge"]) {
      expect(resolveRun(cat.critic, v)).toMatchObject({ tools: "", mcp: [] });
      expect(resolveRun(cat.critic, v).plugin).toBeUndefined();
    }
    expect(resolveRun(cat.critic, "vote").model).toBe("haiku");
    expect(resolveRun(cat.critic, "judge").model).toBe("haiku");
  });

  it("the critic picks its schema by phase; no other role has variants", () => {
    const cat = loadAll();
    expect(resolveRun(cat.critic, "report").schema).toBe("CriticReport");
    expect(resolveRun(cat.critic, "vote").schema).toBe("VoteBallot");
    expect(resolveRun(cat.critic, "cross").schema).toBe("CrossExamination");
    expect(resolveRun(cat.critic, "judge").schema).toBe("CriticJudge");
    expect(() => resolveRun(cat.coder, "nope")).toThrow(/no variant/);
    for (const t of SHIPPED_ROLES) if (t !== "critic") expect(cat[t].variants, t).toBeUndefined();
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
    expect(bad({ writes: ["dialogue"] }).success).toBe(false);
    expect(bad({ extra: 1 }).success).toBe(false);
  });
});

describe("critic judge schema", () => {
  it("clusters 1..12 findings per group, at most 5 groups, and allows no noop", () => {
    const ok = { clusters: [{ findingIds: ["f-1", "f-2"], summary: "Same door bug." }] };
    expect(CriticJudge.safeParse(ok).success).toBe(true);
    expect(CriticJudge.safeParse({ clusters: [] }).success).toBe(true);
    expect(CriticJudge.safeParse({ clusters: [{ findingIds: [], summary: "x" }] }).success).toBe(
      false,
    );
    expect(
      CriticJudge.safeParse({ clusters: Array.from({ length: 6 }, () => ok.clusters[0]) }).success,
    ).toBe(false);
    expect(CriticJudge.safeParse({ ...ok, noop: "nothing" }).success).toBe(false);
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
    edited.coder.model = "opus";
    const next = promptPins(edited, texts());
    expect(next.coder).not.toBe(base.coder);
    expect(next.scribe).toBe(base.scribe);
  });

  it("changes when a limit, tool or schema name in the entry changes", () => {
    const edited = structuredClone(cat);
    edited.sound.maxTurns = 4;
    expect(promptPins(edited, texts()).sound).not.toBe(base.sound);
    const other = structuredClone(cat);
    other.archivist.schema = "CoderReport";
    expect(promptPins(other, texts()).archivist).not.toBe(base.archivist);
  });

  it("changes when the output schema changes", () => {
    const changed = {
      ...CATALOGUE_SCHEMAS,
      DesignerReport: z.strictObject({ mood: z.string().max(40).describe("The mood.") }),
    };
    const next = promptPins(cat, texts(), changed);
    expect(next.designer).not.toBe(base.designer);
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
});

describe("a role with no catalogue entry", () => {
  const coder = "coder" as BotType;

  it("entryOf gives the entry, and refuses a missing one with a typed error", () => {
    const { coder: _dropped, ...withoutCoder } = loadCatalogue();
    const cat: Catalogue = withoutCoder;
    expect(entryOf(cat, "designer").type).toBe("designer");
    expect(() => entryOf(cat, coder)).toThrow(UnknownRoleError);
    expect(() => entryOf(cat, coder)).toThrow(/role not available yet: coder/);
    expect(() => entryOf(cat, "planner" as BotType)).toThrow(UnknownRoleError);
    expect(() => entryOf(cat, "toString" as BotType)).toThrow(UnknownRoleError);
  });

  it("promptPin refuses it; promptPins skips it", () => {
    const cat: Catalogue = loadCatalogue();
    const all = loadAll();
    const { sound, ...rest } = all;
    expect(sound.type).toBe("sound");
    const partial: Catalogue = rest;
    expect(() => promptPin(partial, "sound", {})).toThrow(UnknownRoleError);
    const texts: Record<string, string> = {};
    for (const t of SHIPPED_ROLES) for (const f of promptFiles(all[t])) texts[f] = `prompt ${f}`;
    const pins = promptPins(partial, texts);
    expect(pins.sound).toBeUndefined();
    expect(pins.scribe).toBe(promptPins(cat, texts).scribe);
  });
});
