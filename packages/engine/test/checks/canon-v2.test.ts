import { fileURLToPath } from "node:url";
import type { Blueprint, CanonClaim, DatasetRelationship, DatasetWorld } from "@ce/contracts";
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
const tile = { x: 1, y: 1 };
const canon = (...facts: string[]) => ({ kind: "canon" as const, facts });
const room = (placeId: string, name: string, to: string) => ({
  placeId,
  name,
  width: 1,
  height: 1,
  tiles: [[0]],
  collision: [[false]],
  exits: [{ to, at: { x: 0, y: 0 } }],
  provenance: canon(placeId),
});

/** A mystery in Mossglen that canon v2 should accept without a single issue. */
const clean = (): Extract<Blueprint, { gameType: "mystery" }> => ({
  gameType: "mystery",
  meta: {
    id: "bp-moss",
    worldId: "mossglen",
    title: "The Moss Key",
    logline: "Pip searches Mossglen Valley for the Moss Key.",
    prompt: "a small mystery",
    setupAnswers: [],
    createdAt: "2026-12-06T00:00:00.000Z",
  },
  cast: [
    {
      characterId: "pip-character",
      name: "Pip",
      role: "player",
      placeId: "mossglen-valley-location",
      tile,
      behavior: "idle",
      provenance: canon("pip-character"),
    },
    {
      characterId: "moth-warden-character",
      name: "Moth Warden",
      role: "culprit",
      placeId: "old-bridge-landmark",
      tile,
      behavior: "patrol",
      provenance: {
        kind: "invented",
        buildsOn: ["moth-warden-character", "old-bridge-landmark"],
        note: "The Warden keeps the key while guarding the bridge.",
      },
    },
    {
      characterId: "old-fern-character",
      name: "Old Fern",
      role: "witness",
      placeId: "fern-hollow-landmark",
      tile,
      behavior: "idle",
      provenance: canon("old-fern-character"),
    },
  ],
  places: [
    room("mossglen-valley-location", "Mossglen Valley", "old-bridge-landmark"),
    room("old-bridge-landmark", "Old Bridge", "mossglen-valley-location"),
  ],
  objects: [
    {
      objectId: "moss-key-object",
      name: "Moss Key",
      placeId: "old-bridge-landmark",
      tile,
      interaction: "collect",
      clueId: "c1",
      provenance: canon("moss-key-object"),
    },
  ],
  dialogue: [
    {
      characterId: "old-fern-character",
      start: "n1",
      nodes: [
        {
          id: "n1",
          line: "I saw the Warden near the Old Bridge with Pip's Brass Lantern.",
          kind: "fact",
          traits: [],
          cites: ["old-bridge-landmark", "brass-lantern-object"],
          choices: [{ text: "Ask about the Lantern Guild", next: "n2" }],
        },
        {
          id: "n2",
          line: "Old Fern hums. Fern Hollow is quiet since the Lantern Lighting.",
          kind: "flavour",
          traits: [],
          cites: [],
        },
      ],
    },
  ],
  logic: { variables: [], winWhen: { hasClue: "c1" } },
  art: { styleId: "storybook", palette: [], assets: [] },
  mystery: {
    culprit: "moth-warden-character",
    motive: "The Moth Warden wanted the Moss Key to bar the Old Bridge.",
    clues: [
      {
        id: "c1",
        text: "Moth dust on the Moss Key.",
        foundAt: { objectId: "moss-key-object", characterId: "moth-warden-character" },
        implies: "moth-warden-character",
        provenance: canon("moss-key-object", "moth-warden-character"),
      },
    ],
  },
});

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

describe("checkCanonV2 clean blueprint", () => {
  it("accepts a blueprint that only uses dataset slugs and names", () => {
    expect(checkCanonV2(mini, { blueprint: clean() })).toEqual({ errors: [], warnings: [] });
  });

  it("accepts a prebuilt index as well as the world", () => {
    const index = indexDataset(mini);
    expect(checkCanonV2(index, { blueprint: clean() })).toEqual({ errors: [], warnings: [] });
  });
});

describe("checkCanonV2 refs", () => {
  it("rejects an unknown slug, once per slug", () => {
    const bp = clean();
    bp.mystery.culprit = "ghost-character";
    must(bp.mystery.clues[0]).implies = "ghost-character";
    const r = checkCanonV2(mini, { blueprint: bp });
    expect(only(r.errors)).toMatchObject({
      code: "unknown-slug",
      path: "mystery.culprit",
      slugs: ["ghost-character"],
    });
  });

  it("rejects a legacy FactId", () => {
    const bp = clean();

    expect(only(checkCanonV2(mini, { blueprint: bp }).errors)).toMatchObject({
      code: "legacy-id",
      path: "cast[0].provenance.facts[0]",

    });
  });

  it.each([
    [
      "cast[1].characterId",
      (bp: ReturnType<typeof clean>) => (must(bp.cast[1]).characterId = "moss-key-object"),
    ],
    [
      "cast[0].placeId",
      (bp: ReturnType<typeof clean>) => (must(bp.cast[0]).placeId = "pip-character"),
    ],
    [
      "places[0].exits[0].to",
      (bp: ReturnType<typeof clean>) =>
        (must(must(bp.places[0]).exits[0]).to = "lantern-lighting-event"),
    ],
    [
      "objects[0].objectId",
      (bp: ReturnType<typeof clean>) => (must(bp.objects[0]).objectId = "old-bridge-landmark"),
    ],
    [
      "mystery.culprit",
      (bp: ReturnType<typeof clean>) => (bp.mystery.culprit = "lantern-guild-faction"),
    ],
    [
      "mystery.clues[0].foundAt.characterId",
      (bp: ReturnType<typeof clean>) =>
        (must(bp.mystery.clues[0]).foundAt.characterId = "brass-lantern-object"),
    ],
  ])("rejects a slug of the wrong type at %s", (path, mutate) => {
    const bp = clean();
    mutate(bp);
    const errors = checkCanonV2(mini, { blueprint: bp }).errors.filter((i) => i.path === path);
    expect(only(errors)).toMatchObject({ code: "wrong-type" });
  });

  it("accepts a landmark or a location as a place", () => {
    const bp = clean();
    must(bp.cast[0]).placeId = "fern-hollow-landmark";
    expect(checkCanonV2(mini, { blueprint: bp }).errors).toEqual([]);
  });

  it("checks explore collectibles and hazards", () => {
    const { mystery: _m, gameType: _g, ...shared } = clean();
    const bp: Blueprint = {
      ...shared,
      gameType: "explore",
      explore: {
        goal: "Light every lantern in Mossglen Valley.",
        collectibles: ["brass-lantern-object", "rule.no-running"],
        hazards: [{ ruleId: "bridge-standoff-event", characterId: "old-bridge-landmark" }],
      },
    };
    const r = checkCanonV2(mini, { blueprint: bp });
    expect(r.errors.map((i) => [i.code, i.path])).toEqual([
      ["legacy-id", "explore.collectibles[1]"],
      ["wrong-type", "explore.hazards[0].characterId"],
    ]);
  });
});

describe("checkCanonV2 names", () => {
  it("warns about a capitalised name the dataset does not know", () => {
    const bp = clean();
    must(must(bp.dialogue[0]).nodes[1]).line = "I heard Zorblax Quint crossing the bridge.";
    const issue = only(checkCanonV2(mini, { blueprint: bp }).warnings);
    expect(issue).toMatchObject({ code: "unknown-name", path: "dialogue[0].nodes[1].line" });
    expect(issue.message).toContain("Zorblax Quint");
  });

  it("resolves full names, tails, possessives and leading common words", () => {
    const bp = clean();
    must(must(bp.dialogue[0]).nodes[1]).line =
      "Ask the Warden. The Moth Warden's lamp lit Fern Hollow and the Old Bridge for Pip.";
    expect(checkCanonV2(mini, { blueprint: bp })).toEqual({ errors: [], warnings: [] });
  });

  it("keeps lowercase joiners inside an unknown name", () => {
    const bp = clean();
    must(must(bp.dialogue[0]).nodes[1]).line = "Ask the Duke of Zorbia about it.";
    expect(only(checkCanonV2(mini, { blueprint: bp }).warnings).message).toContain(
      '"Duke of Zorbia"',
    );
  });

  it("warns when a partial name is ambiguous and lists the candidates", () => {
    const world: DatasetWorld = {
      ...mini,
      objects: [
        ...mini.objects,
        { type: "object", name: "Iron Lantern", slug: "iron-lantern-object", data: {} },
      ],
    };
    const bp = clean();
    must(must(bp.dialogue[0]).nodes[1]).line = "Bring me the Lantern before dusk.";
    expect(checkCanonV2(mini, { blueprint: bp }).warnings).toEqual([]); // one tail: Brass Lantern
    const issue = only(checkCanonV2(world, { blueprint: bp }).warnings);
    expect(issue.code).toBe("unknown-name");
    expect(issue.message).toContain("brass-lantern-object");
    expect(issue.message).toContain("iron-lantern-object");
  });

  it("errors on an out-of-world name the dataset lacks", () => {
    const bp = clean();

    const r = checkCanonV2(mini, { blueprint: bp });
    expect(only(r.errors)).toMatchObject({
      code: "out-of-world",
      path: "mystery.clues[0].text",
    });
    expect(r.warnings).toEqual([]);
  });

  it("accepts an out-of-world name that this dataset does contain", () => {
    const world: DatasetWorld = {
      ...mini,
      characters: [
        ...mini.characters,

      ],
    };
    const bp = clean();

    expect(checkCanonV2(world, { blueprint: bp })).toEqual({ errors: [], warnings: [] });
  });

  it("warns, never errors, when a display name names a different entity than its slug", () => {
    const bp = clean();
    must(bp.cast[0]).name = "Moth Warden";
    const r = checkCanonV2(mini, { blueprint: bp });
    expect(r.errors).toEqual([]);
    expect(only(r.warnings)).toMatchObject({
      severity: "warning",
      code: "name-mismatch",
      path: "cast[0].name",
      slugs: ["pip-character", "moth-warden-character"],
    });
  });

  it("accepts a short display name that is part of its own entity's name", () => {
    // "Fern" is exactly another character's name, but it is also part of "Old Fern".
    const world: DatasetWorld = {
      ...mini,
      characters: [
        ...mini.characters,
        { type: "character", name: "Fern", slug: "fern-character", data: {} },
      ],
    };
    const bp = clean();
    must(bp.cast[2]).name = "Fern";
    must(bp.places[1]).name = "Bridge";
    expect(checkCanonV2(world, { blueprint: bp })).toEqual({ errors: [], warnings: [] });
  });

  it("resolves a canonical name that is itself possessive", () => {
    const world: DatasetWorld = {
      ...mini,
      landmarks: [
        ...mini.landmarks,
        { type: "landmark", name: "Warden's Lantern", slug: "wardens-lantern-landmark", data: {} },
      ],
    };
    const bp = clean();
    must(must(bp.dialogue[0]).nodes[1]).line = "Meet me at the Warden's Lantern tonight.";
    expect(checkCanonV2(world, { blueprint: bp })).toEqual({ errors: [], warnings: [] });
  });

  it("does not call an ambiguous name that the dataset contains out-of-world", () => {
    const world: DatasetWorld = {
      ...mini,
      characters: [
        ...mini.characters,

      ],
      objects: [
        ...mini.objects,

      ],
    };
    const bp = clean();

    const r = checkCanonV2(world, { blueprint: bp });
    expect(r.errors).toEqual([]);
    const issue = only(r.warnings);
    expect(issue.code).toBe("unknown-name");

  });

  it("does not treat an all-capitalised title as evidence", () => {
    const bp = clean();
    bp.meta.title = "Lights Over Mossglen";
    expect(checkCanonV2(mini, { blueprint: bp }).warnings).toEqual([]);
  });
});

describe("checkCanonV2 claims", () => {
  it("errors on unknown and legacy subjects or objects", () => {
    const r = checkCanonV2(mini, {
      claims: [
        claim("ghost-character", "knows", "pip-character"),

      ],
    });
    expect(r.errors.map((i) => [i.code, i.path, i.slugs])).toEqual([
      ["unknown-slug", "claims[0]", ["ghost-character"]],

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
    const bp = clean();
    bp.mystery.culprit = "ghost-character";
    must(must(bp.dialogue[0]).nodes[1]).line = "Zorblax met Quint Morrow by the Old Bridge.";
    const claims = [
      claim("pip-character", "lives_in", "fern-hollow-landmark"),
      claim("pip-character", "knows", "moth-warden-character"),
    ];
    const a = checkCanonV2(mini, { blueprint: bp, claims });
    const b = checkCanonV2(indexDataset(mini), { blueprint: bp, claims });
    expect(b).toEqual(a);
    expect(a.errors.length + a.warnings.length).toBeGreaterThanOrEqual(4);
    const ids = [...a.errors, ...a.warnings].map((i) => i.issueId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{12}$/);
  });

  const byCode = (issues: CanonV2Issue[], code: string) =>
    must(issues.find((i) => i.code === code));

  it("keeps an issue's id when a dialogue node is inserted before it", () => {
    const bp = clean();
    must(must(bp.dialogue[0]).nodes[1]).line = "I heard Zorblax Quint crossing the bridge.";
    const before = byCode(checkCanonV2(mini, { blueprint: bp }).warnings, "unknown-name");
    expect(before.path).toBe("dialogue[0].nodes[1].line");
    must(bp.dialogue[0]).nodes.unshift({
      id: "n0",
      line: "Pip waits by the brook.",
      kind: "flavour",
      traits: [],
      cites: [],
    });
    const after = byCode(checkCanonV2(mini, { blueprint: bp }).warnings, "unknown-name");
    expect(after.path).toBe("dialogue[0].nodes[2].line");
    expect(after.issueId).toBe(before.issueId);
  });

  it("keeps ref and name issue ids when a cast member or clue is inserted before them", () => {
    const bp = clean();
    must(bp.cast[2]).placeId = "pip-character";

    const r1 = checkCanonV2(mini, { blueprint: bp });
    bp.cast.unshift({ ...must(bp.cast[0]), characterId: "old-fern-character", name: "Old Fern" });
    bp.mystery.clues.unshift({ ...must(bp.mystery.clues[0]), id: "c0", text: "Moss." });
    const r2 = checkCanonV2(mini, { blueprint: bp });
    const typeError = (r: typeof r1, path: string) =>
      must(r.errors.find((i) => i.code === "wrong-type" && i.path === path));
    expect(typeError(r2, "cast[3].placeId").issueId).toBe(typeError(r1, "cast[2].placeId").issueId);
    const outOfWorld = (r: typeof r1) => byCode(r.errors, "out-of-world");
    expect(outOfWorld(r2).path).toBe("mystery.clues[1].text");
    expect(outOfWorld(r2).issueId).toBe(outOfWorld(r1).issueId);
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
