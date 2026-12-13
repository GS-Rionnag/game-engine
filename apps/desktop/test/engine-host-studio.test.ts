/**
 * R2 (B16): the engine host's studio commands — start, resume, answers, approval, crew controls (pause, resume, raise,
 * waive), Peek reads and chat — over an injected studio runner. Every command gets exactly one reply; refusals carry
 * fixed codes only; an old journal ends with `build.failed { reason: "unsupported" }`.
 */
import type { DatasetWorld, EngineEvent, ReadProjectFileResponse } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  cardContextFor,
  createHostController,
  type StudioHandle,
  type StudioHostDeps,
  type StudioRunInput,
  studioRefusal,
} from "../src/main/engine-host-core";
import { HostCommand, HostMessage } from "../src/main/host-protocol";

const at = "2026-12-07T00:00:00.000Z";
const REF = { worldId: "quillbarrow", gameId: "storm-20261207-abc123" };
const world = {
  world: { slug: "quillbarrow", type: "world", name: "Quillbarrow" },
  characters: [
    { slug: "tamsin", type: "character", name: "Tamsin" },
    { slug: "new", type: "character", name: "Reserved" },
  ],
  landmarks: [{ slug: "fair-green", type: "landmark", name: "Fair green" }],
  locations: [],
} as unknown as DatasetWorld;

const FILE: ReadProjectFileResponse = {
  kind: "text",
  path: "design.md",
  hash: "a".repeat(64),
  text: "# Tea\n",
  authors: [{ fromLine: 1, toLine: 2, by: "engine" }],
};

const LISTED = { path: "design.md", hash: "a".repeat(64), bytes: 6, version: 3, by: "o-1" };

/** A fake studio run that records every customer command. */
function fakeRun(input: StudioRunInput, log: string[]): StudioHandle & { end(): void } {
  let end = () => {};
  const done = new Promise<void>((r) => {
    end = r;
  });
  input.onEvent({ type: "build.started", buildId: "b-1", seq: 0, at, prompt: input.prompt });
  return {
    buildId: "b-1",
    ref: REF,
    answerRound: (n) => {
      log.push(`answer ${n}`);
      return n === 1;
    },
    approveBrief: (v, e) => {
      log.push(`approve ${v}${e ? " edits" : ""}`);
      return true;
    },
    control: (op) => {
      log.push(`crew ${typeof op === "string" ? op : Object.keys(op)[0]}`);
      return true;
    },
    message: (t) => log.push(`message ${t}`),
    readFile: async () => FILE,
    listFiles: () => ({ files: [LISTED] }),
    done,
    end,
  };
}

function setup(run?: StudioHostDeps["run"]) {
  const posted: HostMessage[] = [];
  const log: string[] = [];
  const inputs: StudioRunInput[] = [];
  let handle: ReturnType<typeof fakeRun> | undefined;
  const host = createHostController({
    loadDataset: async () => world,
    providerFor: () => {
      throw new Error("unused");
    },
    readCodexUsage: async () => ({ checkedAt: 1, windows: [] }),
    post: (m) => {
      expect(HostMessage.safeParse(m).success).toBe(true);
      posted.push(m);
    },
    exit: () => {},
    shutdownGraceMs: 20,
    studio: {
      run:
        run ??
        (async (i) => {
          inputs.push(i);
          handle = fakeRun(i, log);
          return handle;
        }),
      readFile: async (_ref, path) => ({ ...FILE, path }),
      listFiles: async (ref) => {
        if (ref.gameId === "gone-20261207-abc123") {
          throw Object.assign(new Error("No such game"), {
            name: "ProjectFileError",
            code: "not-found",
          });
        }
        return { files: [{ ...LISTED, path: "brief.md", by: "engine" }] };
      },
    },
  });
  return { host, posted, log, inputs, handle: () => handle };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const replies = (posted: HostMessage[]) =>
  posted.filter((m) => m.kind === "studioReply" || m.kind === "projectFile");

describe("engine host: studio commands (R2)", () => {
  it("starts a build with the settings, then routes answers, approval, crew controls and chat", async () => {
    const h = setup();
    h.host.handle({
      kind: "studioStart",
      requestId: "r1",
      buildId: "b-1",
      worldId: "quillbarrow",
      prompt: "  a harvest fair  ",
      criticPanel: "full",
    });
    await tick();
    expect(h.inputs[0]).toMatchObject({
      buildId: "b-1",
      worldId: "quillbarrow",
      prompt: "a harvest fair",
      dataset: world,
      settings: { criticPanel: "full" },
    });
    expect(replies(h.posted)).toEqual([
      { kind: "studioReply", requestId: "r1", ok: true, buildId: "b-1", ref: REF },
    ]);
    const answers = [{ questionId: "tone", answer: { kind: "you-decide" } }];
    h.host.handle({ kind: "answerRound", requestId: "r2", buildId: "b-1", round: 1, answers });
    h.host.handle({ kind: "answerRound", requestId: "r3", buildId: "b-1", round: 2, answers });
    h.host.handle({ kind: "approveBrief", requestId: "r4", buildId: "b-1", version: 1 });
    h.host.handle({ kind: "crew", requestId: "r5", buildId: "b-1", op: "pause" });
    h.host.handle({
      kind: "crew",
      requestId: "r6",
      buildId: "b-1",
      op: { raise: { hardCapUsd: 20 } },
    });
    h.host.handle({
      kind: "crew",
      requestId: "r7",
      buildId: "b-1",
      op: { waive: { findingId: "f-1", reason: "A feature." } },
    });
    h.host.handle({ kind: "crew", requestId: "r8", buildId: "nope", op: "resume" });
    h.host.handle({ kind: "message", buildId: "b-1", text: "make it pink" });
    expect(h.log).toEqual([
      "answer 1",
      "answer 2",
      "approve 1",
      "crew pause",
      "crew raise",
      "crew waive",
      "message make it pink",
    ]);
    expect(replies(h.posted).slice(1)).toEqual([
      { kind: "studioReply", requestId: "r2", ok: true, buildId: "b-1" },
      { kind: "studioReply", requestId: "r3", ok: false, buildId: "b-1", error: "refused" },
      { kind: "studioReply", requestId: "r4", ok: true, buildId: "b-1" },
      { kind: "studioReply", requestId: "r5", ok: true, buildId: "b-1" },
      { kind: "studioReply", requestId: "r6", ok: true, buildId: "b-1" },
      { kind: "studioReply", requestId: "r7", ok: true, buildId: "b-1" },
      { kind: "studioReply", requestId: "r8", ok: false, error: "unknown-build" },
    ]);
    // Peek reads: a running game through its run, another through the store.
    h.host.handle({ kind: "projectFile", requestId: "r9", ref: REF, path: "design.md" });
    h.host.handle({
      kind: "projectFile",
      requestId: "r10",
      ref: { worldId: "quillbarrow", gameId: "other-20261207-abc123" },
      path: "brief.md",
    });
    await tick();
    expect(h.posted.filter((m) => m.kind === "projectFile")).toEqual([
      { kind: "projectFile", requestId: "r9", file: FILE },
      { kind: "projectFile", requestId: "r10", file: { ...FILE, path: "brief.md" } },
    ]);
    // Peek's listing (Z): the running game's from its run, another's from the store, a missing one refused.
    h.host.handle({ kind: "projectFiles", requestId: "r9b", ref: REF });
    h.host.handle({
      kind: "projectFiles",
      requestId: "r10b",
      ref: { worldId: "quillbarrow", gameId: "other-20261207-abc123" },
    });
    h.host.handle({
      kind: "projectFiles",
      requestId: "r10c",
      ref: { worldId: "quillbarrow", gameId: "gone-20261207-abc123" },
    });
    await tick();
    expect(h.posted.filter((m) => m.kind === "projectFiles")).toEqual([
      { kind: "projectFiles", requestId: "r9b", files: { files: [LISTED] } },
      {
        kind: "projectFiles",
        requestId: "r10b",
        files: { files: [{ ...LISTED, path: "brief.md", by: "engine" }] },
      },
      { kind: "projectFiles", requestId: "r10c", error: "not-found" },
    ]);
    h.handle()?.end();
    await tick();
    h.host.handle({ kind: "approveBrief", requestId: "r11", buildId: "b-1", version: 1 });
    expect(replies(h.posted).at(-1)).toMatchObject({ requestId: "r11", error: "unknown-build" });
  });

  it("refuses an old journal on resume: unsupported reply and build.failed { unsupported } for its build", async () => {
    const h = setup(async () => {
      throw Object.assign(new Error("unsupported old build: not a studio build"), {
        name: "UnsupportedBuildError",
        buildId: "b-old",
      });
    });
    h.host.handle({ kind: "resume", requestId: "r1", ref: REF });
    await tick();
    await tick();
    const failed = h.posted.find((m) => m.kind === "event") as { event: EngineEvent } | undefined;
    expect(failed?.event).toMatchObject({
      type: "build.failed",
      buildId: "b-old",
      reason: "unsupported",
    });
    expect(replies(h.posted)).toEqual([
      { kind: "studioReply", requestId: "r1", ok: false, error: "unsupported", ref: REF },
    ]);
  });

  it("maps errors to fixed refusal codes and never posts their text", () => {
    const named = (name: string, code?: string) =>
      Object.assign(new Error("C:\\secret\\path"), { name, code });
    expect(studioRefusal(named("UnsupportedBuildError"))).toBe("unsupported");
    expect(studioRefusal(named("ProjectFileError", "not-recorded"))).toBe("not-recorded");
    expect(studioRefusal(named("ProjectError", "not-found"))).toBe("not-found");
    expect(studioRefusal(named("KitCorruptError"))).toBe("no-kit");
    expect(studioRefusal(new Error("anything"))).toBe("failed");
  });

  it("builds the round cards from the world (no reserved slugs, never an empty picker)", () => {
    const c = cardContextFor(world);
    expect(c.characters).toEqual([{ slug: "tamsin", name: "Tamsin" }]);
    expect(c.featuredCandidates).toEqual(["tamsin", "fair-green"]);
  });
});

describe("host protocol: studio commands", () => {
  it("parses each command and refuses a blank prompt, a bad op or extra keys", () => {
    const ok = (c: unknown) => HostCommand.safeParse(c).success;
    expect(
      ok({
        kind: "studioStart",
        requestId: "r",
        buildId: "b",
        worldId: "quillbarrow",
        prompt: "x",
      }),
    ).toBe(true);
    expect(
      ok({
        kind: "studioStart",
        requestId: "r",
        buildId: "b",
        worldId: "quillbarrow",
        prompt: "  ",
      }),
    ).toBe(false);
    expect(
      ok({ kind: "studioStart", requestId: "r", buildId: "b", worldId: "../x", prompt: "x" }),
    ).toBe(false);
    expect(ok({ kind: "resume", requestId: "r", ref: REF })).toBe(true);
    expect(
      ok({ kind: "resume", requestId: "r", ref: { worldId: "quillbarrow", gameId: "Bad Id" } }),
    ).toBe(false);
    expect(ok({ kind: "crew", requestId: "r", buildId: "b", op: "stop" })).toBe(false);
    expect(ok({ kind: "crew", requestId: "r", buildId: "b", op: { raise: {} } })).toBe(false);
    expect(ok({ kind: "projectFile", requestId: "r", ref: REF, path: "../etc" })).toBe(false);
    expect(ok({ kind: "approveBrief", requestId: "r", buildId: "b", version: 1, extra: 1 })).toBe(
      false,
    );
    expect(
      HostMessage.safeParse({ kind: "studioReply", requestId: "r", ok: false, error: "C:\\path" })
        .success,
    ).toBe(false);
  });
});

describe("engine host: one opener per game (R2 fix)", () => {
  it("refuses a second resume of a game while one is starting or running, and allows it after the end", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const log: string[] = [];
    let handle: ReturnType<typeof fakeRun> | undefined;
    let runs = 0;
    const h = setup(async (i) => {
      runs += 1;
      await gate;
      handle = fakeRun(i, log);
      return handle;
    });
    h.host.handle({ kind: "resume", requestId: "r1", ref: REF });
    await tick();
    // Pending: the first resume has not returned yet.
    h.host.handle({ kind: "resume", requestId: "r2", ref: REF });
    release();
    await tick();
    await tick();
    // Running: a resume during the build.
    h.host.handle({ kind: "resume", requestId: "r3", ref: REF });
    expect(runs).toBe(1);
    expect(replies(h.posted)).toEqual([
      { kind: "studioReply", requestId: "r2", ok: false, error: "busy", ref: REF },
      { kind: "studioReply", requestId: "r1", ok: true, buildId: "b-1", ref: REF },
      { kind: "studioReply", requestId: "r3", ok: false, error: "busy", ref: REF },
    ]);
    // Once the build ends, the game can be opened again.
    handle?.end();
    await tick();
    await tick();
    h.host.handle({ kind: "resume", requestId: "r4", ref: REF });
    await tick();
    await tick();
    expect(runs).toBe(2);
    expect(replies(h.posted).at(-1)).toMatchObject({ requestId: "r4", ok: true });
  });
});
