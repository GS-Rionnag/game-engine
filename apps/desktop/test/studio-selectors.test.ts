import { readFileSync } from "node:fs";
import { EngineEvent } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  type BurrowState,
  burrowReducer,
  initialBurrowState,
} from "../src/renderer/burrow/model/burrow-state";
import {
  assetList,
  briefSheet,
  buildStatus,
  currentRound,
  designModules,
  directorView,
  fileOf,
  fileTree,
  fuzzStatus,
  liveFileCount,
  needsYouCount,
  openFileOf,
  proofStatus,
  recentWrites,
  rerunsOf,
  stringsStatus,
  studioGame,
  writesAfter,
} from "../src/renderer/burrow/model/selectors";

/* ---------- scripted events ---------- */

let seq = 0;
const AT = "2026-12-06T00:00:00.000Z";
const H = (c: string): string => c.repeat(64);
function ev(partial: Record<string, unknown>): EngineEvent {
  return { buildId: "b1", at: AT, seq: seq++, ...partial } as EngineEvent;
}
const run = (events: readonly EngineEvent[], from: BurrowState = initialBurrowState) =>
  events.reduce(burrowReducer, from);

const written = (path: string, extra: Record<string, unknown> = {}) =>
  ev({
    type: "file.written",
    path,
    by: "o-code",
    bytes: 10,
    hash: H("a"),
    version: 1,
    created: true,
    ...extra,
  });
const question = (id: string) => ({
  id,
  text: "What now?",
  topic: "core-loop",
  kind: "free",
  options: [],
  multi: null,
  allowText: true,
  allowYouDecide: true,
});
const proposal = (version: number) =>
  ev({
    type: "brief.proposed",
    record: {
      version,
      brief: { title: "Lantern Run", pitch: "Relight the lanterns." },
      status: "proposed",
      by: "director",
      at: AT,
    },
    ...(version > 1 ? { diff: { from: version - 1, to: version, changes: [] } } : {}),
  });
const buildResult = (
  mode: string,
  errors: number,
  key = H("1"),
  extra: Record<string, unknown> = {},
) =>
  ev({
    type: "build.result",
    result: {
      mode,
      key,
      ok: errors === 0,
      diagnostics: [],
      counts: { errors, warnings: 1 },
      truncated: false,
      durationMs: 50,
      ...(errors === 0 ? { dist: { key: H("2"), bytes: 1000 } } : {}),
      ...extra,
    },
  });
const proofResult = (key: string, passed: boolean, extra: Record<string, unknown> = {}) =>
  ev({
    type: "proof.result",
    result: {
      key,
      verdict: passed ? "won" : "stuck",
      eligible: true,
      guards: { wonAtFrame0: false, inputEvents: 3, foreignActions: 0, engineSeed: true },
      passed,
      ...extra,
    },
  });
const fuzzResult = (key: string, extra: Record<string, unknown> = {}) =>
  ev({
    type: "fuzz.result",
    result: {
      key,
      runs: 20,
      frames: 600,
      crashes: [],
      stuck: [],
      wins: [],
      passed: true,
      ...extra,
    },
  });

describe("studio selectors: file tree", () => {
  it("lists live files folders first, each level sorted by folded name", () => {
    const s = run([
      written("src/game/player.ts"),
      written("src/game/Level.ts"),
      written("src/main.ts"),
      written("game.json"),
      written("assets/sprites/p.svg"),
      written("src/audio/sfx.ts"),
      written("src/old.ts"),
      ev({ type: "file.deleted", path: "src/old.ts", by: "o-code", version: 2 }),
    ]);
    expect(fileTree(s).map((r) => [r.kind, r.path, r.depth])).toEqual([
      ["dir", "assets", 0],
      ["dir", "assets/sprites", 1],
      ["file", "assets/sprites/p.svg", 2],
      ["dir", "src", 0],
      ["dir", "src/audio", 1],
      ["file", "src/audio/sfx.ts", 2],
      ["dir", "src/game", 1],
      ["file", "src/game/Level.ts", 2],
      ["file", "src/game/player.ts", 2],
      ["file", "src/main.ts", 1],
      ["file", "game.json", 0],
    ]);
    expect(liveFileCount(s)).toBe(6);
  });

  it("rows carry the name, the file record and the number of files under a folder", () => {
    const s = run([written("src/game/a.ts"), written("src/game/b.ts", { botId: "coder-1" })]);
    const rows = fileTree(s);
    expect(rows.find((r) => r.path === "src")).toMatchObject({
      name: "src",
      kind: "dir",
      fileCount: 2,
    });
    expect(rows.find((r) => r.path === "src/game/b.ts")).toMatchObject({
      name: "b.ts",
      kind: "file",
      file: { botId: "coder-1", bytes: 10, version: 1 },
    });
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });

  it("folds folders that differ only in case into one", () => {
    const s = run([written("src/Game/a.ts"), written("src/game/b.ts")]);
    const dirs = fileTree(s).filter((r) => r.kind === "dir");
    expect(dirs.map((r) => r.path)).toEqual(["src", "src/Game"]);
    expect(fileTree(s).filter((r) => r.kind === "file")).toHaveLength(2);
  });

  it("is empty before any file, and fileOf finds a file by any spelling", () => {
    expect(fileTree(initialBurrowState)).toEqual([]);
    const s = run([written("src/Game/A.ts", { version: 4 })]);
    expect(fileOf(s, "SRC/game/a.ts")?.version).toBe(4);
    expect(fileOf(s, "src/none.ts")).toBeUndefined();
  });
});

describe("studio selectors: staleness and shared results", () => {
  const fresh = () =>
    run([
      buildResult("test", 0),
      proofResult(H("2"), true),
      fuzzResult(H("2")),
      ev({ type: "strings.checked", key: H("1"), extracted: 3, captured: 2 }),
    ]);

  it("a write to a build input after the build makes the build, proof, fuzz and strings stale", () => {
    const base = fresh();
    expect(buildStatus(base).stale).toBe(false);
    for (const path of [
      "src/game/player.ts",
      "assets/a.png",
      "sounds/jump.wav",
      "game.json",
      "SRC/Game/x.ts",
    ]) {
      const s = run([written(path)], base);
      expect(buildStatus(s).stale, path).toBe(true);
      expect(buildStatus(s, "test").stale, path).toBe(true);
      expect(proofStatus(s).stale, path).toBe(true);
      expect(fuzzStatus(s).stale, path).toBe(true);
      expect(stringsStatus(s).stale, path).toBe(true);
    }
    const del = run(
      [ev({ type: "file.deleted", path: "src/old.ts", by: "o-1", version: 2 })],
      base,
    );
    expect(buildStatus(del).stale).toBe(true);
    expect(proofStatus(del).stale).toBe(true);
  });

  it("writes to design.md, brief.md or lore never mark anything stale", () => {
    const base = fresh();
    const s = run(
      [written("design.md"), written("brief.md"), written("lore/mira.md"), written("src2/x.ts")],
      base,
    );
    expect(buildStatus(s).stale).toBe(false);
    expect(proofStatus(s).stale).toBe(false);
    expect(fuzzStatus(s).stale).toBe(false);
    expect(stringsStatus(s).stale).toBe(false);
  });

  it("a newer build clears it; a write before the build does not count", () => {
    const base = fresh();
    const stale = run([written("src/a.ts")], base);
    const rebuilt = run([buildResult("test", 0)], stale);
    expect(buildStatus(rebuilt).stale).toBe(false);
    // the proof is still of the build before the write
    expect(proofStatus(rebuilt).stale).toBe(true);
    const before = run([written("src/a.ts"), buildResult("test", 0)]);
    expect(buildStatus(before).stale).toBe(false);
  });

  it("returns shared empty results, not fresh ones", () => {
    const s = run([written("src/a.ts"), written("src/b.ts")]);
    const last = s.studio.recentWrites.at(-1)?.seq ?? 0;
    expect(writesAfter(s, last)).toBe(writesAfter(s, last + 10));
    expect(writesAfter(s, last)).toHaveLength(0);
    expect(writesAfter(s, -1)).toBe(s.studio.recentWrites);
    expect(buildStatus(initialBurrowState)).toBe(buildStatus(s, "export"));
    expect(proofStatus(initialBurrowState)).toBe(proofStatus(s));
    expect(fuzzStatus(initialBurrowState)).toBe(fuzzStatus(s));
    expect(stringsStatus(initialBurrowState)).toBe(stringsStatus(s));
    expect(rerunsOf(s, "a")).toBe(rerunsOf(s, "b"));
    expect(designModules(s)).toBe(designModules(initialBurrowState));
    expect(fileTree(initialBurrowState)).toBe(fileTree(initialBurrowState));
  });

  it("caches the file tree and live count per files object", () => {
    const s = run([written("src/a.ts"), written("src/b.ts")]);
    const tree = fileTree(s);
    expect(fileTree(s)).toBe(tree);
    // other state moving on shares the files object, so the same rows come back
    const other = run([ev({ type: "director.said", text: "hi" })], s);
    expect(fileTree(other)).toBe(tree);
    expect(liveFileCount(other)).toBe(2);
    const next = run([written("src/c.ts")], s);
    expect(fileTree(next)).not.toBe(tree);
    expect(fileTree(next)).toHaveLength(4);
    expect(liveFileCount(next)).toBe(3);
    expect(fileTree(s)).toBe(tree);
  });
});

describe("studio selectors: writes and open files", () => {
  it("recent writes come oldest first; writesAfter gives the ones a screen has not pulsed", () => {
    const a = written("src/a.ts");
    const b = written("src/b.ts");
    const c = written("src/c.ts");
    const s = run([a, b, c]);
    expect(recentWrites(s).map((w) => w.path)).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
    expect(writesAfter(s, b.seq).map((w) => w.path)).toEqual(["src/c.ts"]);
    expect(writesAfter(s, c.seq)).toEqual([]);
    expect(writesAfter(s, -1)).toHaveLength(3);
  });

  it("openFileOf names the file a bot has open", () => {
    const s = run([ev({ type: "file.opened", botId: "coder-1", path: "src/a.ts" })]);
    expect(openFileOf(s, "coder-1")).toBe("src/a.ts");
    expect(openFileOf(s, "coder-2")).toBeNull();
  });
});

describe("studio selectors: rounds and the brief", () => {
  it("currentRound is the newest round, open until it is answered", () => {
    expect(currentRound(initialBurrowState)).toBeNull();
    const asked = ev({ type: "questions.asked", round: 1, questions: [question("q1")] });
    let s = run([asked]);
    expect(currentRound(s)).toMatchObject({ n: 1, open: true, seq: asked.seq });
    expect(currentRound(s)?.questions).toHaveLength(1);
    s = run(
      [
        ev({
          type: "questions.answered",
          round: 1,
          answers: [{ questionId: "q1", answer: { kind: "text", value: "run" } }],
        }),
      ],
      s,
    );
    expect(currentRound(s)).toMatchObject({ n: 1, open: false });
    expect(currentRound(s)?.answers).toHaveLength(1);
  });

  it("an open round, or a brief waiting for approval, is what the Director needs you for", () => {
    let s = run([ev({ type: "build.started", prompt: "x" })]);
    expect(directorView(s).state).not.toBe("needs-you");
    s = run([ev({ type: "questions.asked", round: 1, questions: [question("q1")] })], s);
    expect(directorView(s).state).toBe("needs-you");
    expect(needsYouCount(s)).toBe(1);
    s = run(
      [
        ev({
          type: "questions.answered",
          round: 1,
          answers: [{ questionId: "q1", answer: { kind: "you-decide" } }],
        }),
      ],
      s,
    );
    expect(needsYouCount(s)).toBe(0);
    s = run([proposal(1)], s);
    expect(directorView(s).state).toBe("needs-you");
    s = run([ev({ type: "brief.approved", version: 1, editedFields: [] })], s);
    expect(needsYouCount(s)).toBe(0);
    // a finished build needs nothing
    s = run([proposal(2), ev({ type: "build.completed", gameId: "g" })], s);
    expect(needsYouCount(s)).toBe(0);
  });

  it("briefSheet: none, then a proposal, then the approved brief, then a revision", () => {
    expect(briefSheet(initialBurrowState)).toMatchObject({
      status: "none",
      record: null,
      needsApproval: false,
      isRevision: false,
    });

    let s = run([proposal(1)]);
    expect(briefSheet(s)).toMatchObject({
      status: "proposed",
      version: 1,
      needsApproval: true,
      isRevision: false,
      approvedVersion: null,
    });

    s = run([ev({ type: "brief.approved", version: 1, editedFields: ["tone"] })], s);
    expect(briefSheet(s)).toMatchObject({
      status: "approved",
      version: 1,
      needsApproval: false,
      approvedVersion: 1,
      editedFields: ["tone"],
    });
    expect(briefSheet(s).record?.status).toBe("approved");

    s = run([proposal(2)], s);
    const sheet = briefSheet(s);
    expect(sheet).toMatchObject({
      status: "proposed",
      version: 2,
      needsApproval: true,
      isRevision: true,
      approvedVersion: 1,
    });
    expect(sheet.diff).toEqual({ from: 1, to: 2, changes: [] });
  });
});

describe("studio selectors: build, proof, fuzz and strings", () => {
  it("buildStatus follows the newest build, or one mode", () => {
    expect(buildStatus(initialBurrowState)).toMatchObject({ state: "none", errors: 0 });
    let s = run([
      buildResult("test", 2, H("1"), {
        diagnostics: [
          { source: "tsc", severity: "error", file: "src/a.ts", line: 1, message: "bad" },
          { source: "tsc", severity: "error", message: "worse" },
        ],
      }),
    ]);
    expect(buildStatus(s)).toMatchObject({
      state: "failing",
      mode: "test",
      errors: 2,
      warnings: 1,
      seq: s.studio.builds.test?.seq,
    });
    expect(buildStatus(s).diagnostics).toHaveLength(2);
    s = run([buildResult("play", 0)], s);
    expect(buildStatus(s)).toMatchObject({ state: "ok", mode: "play", errors: 0 });
    expect(buildStatus(s).dist).toEqual({ key: H("2"), bytes: 1000 });
    expect(buildStatus(s, "test")).toMatchObject({ state: "failing", mode: "test" });
    expect(buildStatus(s, "export")).toMatchObject({ state: "none" });
  });

  it("proofStatus: passed or failed, a recheck, and stale once the dist moves on", () => {
    expect(proofStatus(initialBurrowState)).toMatchObject({ state: "none" });
    let s = run([buildResult("test", 0), proofResult(H("2"), true, { recheckOf: "r-1" })]);
    expect(proofStatus(s)).toMatchObject({
      state: "passed",
      verdict: "won",
      recheck: true,
      stale: false,
    });
    s = run([proofResult(H("2"), false)], s);
    expect(proofStatus(s)).toMatchObject({ state: "failed", verdict: "stuck", recheck: false });
    // a newer test dist: the proof is of the old one
    s = run([buildResult("test", 0, H("3"), { dist: { key: H("4"), bytes: 5 } })], s);
    expect(proofStatus(s).stale).toBe(true);
    // no test build known: nothing to compare against
    expect(proofStatus(run([proofResult(H("2"), true)])).stale).toBe(false);
  });

  it("fuzzStatus counts crashes, stuck runs and wins (a win is a finding, not a failure)", () => {
    const s = run([
      buildResult("test", 0),
      fuzzResult(H("2"), {
        wins: [{ seed: 1, frame: 100 }],
        stuck: [{ seed: 2, frame: 50, reason: "no progress" }],
        passed: false,
      }),
    ]);
    expect(fuzzStatus(s)).toMatchObject({
      state: "failed",
      runs: 20,
      crashes: 0,
      stuck: 1,
      wins: 1,
      stale: false,
    });
    const ok = run([fuzzResult(H("2"), { wins: [{ seed: 1, frame: 100 }] })]);
    expect(fuzzStatus(ok)).toMatchObject({ state: "passed", wins: 1 });
    expect(fuzzStatus(initialBurrowState)).toMatchObject({ state: "none" });
  });

  it("stringsStatus is stale once the project key moves on", () => {
    let s = run([
      buildResult("test", 0, H("1")),
      ev({ type: "strings.checked", key: H("1"), extracted: 12, captured: 4 }),
    ]);
    expect(stringsStatus(s)).toMatchObject({
      state: "checked",
      extracted: 12,
      captured: 4,
      stale: false,
    });
    s = run([buildResult("test", 0, H("9"))], s);
    expect(stringsStatus(s).stale).toBe(true);
    expect(stringsStatus(initialBurrowState)).toMatchObject({ state: "none" });
  });
});

describe("studio selectors: design, game, assets, reruns", () => {
  it("designModules, assetList and rerunsOf read their records", () => {
    const modules = [{ id: "core", owner: "coder", paths: ["src/game/**"] }];
    const s = run([
      ev({ type: "design.updated", modules }),
      ev({
        type: "asset.created",
        path: "assets/a.png",
        kind: "image",
        source: "code",
        by: "o-art",
        hash: H("c"),
        bytes: 5,
      }),
      ev({ type: "bot.spawned", botId: "coder-1", botType: "coder", name: "Cog", variant: 0 }),
      ev({ type: "order.queued", orderId: "o-1", botId: "coder-1" }),
      ev({ type: "order.rerun", orderId: "o-1", stalePaths: ["src/a.ts"] }),
    ]);
    expect(designModules(s)).toEqual(modules);
    expect(designModules(initialBurrowState)).toEqual([]);
    expect(assetList(s).map((a) => a.path)).toEqual(["assets/a.png"]);
    expect(rerunsOf(s, "o-1")).toEqual({ count: 1, stalePaths: ["src/a.ts"] });
    expect(rerunsOf(s, "none")).toEqual({ count: 0, stalePaths: [] });
  });
});

/* ---------- the scripted studio build ---------- */

const FIXTURE = new URL("./fixtures/studio-events.jsonl", import.meta.url);
const lines = readFileSync(FIXTURE, "utf8").split("\n").filter(Boolean);

describe("studio fixture: a scripted synthetic build", () => {
  it("is 60–120 lines and every line parses as an EngineEvent", () => {
    expect(lines.length).toBeGreaterThanOrEqual(60);
    expect(lines.length).toBeLessThanOrEqual(120);
    for (const [i, line] of lines.entries()) {
      const parsed = EngineEvent.safeParse(JSON.parse(line));
      expect(parsed.success, `line ${i + 1}: ${parsed.success ? "" : parsed.error.message}`).toBe(
        true,
      );
    }
  });

  it("has increasing seqs from one build, and uses LF endings", () => {
    const events = lines.map((l) => JSON.parse(l) as EngineEvent);
    expect(new Set(events.map((e) => e.buildId)).size).toBe(1);
    for (const [i, e] of events.entries()) expect(e.seq).toBe(i);
    expect(readFileSync(FIXTURE, "utf8")).not.toContain("\r");
  });

  it("replays to a sensible final state", () => {
    const events = lines.map((l) => EngineEvent.parse(JSON.parse(l)));
    const s = run(events);
    expect(s.phase).toBe("completed");
    expect(s.lastSeq).toBe(events.length - 1);

    // questions: two rounds, both answered
    expect(s.studio.rounds.map((r) => [r.n, r.answers !== undefined])).toEqual([
      [1, true],
      [2, true],
    ]);
    expect(currentRound(s)?.open).toBe(false);

    // brief: revised, approved with an edit, then a later revision approved plain
    const sheet = briefSheet(s);
    expect(sheet.status).toBe("approved");
    expect(sheet.needsApproval).toBe(false);
    expect(sheet.approvedVersion).toBeGreaterThanOrEqual(2);

    // design and game
    expect(designModules(s).length).toBeGreaterThanOrEqual(4);
    expect(studioGame(s)?.engine).toBe("phaser");

    // files: a tree with source, assets and the engine-owned bits; nothing left open
    const paths = fileTree(s)
      .filter((r) => r.kind === "file")
      .map((r) => r.path);
    expect(paths).toContain("game.json");
    expect(paths).toContain("brief.md");
    expect(paths.some((p) => p.startsWith("src/game/"))).toBe(true);
    expect(paths.some((p) => p.startsWith("assets/"))).toBe(true);
    expect(paths.some((p) => p.startsWith("lore/"))).toBe(true);
    expect(liveFileCount(s)).toBe(paths.length);
    expect(Object.values(s.studio.files).some((f) => f.deleted)).toBe(true);
    expect(Object.keys(s.studio.openFiles)).toEqual([]);
    expect(recentWrites(s).length).toBeLessThanOrEqual(50);
    expect(recentWrites(s).length).toBeGreaterThan(10);

    // checks: the last test build is green, and proof, fuzz and strings are of that build
    expect(buildStatus(s, "test")).toMatchObject({ state: "ok", errors: 0 });
    expect(buildStatus(s, "play")).toMatchObject({ state: "ok" });
    expect(proofStatus(s)).toMatchObject({ state: "passed", recheck: true, stale: false });
    expect(fuzzStatus(s)).toMatchObject({ state: "passed", stale: false });
    expect(fuzzStatus(s).wins).toBeGreaterThanOrEqual(0);
    expect(stringsStatus(s)).toMatchObject({ state: "checked", stale: false });

    // assets and a rerun
    expect(assetList(s).length).toBeGreaterThanOrEqual(2);
    const reruns = s.orderIds.map((id) => rerunsOf(s, id).count);
    expect(reruns.some((n) => n >= 1)).toBe(true);

    // the crew paused for the budget and resumed
    expect(s.paused).toBeNull();
    expect(needsYouCount(s)).toBe(0);
  });

  it("passes through a failing build and a stale proof on the way", () => {
    const events = lines.map((l) => EngineEvent.parse(JSON.parse(l)));
    let sawFailing = false;
    let sawStaleProof = false;
    let sawBudgetPause = false;
    let sawPendingRevision = false;
    let s: BurrowState = initialBurrowState;
    for (const e of events) {
      s = burrowReducer(s, e);
      if (buildStatus(s, "test").state === "failing") sawFailing = true;
      if (proofStatus(s).stale) sawStaleProof = true;
      if (s.paused?.reason === "budget") sawBudgetPause = true;
      if (briefSheet(s).isRevision) sawPendingRevision = true;
    }
    expect(sawFailing).toBe(true);
    expect(sawStaleProof).toBe(true);
    expect(sawBudgetPause).toBe(true);
    expect(sawPendingRevision).toBe(true);
  });
});
