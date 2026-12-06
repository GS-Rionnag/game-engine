/** WO12.B5: the catalogue entries of the studio roles. The mystery entries are covered by bot-catalogue.test.ts. */
import { ROLE_WRITE_ROOTS, STUDIO_ROLES } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  CATALOGUE_SCHEMAS,
  CatalogueEntry,
  entryOf,
  loadCatalogue,
  MCP_SERVERS,
  promptPin,
  promptPins,
  resolveRun,
  studioRun,
} from "../../src/stages/bots/catalogue";
import { ROLE_REPORT_SCHEMAS, STUDIO_SCHEMAS } from "../../src/stages/bots/role-schemas";

const cat = loadCatalogue();
const NEW = ["designer", "coder", "sound", "builder", "tester"] as const;
const OVERLAP = ["archivist", "scribe", "artist", "inspector"] as const;
const SCHEMA_OF = {
  archivist: "ArchivistReport",
  designer: "DesignerReport",
  coder: "CoderReport",
  artist: "ArtistReport",
  sound: "SoundReport",
  scribe: "ScribeReport",
  inspector: "InspectorStudioReport",
  builder: "BuilderReport",
  tester: "TesterReport",
} as const;

describe("studio catalogue", () => {
  it("has an entry for every one of the 11 studio roles", () => {
    for (const role of STUDIO_ROLES) expect(entryOf(cat, role).type).toBe(role);
  });

  it("gives every studio role a run that names its report schema", () => {
    for (const [role, schema] of Object.entries(SCHEMA_OF)) {
      const run = studioRun(cat, role as keyof typeof SCHEMA_OF);
      expect(run.schema, role).toBe(schema);
      expect(CATALOGUE_SCHEMAS[run.schema], role).toBe(STUDIO_SCHEMAS[schema]);
      expect(ROLE_REPORT_SCHEMAS[role as keyof typeof ROLE_REPORT_SCHEMAS]).toBe(
        STUDIO_SCHEMAS[schema],
      );
    }
    expect(studioRun(cat, "director").schema).toBe("DirectorTurn");
    expect(studioRun(cat, "critic").schema).toBe("CriticReport");
  });

  it("lists writes as globs equal to the role's ROLE_WRITE_ROOTS, in every studio run", () => {
    for (const role of STUDIO_ROLES) {
      const run = studioRun(cat, role);
      expect(run.writes, role).toEqual([...ROLE_WRITE_ROOTS[role]]);
    }
  });

  it("keeps the new roles' entries plain: globs, no plugin, no provider field", () => {
    for (const role of NEW) {
      const e = entryOf(cat, role);
      expect(e.writes, role).toEqual([...ROLE_WRITE_ROOTS[role]]);
      expect(e.plugin).toBeUndefined();
      expect(e.tools).toBe("");
      expect(Object.keys(e)).not.toContain("provider");
    }
  });

  it("gives the four overlapping roles a studio variant and leaves their mystery run as it was", () => {
    for (const role of OVERLAP) {
      const e = entryOf(cat, role);
      expect(e.variants?.studio, role).toBeDefined();
      expect(resolveRun(e).schema).not.toBe(SCHEMA_OF[role]);
      expect(resolveRun(e).writes).toEqual([]); // mystery writes are slot kinds
    }
  });

  it("gives code-writing roles the fs server and the tester the play server", () => {
    for (const role of ["designer", "coder", "sound", "builder", "artist", "scribe"] as const) {
      expect(studioRun(cat, role).mcp, role).toContain("fs");
    }
    expect(studioRun(cat, "tester").mcp).toEqual(["play"]);
    expect(studioRun(cat, "scribe").mcp).toEqual(["fs", "consult"]);
    expect(studioRun(cat, "archivist").mcp).toEqual([]);
    for (const role of STUDIO_ROLES) {
      for (const m of studioRun(cat, role).mcp) expect(MCP_SERVERS).toContain(m);
    }
  });

  it("runs every studio run on a Claude alias with tools from the enum, no plugin without tools", () => {
    for (const role of STUDIO_ROLES) {
      const run = studioRun(cat, role);
      expect(["sonnet", "haiku", "opus"]).toContain(run.model);
      expect(["", "Skill,Read"]).toContain(run.tools);
      if (run.tools === "") expect(run.plugin).toBeUndefined();
      expect(run.maxTurns).toBeGreaterThanOrEqual(3);
    }
  });

  describe("entry checks", () => {
    const ok = entryOf(cat, "coder");
    const bad = (patch: Record<string, unknown>) => CatalogueEntry.safeParse({ ...ok, ...patch });

    it("accepts the shipped entry", () => {
      expect(bad({}).success).toBe(true);
    });
    it("refuses globs outside the role's roots", () => {
      expect(bad({ writes: ["assets/**"] }).success).toBe(false);
      expect(bad({ writes: ["game.json"] }).success).toBe(false);
      expect(bad({ type: "tester", writes: ["src/**"] }).success).toBe(false);
      expect(bad({ type: "planner", writes: ["src/**"] }).success).toBe(false);
      expect(bad({ writes: ["src/game/**"] }).success).toBe(true);
    });
    it("refuses a malformed or duplicate glob, and an unknown MCP server or tool", () => {
      expect(bad({ writes: ["src/../x/**"] }).success).toBe(false);
      expect(bad({ writes: ["src/*.ts"] }).success).toBe(false);
      expect(bad({ writes: ["src/**", "src/**"] }).success).toBe(false);
      expect(bad({ mcp: ["fs", "shell"] }).success).toBe(false);
      expect(bad({ tools: "Bash" }).success).toBe(false);
    });
    it("vets a variant's globs against the roots too", () => {
      const art = entryOf(cat, "artist");
      const variant = (writes: string[]) =>
        CatalogueEntry.safeParse({ ...art, variants: { studio: { writes } } });
      expect(variant(["assets/**"]).success).toBe(true);
      expect(variant(["src/**"]).success).toBe(false);
      expect(variant(["assets/**", "assets/**"]).success).toBe(false);
    });
    it("refuses a per-role provider", () => {
      expect(bad({ provider: "codex" }).success).toBe(false);
    });
  });

  describe("pins", () => {
    const texts = Object.fromEntries(
      STUDIO_ROLES.flatMap((role) => {
        const e = entryOf(cat, role);
        const files = [
          resolveRun(e),
          ...Object.keys(e.variants ?? {}).map((v) => resolveRun(e, v)),
        ];
        return files.map((r) => [r.prompt, `prompt ${r.prompt}`]);
      }),
    );

    it("pins every studio role, and a changed prompt changes only its own role's pin", () => {
      const pins = promptPins(cat, texts);
      for (const role of STUDIO_ROLES) expect(pins[role], role).toMatch(/^[0-9a-f]{64}$/);
      const changed = promptPins(cat, { ...texts, "coder.md": "different" });
      expect(changed.coder).not.toBe(pins.coder);
      expect(changed.builder).toBe(pins.builder);
      expect(changed.tester).toBe(pins.tester);
    });

    it("moves a pin when the required-unless-waived fields of its schema change", () => {
      const base = promptPin(cat, "designer", texts);
      const looser = promptPin(cat, "designer", texts, CATALOGUE_SCHEMAS, undefined, {
        DesignerReport: [],
      });
      expect(looser).not.toBe(base);
    });
  });
});
