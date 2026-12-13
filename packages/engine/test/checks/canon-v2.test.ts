import { fileURLToPath } from "node:url";
import type { CanonClaim, DatasetRelationship, DatasetWorld } from "@ce/contracts";
import { loadDataset } from "@ce/world";
import { beforeAll, describe, expect, it } from "vitest";
import { type CanonV2Issue, checkCanonV2, indexDataset, RELATION_POLICY } from "../../src/checks";

const FIXTURE = fileURLToPath(
  new URL("../../../world/test/fixtures/mini-dataset", import.meta.url),
);

let mini: DatasetWorld;
beforeAll(async () => {
  mini = (await loadDataset(FIXTURE)).world;
});

/** The mini dataset plus extra relationships, built in memory (the shared fixture stays untouched). */
const withRels = (...rels: [string, string, string][]): DatasetWorld => ({
  ...mini,
  relationships: [
    ...mini.relationships,
    ...rels.map(([fromSlug, type, toSlug]): DatasetRelationship => ({ fromSlug, type, toSlug })),
  ],
});

const must = <T>(v: T | undefined): T => {
  if (v === undefined) throw new Error("fixture");
  return v;
};
const claim = (subject: string, relation: string, object: string): CanonClaim => ({
  subject,
  relation,
  object,
});
const only = (issues: CanonV2Issue[]) => {
  expect(issues).toHaveLength(1);
  return issues[0] as CanonV2Issue;
};
const claimReport = (world: DatasetWorld, c: CanonClaim) => checkCanonV2(world, { claims: [c] });
const expectPass = (world: DatasetWorld, c: CanonClaim) =>
  expect(claimReport(world, c)).toEqual({ errors: [], warnings: [] });
const expectError = (world: DatasetWorld, c: CanonClaim, code: string) => {
  const r = claimReport(world, c);
  expect(r.warnings).toEqual([]);
  return expect(only(r.errors)).toMatchObject({ severity: "error", code, path: "claims[0]" });
};
const expectWarning = (world: DatasetWorld, c: CanonClaim, code: string) => {
  const r = claimReport(world, c);
  expect(r.errors).toEqual([]);
  return expect(only(r.warnings)).toMatchObject({ severity: "warning", code, path: "claims[0]" });
};

describe("checkCanonV2 claims", () => {
  it("accepts a true claim, from the world or from a prebuilt index", () => {
    const c = claim("pip-character", "owns", "brass-lantern-object");
    expectPass(mini, c);
    expect(checkCanonV2(indexDataset(mini), { claims: [c] })).toEqual({ errors: [], warnings: [] });
  });

  it("reports an unknown slug once per claim, and an identical claim once", () => {
    const c = claim("ghost-character", "knows", "pip-character");
    const r = checkCanonV2(mini, {
      claims: [c, c, claim("ghost-character", "knows", "old-fern-character")],
    });
    expect(r.errors.map((i) => [i.code, i.path, i.slugs])).toEqual([
      ["unknown-slug", "claims[0]", ["ghost-character"]],
      ["unknown-slug", "claims[2]", ["ghost-character"]],
    ]);
  });

  it("errors on unknown and legacy subjects or objects", () => {
    const r = checkCanonV2(mini, {
      claims: [
        claim("ghost-character", "knows", "pip-character"),
        claim("pip-character", "owns", "obj.lantern"),
      ],
    });
    expect(r.errors.map((i) => [i.code, i.path, i.slugs])).toEqual([
      ["unknown-slug", "claims[0]", ["ghost-character"]],
      ["legacy-id", "claims[1]", ["obj.lantern"]],
    ]);
  });

  it("warns about a relation type nobody knows", () => {
    expectWarning(
      mini,
      claim("pip-character", "sings_to", "moth-warden-character"),
      "unknown-relation",
    );
  });

  it("accepts a relation type the dataset uses even if the policy table does not list it", () => {
    const world = withRels(["pip-character", "polishes", "brass-lantern-object"]);
    expect(RELATION_POLICY).not.toHaveProperty("polishes");
    expectPass(world, claim("pip-character", "polishes", "brass-lantern-object"));
    expectWarning(world, claim("pip-character", "polishes", "moss-key-object"), "unsupported");
  });

  it("names the claim's line in the message", () => {
    const r = checkCanonV2(mini, {
      claims: [{ ...claim("pip-character", "lives_in", "fern-hollow-landmark"), lineId: "n7" }],
    });
    expect(only(r.errors).message).toContain("n7");
  });

  describe("single-valued relations", () => {
    it.each([
      ["lives_in", "pip-character", "mossglen-valley-location", "fern-hollow-landmark"],
      ["located_in", "moss-key-object", "fern-hollow-landmark", "old-bridge-landmark"],
      ["occurs_at", "lantern-lighting-event", "old-bridge-landmark", "fern-hollow-landmark"],
      ["part_of", "old-bridge-landmark", "mossglen-valley-location", "fern-hollow-landmark"],
    ])(
      "%s: match passes, another object contradicts, no dataset value is unsupported",
      (rel, subject, object, other) => {
        const world = withRels(["moss-key-object", "located_in", "fern-hollow-landmark"]);
        expectPass(world, claim(subject, rel, object));
        const err = claimReport(world, claim(subject, rel, other)).errors;
        expect(only(err)).toMatchObject({ code: "contradiction", slugs: [subject, other, object] });
        expectWarning(world, claim("brass-lantern-object", rel, other), "unsupported");
      },
    );

    it("does not call a containing or contained place a contradiction", () => {
      // Pip lives in Mossglen Valley; the Old Bridge is part of it.
      expectWarning(mini, claim("pip-character", "lives_in", "old-bridge-landmark"), "unsupported");
    });

    it("accepts any one of several dataset values", () => {
      const world = withRels(["pip-character", "lives_in", "fern-hollow-landmark"]);
      expectPass(world, claim("pip-character", "lives_in", "fern-hollow-landmark"));
      expectPass(world, claim("pip-character", "lives_in", "mossglen-valley-location"));
    });
  });

  describe("belongs_to", () => {
    // Policy: a plain directed relation, not single-valued. Real data points belongs_to at factions,
    // characters and places alike, so one subject can belong to several; another object is unsupported.
    it("is not single-valued", () => {
      expect(RELATION_POLICY.belongs_to).toEqual({});
    });

    it("accepts both objects of a subject that belongs to a faction and a character", () => {
      const world = withRels(
        ["moss-key-object", "belongs_to", "lantern-guild-faction"],
        ["moss-key-object", "belongs_to", "old-fern-character"],
      );
      expectPass(world, claim("moss-key-object", "belongs_to", "lantern-guild-faction"));
      expectPass(world, claim("moss-key-object", "belongs_to", "old-fern-character"));
      expectWarning(world, claim("moss-key-object", "belongs_to", "pip-character"), "unsupported");
    });

    it("warns, never errors, when only another object type is stated", () => {
      const world = withRels(["old-fern-character", "belongs_to", "lantern-guild-faction"]);
      expectWarning(
        world,
        claim("old-fern-character", "belongs_to", "moth-warden-character"),
        "unsupported",
      );
    });
  });

  describe("owns", () => {
    it("passes the dataset owner, contradicts another owner, flags an unknown object", () => {
      expectPass(mini, claim("pip-character", "owns", "brass-lantern-object"));
      expectError(
        mini,
        claim("moth-warden-character", "owns", "brass-lantern-object"),
        "contradiction",
      );
      expectWarning(mini, claim("moth-warden-character", "owns", "moss-key-object"), "unsupported");
    });

    it("lets one owner own several objects", () => {
      expectWarning(mini, claim("pip-character", "owns", "moss-key-object"), "unsupported");
    });

    it("counts an object that belongs_to a character as owned by that character", () => {
      const world = withRels(["moss-key-object", "belongs_to", "old-fern-character"]);
      expectPass(world, claim("old-fern-character", "owns", "moss-key-object"));
      const err = only(
        claimReport(world, claim("moth-warden-character", "owns", "moss-key-object")).errors,
      );
      expect(err).toMatchObject({
        code: "contradiction",
        slugs: ["moth-warden-character", "moss-key-object", "old-fern-character"],
      });
      expect(err.message).toContain("moss-key-object belongs_to old-fern-character");
    });

    it("does not treat belonging to a faction as ownership", () => {
      const world = withRels(["moss-key-object", "belongs_to", "lantern-guild-faction"]);
      expectWarning(world, claim("old-fern-character", "owns", "moss-key-object"), "unsupported");
      expectWarning(
        world,
        claim("lantern-guild-faction", "owns", "moss-key-object"),
        "unsupported",
      );
    });

    it("does not let a non-character contradict a character owner stated by belongs_to", () => {
      const world = withRels(["moss-key-object", "belongs_to", "old-fern-character"]);
      expectWarning(
        world,
        claim("lantern-guild-faction", "owns", "moss-key-object"),
        "unsupported",
      );
    });

    it("does not accept the reverse direction", () => {
      expectWarning(mini, claim("brass-lantern-object", "owns", "pip-character"), "unsupported");
    });
  });

  describe("symmetric relations", () => {
    it.each(["related_to", "knows", "allied_with", "conflicts_with"])(
      "%s matches in either direction",
      (rel) => {
        const world = withRels(["pip-character", rel, "old-fern-character"]);
        expectPass(world, claim("pip-character", rel, "old-fern-character"));
        expectPass(world, claim("old-fern-character", rel, "pip-character"));
        expectWarning(world, claim("pip-character", rel, "moth-warden-character"), "unsupported");
      },
    );

    it.each([
      ["allied_with", "conflicts_with"],
      ["conflicts_with", "allied_with"],
    ])("%s contradicts a dataset %s on the same pair", (rel, opposite) => {
      const world = withRels(["moth-warden-character", opposite, "pip-character"]);
      expectError(world, claim("pip-character", rel, "moth-warden-character"), "contradiction");
    });
  });

  describe("directed relations", () => {
    it.each([
      "participates_in",
      "caused",
      "works_for",
      "controls",
      "member_of",
      "uses",
      "seeks",
      "influences",
      "protects",
      "guards",
    ])("%s matches only as stated", (rel) => {
      const world = withRels(["old-fern-character", rel, "bridge-standoff-event"]);
      expectPass(world, claim("old-fern-character", rel, "bridge-standoff-event"));
      expectWarning(
        world,
        claim("bridge-standoff-event", rel, "old-fern-character"),
        "unsupported",
      );
      expectWarning(
        world,
        claim("old-fern-character", rel, "lantern-lighting-event"),
        "unsupported",
      );
    });
  });

  describe("mention links", () => {
    it.each(["other", "references_character", "references_landmark"])(
      "%s is an association, not support",
      (rel) => {
        const world = withRels(["old-fern-character", rel, "moth-warden-character"]);
        expectPass(world, claim("old-fern-character", rel, "moth-warden-character"));
        const issue = only(
          claimReport(world, claim("moth-warden-character", "knows", "old-fern-character"))
            .warnings,
        );
        expect(issue.code).toBe("unsupported");
        expect(issue.message).toContain("mention");
      },
    );
  });

  it("covers every relation in the policy table", () => {
    expect(Object.keys(RELATION_POLICY).sort()).toEqual(
      [
        "allied_with",
        "belongs_to",
        "caused",
        "conflicts_with",
        "controls",
        "guards",
        "influences",
        "knows",
        "lives_in",
        "located_in",
        "member_of",
        "occurs_at",
        "other",
        "owns",
        "part_of",
        "participates_in",
        "protects",
        "related_to",
        "seeks",
        "uses",
        "works_for",
      ].sort(),
    );
  });
});

describe("checkCanonV2 determinism", () => {
  it("gives the same issues, ids and order on every run", () => {
    const claims = [
      claim("ghost-character", "knows", "pip-character"),
      claim("pip-character", "owns", "obj.lantern"),
      claim("pip-character", "lives_in", "fern-hollow-landmark"),
      claim("pip-character", "knows", "moth-warden-character"),
    ];
    const a = checkCanonV2(mini, { claims });
    const b = checkCanonV2(indexDataset(mini), { claims });
    expect(b).toEqual(a);
    expect(a.errors.length + a.warnings.length).toBe(4);
    const ids = [...a.errors, ...a.warnings].map((i) => i.issueId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{12}$/);
  });

  it("keeps claim issue ids when claims are reordered", () => {
    const claims = [
      claim("pip-character", "lives_in", "fern-hollow-landmark"),
      { ...claim("pip-character", "knows", "moth-warden-character"), lineId: "n2" },
      claim("ghost-character", "knows", "pip-character"),
    ];
    const byKey = (r: ReturnType<typeof checkCanonV2>) =>
      new Map([...r.errors, ...r.warnings].map((i) => [`${i.code}:${i.slugs.join(",")}`, i]));
    const a = byKey(checkCanonV2(mini, { claims }));
    const b = byKey(checkCanonV2(mini, { claims: [...claims].reverse() }));
    expect(a.size).toBe(3);
    expect(
      must(b.get("contradiction:pip-character,fern-hollow-landmark,mossglen-valley-location")).path,
    ).toBe("claims[2]");
    for (const [k, issue] of a) expect(must(b.get(k)).issueId).toBe(issue.issueId);
  });

  it("gives claims that differ only by line different ids", () => {
    const c = claim("pip-character", "knows", "moth-warden-character");
    const r = checkCanonV2(mini, {
      claims: [
        { ...c, lineId: "n1" },
        { ...c, lineId: "n2" },
      ],
    });
    const ids = r.warnings.map((i) => i.issueId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });
});
