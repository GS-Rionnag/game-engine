/**
 * WO12.B5: the studio role reports are strict and bounded, their JSON Schemas are CLI-ready, and a refine never
 * throws on hostile input.
 */
import { DesignMeta } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { toCliJsonSchema } from "../../src/providers/claude/schema";
import {
  REPORT_ROLES,
  REQUIRED_UNLESS_WAIVED,
  ROLE_REPORT_SCHEMAS,
  STUDIO_SCHEMAS,
} from "../../src/stages/bots/role-schemas";
import { examples, finding, head, meta } from "./role-examples";

const CONTRACT_OWNED = new Set(["meta", "evidence", "findings"]);
const parse = (role: keyof typeof examples, value: unknown) =>
  ROLE_REPORT_SCHEMAS[role].safeParse(value);

describe("studio role reports", () => {
  it("covers every studio schema once", () => {
    expect(Object.keys(examples).sort()).toEqual([...REPORT_ROLES].sort());
    expect(Object.values(STUDIO_SCHEMAS)).toHaveLength(REPORT_ROLES.length);
  });

  it.each(REPORT_ROLES)("%s parses its valid example", (role) => {
    expect(parse(role, examples[role]).error?.issues ?? []).toEqual([]);
  });

  it.each(REPORT_ROLES)("%s rejects an unknown key", (role) => {
    expect(parse(role, { ...examples[role], extra: 1 }).success).toBe(false);
  });

  it.each(REPORT_ROLES)("%s output is plain JSON that survives a round trip", (role) => {
    const res = parse(role, examples[role]);
    expect(JSON.parse(JSON.stringify(res.data))).toEqual(res.data);
  });

  it.each(Object.keys(STUDIO_SCHEMAS))(
    "%s converts to a CLI JSON Schema, bounded and described",
    (name) => {
      const json = toCliJsonSchema(STUDIO_SCHEMAS[name as keyof typeof STUDIO_SCHEMAS]);
      expect(JSON.stringify(json)).not.toContain("$ref");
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
        if (n.type === "array" && n.maxItems === undefined)
          problems.push(`${path}: unbounded array`);
        if (
          n.type === "string" &&
          n.maxLength === undefined &&
          n.enum === undefined &&
          n.const === undefined &&
          n.pattern === undefined
        ) {
          problems.push(`${path}: unbounded string`);
        }
        const props = n.properties as Record<string, Record<string, unknown>> | undefined;
        for (const [k, v] of Object.entries(props ?? {})) {
          if (typeof v.description !== "string" || v.description.length === 0) {
            problems.push(`${path}.${k}: no description`);
          }
        }
        for (const [k, v] of Object.entries(n)) {
          if (k !== "properties" || path !== name) {
            walk(v, `${path}.${k}`);
            continue;
          }
          // `meta`, `evidence` and `findings` are the contracts' own schemas (DesignMeta, EvidenceRef, Finding):
          // their bounds are the contracts' tests'; this walk covers what B5 defines, and their list bound.
          for (const [pk, pv] of Object.entries(v as Record<string, Record<string, unknown>>)) {
            if (!CONTRACT_OWNED.has(pk)) walk(pv, `${path}.${k}.${pk}`);
            else if (pv.type === "array" && pv.maxItems === undefined) {
              problems.push(`${path}.${pk}: unbounded array`);
            }
          }
        }
      };
      walk(json, name);
      expect(problems).toEqual([]);
    },
  );

  it("puts noop and decline first, then summary and asks, in every maker report", () => {
    for (const role of REPORT_ROLES.filter((r) => r !== "tester")) {
      const json = toCliJsonSchema(ROLE_REPORT_SCHEMAS[role]) as {
        properties: Record<string, unknown>;
      };
      expect(Object.keys(json.properties).slice(0, 4), role).toEqual([
        "noop",
        "decline",
        "summary",
        "asks",
      ]);
    }
  });

  it("gives the tester no noop, decline or summary: exactly verdict, reason, evidence, findings", () => {
    const json = toCliJsonSchema(ROLE_REPORT_SCHEMAS.tester) as {
      properties: Record<string, unknown>;
    };
    expect(Object.keys(json.properties)).toEqual(["verdict", "reason", "evidence", "findings"]);
  });

  it("bounds summary, asks and the noop/decline reasons", () => {
    const ok = examples.coder;
    expect(parse("coder", { ...ok, summary: "x".repeat(400) }).success).toBe(true);
    expect(parse("coder", { ...ok, summary: "x".repeat(401) }).success).toBe(false);
    expect(parse("coder", { ...ok, asks: ["a", "b", "c"] }).success).toBe(true);
    expect(parse("coder", { ...ok, asks: ["a", "b", "c", "d"] }).success).toBe(false);
    expect(parse("coder", { ...ok, asks: [""] }).success).toBe(false);
    expect(parse("coder", { ...ok, noop: "x".repeat(200) }).success).toBe(true);
    expect(parse("coder", { ...ok, noop: "x".repeat(201) }).success).toBe(false);
    expect(parse("coder", { ...ok, decline: "x".repeat(201) }).success).toBe(false);
    expect(parse("coder", {}).success).toBe(false); // summary is required
  });

  describe("archivist", () => {
    it("takes at most 24 cards", () => {
      const card = examples.archivist.cards[0];
      const cards = (n: number) => ({ ...examples.archivist, cards: Array(n).fill(card) });
      expect(parse("archivist", cards(24)).success).toBe(true);
      expect(parse("archivist", cards(25)).success).toBe(false);
    });
  });

  describe("designer", () => {
    it("needs a valid DesignMeta", () => {
      expect(DesignMeta.safeParse(meta).success).toBe(true);
      expect(parse("designer", { ...head, meta: { ...meta, modules: [] } }).success).toBe(false);
      const wholeSrc = { ...meta, modules: [{ ...meta.modules[0], paths: ["src/**"] }] };
      expect(parse("designer", { ...head, meta: wholeSrc }).success).toBe(false);
    });
  });

  describe("artist and sound", () => {
    const art = examples.artist.assets[0];
    const snd = examples.sound.assets[0];
    const artists = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...art, path: `assets/a${i}.svg` }));
    it("bound the list to the files one order may write", () => {
      expect(parse("artist", { ...head, assets: artists(10) }).success).toBe(true);
      expect(parse("artist", { ...head, assets: artists(11) }).success).toBe(false);
    });
    it("keep the contracts' source enums and refuse a sound source of none", () => {
      for (const source of ["code", "ai-image", "uploads"]) {
        expect(parse("artist", { ...head, assets: [{ ...art, source }] }).success, source).toBe(
          true,
        );
      }
      expect(parse("artist", { ...head, assets: [{ ...art, source: "procedural" }] }).success).toBe(
        false,
      );
      for (const source of ["procedural", "ai-audio", "uploads"]) {
        expect(parse("sound", { ...head, assets: [{ ...snd, source }] }).success, source).toBe(
          true,
        );
      }
      expect(parse("sound", { ...head, assets: [{ ...snd, source: "none" }] }).success).toBe(false);
      expect(parse("sound", { ...head, assets: [{ ...snd, source: "code" }] }).success).toBe(false);
    });
    it("need alt (artist) and loop (sound), and the kinds of their own side", () => {
      const { alt: _alt, ...noAlt } = art;
      expect(parse("artist", { ...head, assets: [noAlt] }).success).toBe(false);
      expect(parse("artist", { ...head, assets: [{ ...art, kind: "sfx" }] }).success).toBe(false);
      const { loop: _loop, ...noLoop } = snd;
      expect(parse("sound", { ...head, assets: [noLoop] }).success).toBe(false);
      expect(parse("sound", { ...head, assets: [{ ...snd, kind: "image" }] }).success).toBe(false);
    });
    it("refuse a path outside the role's roots, a bad path and a duplicate (folded)", () => {
      const one = (role: "artist" | "sound", a: object) => parse(role, { ...head, assets: [a] });
      expect(one("artist", { ...art, path: "sounds/x.svg" }).success).toBe(false);
      expect(one("artist", { ...art, path: "../x.svg" }).success).toBe(false);
      expect(one("artist", { ...art, path: "src/assets/x.json" }).success).toBe(true);
      expect(one("sound", { ...snd, path: "assets/x.json" }).success).toBe(false);
      const twice = [art, { ...art, path: "ASSETS/sprites/Player.svg" }];
      expect(parse("artist", { ...head, assets: twice }).success).toBe(false);
    });
  });

  describe("inspector", () => {
    const r = examples.inspector;
    it("takes claims with a file line or a frame, never both or neither", () => {
      const c = r.claims[0];
      const at = (a: unknown) => parse("inspector", { ...r, claims: [{ ...c, at: a }] }).success;
      expect(at({ path: "src/a.ts", line: 1 })).toBe(true);
      expect(at({ frame: 0 })).toBe(true);
      expect(at({ path: "src/a.ts", line: 1, frame: 3 })).toBe(false);
      expect(at({})).toBe(false);
      expect(at({ path: "src/a.ts", line: 0 })).toBe(false);
      expect(at({ frame: 1_000_001 })).toBe(false);
      expect(at(undefined)).toBe(false);
    });
    it("bounds claims to 200 and rulings to 50", () => {
      const c = r.claims[0];
      expect(parse("inspector", { ...r, claims: Array(200).fill(c) }).success).toBe(true);
      expect(parse("inspector", { ...r, claims: Array(201).fill(c) }).success).toBe(false);
      expect(parse("inspector", { ...r, rulings: Array(50).fill(r.rulings[0]) }).success).toBe(
        true,
      );
      expect(parse("inspector", { ...r, rulings: Array(51).fill(r.rulings[0]) }).success).toBe(
        false,
      );
      expect(parse("inspector", { ...r, verdict: "maybe" }).success).toBe(false);
    });
  });

  describe("tester", () => {
    const r = examples.tester;
    it("takes 1 to 6 evidence refs, at most 8 findings and a known verdict", () => {
      expect(parse("tester", { ...r, evidence: [] }).success).toBe(false);
      expect(parse("tester", { ...r, evidence: Array(6).fill(r.evidence[0]) }).success).toBe(true);
      expect(parse("tester", { ...r, evidence: Array(7).fill(r.evidence[0]) }).success).toBe(false);
      expect(parse("tester", { ...r, findings: Array(8).fill(finding) }).success).toBe(true);
      expect(parse("tester", { ...r, findings: Array(9).fill(finding) }).success).toBe(false);
      expect(parse("tester", { ...r, verdict: "lost" }).success).toBe(false);
      expect(parse("tester", { ...r, reason: "" }).success).toBe(false);
      expect(parse("tester", { ...r, noop: "x" }).success).toBe(false);
    });
  });

  describe("noop and decline", () => {
    it.each(Object.keys(REQUIRED_UNLESS_WAIVED) as (keyof typeof REQUIRED_UNLESS_WAIVED)[])(
      "%s needs its work fields unless noop or decline is set",
      (name) => {
        const role = REPORT_ROLES.find((r) => STUDIO_SCHEMAS[name] === ROLE_REPORT_SCHEMAS[r]);
        if (role === undefined) throw new Error(`no role for ${name}`);
        const issues = parse(role, head).error?.issues ?? [];
        for (const field of REQUIRED_UNLESS_WAIVED[name]) {
          expect(
            issues.some((i) => i.path[0] === field),
            field,
          ).toBe(true);
        }
        expect(parse(role, { ...head, noop: "Nothing to change." }).success).toBe(true);
        expect(parse(role, { ...head, decline: "Not my job." }).success).toBe(true);
      },
    );
  });

  describe("hostile input never throws", () => {
    const hostile: unknown[] = [
      null,
      undefined,
      42,
      "x",
      [],
      {},
      { summary: 1 },
      JSON.parse('{"__proto__": {"polluted": true}, "summary": "x"}'),
      { ...head, assets: "nope", cards: 7, meta: [], claims: {}, rulings: null, verdict: {} },
      { ...head, assets: [null, 1, "x", [], {}, { path: 5 }, { path: {} }] },
      { ...head, assets: [{ path: "a".repeat(10_000), kind: "image", source: "code", alt: "x" }] },
      { ...head, assets: Array(5000).fill({ path: "assets/x.svg" }) },
      { ...head, claims: [{ at: null }, { at: { path: null } }, { at: { frame: "x" } }] },
      new Proxy({}, { get: () => 1, ownKeys: () => ["summary"] }),
      Object.create(null),
    ];
    it.each(REPORT_ROLES)("%s", (role) => {
      for (const h of hostile) {
        expect(() => ROLE_REPORT_SCHEMAS[role].safeParse(h)).not.toThrow();
      }
    });
  });
});
