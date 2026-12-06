import { describe, expect, it } from "vitest";
import { factKind, KIND_LABEL } from "./fact-kind";

describe("factKind", () => {
  it("reads the kind from the fact id prefix", () => {

    expect(factKind("place.court")).toBe("place");

    expect(factKind("event.trial")).toBe("event");
    expect(factKind("rule.sentence-first")).toBe("rule");
  });
  it("returns null for an id that is not a fact id", () => {

    expect(factKind("npc.queen")).toBeNull();
  });
  it("has a plain-word label for every kind", () => {
    expect(KIND_LABEL.character).toBe("Character");
    expect(KIND_LABEL.rule).toBe("Rule");
  });
});
