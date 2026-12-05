import { describe, expect, it } from "vitest";
import { applyEffects, evalCondition } from "../../src/core/conditions";

const ctx = { clues: ["clue.a"], vars: { seen: true, name: "x", n: 2 } };

describe("evalCondition", () => {
  it("evaluates var eq against boolean, string and number values", () => {
    expect(evalCondition({ var: "seen", eq: true }, ctx)).toBe(true);
    expect(evalCondition({ var: "seen", eq: false }, ctx)).toBe(false);
    expect(evalCondition({ var: "name", eq: "x" }, ctx)).toBe(true);
    expect(evalCondition({ var: "n", eq: 3 }, ctx)).toBe(false);
  });

  it("treats an unset variable as not equal to anything", () => {
    expect(evalCondition({ var: "missing", eq: false }, ctx)).toBe(false);
  });

  it("evaluates hasClue", () => {
    expect(evalCondition({ hasClue: "clue.a" }, ctx)).toBe(true);
    expect(evalCondition({ hasClue: "clue.b" }, ctx)).toBe(false);
  });

  it("all requires every leaf, and is true when empty", () => {
    expect(evalCondition({ all: [{ hasClue: "clue.a" }, { var: "seen", eq: true }] }, ctx)).toBe(
      true,
    );
    expect(evalCondition({ all: [{ hasClue: "clue.a" }, { hasClue: "clue.b" }] }, ctx)).toBe(false);
    expect(evalCondition({ all: [] }, ctx)).toBe(true);
  });

  it("any requires one leaf, and is false when empty", () => {
    expect(evalCondition({ any: [{ hasClue: "clue.b" }, { var: "seen", eq: true }] }, ctx)).toBe(
      true,
    );
    expect(evalCondition({ any: [{ hasClue: "clue.b" }, { var: "seen", eq: false }] }, ctx)).toBe(
      false,
    );
    expect(evalCondition({ any: [] }, ctx)).toBe(false);
  });
});

describe("applyEffects", () => {
  it("sets variables and adds clues without mutating the input", () => {
    const input = { clues: ["clue.a"], vars: { seen: false } };
    const frozen = structuredClone(input);
    const out = applyEffects(input, [{ set: "seen", to: true }, { giveClue: "clue.b" }]);
    expect(out).toEqual({ clues: ["clue.a", "clue.b"], vars: { seen: true } });
    expect(input).toEqual(frozen);
  });

  it("does not duplicate a clue already held", () => {
    const out = applyEffects({ clues: ["clue.a"], vars: {} }, [{ giveClue: "clue.a" }]);
    expect(out.clues).toEqual(["clue.a"]);
  });
});
