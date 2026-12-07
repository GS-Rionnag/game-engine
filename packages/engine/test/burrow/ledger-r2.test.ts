/**
 * R2 (RK1 review gap): the Director's ledger carries what it needs to plan a studio build — every question round with
 * the customer's answers (`=== ANSWERS ===`, bounded), the approved brief's fields (`=== BRIEF ===`), each module's
 * `dependsOn`, and whether the game is a remix.
 */
import { readFileSync } from "node:fs";
import { Brief, type BriefRecord, DesignMeta, QuestionRound } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { buildDirectorSummary, type Workbench } from "../../src/burrow";
import { makeConfig, makeWb } from "./helpers";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));
const ROUNDS = (fixture("rounds.json") as { rounds: unknown[] }).rounds.map((r) =>
  QuestionRound.parse(r),
);
const BRIEF = Brief.parse(fixture("brief.json"));
const DESIGN = DesignMeta.parse(fixture("design-meta.json"));
const approved: BriefRecord = {
  version: 2,
  brief: BRIEF,
  status: "approved",
  by: "customer",
  at: "2026-12-06T00:00:00.000Z",
  editedFields: ["tone"],
};

const ledger = (over: Partial<Workbench>) =>
  buildDirectorSummary(makeWb({ config: makeConfig(), ...over }), {
    sinceSeq: 0,
    worldSummary: "W",
  }).ledger;
const section = (text: string, name: string) =>
  text.split(`=== ${name} ===\n`)[1]?.split(/\n(?:=== |## )/)[0] ?? "";

describe("the Director's ledger: answers, brief, modules, remix (R2)", () => {
  it("renders each round's questions with the customer's answers", () => {
    const a = section(ledger({ questions: { rounds: ROUNDS } }), "ANSWERS");
    expect(a).toContain("round 1:");
    expect(a).toMatch(/- \[core-loop\] .+ → "Run the rooftops and relight the lanterns\."/);
    expect(a).toMatch(/- \[game-kind\] .+ → .*platformer/);
    const open = { n: 9, questions: ROUNDS[0]?.questions ?? [] } as QuestionRound;
    const b = section(ledger({ questions: { rounds: [open] } }), "ANSWERS");
    expect(b).toContain("round 9 (open: waiting for the customer):");
    expect(b).toContain("→ (waiting)");
  });

  it("keeps the answers bounded: only the latest rounds, and long text clipped", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({
      ...(ROUNDS[0] as QuestionRound),
      n: i + 1,
    }));
    const a = section(ledger({ questions: { rounds: many } }), "ANSWERS");
    expect(a).toContain("(rounds 1-4 answered earlier; their answers fed the brief)");
    expect(a).not.toContain("round 4:");
    expect(a).toContain("round 10:");
  });

  it("renders every field of the approved brief and who decided it", () => {
    const b = section(
      ledger({ brief: { records: [approved], approved: 2, nextVersion: 3 } }),
      "BRIEF",
    );
    expect(b).toContain("approved v2 by customer; the customer edited: tone");
    expect(b).toContain(`- title: ${BRIEF.title}`);
    expect(b).toContain("- engine: phaser (decided by user)");
    expect(b).toMatch(/- featured: mira-vale, lantern-market \(decided by \w+\)/);
    expect(b).toMatch(/- controls: schemes: .+; summary: /);
    expect(section(ledger({}), "BRIEF")).toBe("(no approved brief yet)");
  });

  it("names each module's dependsOn and says whether the game is a remix", () => {
    const design = {
      ...DESIGN,
      modules: [
        ...DESIGN.modules,
        {
          id: "hud",
          owner: "coder" as const,
          paths: ["src/ui/**"],
          purpose: "The HUD.",
          dependsOn: [DESIGN.modules[0]?.id ?? "x"],
        },
      ],
    };
    const l = ledger({ design });
    expect(l).toContain(`hud (coder; dependsOn ${DESIGN.modules[0]?.id})`);
    expect(l).toContain("remix: no");
    expect(ledger({ importedFrom: { worldId: "w", gameId: "tea-20261206-abc123" } })).toContain(
      "remix: yes",
    );
  });
});
