/**
 * R2 units: the studio's `BuildChecks` over the build worker never throw (B13) — a failure is a failed `BuildResult`
 * with an engine code, which the checks runner escalates to the Director and never bounces to a bot, and a passing
 * gate build's dist is on disk under its key; the engine files (B14) are derived idempotently; the dev CLI's script
 * (B20) answers rounds by topic and stops on a budget pause.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type BuildResult,
  type EngineEvent,
  foldKey,
  type QuestionRound,
  type StudioQuestion,
} from "@ce/contracts";
import { loadDataset } from "@ce/world";
import { afterAll, describe, expect, it } from "vitest";
import { isEngineFailure } from "../../src/build/build-check";
import type { BuildWorkerClient } from "../../src/build/worker-client";
import {
  type BurrowAction,
  createChecksRunner,
  type FileRecord,
  reduce,
  type Workbench,
} from "../../src/burrow";
import { type OpenedProject, openProject } from "../../src/project/lifecycle";
import {
  createMakeDriver,
  createProjectQueue,
  createStudioBuildChecks,
  deriveEngineFiles,
  renderLoreCard,
  ScriptError,
  StudioMakeScript,
  scriptAnswers,
  spendByRole,
} from "../../src/studio";
import { canvasKit, fixtureManifest, game } from "../build/helpers";
import { FakeClock, makeBot, makeOrder, makeWb } from "../burrow/helpers";
import { approved } from "../burrow/studio-fixtures";
import { STUDIO_DESIGN } from "../fixtures/studio-runner";

const MINI = fileURLToPath(new URL("../../../world/test/fixtures/mini-dataset", import.meta.url));
const enc = (s: string) => new TextEncoder().encode(s);
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

async function project(): Promise<OpenedProject> {
  const root = mkdtempSync(join(tmpdir(), "ce-checks-"));
  roots.push(root);
  return openProject(root, { worldId: "mini", gameId: "box-goal-20261206-abc123" }, "create");
}

/** A workbench whose files (written by order o-1) are in `opened`'s store. */
async function wbWith(
  opened: OpenedProject,
  files: Record<string, string>,
  over: Partial<Workbench> = {},
): Promise<Workbench> {
  const recs: Record<string, FileRecord> = {};
  for (const [path, text] of Object.entries(files)) {
    const { hash, bytes } = await opened.blobs.put(enc(text));
    recs[foldKey(path)] = { path, hash, bytes, version: 1, by: "o-1" };
  }
  return makeWb({ files: recs, game: game(), ...over });
}

const throwing: Pick<BuildWorkerClient, "build" | "strings"> = {
  build: async () => {
    throw new Error("the worker died");
  },
  strings: async () => {
    throw new Error("the worker died");
  },
};

describe("studio build checks (B13)", async () => {
  const world = (await loadDataset(MINI)).world;

  it("a worker that throws gives a failed build with an engine code, never a throw", async () => {
    const opened = await project();
    const wb = await wbWith(opened, { "src/main.ts": "export const x = 1;\n" });
    const checks = createStudioBuildChecks({
      project: { opened, wb: () => wb },
      worker: throwing,
      manifest: fixtureManifest(),
      dataset: world,
      queue: createProjectQueue(),
    });
    const r = await checks.buildCheck("test");
    expect(r.ok).toBe(false);
    expect(isEngineFailure(r)).toBe(true);
    expect(r.dist).toBeUndefined();
    expect(r.diagnostics.every((d) => d.file === undefined)).toBe(true);
    // A failed extraction is never at the project key, so the strings gate stays open.
    const keys = await checks.keys(wb);
    expect(keys.project).toBeDefined();
    const strings = await checks.extractStrings();
    expect(strings.key).not.toBe(keys.project);
    expect(strings.strings).toEqual([]);
    // A captured-text blob that isn't the entries' JSON reads as lost.
    const { hash } = await opened.blobs.put(enc("not json"));
    expect(await checks.capturedText?.(hash)).toBeUndefined();
    const good = await opened.blobs.put(
      enc(JSON.stringify([{ f: 1, until: 2, text: "Hi", source: "dom" }])),
    );
    expect(await checks.capturedText?.(good.hash)).toEqual([
      { f: 1, until: 2, text: "Hi", source: "dom" },
    ]);
    // No game.json record: no keys (nothing can pass).
    expect(await checks.keys({ ...wb, game: undefined } as unknown as Workbench)).toEqual({});
  });

  it("the checks runner escalates an engine failure to the Director and bounces nothing to a bot", async () => {
    const opened = await project();
    const coder = makeOrder({
      id: "o-1",
      botId: "coder-1",
      botType: "coder",
      state: "completed",
      module: "game-core",
    });
    const wb = await wbWith(
      opened,
      { "src/game/main.ts": "export const x = 1;\n" },
      {
        orders: { "o-1": coder },
        bots: {
          "coder-1": makeBot({ id: "coder-1", type: "coder" }),
          "director-1": makeBot({ id: "director-1", type: "director" }),
        },
      },
    );
    const checks = createStudioBuildChecks({
      project: { opened, wb: () => wb },
      worker: throwing,
      manifest: fixtureManifest(),
      dataset: world,
      queue: createProjectQueue(),
    });
    const runner = createChecksRunner({ clock: new FakeClock(), build: checks });
    const acts = await runner.afterOrder(wb, "o-1", ["src/game/main.ts"]);
    expect(acts[0]?.t).toBe("build.result");
    expect(acts.some((a) => a.t === "order.create")).toBe(false);
    const msgs = acts.flatMap((a) => (a.t === "message" ? [a.msg] : []));
    expect(msgs.length).toBeGreaterThan(0);
    expect(msgs.every((m) => m.to === "director-1")).toBe(true);
  });

  it("writes a passing gate build's dist under its key before answering", async () => {
    const opened = await project();
    const wb = await wbWith(opened, { "src/main.ts": "export const x = 1;\n" });
    const key = "d".repeat(64);
    const result: BuildResult = {
      mode: "test",
      key: "a".repeat(64),
      ok: true,
      diagnostics: [],
      counts: { errors: 0, warnings: 0 },
      truncated: false,
      durationMs: 1,
      dist: { key, bytes: 20 },
    };
    const files = new Map([
      ["index.html", enc("<!doctype html>\n")],
      ["game.js", enc("void 0;\n")],
    ]);
    const checks = createStudioBuildChecks({
      project: { opened, wb: () => wb },
      worker: {
        build: async () => ({
          result,
          dist: { key, mode: "test", scripts: ["game.js"], files, bytes: 20 },
        }),
        strings: throwing.strings,
      },
      manifest: fixtureManifest(),
      dataset: world,
      queue: createProjectQueue(),
    });
    expect(await checks.buildCheck("test")).toEqual(result);
    expect(readFileSync(join(opened.dirs.dist, key, "index.html"), "utf8")).toBe(
      "<!doctype html>\n",
    );
    // The same content-addressed dist again: kept, no error.
    expect(await checks.buildCheck("test")).toEqual(result);
    expect(existsSync(join(opened.dirs.dist, key, "game.js"))).toBe(true);
    // The test build at the project key gives the dist key.
    const keys = await checks.keys({ ...wb, build: { test: { ...result, key: "x".repeat(64) } } });
    expect(keys.dist).toBeUndefined();
  });
});

describe("the Inspector key follows the text, not only the canon report (Z-L1d)", async () => {
  const world = (await loadDataset(MINI)).world;

  it("a fixed text with the same (empty) canon report gets a new Inspector key, so the Inspector is ordered again", async () => {
    const opened = await project();
    const wb = await wbWith(opened, { "src/main.ts": "export const x = 1;\n" });
    const checks = createStudioBuildChecks({
      project: { opened, wb: () => wb },
      worker: throwing,
      manifest: fixtureManifest(),
      dataset: world,
      queue: createProjectQueue(),
    });
    const { project: key } = await checks.keys(wb);
    if (key === undefined) throw new Error("no project key");
    const empty = { errors: [], warnings: [] };
    /** The workbench once canon ran on the text extracted as `stringsKey` (both texts give the same empty report). */
    const ranOn = async (stringsKey: string): Promise<Workbench> => {
      const at: Workbench = {
        ...wb,
        proof: { capturedText: { hash: "c".repeat(64), entries: 1 } } as Workbench["proof"],
        strings: {
          key,
          capturedHash: "c".repeat(64),
          extracted: { key: stringsKey },
        } as unknown as Workbench["strings"],
      };
      const canon = (await checks.keys(at)).canon;
      return { ...at, canon: { atVersion: 1, key: canon, report: empty } as Workbench["canon"] };
    };
    // Two different texts: the strings key differs only through the project key in real builds; here the strings key
    // itself stands in for "the text changed".
    const a = await checks.keys(await ranOn(key));
    expect(a.inspector).toBeDefined();
    const b = await checks.keys({
      ...(await ranOn(key)),
      strings: { key, capturedHash: "d".repeat(64) } as unknown as Workbench["strings"],
      proof: { capturedText: { hash: "d".repeat(64), entries: 1 } } as Workbench["proof"],
    });
    // The canon key moved (other captured text); with the old canon record it has no Inspector key yet…
    expect(b.canon).not.toBe(a.canon);
    // …and once canon re-runs with the very same empty report, the Inspector key is new: a stale ruling can't stand.
    const c = await checks.keys({
      ...(await ranOn(key)),
      strings: { key, capturedHash: "d".repeat(64) } as unknown as Workbench["strings"],
      proof: { capturedText: { hash: "d".repeat(64), entries: 1 } } as Workbench["proof"],
      canon: { atVersion: 2, key: b.canon, report: empty } as Workbench["canon"],
    });
    expect(c.inspector).toBeDefined();
    expect(c.inspector).not.toBe(a.inspector);
  });
});

describe("engine files (B14)", async () => {
  const world = (await loadDataset(MINI)).world;
  const kit = await canvasKit();

  const deps = (opened: OpenedProject) => ({
    ref: { worldId: "mini", gameId: "box-goal-20261206-abc123" },
    blobs: opened.blobs,
    kit: async () => kit,
    world,
    queue: createProjectQueue(),
    now: () => Date.parse("2026-12-07T00:00:00.000Z"),
  });
  const fold = (wb: Workbench, acts: readonly BurrowAction[]) =>
    acts.reduce((w, a) => reduce(w, a).wb, wb);

  it("after an approval with a design: game.write, the seed, the world module, brief.md and game.json — once", async () => {
    const opened = await project();
    const wb = makeWb({
      brief: { records: [approved], approved: 1, nextVersion: 2 },
      design: STUDIO_DESIGN,
    });
    const acts = await deriveEngineFiles(wb, deps(opened));
    const kinds = acts.map((a) => (a.t === "files.engine" ? `files:${a.reason}` : a.t));
    expect(kinds[0]).toBe("game.write");
    expect(kinds).toContain("files:template");
    expect(kinds).toContain("files:world");
    expect(kinds.at(-1)).toBe("files:brief");
    const after = fold(wb, acts);
    expect(after.game?.engine).toBe("phaser");
    expect(after.game?.briefVersion).toBe(1);
    for (const p of ["game.json", "brief.md", "src/main.ts", "src/ce/world-data.ts"]) {
      expect(after.files?.[foldKey(p)], p).toBeDefined();
    }
    // Idempotent: nothing more to write.
    expect(await deriveEngineFiles(after, deps(opened))).toEqual([]);
  });

  it("renders the Archivist's cards into lore/ and re-renders the world module with its picks", async () => {
    const opened = await project();
    const base = makeWb({ brief: { records: [approved], approved: 1, nextVersion: 2 } });
    const seeded = fold(base, await deriveEngineFiles(base, deps(opened)));
    const worldHash = seeded.files?.[foldKey("src/ce/world-data.ts")]?.hash;
    const card = {
      id: "pip-character",
      type: "character",
      name: "Pip",
      oneLiner: "A small lamplighter.",
      fields: { occupation: "lamplighter" },
      related: [{ relation: "lives_in", slug: "old-bridge-landmark" }],
    };
    const archivist = makeOrder({
      id: "o-arch",
      botType: "archivist",
      state: "completed",
      report: { summary: "One card.", cards: [card] },
    });
    const wb = { ...seeded, orders: { "o-arch": archivist } };
    const acts = await deriveEngineFiles(wb, deps(opened));
    const reasons = acts.flatMap((a) => (a.t === "files.engine" ? [a.reason] : []));
    expect(reasons).toEqual(["world", "lore"]);
    const after = fold(wb, acts);
    expect(after.files?.[foldKey("lore/pip-character.md")]?.by).toBe("engine");
    expect(after.files?.[foldKey("src/ce/world-data.ts")]?.hash).not.toBe(worldHash);
    expect(renderLoreCard(card)).toContain("- occupation: lamplighter");
    expect(await deriveEngineFiles(after, deps(opened))).toEqual([]);
  });

  it("writes nothing kit-made when the kit is damaged (the gate build reports it)", async () => {
    const opened = await project();
    const wb = makeWb({ brief: { records: [approved], approved: 1, nextVersion: 2 } });
    const { KitCorruptError } = await import("../../src/build/kit");
    const acts = await deriveEngineFiles(wb, {
      ...deps(opened),
      kit: async () => {
        throw new KitCorruptError(["ce-bridge.js: hash mismatch"]);
      },
    });
    expect(acts.map((a) => (a.t === "files.engine" ? a.reason : a.t))).toEqual(["brief"]);
  });
});

describe("the dev CLI script (B20)", () => {
  const SCRIPT = {
    v: 1,
    worldId: "synthetic",
    prompt: "  move a square to collect five stars ",
    account: { configDir: "~/.claude_work" },
    hardCapUsd: 12,
    answers: [
      { topic: "engine", answer: { kind: "options", values: ["canvas"] } },
      { topic: "game-kind", answer: { kind: "text", value: "A star collector" } },
    ],
    approve: "first",
    out: "l1.events.jsonl",
  };
  const q = (id: string, topic: string, allowYouDecide = true): StudioQuestion =>
    ({
      id,
      text: `About ${topic}?`,
      topic,
      kind: topic === "engine" ? "enum" : "free",
      options: [],
      allowText: true,
      allowYouDecide,
    }) as unknown as StudioQuestion;

  it("parses strictly: a capped budget, an absolute or ~ config dir", () => {
    const s = StudioMakeScript.parse(SCRIPT);
    expect(s.prompt).toBe("move a square to collect five stars");
    expect(StudioMakeScript.safeParse({ ...SCRIPT, hardCapUsd: 51 }).success).toBe(false);
    expect(StudioMakeScript.safeParse({ ...SCRIPT, hardCapUsd: 0 }).success).toBe(false);
    expect(
      StudioMakeScript.safeParse({ ...SCRIPT, account: { configDir: "relative/dir" } }).success,
    ).toBe(false);
    expect(
      StudioMakeScript.safeParse({
        ...SCRIPT,
        account: { configDir: "C:\\Users\\x\\.claude_work" },
      }).success,
    ).toBe(true);
    expect(StudioMakeScript.safeParse({ ...SCRIPT, extra: true }).success).toBe(false);
  });

  it("answers by topic, leaves the rest to the crew, and refuses an unscripted engine", () => {
    const s = StudioMakeScript.parse(SCRIPT);
    const round: QuestionRound = {
      n: 1,
      questions: [q("card-engine", "engine"), q("kind", "game-kind"), q("tone", "tone")],
    };
    expect(scriptAnswers(s, round)).toEqual([
      { questionId: "card-engine", answer: { kind: "options", values: ["canvas"] } },
      { questionId: "kind", answer: { kind: "text", value: "A star collector" } },
      { questionId: "tone", answer: { kind: "you-decide" } },
    ]);
    const noEngine = StudioMakeScript.parse({ ...SCRIPT, answers: [] });
    expect(() => scriptAnswers(noEngine, round)).toThrow(ScriptError);
    expect(() =>
      scriptAnswers(s, { n: 2, questions: [q("goal", "goal", false), q("x", "other")] }),
    ).toThrow(/can't be left/);
  });

  it("drives the run: answers, approves, and stops on a budget pause with the spend by role", async () => {
    const s = StudioMakeScript.parse(SCRIPT);
    const calls: string[] = [];
    const wb = makeWb({
      costUsd: 1.5,
      orders: {
        a: makeOrder({ id: "a", botType: "designer", costUsd: 0.25 }),
        b: makeOrder({ id: "b", botType: "coder", costUsd: 1 }),
      },
    });
    const driver = createMakeDriver(s, {
      answerRound: (n) => {
        calls.push(`answer ${n}`);
        return true;
      },
      approveBrief: (v, e) => {
        calls.push(`approve ${v}${e ? " edits" : ""}`);
        return true;
      },
      workbench: () => wb,
      cancel: () => calls.push("cancel"),
    });
    const base = { buildId: "b", at: "2026-12-07T00:00:00.000Z" };
    driver.onEvent({
      ...base,
      seq: 1,
      type: "questions.asked",
      round: 1,
      questions: [q("card-engine", "engine")],
    } as EngineEvent);
    driver.onEvent({
      ...base,
      seq: 2,
      type: "brief.proposed",
      record: { ...approved, status: "proposed" },
    } as EngineEvent);
    driver.onEvent({ ...base, seq: 3, type: "crew.paused", reason: "budget" } as EngineEvent);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(calls).toEqual(["answer 1", "approve 1", "cancel"]);
    expect(driver.stopped()).toEqual({
      kind: "budget",
      spend: { designer: 0.25, coder: 1, director: 0.25 },
    });
    expect(spendByRole(wb)).toEqual({ designer: 0.25, coder: 1, director: 0.25 });
  });
});
