import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DesignerOutput, DirectorOutput, LorekeeperOutput, WriterOutput } from "../src/stages";

const schemas = { DirectorOutput, LorekeeperOutput, DesignerOutput, WriterOutput };

describe("stage output schemas", () => {
  for (const [name, schema] of Object.entries(schemas)) {
    it(`${name} is a CLI-safe object-root JSON schema`, () => {
      const json = z.toJSONSchema(schema);
      expect(json.type).toBe("object");
      const text = JSON.stringify(json);
      expect(text).not.toContain("prefixItems");
      expect(text).not.toContain("propertyNames");
    });
  }

  it("Director rejects a default outside its options", () => {
    const q = (d: string) => ({ id: "q", text: "t", options: ["a", "b"], default: d });
    const out = (d: string) => ({
      gameType: "mystery",
      title: "T",
      questions: [q(d), q("a"), q("b")],
    });
    expect(DirectorOutput.safeParse(out("a")).success).toBe(true);
    expect(DirectorOutput.safeParse(out("z")).success).toBe(false);
  });

  it("Designer parses a minimal design and rejects a bad side", () => {
    const prov = { kind: "canon", facts: ["char.a"] };
    const clue = {
      id: "clue.1",
      text: "t",
      foundAt: { objectId: "obj.k" },
      implies: "char.b",
      provenance: prov,
    };
    const room = {
      placeId: "place.x",
      width: 8,
      height: 6,
      exits: [{ toPlaceId: "place.y", side: "north" }],
      provenance: prov,
    };
    const design = {
      title: "T",
      logline: "L",
      playerCharacter: "char.a",
      rooms: [room, { ...room, placeId: "place.y" }],
      cast: [
        {
          characterId: "char.b",
          role: "suspect",
          placeId: "place.x",
          x: 1,
          y: 1,
          behavior: "idle",
          provenance: prov,
        },
      ],
      objects: [
        {
          objectId: "obj.k",
          placeId: "place.x",
          x: 2,
          y: 2,
          interaction: "inspect",
          provenance: prov,
        },
      ],
      mystery: { culpritId: "char.b", motive: "m", clues: [clue, clue, clue] },
    };
    const r = DesignerOutput.safeParse(design);
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
    const bad = structuredClone(design);
    Object.assign(bad.rooms[0]?.exits[0] ?? {}, { side: "up" });
    expect(DesignerOutput.safeParse(bad).success).toBe(false);
  });

  it("Lorekeeper and Writer parse", () => {
    const e = { id: "char.a", why: "w" };
    expect(
      LorekeeperOutput.safeParse({
        characters: [e, e, e, e],
        places: [e, e],
        objects: [e, e],
        rules: [],
      }).success,
    ).toBe(true);
    expect(WriterOutput.safeParse({ dialogue: [] }).success).toBe(true);
  });
});
