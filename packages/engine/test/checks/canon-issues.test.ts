import type { Blueprint } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { type CanonV2Issue, toCanonIssues } from "../../src/checks";

const bp = {} as Blueprint;
const issue = (over: Partial<CanonV2Issue>): CanonV2Issue => ({
  issueId: "id",
  severity: "error",
  code: "unknown-slug",
  message: "m",
  slugs: [],
  path: "cast[0]",
  ...over,
});

describe("toCanonIssues", () => {
  it("maps fields and turns slugs into factIds", () => {
    const [out] = toCanonIssues(
      {
        errors: [
          issue({
            issueId: "a1",
            message: "bad",
            slugs: ["x-character", "y-object"],
            path: "cast[0].characterId",
          }),
        ],
        warnings: [],
      },
      bp,
    );
    expect(out).toEqual({
      issueId: "a1",
      severity: "error",
      message: "bad",
      factIds: ["x-character", "y-object"],
      path: "cast[0].characterId",
      stage: "designer",
    });
  });

  it("routes dialogue to the writer and everything else to the designer", () => {
    const paths = [
      "dialogue[0].nodes[1].line",
      "dialogue[2].characterId",
      "cast[0]",
      "places[1].exits[0].to",
      "objects[0]",
      "mystery.clues[0].text",
      "meta.title",
    ];
    const out = toCanonIssues(
      { errors: paths.map((path, n) => issue({ issueId: `i${n}`, path })), warnings: [] },
      bp,
    );
    const stageOf = Object.fromEntries(out.map((i) => [i.path, i.stage]));
    expect(stageOf).toEqual({
      "dialogue[0].nodes[1].line": "writer",
      "dialogue[2].characterId": "writer",
      "cast[0]": "designer",
      "places[1].exits[0].to": "designer",
      "objects[0]": "designer",
      "mystery.clues[0].text": "designer",
      "meta.title": "designer",
    });
  });

  it("lists errors before warnings, each ordered by path, without mutating the report", () => {
    const report = {
      errors: [
        issue({ issueId: "e2", path: "places[0]" }),
        issue({ issueId: "e1", path: "cast[1]" }),
      ],
      warnings: [
        issue({ issueId: "w2", severity: "warning", path: "cast[0]" }),
        issue({ issueId: "w1", severity: "warning", path: "aaa" }),
      ],
    };
    const out = toCanonIssues(report, bp);
    expect(out.map((i) => i.issueId)).toEqual(["e1", "e2", "w1", "w2"]);
    expect(report.errors.map((i) => i.issueId)).toEqual(["e2", "e1"]);
    expect(toCanonIssues(report, bp)).toEqual(out);
  });

  it("returns nothing for a clean report", () => {
    expect(toCanonIssues({ errors: [], warnings: [] }, bp)).toEqual([]);
  });
});
