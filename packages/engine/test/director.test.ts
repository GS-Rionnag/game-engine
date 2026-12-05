import { describe, expect, it } from "vitest";
import { DirectorOutput, directorInstructions } from "../src/stages/director";

const q = (id: string, options = ["a", "b"]) => ({ id, text: "?", options, default: "a" });
const valid = {
  gameType: "explore",
  title: "T",
  questions: [q("1"), q("2"), q("3")],
};

describe("DirectorOutput", () => {
  it("accepts a valid output", () => {
    expect(DirectorOutput.safeParse(valid).success).toBe(true);
  });

  it("rejects fewer than 3 or more than 5 questions", () => {
    const two = { ...valid, questions: valid.questions.slice(0, 2) };
    expect(DirectorOutput.safeParse(two).success).toBe(false);
    const six = { ...valid, questions: ["1", "2", "3", "4", "5", "6"].map((id) => q(id)) };
    expect(DirectorOutput.safeParse(six).success).toBe(false);
  });

  it("rejects 1 or 5 options", () => {
    const one = { ...valid, questions: [q("1", ["a"]), q("2"), q("3")] };
    expect(DirectorOutput.safeParse(one).success).toBe(false);
    const five = { ...valid, questions: [q("1", ["a", "b", "c", "d", "e"]), q("2"), q("3")] };
    expect(DirectorOutput.safeParse(five).success).toBe(false);
  });

  it("rejects an unknown game type", () => {
    expect(DirectorOutput.safeParse({ ...valid, gameType: "puzzle" }).success).toBe(false);
  });

  it("rejects a default that is not one of the options", () => {
    const bad = { ...valid, questions: [{ ...q("1"), default: "zzz" }, q("2"), q("3")] };
    expect(DirectorOutput.safeParse(bad).success).toBe(false);
  });
});

describe("directorInstructions", () => {
  it("loads the stage instructions from director.md", () => {
    expect(directorInstructions).toMatch(/Director/);
    expect(directorInstructions).toMatch(/never contradict/i);
    expect(directorInstructions.split("\n").length).toBeLessThan(60);
  });
});
