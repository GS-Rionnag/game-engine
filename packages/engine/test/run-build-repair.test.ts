import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Blueprint, EngineEvent, type ProviderError } from "@ce/contracts";
import { loadDataset } from "@ce/world";
import { describe, expect, it } from "vitest";
import { checkCanonV2, indexDataset, testBlueprint, toCanonIssues } from "../src/checks";
import type { BuildData, RepairNotes } from "../src/pipeline/machine";
import { type RunBuildOptions, runBuild } from "../src/pipeline/run-build";
import { FakeProvider, types } from "./fixtures/canned-provider";
import { cannedDataset, design, MYSTERY_DATASET_DIR, writing } from "./fixtures/dataset-run";

const { world: dataset } = await loadDataset(MYSTERY_DATASET_DIR);
const canonIndex = indexDataset(dataset);

/** Runs a whole build with the default answers; resolves with the events and the outcome. */
async function build(
  provider: FakeProvider,
  opts: Partial<Omit<RunBuildOptions, "provider" | "dataset" | "onEvent">> = {},
) {
  const events: EngineEvent[] = [];
  const handle = runBuild({
    prompt: "a detective game where someone took the tidekey",
    dataset,
    provider,
    onEvent: (e) => {
      events.push(e);
      if (e.type === "build.awaiting-answers") handle.submitAnswers([]);
    },
    ...opts,
  });
  const outcome = await handle.done.then(
    (result) => ({ result, error: undefined }),
    (error: ProviderError) => ({ result: undefined, error }),
  );
  for (const e of events) EngineEvent.parse(e);
  return { events, ...outcome };
}

const started = (events: EngineEvent[], stage: string) =>
  events.filter((e) => e.type === "stage.started" && e.stage === stage).length;

/**
 * Stage output that skips the stage's own validation (which would catch most of these faults
 * before the checks do): the n-th call answers `outputs[n]`, the last repeats. Records the
 * repair notes each call was given.
 */
function scripted<T>(...outputs: T[]) {
  const notes: (RepairNotes | undefined)[] = [];
  const impl = async (data: BuildData): Promise<T> => {
    notes.push(data.repair);
    return outputs[Math.min(notes.length - 1, outputs.length - 1)] as T;
  };
  return Object.assign(impl, { notes });
}

/** The real tester and canon checker, for a stage override that fakes only some verdicts. */
const realChecks = (data: BuildData) => {
  const blueprint = data.builder?.blueprint;
  if (!blueprint) throw new Error("no blueprint");
  return {
    test: testBlueprint(blueprint),
    issues: toCanonIssues({ errors: [], warnings: [] }, blueprint),
  };
};

/** A house with no door to the market: the clues there can never be reached. */
const unreachableClue = () => {
  const d = design();
  const house = d.rooms[0];
  if (!house) throw new Error("fixture");
  house.exits = [];
  return d;
};

describe("repair loop", () => {
  it("sends an unreachable clue back to the Designer with the reason, then completes", async () => {
    const designer = scripted(unreachableClue(), design());
    const provider = new FakeProvider(cannedDataset());
    const { events, result } = await build(provider, { stages: { designer } });
    expect(result).toBeDefined();
    expect(started(events, "designer")).toBe(2);
    for (const stage of ["writer", "builder", "tester", "canon"]) {
      expect(started(events, stage)).toBe(2);
    }

    const repair = events.find((e) => e.type === "repair.started");
    expect(repair).toMatchObject({ stage: "designer" });
    expect(repair?.type === "repair.started" && repair.reason).toMatch(/clue/i);
    expect(designer.notes[0]).toBeUndefined();
    expect(designer.notes[1]?.designer?.join("\n")).toMatch(/clue/i);

    const tests = events.flatMap((e) => (e.type === "test.result" ? [[e.check, e.ok]] : []));
    expect(tests).toEqual([
      ["solvable", false],
      ["dialogue-integrity", true],
      ["clue-placement", true],
      ["solvable", true],
      ["dialogue-integrity", true],
      ["clue-placement", true],
    ]);
    expect(types(events).at(-1)).toBe("build.completed");
    expect(types(events)).not.toContain("build.failed");
    for (const e of events) EngineEvent.parse(e);
  });

  it("appends the reasons to the Designer prompt on the retry", async () => {
    let calls = 0;
    const provider = new FakeProvider(cannedDataset());
    const { events } = await build(provider, {
      stages: {
        checks: async (data) =>
          calls++ === 0
            ? {
                test: { ok: false, reasons: ["clue scratched-lock cannot be reached"] },
                issues: [],
              }
            : realChecks(data),
      },
    });
    expect(types(events).at(-1)).toBe("build.completed");
    const [first, second] = provider.promptsFor("designer");
    expect(first).not.toMatch(/Repair/);
    expect(second).toMatch(/Repair/);
    expect(second).toContain("- clue scratched-lock cannot be reached");
    expect(provider.promptsFor("writer")).toHaveLength(2);
  });

  it("sends dialogue integrity failures from the tester to the Writer", async () => {
    let calls = 0;
    const writer = scripted(writing());
    const designer = scripted(design());
    const { events } = await build(new FakeProvider(cannedDataset()), {
      stages: {
        writer,
        designer,
        checks: async (data) =>
          calls++ === 0
            ? {
                test: {
                  ok: false,
                  reasons: ['dialogue ansel-vell-character: start node "x" does not exist'],
                },
                issues: [],
              }
            : realChecks(data),
      },
    });
    expect(events.find((e) => e.type === "repair.started")).toMatchObject({ stage: "writer" });
    expect(designer.notes).toHaveLength(1);
    expect(writer.notes[1]?.writer?.join("\n")).toContain("start node");
  });

  it("ends with build.failed unsolvable when the repaired design is still unsolvable", async () => {
    const designer = scripted(unreachableClue());
    const { events, result, error } = await build(new FakeProvider(cannedDataset()), {
      stages: { designer },
    });
    expect(result).toBeUndefined();
    expect(error?.message).toMatch(/unsolvable/i);
    expect(types(events).filter((t) => t === "repair.started")).toHaveLength(1);
    expect(designer.notes).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ type: "build.failed", reason: "unsolvable" });
    expect(events.find((e) => e.type === "stage.failed")).toMatchObject({ stage: "tester" });
    expect(types(events)).not.toContain("build.completed");
  });

  // Skipped by X-3a: canon v2 no longer checks blueprints; X-4 deletes this file.
  it.skip("does not repair for canon warnings alone", async () => {
    // A line naming someone who is not in the dataset is only a canon warning.
    const w = writing();
    const node = w.dialogue[0]?.nodes[0];
    if (!node) throw new Error("fixture");
    node.line = "Ask Bartholomew Quillfeather about the tidekey.";
    const { events, result } = await build(new FakeProvider(cannedDataset()), {
      stages: { writer: scripted(w) },
    });
    expect(result).toBeDefined();
    expect(events.some((e) => e.type === "canon.issue" && e.severity === "warning")).toBe(true);
    expect(types(events)).not.toContain("repair.started");
    expect(types(events)).toContain("canon.passed");
    expect(result?.report.canon.warnings).toBeGreaterThan(0);
  });
});

describe("saving a finished game", () => {
  it("writes the game under gamesDir and reports where", async () => {
    const gamesDir = mkdtempSync(path.join(tmpdir(), "ce-build-games-"));
    const { events, result } = await build(new FakeProvider(cannedDataset(), 0.25), { gamesDir });
    if (!result) throw new Error("build failed");
    const dir = path.join(gamesDir, dataset.world.slug, result.gameId);
    expect(result.gameDir).toBe(dir);
    const saved = Blueprint.parse(
      JSON.parse(readFileSync(path.join(dir, "blueprint.json"), "utf8")),
    );
    expect(saved).toEqual(result.blueprint);

    const log = readFileSync(path.join(dir, "build-log.jsonl"), "utf8")
      .trimEnd()
      .split("\n")
      .map((l) => EngineEvent.parse(JSON.parse(l)));
    expect(log.at(-1)).toEqual(events.at(-1));
    expect(types(log)).not.toContain("agent.thinking");
    expect(log.map((e) => e.seq)).toEqual(
      events.filter((e) => e.type !== "agent.thinking").map((e) => e.seq),
    );

    const report = JSON.parse(readFileSync(path.join(dir, "report.json"), "utf8"));
    expect(report).toMatchObject({
      gameId: result.gameId,
      worldId: dataset.world.slug,
      repairs: 0,
      costUsd: 1, // four agent stages at 0.25 each
      test: { ok: true },
      canon: { errors: 0 },
    });
    expect(typeof report.durationMs).toBe("number");
    expect(result.report).toEqual(report);
  });

  it("saves nothing when the build fails", async () => {
    const gamesDir = mkdtempSync(path.join(tmpdir(), "ce-build-games-"));
    const { result } = await build(
      new FakeProvider(cannedDataset({ designs: [unreachableClue()] })),
      { gamesDir },
    );
    expect(result).toBeUndefined();
    expect(existsSync(path.join(gamesDir, dataset.world.slug))).toBe(false);
  });

  it("fails the build, not the process, when the game cannot be saved", async () => {
    const { events, error } = await build(new FakeProvider(cannedDataset()), {
      gamesDir: path.join(fileURLToPath(import.meta.url), "not-a-dir"),
    });
    expect(error?.kind).toBe("exited");
    expect(events.at(-1)).toMatchObject({ type: "build.failed", reason: "exited" });
  });
});
