import { Blueprint } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import raw from "../fixtures/two-room-mystery.json";
import { loadTwoRoom } from "./fixture";

describe("two-room mystery fixture", () => {
  it("is valid against the Blueprint schema", () => {
    expect(Blueprint.safeParse(raw).success).toBe(true);
  });

  it("has two rooms, three suspects and three clues", () => {
    const bp = loadTwoRoom();
    expect(bp.places).toHaveLength(2);
    expect(bp.cast.filter((c) => c.role === "suspect" || c.role === "culprit")).toHaveLength(3);
    expect(bp.gameType === "mystery" && bp.mystery.clues).toHaveLength(3);
  });
});
