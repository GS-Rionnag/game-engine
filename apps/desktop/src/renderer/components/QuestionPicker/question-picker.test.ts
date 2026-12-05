import { describe, expect, it } from "vitest";
import { initialSelection, type QuestionOption } from "./question-picker";

const opts: QuestionOption[] = [
  { id: "a", label: "A" },
  { id: "b", label: "B", suggested: true },
  { id: "c", label: "C" },
];

describe("initialSelection", () => {
  it("prefers an explicit default that exists", () => {
    expect(initialSelection(opts, "c")).toBe("c");
  });

  it("falls back to the suggested option", () => {
    expect(initialSelection(opts)).toBe("b");
  });

  it("ignores a default that is not an option", () => {
    expect(initialSelection(opts, "zzz")).toBe("b");
  });

  it("falls back to the first option when nothing is suggested", () => {
    expect(
      initialSelection([
        { id: "x", label: "X" },
        { id: "y", label: "Y" },
      ]),
    ).toBe("x");
  });

  it("is undefined for an empty list", () => {
    expect(initialSelection([])).toBeUndefined();
  });
});
