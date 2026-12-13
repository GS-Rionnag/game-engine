import type { Brief, ClaudeAccount, EngineEvent, StudioQuestion } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { burrowReducer, initialBurrowState } from "../src/renderer/burrow/model/burrow-state";
import {
  briefEdits,
  briefRows,
  createBuildFeed,
  draftAnswer,
  filterOptions,
  fuzzWaiver,
  gameFrameUrl,
  initialDraft,
  ipcErrorText,
  newestFileBy,
  raiseSteps,
  roundAnswers,
  startGate,
  togglePick,
} from "../src/renderer/studio/studio-model";

const at = "2026-12-07T00:00:00.000Z";
const ev = (buildId: string, seq: number): EngineEvent => ({
  type: "build.started",
  buildId,
  seq,
  at,
  prompt: "p",
});

describe("the build feed", () => {
  it("keeps a build's events from the start click, replays them, then streams live", () => {
    let emit: (e: EngineEvent) => void = () => {};
    const feed = createBuildFeed((cb) => {
      emit = cb;
      return () => {};
    });
    emit(ev("before", 0)); // not capturing yet: dropped
    feed.capture();
    emit(ev("b1", 0));
    emit(ev("other", 0));
    emit(ev("b1", 1));
    const src = feed.source("b1");
    expect(feed.source("b1")).toBe(src);
    const seen: number[] = [];
    const off = src((e) => seen.push(e.seq));
    emit(ev("b1", 2));
    emit(ev("other", 1));
    expect(seen).toEqual([0, 1, 2]);
    off();
    emit(ev("b1", 3));
    const again: number[] = [];
    src((e) => again.push(e.seq));
    expect(again).toEqual([0, 1, 2, 3]);
  });
});

const q = (over: Partial<StudioQuestion>): StudioQuestion => ({
  id: "q1",
  text: "Which?",
  topic: "difficulty",
  kind: "enum",
  options: [
    { value: "easy", label: "Easy" },
    { value: "normal", label: "Normal" },
    { value: "hard", label: "Hard" },
  ],
  multi: null,
  allowText: false,
  allowYouDecide: true,
  recommended: "normal",
  ...over,
});

describe("round drafts", () => {
  it("preselects the recommended value of a card; a free question starts empty", () => {
    expect(initialDraft(q({}))).toMatchObject({ picked: ["normal"] });
    const free = q({
      kind: "free",
      topic: "tone",
      options: [],
      allowText: true,
      recommended: undefined,
    });
    expect(initialDraft(free)).toMatchObject({ picked: [], text: "" });
    expect(draftAnswer(free, initialDraft(free))).toBeNull();
    expect(
      draftAnswer(free, { picked: [], text: " Quiet\nand  moonlit ", youDecide: false }),
    ).toEqual({
      questionId: "q1",
      answer: { kind: "text", value: "Quiet and moonlit" },
    });
  });

  it("single cards replace, multi cards toggle up to max, and no sound stands alone", () => {
    const one = q({});
    expect(togglePick(one, initialDraft(one), "hard").picked).toEqual(["hard"]);
    const sound = q({
      topic: "sound-source",
      options: [
        { value: "procedural", label: "Code" },
        { value: "internet", label: "Internet" },
        { value: "none", label: "None" },
      ],
      multi: { min: 1, max: 2 },
      recommended: undefined,
    });
    let d = initialDraft(sound);
    d = togglePick(sound, d, "procedural");
    d = togglePick(sound, d, "internet");
    expect(d.picked).toEqual(["procedural", "internet"]);
    expect(togglePick(sound, d, "none").picked).toEqual(["none"]);
    expect(togglePick(sound, togglePick(sound, d, "none"), "internet").picked).toEqual([
      "internet",
    ]);
  });

  it("you-decide only where allowed; a round answers once every question has an answer", () => {
    const engine = q({ id: "eng", topic: "engine", allowYouDecide: false, recommended: undefined });
    expect(draftAnswer(engine, { picked: [], text: "", youDecide: true })).toBeNull();
    const diff = q({});
    const r1 = roundAnswers([engine, diff], {});
    expect(r1).toEqual({ answers: null, missing: 1 });
    const r2 = roundAnswers([engine, diff], {
      eng: { picked: ["easy"], text: "", youDecide: false },
      q1: { picked: [], text: "", youDecide: true },
    });
    expect(r2.missing).toBe(0);
    expect(r2.answers?.map((a) => a.answer.kind)).toEqual(["options", "you-decide"]);
  });

  it("a picker searches label and explanation, every word, ignoring case and accents", () => {
    const opts = [
      { value: "copper-heron", label: "Copper Heron", explain: "Always points west" },
      { value: "gammer", label: "Gámmer Rook" },
    ];
    expect(filterOptions(opts, "gammer").map((o) => o.value)).toEqual(["gammer"]);
    expect(filterOptions(opts, "west copper").map((o) => o.value)).toEqual(["copper-heron"]);
    expect(filterOptions(opts, "  ")).toHaveLength(2);
  });
});

const brief: Brief = {
  title: "Lantern Run",
  pitch: "Carry the lantern home.",
  coreLoop: { value: "Run and dodge.", decided: "director" },
  goal: { value: "Get home.", decided: "user" },
  win: { value: "Reach the door.", decided: "user" },
  lose: { value: "The light goes out.", decided: "user" },
  tone: { value: "Quiet.", decided: "director" },
  engine: { value: "canvas", decided: "user" },
  art: { value: ["code"], decided: "user" },
  sound: { value: ["procedural"], decided: "director" },
  controls: { value: { schemes: ["keyboard"], summary: "Arrows to move." }, decided: "user" },
  length: { value: "short", decided: "user" },
  difficulty: { value: "normal", decided: "director" },
  playerRole: { value: { kind: "new", description: "A lamplighter." }, decided: "user" },
  featured: { value: ["copper-heron"], decided: "user" },
  userNotes: [],
};

describe("the brief", () => {
  it("rows mark the Director's choices and read slugs as words", () => {
    const rows = briefRows(brief);
    expect(rows.find((r) => r.field === "coreLoop")).toMatchObject({ director: true });
    expect(rows.find((r) => r.field === "goal")).toMatchObject({ director: false });
    expect(rows.find((r) => r.field === "featured")?.value).toBe("Copper heron");
    expect(rows.find((r) => r.field === "engine")?.value).toBe("Canvas");
  });

  it("approve with edits: changed fields only, one line each, decided by the user", () => {
    expect(briefEdits(brief, {})).toEqual({ edits: null, changed: [] });
    expect(briefEdits(brief, { goal: "Get home." }).edits).toBeNull();
    const r = briefEdits(brief, {
      title: "Lantern\r\nRun Home",
      coreLoop: "Run,\n dodge,\tshine.",
      controls: "WASD",
    });
    expect(r.changed).toEqual(["title", "coreLoop", "controls"]);
    expect(r.edits).toEqual({
      title: "Lantern Run Home",
      coreLoop: { value: "Run, dodge, shine.", decided: "user" },
      controls: { value: { schemes: ["keyboard"], summary: "WASD" }, decided: "user" },
    });
    expect(briefEdits(brief, { goal: "  " })).toMatchObject({
      edits: null,
      problem: "Goal can't be empty.",
    });
    expect(briefEdits(brief, { title: "x".repeat(81) }).problem).toMatch(/at most 80/);
  });
});

const acct = (id: string, enabled = true): ClaudeAccount => ({
  id,
  driver: "claude",
  displayName: id === "work" ? "Claude Work" : "Home",
  enabled,
  managedConfigDir: false,
  env: [],
});

describe("the start gate", () => {
  const accounts = [acct("work"), acct("home"), acct("off", false)];
  it("uses the pick, else the default, else the first enabled account", () => {
    const signedIn = { installed: true, loggedIn: true, checkedAt: 1 };
    expect(startGate({ accounts, defaultId: "home", check: signedIn }).account?.id).toBe("home");
    expect(
      startGate({ accounts, defaultId: "home", pickedId: "work", check: signedIn }).account?.id,
    ).toBe("work");
    expect(startGate({ accounts, pickedId: "off", check: signedIn }).account?.id).toBe("work");
    expect(startGate({ accounts, check: signedIn })).toMatchObject({ canBuild: true, cue: "go" });
  });

  it("says why Build is off: no account, checking, CLI missing, signed out", () => {
    expect(startGate({ accounts: [], check: undefined })).toMatchObject({
      canBuild: false,
      reason: "Add a Claude account to start building.",
    });
    expect(startGate({ accounts, check: "checking" })).toMatchObject({
      canBuild: false,
      state: "Checking…",
    });
    expect(startGate({ accounts, check: { installed: false, checkedAt: 1 } })).toMatchObject({
      canBuild: false,
      reason: "Claude Code isn't installed on this computer.",
    });
    expect(
      startGate({ accounts, check: { installed: true, loggedIn: false, checkedAt: 1 } }),
    ).toMatchObject({
      canBuild: false,
      reason: "Claude Work is signed out. Sign in from Manage accounts.",
    });
  });
});

describe("needs-you and words", () => {
  it("raise steps sit above the spend and the cap, in whole dollars", () => {
    expect(raiseSteps(1.4)).toEqual([4, 7, 12]);
    expect(raiseSteps(1.4, 6)).toEqual([8, 11, 16]);
  });

  it("a waiver card only for an announced open fuzz finding: f-1 dropped, then f-2 added → f-2", () => {
    let s = initialBurrowState;
    let seq = 0;
    const push = (e: Record<string, unknown>) => {
      s = burrowReducer(s, { buildId: "b", seq: seq++, at, ...e } as EngineEvent);
    };
    const finding = (id: string, status: "verified" | "dropped") => ({
      type: "critic.finding",
      finding: {
        id,
        persona: "fuzz",
        status,
        confirmations: 1,
        severity: "blocker",
        category: "bug",
        claim: `Random play won (${id}).`,
        evidence: [{ kind: "frame", frame: 40 }],
        fixHint: "Fix the win check.",
        quip: "",
      },
    });
    push({
      type: "fuzz.result",
      result: {
        key: "a".repeat(64),
        runs: 8,
        frames: 600,
        crashes: [],
        stuck: [],
        wins: [{ seed: 3, frame: 40 }],
        passed: true,
      },
    });
    // A fuzz win alone, with no finding announced: no card (the id is never guessed).
    expect(fuzzWaiver(s, new Set())).toBeNull();
    push(finding("f-1", "verified"));
    expect(fuzzWaiver(s, new Set())).toMatchObject({ findingId: "f-1", wins: 1, runs: 8 });
    push(finding("f-1", "dropped"));
    expect(fuzzWaiver(s, new Set())).toBeNull();
    push(finding("f-2", "verified"));
    expect(fuzzWaiver(s, new Set())).toMatchObject({
      findingId: "f-2",
      claim: "Random play won (f-2).",
    });
    expect(fuzzWaiver(s, new Set(["f-2"]))).toBeNull();
  });

  it("refusal codes become sentences; Electron's prefix is dropped", () => {
    expect(
      ipcErrorText(
        new Error("Error invoking remote method 'ce:studio:answer-round': Error: refused"),
      ),
    ).toMatch(/didn't take that/);
    expect(
      ipcErrorText(
        new Error(
          "Error invoking remote method 'ce:start-build': AccountUnavailableError: Work is off",
        ),
      ),
    ).toBe("Work is off");
  });

  it("the board's frame is the play dist's page on ce-game", () => {
    expect(gameFrameUrl({ worldId: "quillbarrow", gameId: "lantern-run" }, "ab12")).toBe(
      "ce-game://game/quillbarrow/lantern-run/ab12/index.html",
    );
  });
});

describe("newestFileBy (Peek's listing fallback, Z)", () => {
  const h = (c: string) => c.repeat(64);
  const files = [
    { path: "src/a.ts", hash: h("a"), bytes: 1, version: 4, by: "o-1" },
    { path: "src/b.ts", hash: h("b"), bytes: 1, version: 9, by: "o-2" },
    { path: "src/c.ts", hash: h("c"), bytes: 1, version: 12, by: "o-1", deleted: true as const },
    { path: "game.json", hash: h("d"), bytes: 1, version: 20, by: "engine" },
  ];
  it("picks the newest live file the bot's orders wrote", () => {
    expect(newestFileBy(files, new Set(["o-1", "o-2"]))).toEqual({
      path: "src/b.ts",
      hash: h("b"),
    });
    expect(newestFileBy(files, new Set(["o-1"]))).toEqual({ path: "src/a.ts", hash: h("a") });
  });
  it("finds nothing for a bot that wrote nothing still live", () => {
    expect(newestFileBy(files, new Set(["o-3"]))).toBeUndefined();
    expect(newestFileBy([], new Set(["o-1"]))).toBeUndefined();
  });
});
