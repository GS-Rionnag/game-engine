/**
 * WO12.B8: the Director's ledger for studio builds — the game section (brief, design, build, proof, canon), the
 * failures by work item, and `module` / writes in the order table. Mystery builds stay as `ledger.test.ts` has them.
 */
import { readFileSync } from "node:fs";
import { Brief, type BriefRecord, BuildResult, DesignMeta, ProofResult } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  buildDirectorSummary,
  type DirectorSummaryOpts,
  MAX_BOUNCES_PER_SLOT,
  type Workbench,
} from "../../src/burrow";
import type { CanonV2Issue } from "../../src/checks/canon-v2";
import { makeConfig, makeOrder, makeWb } from "./helpers";

const WORLD = "WORLD MAP: Mira (character), The Lanternfall market (place).";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));

const brief = Brief.parse(fixture("brief.json"));
const design = DesignMeta.parse(fixture("design-meta.json"));
const build = BuildResult.parse(fixture("build-result.json"));
const proof = ProofResult.parse(fixture("proof-passed.json"));

const KEY = "a".repeat(64);
const KEY2 = "b".repeat(64);

const record = (version: number, status: BriefRecord["status"]): BriefRecord => ({
  version,
  brief,
  status,
  by: "director",
  at: "2026-12-06T10:00:00.000Z",
});

const issue = (n: number, severity: "error" | "warning", message: string): CanonV2Issue => ({
  issueId: `i-${n}`,
  severity,
  code: "unknown-slug",
  message,
  slugs: [],
  path: `cast[${n}]`,
});

const headings = (s: string) => s.split("\n").filter((l) => /^#{1,3} /.test(l));
const game = (text: string) => text.split("## Game\n")[1]?.split("\n## ")[0] ?? "";

const sum = (wb: Workbench, keys?: DirectorSummaryOpts["keys"]) =>
  buildDirectorSummary(wb, { sinceSeq: 0, worldSummary: WORLD, ...(keys ? { keys } : {}) });

const studioWb = (over: Partial<Workbench> = {}) =>
  makeWb({ config: makeConfig({ studio: true }), ...over });

describe("buildDirectorSummary: studio", () => {
  it("swaps the case section for a game section, in the same place", () => {
    const s = sum(studioWb());
    expect(headings(s.ledger)).toEqual([
      "# LEDGER",
      "## Request",
      "## Answers",
      "## Game",
      "## Orders",
      "## Open issues",
      "## Budgets",
    ]);
    expect(s.ledger).not.toContain("no case file yet");
  });

  it("says what is missing before anything exists", () => {
    const g = game(sum(studioWb()).ledger);
    expect(g).toContain("brief: none yet");
    expect(g).toContain("design: none yet");
    expect(g).toContain("build: not run yet");
    expect(g).toContain("proof: not run yet");
    expect(g).toContain("canon: not run yet");
  });

  it("gives one line each for brief, design, build, proof and canon", () => {
    const wb = studioWb({
      brief: { records: [record(1, "approved")], approved: 1, nextVersion: 2 },
      design,
      build: { test: build },
      proof,
      canon: { atVersion: 1, key: KEY, report: { errors: [], warnings: [] } },
    });
    const g = game(sum(wb).ledger);
    expect(g).toMatch(/- brief: approved v1 "Lanternfall Run" \(engine \w+\)/);
    expect(g).toMatch(new RegExp(`- design: ${design.modules.length} modules?: `));
    for (const m of design.modules) expect(g).toContain(m.id);
    expect(g).toMatch(/- build: test ok \(0 errors, 1 warning\)/);
    expect(g).toMatch(/- proof: passed \(route r-1\)/);
    expect(g).toMatch(/- canon: clean/);
    expect(g.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(5);
  });

  it("shows a pending revision beside the approved brief", () => {
    const wb = studioWb({
      brief: {
        records: [record(1, "approved"), record(2, "proposed")],
        approved: 1,
        nextVersion: 3,
      },
    });
    const g = game(sum(wb).ledger);
    expect(g).toMatch(/approved v1/);
    expect(g).toMatch(/v2 proposed by director, awaiting approval/);
    const unapproved = studioWb({ brief: { records: [record(1, "proposed")], nextVersion: 2 } });
    expect(game(sum(unapproved).ledger)).toMatch(
      /brief: not approved yet; v1 proposed by director, awaiting approval/,
    );
  });

  it("reports a failed build and a proof that did not pass, and why", () => {
    const failing: BuildResult = {
      ...build,
      ok: false,
      counts: { errors: 3, warnings: 0 },
      diagnostics: ["a", "b", "c"].map((message) => ({
        source: "tsc" as const,
        severity: "error" as const,
        message,
      })),
    };
    delete (failing as { dist?: unknown }).dist;
    const lost: ProofResult = { ...proof, verdict: "stuck", passed: false };
    const g = game(sum(studioWb({ build: { test: failing }, proof: lost })).ledger);
    expect(g).toMatch(/- build: test FAILED \(3 errors\)/);
    expect(g).toMatch(/- proof: not passed \(tester verdict stuck\)/);
  });

  it("counts canon errors and warnings, and judges freshness by key, not by version", () => {
    const wb = studioWb({
      version: 9,
      canon: {
        atVersion: 2, // old, but the inputs did not change: not stale
        key: KEY,
        report: { errors: [issue(1, "error", "Unknown slug 'x'.")], warnings: [] },
      },
    });
    const same = sum(wb, { canon: KEY });
    expect(game(same.ledger)).toMatch(/- canon: 1 error, 0 warnings/);
    expect(same.ledger).toContain("[canon error] unknown-slug @ cast[1] (i-1): Unknown slug 'x'.");
    expect(same.ledger).not.toMatch(/stale/i);
    // Without the current keys nothing can be called stale either.
    expect(sum(wb).ledger).not.toMatch(/stale/i);
    const moved = sum(wb, { canon: KEY2 });
    expect(game(moved.ledger)).toMatch(/- canon: .*STALE/);
    expect(moved.ledger).not.toContain("Unknown slug 'x'.");
    expect(moved.ledger).toMatch(/canon report is for other inputs/);
  });

  it("marks a build or proof computed for other inputs", () => {
    const wb = studioWb({ build: { test: build }, proof });
    const g = game(sum(wb, { build: KEY2, proof: KEY2 }).ledger);
    expect(g).toMatch(/- build: .*STALE/);
    expect(g).toMatch(/- proof: .*STALE/);
    expect(game(sum(wb, { build: build.key, proof: proof.key }).ledger)).not.toMatch(/STALE/);
  });

  it("budgets show failuresByWork, not failuresBySlot", () => {
    const wb = studioWb({
      failuresByWork: { "game-core": 2, "src/a.ts,src/b.ts": 1 },
      failuresBySlot: { case: 1 },
    });
    const { ledger } = sum(wb);
    expect(ledger).toContain(`bounces/failures per work item (limit ${MAX_BOUNCES_PER_SLOT}):`);
    expect(ledger).toContain(`game-core: 2/${MAX_BOUNCES_PER_SLOT}`);
    expect(ledger).toContain(`src/a.ts,src/b.ts: 1/${MAX_BOUNCES_PER_SLOT}`);
    expect(ledger).not.toContain("case: 1/");
    expect(sum(studioWb()).ledger).toContain(`per work item (limit ${MAX_BOUNCES_PER_SLOT}): none`);
  });

  it("clips a long work key to its first three paths", () => {
    const long = Array.from({ length: 50 }, (_, i) => `src/f${i}.ts`).join(",");
    const { ledger } = sum(studioWb({ failuresByWork: { [long]: 1, "a.ts,b.ts,c.ts": 2 } }));
    expect(ledger).toContain(`src/f0.ts,src/f1.ts,src/f2.ts +47 more: 1/${MAX_BOUNCES_PER_SLOT}`);
    expect(ledger).not.toContain("src/f3.ts");
    expect(ledger).toContain(`a.ts,b.ts,c.ts: 2/${MAX_BOUNCES_PER_SLOT}`);
  });

  it("orders show their module, else their writes, in place of a slot", () => {
    const base = { slot: null, state: "running" as const, botType: "coder" as const };
    const wb = studioWb({
      orders: {
        "o-1": makeOrder({
          ...base,
          id: "o-1",
          createdSeq: 1,
          module: "game-core",
          writes: ["src/game/**"],
        }),
        "o-2": makeOrder({
          ...base,
          id: "o-2",
          createdSeq: 2,
          writes: ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"],
        }),
        "o-3": makeOrder({ ...base, id: "o-3", createdSeq: 3 }),
      },
    });
    const { ledger } = sum(wb);
    expect(ledger).toMatch(/- o-1 \| coder-1 \| module game-core \| running/);
    expect(ledger).toMatch(
      /- o-2 \| coder-1 \| writes src\/a\.ts src\/b\.ts src\/c\.ts \+1 \| running/,
    );
    expect(ledger).toMatch(/- o-3 \| coder-1 \| - \| running/);
  });

  it("counts mode and the delta use the same label", () => {
    const failed = makeOrder({
      id: "o-9",
      botType: "coder",
      slot: null,
      state: "failed",
      createdSeq: 5,
      module: "game-core",
      reason: "empty-without-noop",
    });
    const wb = studioWb({ orders: { "o-9": failed } });
    const tight = buildDirectorSummary(wb, { sinceSeq: 0, worldSummary: WORLD, capTokens: 1 });
    expect(tight.ledger).toContain("- ! o-9 failed [module game-core]: empty-without-noop");
    expect(tight.delta).toContain("ORDER o-9 failed (coder-1, module game-core)");
  });

  it("stays deterministic, and a mystery build ignores the new options", () => {
    const wb = studioWb({
      brief: { records: [record(1, "approved")], approved: 1, nextVersion: 2 },
      design,
    });
    expect(sum(wb)).toEqual(sum(wb));
    const mystery = makeWb({ failuresBySlot: { case: 1 } });
    const plain = buildDirectorSummary(mystery, { sinceSeq: 5, worldSummary: WORLD });
    const withKeys = buildDirectorSummary(mystery, {
      sinceSeq: 5,
      worldSummary: WORLD,
      keys: { canon: KEY2, build: KEY2 },
    });
    expect(withKeys).toEqual(plain);
    expect(plain.ledger).toContain("## Case");
    expect(plain.ledger).toContain("per slot (limit");
  });
});
