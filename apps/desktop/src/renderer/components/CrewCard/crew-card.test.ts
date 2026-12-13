import { describe, expect, it } from "vitest";
import { badgeFor, crewAriaLabel, cueFor, deriveStandby } from "./crew-card";

describe("cueFor", () => {
  it("maps each crew state to its cue light", () => {
    expect(cueFor("waiting", false)).toBe("off");
    expect(cueFor("waiting", true)).toBe("standby");
    expect(cueFor("working", false)).toBe("go");
    expect(cueFor("repairing", false)).toBe("standby");
    expect(cueFor("done", false)).toBe("clear");
    expect(cueFor("failed", false)).toBe("off");
  });
  it("ignores standby for anything but a waiting card", () => {
    expect(cueFor("done", true)).toBe("clear");
    expect(cueFor("working", true)).toBe("go");
  });
});

describe("badgeFor", () => {
  it("names every state in plain words, never colour alone", () => {
    expect(badgeFor("waiting", false)).toBe("Waiting");
    expect(badgeFor("waiting", true)).toBe("Next up");
    expect(badgeFor("working", false)).toBe("Working");
    expect(badgeFor("repairing", false)).toBe("Fixing");
    expect(badgeFor("done", false)).toBe("Done");
    expect(badgeFor("failed", false)).toBe("Stopped");
  });
});

describe("crewAriaLabel", () => {
  it("reads as the DESIGN.md example", () => {
    expect(crewAriaLabel("Designer", "Working", "Seating twelve stallholders")).toBe(
      "Designer, working: seating twelve stallholders",
    );
  });
  it("keeps proper nouns and acronyms capitalised", () => {
    expect(crewAriaLabel("Writer", "Working", "Writing Pell")).toBe(
      "Writer, working: writing Pell",
    );
    expect(crewAriaLabel("Checks", "Done", "AI checks passed")).toBe(
      "Checks, done: AI checks passed",
    );
    expect(crewAriaLabel("Writer", "Working", "I am writing")).toBe(
      "Writer, working: I am writing",
    );
  });
  it("omits an empty status", () => {
    expect(crewAriaLabel("Builder", "Waiting", "  ")).toBe("Builder, waiting");
  });
});

describe("deriveStandby", () => {
  it("marks the first waiting stage after the working one", () => {
    expect(deriveStandby(["done", "done", "working", "waiting", "waiting", "waiting"])).toEqual([
      false,
      false,
      false,
      true,
      false,
      false,
    ]);
  });
  it("treats a repairing stage as live", () => {
    expect(deriveStandby(["done", "repairing", "done", "waiting"])).toEqual([
      false,
      false,
      false,
      true,
    ]);
  });
  it("marks nothing when no stage is live", () => {
    expect(deriveStandby(["waiting", "waiting"])).toEqual([false, false]);
    expect(deriveStandby(["done", "failed", "waiting"])).toEqual([false, false, false]);
  });
});
