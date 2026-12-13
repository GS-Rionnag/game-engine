import { fileURLToPath } from "node:url";
import type { DatasetWorld, ExtractedString, TextEntry } from "@ce/contracts";
import { loadDataset } from "@ce/world";
import { beforeAll, describe, expect, it } from "vitest";
import {
  CANON_STRING_LIMITS,
  canonStringsPass,
  checkCanonStrings,
} from "../../src/checks/canon-strings";
import { type CanonV2Report, indexDataset } from "../../src/checks/canon-v2";

/** The synthetic mystery world (Lanternwick); never a real world's data. */
const FIXTURE = fileURLToPath(new URL("../fixtures/mystery-dataset", import.meta.url));

let world: DatasetWorld;
beforeAll(async () => {
  world = (await loadDataset(FIXTURE)).world;
});

let nextId = 1;
const str = (text: string, line = 1, path = "src/text/ui.ts"): ExtractedString => ({
  id: `s-${nextId++}`,
  text,
  path,
  line,
  col: 1,
  kind: "literal",
});
const cap = (text: string, f: number, source: TextEntry["source"] = "canvas"): TextEntry => ({
  f,
  until: f + 30,
  text,
  source,
});

/** A distinct lowercase-letter word for each n. */
const letters = (n: number): string =>
  n.toString(26).replace(/./g, (d) => String.fromCharCode(97 + Number.parseInt(d, 26)));

describe("checkCanonStrings", () => {
  it("passes correct names and returns them as claims with their locations", () => {
    const r = checkCanonStrings(world, {
      extracted: [str("Talk to Ansel Vell at the Saltwort Market.", 7)],
      captured: [cap("Wren, the Tidekey is gone!", 42)],
    });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(canonStringsPass(r)).toBe(true);
    expect(r.claims).toEqual(
      expect.arrayContaining([
        {
          name: "Ansel Vell",
          slug: "ansel-vell-character",
          at: { path: "src/text/ui.ts", line: 7 },
        },
        {
          name: "Saltwort Market",
          slug: "saltwort-market-landmark",
          at: { path: "src/text/ui.ts", line: 7 },
        },
        { name: "Tidekey", slug: "tidekey-object", at: { frame: 42 } },
      ]),
    );
  });

  it("accepts a prebuilt index and partial name forms (a surname alone)", () => {
    const r = checkCanonStrings(indexDataset(world), {
      extracted: [str("Ask Vell about the Brine Compass.")],
      captured: [],
    });
    expect(r.warnings).toEqual([]);
    expect(r.claims.map((c) => c.slug)).toEqual(["ansel-vell-character", "brine-compass-object"]);
  });

  it("flags a misspelled name in a UI string with its path and line", () => {
    const r = checkCanonStrings(world, {
      extracted: [str("Ask Ansel Vel about the fair", 12, "src/scenes/hud.ts")],
      captured: [],
    });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatchObject({
      code: "unknown-name",
      severity: "warning",
      path: "src/scenes/hud.ts:12",
      at: { path: "src/scenes/hud.ts", line: 12 },
    });
    expect(r.warnings[0]?.message).toContain('"Vel"');
  });

  it("flags an unknown name, and a name from another story as an error", () => {
    const r = checkCanonStrings(world, {
      extracted: [str("Meet Captain Harrow by the canal.", 3), str("The Gloamwyrm is loose!", 4)],
      captured: [],
    });
    expect(r.warnings).toEqual([
      expect.objectContaining({ code: "unknown-name", at: { path: "src/text/ui.ts", line: 3 } }),
    ]);
    expect(r.warnings[0]?.message).toContain('"Captain Harrow"');
    expect(r.errors).toEqual([
      expect.objectContaining({ code: "out-of-world", at: { path: "src/text/ui.ts", line: 4 } }),
    ]);
    expect(canonStringsPass(r)).toBe(false);
  });

  it("flags one name made of two characters' partial names as a name mismatch", () => {
    const r = checkCanonStrings(world, {
      extracted: [str("Ask Wren Vell about it", 2), str("Wren's friend Vell", 3)],
      captured: [],
    });
    expect(r.warnings).toEqual([
      expect.objectContaining({
        code: "name-mismatch",
        slugs: ["ansel-vell-character", "wren-ostle-character"],
        at: { path: "src/text/ui.ts", line: 2 },
      }),
    ]);
  });

  it("reads all-caps text case-insensitively", () => {
    const r = checkCanonStrings(world, {
      extracted: [],
      captured: [
        cap("THE GLOAMWYRM", 1),
        cap("SALTWORT MARKET", 2),
        cap("Find the TIDEKEY now", 3),
        cap("Beware the MOTH QUEEN", 4),
      ],
    });
    expect(r.errors.map((e) => [e.code, e.at])).toEqual([
      ["out-of-world", { frame: 1 }],
      ["out-of-world", { frame: 4 }],
    ]);
    expect(r.claims).toEqual([
      { name: "Saltwort Market", slug: "saltwort-market-landmark", at: { frame: 2 } },
      { name: "Tidekey", slug: "tidekey-object", at: { frame: 3 } },
    ]);
    // Lone abbreviations are not names.
    const ui = checkCanonStrings(world, { extracted: [], captured: [cap("Press OK, HP 10", 5)] });
    expect([...ui.errors, ...ui.warnings]).toEqual([]);
  });

  it("does not warn on title-case UI labels, but still checks them for out-of-world names", () => {
    const labels = [
      "Main Menu",
      "Level Complete!",
      "Back To Title",
      "Quest Log",
      "Arrow Keys",
      "Boss Fight",
      "Captain Harrow",
    ];
    const r = checkCanonStrings(world, {
      extracted: [...labels.map((t, i) => str(t, i + 1)), str("Fight The Gloamwyrm", 20)],
      captured: [],
    });
    expect(r.warnings).toEqual([]);
    expect(r.errors).toEqual([
      expect.objectContaining({ code: "out-of-world", at: { path: "src/text/ui.ts", line: 20 } }),
    ]);
  });

  it("checks speaker labels, Unicode names and apostrophes inside names", () => {
    const extra: DatasetWorld = {
      ...world,
      characters: [
        ...world.characters,
        { type: "character", name: "Ölwen Marr", slug: "olwen-marr-character", data: {} },
        { type: "character", name: "Fen O'Brien", slug: "fen-obrien-character", data: {} },
      ],
    } as DatasetWorld;
    const r = checkCanonStrings(extra, {
      extracted: [
        str("Wren: The Tidekey is gone!", 1),
        str("Vel: Not my doing.", 2),
        str("WREN: Look!", 3),
        str("Ask Ölwen Marr and Fen O'Brien", 4),
        str("Ask Ölwen Mar about Fen O'Brian", 5),
      ],
      captured: [],
    });
    expect(r.claims.map((c) => [c.slug, c.at])).toEqual(
      expect.arrayContaining([
        ["wren-ostle-character", { path: "src/text/ui.ts", line: 1 }],
        ["wren-ostle-character", { path: "src/text/ui.ts", line: 3 }],
        ["olwen-marr-character", { path: "src/text/ui.ts", line: 4 }],
        ["fen-obrien-character", { path: "src/text/ui.ts", line: 4 }],
      ]),
    );
    expect(r.warnings.map((w) => [w.code, w.at, w.message.split('"')[1]])).toEqual([
      ["unknown-name", { path: "src/text/ui.ts", line: 2 }, "Vel"],
      ["unknown-name", { path: "src/text/ui.ts", line: 5 }, "Mar"],
      ["unknown-name", { path: "src/text/ui.ts", line: 5 }, "O'Brian"],
    ]);
  });

  it("stays fast on long capitalised runs and many distinct texts", () => {
    const long = Array.from({ length: 80 }, (_, i) => `Qa${letters(i)}`).join(" ");
    const t0 = performance.now();
    checkCanonStrings(world, { extracted: [str(long.slice(0, 500))], captured: [] });
    const captured = Array.from({ length: CANON_STRING_LIMITS.texts }, (_, i) =>
      cap(`Ask Ansel Vell about the Brine Compass near Qo${letters(i)} today`, i),
    );
    const r = checkCanonStrings(world, { extracted: [], captured });
    expect(r.skipped).toBe(0);
    expect(performance.now() - t0).toBeLessThan(5000);
  });

  it("is a CanonV2Report as is", () => {
    const stored: CanonV2Report = checkCanonStrings(world, { extracted: [], captured: undefined });
    expect(stored.errors[0]?.code).toBe("no-captured-text");
  });

  it("takes the out-of-world list from the input when given", () => {
    const r = checkCanonStrings(world, {
      extracted: [str("Beware the Gloam Serpent.")],
      captured: [],
      outOfWorld: ["Gloam Serpent"],
    });
    expect(r.errors.map((e) => e.code)).toEqual(["out-of-world"]);
  });

  it("checks captured-only text (canvas, no source literal) and locates it by frame", () => {
    const r = checkCanonStrings(world, {
      extracted: [str("Press Space to start")],
      captured: [cap("Dorit Marsh waves from the bridge.", 120)],
    });
    expect(r.warnings).toEqual([
      expect.objectContaining({ code: "unknown-name", path: "frame 120", at: { frame: 120 } }),
    ]);
    expect(r.warnings[0]?.message).toContain('"Dorit"');
  });

  it("reports text seen both in source and on screen once, at the source line", () => {
    const r = checkCanonStrings(world, {
      extracted: [str("Ask Ansel Vel", 9)],
      captured: [cap("Ask Ansel Vel", 300, "engine")],
    });
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]?.at).toEqual({ path: "src/text/ui.ts", line: 9 });
  });

  it("keeps issue ids stable when a string moves lines or a number in it changes", () => {
    const a = checkCanonStrings(world, {
      extracted: [str("Score 10: Ansel Vel wins", 5)],
      captured: [],
    });
    const b = checkCanonStrings(world, {
      extracted: [str("Score 250: Ansel Vel wins", 80, "src/main.ts")],
      captured: [],
    });
    expect(a.warnings[0]?.issueId).toBeDefined();
    expect(b.warnings[0]?.issueId).toBe(a.warnings[0]?.issueId);
  });

  it("cannot pass on extracted strings alone: missing captured text is an error", () => {
    const r = checkCanonStrings(world, {
      extracted: [str("Talk to Ansel Vell")],
      captured: undefined,
    });
    expect(r.captured).toBe(false);
    expect(r.errors).toEqual([
      expect.objectContaining({ code: "no-captured-text", severity: "error" }),
    ]);
    expect(canonStringsPass(r)).toBe(false);
    // An empty capture is still a capture: a game may draw no text.
    expect(canonStringsPass(checkCanonStrings(world, { extracted: [], captured: [] }))).toBe(true);
  });

  it("bounds every result", () => {
    const extracted = Array.from({ length: 3000 }, (_, i) =>
      str(`Ansel Vell meets Qor${letters(i)} and Brine Compass ${letters(i)}`, i + 1),
    );
    const captured = Array.from({ length: 3000 }, (_, i) =>
      cap(`The Gloamwyrm eats Zed${letters(i)}`, i),
    );
    const r = checkCanonStrings(world, {
      extracted,
      captured,
      outOfWorld: ["Gloamwyrm", ...Array.from({ length: 300 }, (_, i) => `Xu${letters(i)}`)],
    });
    expect(r.truncated).toBe(true);
    expect(r.warnings.length).toBe(CANON_STRING_LIMITS.warnings);
    expect(r.errors.length).toBeLessThanOrEqual(CANON_STRING_LIMITS.errors);
    expect(r.claims.length).toBe(CANON_STRING_LIMITS.claims);
    expect(canonStringsPass(r)).toBe(false);
  });

  it("stops scanning past the distinct-text limit and then cannot pass", () => {
    // Digits are normalised away, so the texts differ in letters.
    const captured = Array.from({ length: CANON_STRING_LIMITS.texts + 5 }, (_, i) =>
      cap(`w${letters(i)}`, i),
    );
    const r = checkCanonStrings(world, { extracted: [], captured });
    expect(r.skipped).toBe(5);
    expect(canonStringsPass(r)).toBe(false);
  });
});
