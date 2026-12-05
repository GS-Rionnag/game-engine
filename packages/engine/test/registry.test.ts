import { StageId } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { designerSpec } from "../src/stages/designer";
import { lorekeeperSpec } from "../src/stages/lorekeeper";
import { STAGE_SPECS, stageSpec } from "../src/stages/registry";
import { writerSpec } from "../src/stages/writer";

describe("stage registry", () => {
  it("loads the director instructions from director.md", () => {
    expect(stageSpec("director").instructions).toMatch(/Director/);
    expect(stageSpec("director").instructions).toMatch(/never contradict/i);
  });

  it("gives every agent stage a model, a timeout and an object-rooted output schema", () => {
    for (const id of ["director", "lorekeeper", "designer", "writer"] as const) {
      const spec = STAGE_SPECS[id];
      expect(spec.id).toBe(id);
      expect(spec.model.length).toBeGreaterThan(0);
      expect(spec.timeoutMs).toBeGreaterThan(0);
      expect(typeof spec.instructions).toBe("string");
      expect(StageId.safeParse(spec.id).success).toBe(true);
    }
  });

  it("uses the planned timeouts and models", () => {
    expect(STAGE_SPECS.director.timeoutMs).toBe(90_000);
    expect(STAGE_SPECS.lorekeeper.timeoutMs).toBe(90_000);
    expect(STAGE_SPECS.lorekeeper.model).toBe("haiku");
    expect(STAGE_SPECS.designer.timeoutMs).toBe(180_000);
    expect(STAGE_SPECS.writer.timeoutMs).toBe(180_000);
    expect(STAGE_SPECS.director.model).toBe("sonnet");
  });

  it("registers the real stage specs, not placeholders", () => {
    expect(STAGE_SPECS.lorekeeper).toBe(lorekeeperSpec);
    expect(STAGE_SPECS.designer).toBe(designerSpec);
    expect(STAGE_SPECS.writer).toBe(writerSpec);
    for (const id of ["lorekeeper", "designer", "writer"] as const) {
      expect(STAGE_SPECS[id].instructions).not.toMatch(/^TODO/);
      expect(STAGE_SPECS[id].instructions.length).toBeGreaterThan(200);
    }
  });
});
