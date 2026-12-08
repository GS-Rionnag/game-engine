/**
 * A synthetic studio build (WO12.B10, Phase N §4): the real engine, journal semantics, checks runner, scheduler and
 * reducer, with fakes only at the edges — no CLI, no esbuild, no game page:
 *
 * - **Executor** (`studioExecutor`): each run stages its files through a real `FsPort` overlay over the live
 *   workbench's committed files and an in-memory blob store, exactly as the fs MCP tools will; nothing reaches the
 *   workbench until the engine commits the run's `order.complete`. The Designer writes `design.md` and reports the
 *   `DesignMeta` from `studio-project/`; the Coder reads `design.md` and writes its module's files; the Tester wins;
 *   the Inspector passes; any other role reports a noop.
 * - **Build checks** (`fakeBuildChecks`): input keys hashed from the committed files (§2.4), a clean test build per
 *   project key, a passing proof per dist (the tester's route, and its re-check), a clean fuzz, one extracted string,
 *   the captured text and a clean canon.
 * - **Director**: the studio fallback playbook (`fallbackTurn`) at the current keys, so a resumed build picks up where
 *   the journal left off.
 * - **Customer** (`customerStep`): answers any open question round and approves any pending brief — through the
 *   engine's host commands, so those records carry `origin: "host"`.
 *
 * The clock is a `FakeClock`; `drive` advances it in small steps and settles promises in between.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type BuildResult,
  type CardContext,
  DesignMeta,
  type DirectorTurn,
  type EngineEvent,
  type FuzzResult,
  foldKey,
  globCovers,
  type ProofResult,
  type QuestionRound,
  type Sha256,
  type StringsReport,
  type StudioAnswer,
  type StudioQuestion,
  type StudioRole,
  type TextEntry,
} from "@ce/contracts";
import { loadDataset } from "@ce/world";
import {
  type BotExecutor,
  type BotReport,
  type BotRunRequest,
  type BuildChecks,
  type BurrowConfig,
  type BurrowEngine,
  createBurrowEngine,
  createChecksRunner,
  type DirectorSummary,
  fallbackTurn,
  type GateKeys,
  type JournalRecord,
  type ResultMemo,
  type StudioHost,
  type Workbench,
} from "../../src/burrow";
import { indexDataset } from "../../src/checks";
import { createFsPort, type PortBlobs } from "../../src/project/fs-port";
import { FakeClock } from "../burrow/helpers";
import { MemoryBlobs } from "./memory-fs-port";

const here = (p: string): URL => new URL(p, import.meta.url);
const MINI_DATASET = fileURLToPath(here("../../../world/test/fixtures/mini-dataset"));
const projectFile = (p: string): string => readFileSync(here(`studio-project/${p}`), "utf8");

export const STUDIO_PROMPT = "a lantern on the old bridge";

export const STUDIO_CONFIG: BurrowConfig = {
  crew: "medium",
  critics: "off",
  softCapUsd: 5,
  hardCapUsd: 10,
  pins: { promptHashes: {}, cliVersions: { claude: "fake-cli 1.0.0" } },
};

/** The design the Designer reports (one coder module, `src/game/**`). */
export const STUDIO_DESIGN = DesignMeta.parse(JSON.parse(projectFile("design-meta.json")));

/** What the Coder writes for its module: project path → text. */
export const CODER_FILES: Readonly<Record<string, string>> = {
  "src/game/main.ts": projectFile("src/game/main.ts.txt"),
  "src/game/checks.ts": projectFile("src/game/checks.ts.txt"),
};

/** The round cards' context: the mini dataset's characters and landmarks; no Codex, no AI audio. */
export const STUDIO_CARDS: CardContext = {
  codexSignedIn: false,
  aiAudioKeySet: false,
  characters: [
    { slug: "pip-character", name: "Pip" },
    { slug: "moth-warden-character", name: "The Moth Warden" },
  ],
  featuredCandidates: ["old-bridge-landmark", "moth-warden-character"],
};

const sha = (s: string): Sha256 => createHash("sha256").update(s).digest("hex");

// ── Build checks ────────────────────────────────────────────────────────────────────────────────

/** Files whose change moves the project key (§2.4). */
const PROJECT_INPUTS = ["src/**", "assets/**", "sounds/**", "game.json"];
const isInput = (p: string): boolean => PROJECT_INPUTS.some((g) => globCovers(g, p));

/** The input keys of `wb` (§2.4), from its committed files; canon and Inspector keys once their inputs exist. */
export function studioKeys(wb: Workbench): GateKeys {
  const inputs = Object.values(wb.files ?? {})
    .filter((f) => !f.deleted && isInput(f.path))
    .map((f) => `${foldKey(f.path)}=${f.hash}`)
    .sort();
  const project = sha(`project\n${inputs.join("\n")}`);
  const dist = sha(`dist\n${project}`);
  const captured = wb.proof?.capturedText?.hash;
  const strings = wb.strings;
  const canon =
    strings && captured !== undefined && strings.capturedHash === captured
      ? sha(`canon\n${strings.key}\n${captured}`)
      : undefined;
  const inspector =
    canon !== undefined && wb.canon?.key === canon
      ? sha(`inspector\n${canon}\n${JSON.stringify(wb.canon.report)}`)
      : undefined;
  return {
    project,
    dist,
    ...(canon !== undefined ? { canon } : {}),
    ...(inspector !== undefined ? { inspector } : {}),
  };
}

/** One captured line of game text (what the proof replay drew). */
const CAPTURED: TextEntry[] = [{ f: 12, until: 90, text: "Relight the lantern!", source: "canvas" }];

/** A passing proof on `dist` (the fixture route, replayed and controlled). */
function passingProof(dist: Sha256): ProofResult {
  return {
    key: dist,
    verdict: "won",
    eligible: true,
    route: { id: "r-1", hash: sha(`route\n${dist}`), seed: 1234567, endFrame: 250, events: 6 },
    replay: {
      won: true,
      endFrame: 250,
      finalHash: "d41c8e07b2f9a356",
      checkpointsMatched: 5,
      checkpointsTotal: 5,
    },
    control: { won: false },
    guards: { wonAtFrame0: false, inputEvents: 6, foreignActions: 0, engineSeed: true },
    capturedText: { hash: sha(`text\n${dist}`), entries: CAPTURED.length },
    passed: true,
  };
}

/** Everything the build checks did, in order (`build test`, `proof <order>`, `recheck r-1`, `fuzz`, …). */
export type CheckLog = string[];

/** The fake `BuildChecks` over the live workbench (`wbOf`). */
export function fakeBuildChecks(
  wbOf: () => Workbench | undefined,
  log: CheckLog,
  /** Whether the n-th test build (1-based) is clean (default: every one). */
  testBuildOk: (n: number) => boolean = () => true,
): BuildChecks {
  let testBuilds = 0;
  const keysNow = (): GateKeys => {
    const wb = wbOf();
    if (!wb) throw new Error("studio-runner: the checks ran before the build");
    return studioKeys(wb);
  };
  return {
    async keys(wb) {
      return studioKeys(wb);
    },
    async buildCheck(mode): Promise<BuildResult> {
      const { project, dist } = keysNow();
      log.push(`build ${mode}`);
      if (mode === "test" && !testBuildOk(++testBuilds)) {
        return {
          mode,
          key: project as Sha256,
          ok: false,
          diagnostics: [
            { source: "tsc", severity: "error", file: "src/render/view.ts", line: 1, col: 1, message: "Property 'goal' does not exist" },
          ],
          counts: { errors: 1, warnings: 0 },
          truncated: false,
          durationMs: 5,
        } as BuildResult;
      }
      return {
        mode,
        key: project as Sha256,
        ok: true,
        diagnostics: [],
        counts: { errors: 0, warnings: 0 },
        truncated: false,
        durationMs: 5,
        dist: { key: dist as Sha256, bytes: 4096 },
      };
    },
    async extractStrings(): Promise<StringsReport> {
      log.push("strings");
      return {
        key: keysNow().project as Sha256,
        strings: [
          {
            id: "s-1",
            text: "Relight the lantern!",
            path: "src/game/main.ts",
            line: 3,
            col: 23,
            kind: "literal",
          },
        ],
        truncated: false,
      };
    },
    canon() {
      log.push("canon");
      return { errors: [], warnings: [] };
    },
    async replayProof(_route, recheckOf) {
      log.push(`recheck ${recheckOf}`);
      return { ...passingProof(keysNow().dist as Sha256), recheckOf };
    },
    async fuzz(): Promise<FuzzResult> {
      log.push("fuzz");
      const key = keysNow().dist as Sha256;
      return { key, runs: 8, frames: 600, crashes: [], stuck: [], wins: [], passed: true };
    },
    async capturedText() {
      return CAPTURED;
    },
    async testerProof(order) {
      log.push(`proof ${order.id}`);
      return { ...passingProof(keysNow().dist as Sha256), testerOrder: order.id };
    },
  };
}

// ── The executor ────────────────────────────────────────────────────────────────────────────────

const abortError = (): Error =>
  Object.assign(new Error("the run was aborted"), { name: "AbortError" });

/** Resolves when `signal` aborts (as an `AbortError` rejection): a run held until the engine stops it. */
export const heldUntilAborted = (signal: AbortSignal): Promise<never> =>
  new Promise((_, reject) => {
    if (signal.aborted) return reject(abortError());
    signal.addEventListener("abort", () => reject(abortError()), { once: true });
  });

/** A report per role (validated by `to-records.ts` in the engine). */
function reportFor(role: string): BotReport {
  switch (role) {
    case "designer":
      return { summary: "design.md: one coder module.", meta: STUDIO_DESIGN };
    case "coder":
      return { summary: "The bridge scene and the lantern win check." };
    case "tester":
      return {
        verdict: "won",
        reason: "Held right and jumped both gaps; the lantern lit.",
        evidence: [{ kind: "frame", frame: 240 }],
        findings: [],
      };
    case "inspector":
      return { summary: "The text holds.", verdict: "pass", claims: [], rulings: [] };
    default:
      return { noop: `the ${role} has nothing to do in the synthetic build` };
  }
}

export interface StudioExecutor extends BotExecutor {
  /** Order ids, in run order. */
  readonly calls: string[];
}

/** A test's replacement for a run's report (undefined: the role's usual report). */
export type ReportOverride = (req: BotRunRequest) => unknown;

/**
 * The fake executor. `afterStaging(req)` (optional) runs after the run staged its files and before it returns: a
 * test can hold a run there (`heldUntilAborted`) to kill the engine mid-run with staged, uncommitted files.
 */
export function studioExecutor(opts: {
  blobs: PortBlobs;
  wbOf: () => Workbench | undefined;
  afterStaging?: (req: BotRunRequest) => Promise<void> | void;
  report?: ReportOverride;
  /** Extra files a run writes (path → text), e.g. a scribe's fix. */
  files?: (req: BotRunRequest) => Record<string, string> | undefined;
}): StudioExecutor {
  const calls: string[] = [];
  return {
    calls,
    async run(req) {
      calls.push(req.order.id);
      req.onActivity();
      const role = req.order.botType;
      const port = createFsPort({
        role: role as StudioRole,
        orderId: req.order.id,
        leases: req.order.writes ?? [],
        builderPaths: [],
        files: () => opts.wbOf()?.files ?? {},
        blobs: opts.blobs,
      });
      const staged = async (r: Promise<{ ok: boolean }>, what: string): Promise<void> => {
        const res = await r;
        if (!res.ok) throw new Error(`studio-runner: ${what} refused: ${JSON.stringify(res)}`);
      };
      if (role === "designer") await staged(port.write("design.md", projectFile("design.md")), "design.md");
      if (role === "coder") {
        await staged(port.read("design.md"), "read design.md");
        for (const [path, text] of Object.entries(CODER_FILES)) {
          await staged(port.write(path, text), path);
        }
      }
      for (const [path, text] of Object.entries(opts.files?.(req) ?? {})) {
        await staged(port.write(path, text), path);
      }
      await opts.afterStaging?.(req);
      if (req.signal.aborted) throw abortError();
      const { writes, reads } = port.outcome();
      return {
        kind: "done",
        ...(writes.length > 0 ? { writes } : {}),
        ...(reads.length > 0 ? { reads } : {}),
        report: (opts.report?.(req) as BotReport | undefined) ?? reportFor(role),
        costUsd: 0.02,
      };
    },
  };
}

// ── The customer ────────────────────────────────────────────────────────────────────────────────

/** The customer's free-text answers by topic. */
const FREE_TEXT: Readonly<Record<string, string>> = {
  "game-kind": "A tiny platformer on the old bridge",
  "core-loop": "Run right, jump the gaps, touch the lantern.",
  goal: "Relight the brass lantern.",
  "win-lose": "Touch the lantern to win; fall into the river to lose.",
  tone: "Quiet and moonlit.",
};

/** An answer to one question: free text, Phaser for the engine, else the recommended option or "you decide". */
function answerFor(q: StudioQuestion): StudioAnswer {
  const text = FREE_TEXT[q.topic];
  if (q.kind === "free" && q.allowText && text !== undefined) {
    return { questionId: q.id, answer: { kind: "text", value: text } };
  }
  const values = q.options.map((o) => o.value);
  const pick =
    q.topic === "engine" && values.includes("phaser") ? "phaser" : (q.recommended ?? undefined);
  if (pick !== undefined) {
    return { questionId: q.id, answer: { kind: "options", values: [pick] } };
  }
  if (q.allowYouDecide) return { questionId: q.id, answer: { kind: "you-decide" } };
  return { questionId: q.id, answer: { kind: "options", values: values.slice(0, 1) } };
}

/** What the customer did in one step, if anything. */
export type CustomerMove =
  | { kind: "answered"; round: number; ok: boolean }
  | { kind: "approved"; version: number; ok: boolean };

/** Answers the open round, else approves the pending brief; nothing when the customer has no move. */
export function customerStep(engine: BurrowEngine): CustomerMove | undefined {
  const wb = engine.workbench();
  if (!wb || wb.status !== "running") return undefined;
  const open: QuestionRound | undefined = wb.questions?.rounds.find((r) => !r.answers);
  if (open) {
    const ok = engine.answerRound(open.n, open.questions.map(answerFor));
    return { kind: "answered", round: open.n, ok };
  }
  const pending = wb.brief?.records.find((r) => r.status === "proposed");
  if (pending) {
    return { kind: "approved", version: pending.version, ok: engine.approveBrief(pending.version) };
  }
  return undefined;
}

// ── The build ───────────────────────────────────────────────────────────────────────────────────

export interface StudioBuild {
  engine: BurrowEngine;
  clock: FakeClock;
  executor: StudioExecutor;
  /** Every journal record, in order (the in-memory journal). */
  records: JournalRecord[];
  events: EngineEvent[];
  checks: CheckLog;
  /** The customer's moves so far. */
  moves: CustomerMove[];
}

/** An in-memory memo (shared by a killed engine and its resumed successor when the caller passes one). */
export function memoryMemo(): ResultMemo {
  const store = new Map<string, Parameters<ResultMemo["put"]>[1]>();
  return {
    get: async (k) => store.get(k),
    put: async (k, o) => {
      store.set(k, o);
    },
  };
}

/** A studio engine over an in-memory journal (`records`, seeded for a resume) and the given blob store. */
export async function createStudioBuild(
  opts: {
    blobs?: MemoryBlobs;
    records?: JournalRecord[];
    memo?: ResultMemo;
    afterStaging?: (req: BotRunRequest) => Promise<void> | void;
    report?: ReportOverride;
    /** The engine-file hook (R2), when a test needs one. */
    derive?: StudioHost["derive"];
    /** A Director in place of the fallback playbook (given the live workbench and the turn's summary). */
    director?: (wb: Workbench, summary: DirectorSummary) => DirectorTurn;
    /** Extra files a run writes (`studioExecutor`'s `files`). */
    files?: (req: BotRunRequest) => Record<string, string> | undefined;
    /** Whether the n-th test build is clean (`fakeBuildChecks`). */
    testBuildOk?: (n: number) => boolean;
  } = {},
): Promise<StudioBuild> {
  const mini = (await loadDataset(MINI_DATASET)).world;
  const clock = new FakeClock(1_000_000);
  const records = opts.records ?? [];
  const events: EngineEvent[] = [];
  const checksLog: CheckLog = [];
  const blobs = opts.blobs ?? new MemoryBlobs();
  let engine: BurrowEngine | undefined;
  const wbOf = (): Workbench | undefined => engine?.workbench();
  const executor = studioExecutor({
    blobs,
    wbOf,
    ...(opts.afterStaging ? { afterStaging: opts.afterStaging } : {}),
    ...(opts.report ? { report: opts.report } : {}),
    ...(opts.files ? { files: opts.files } : {}),
  });
  const build = fakeBuildChecks(wbOf, checksLog, opts.testBuildOk);
  engine = createBurrowEngine({
    executor,
    director: async (summary) => {
      const wb = wbOf();
      if (!wb) throw new Error("studio-runner: the Director ran before the build");
      return opts.director ? opts.director(wb, summary) : fallbackTurn(wb, studioKeys(wb));
    },
    journal: {
      append: async (r) => {
        records.push(r);
      },
    },
    clock,
    resources: { snapshot: () => ({ at: clock.now(), freeMemMb: 16_000, cpus: 8 }) },
    memo: opts.memo ?? memoryMemo(),
    pidLedger: { record: async () => {}, remove: async () => {} },
    checks: createChecksRunner({ clock, build }),
    dataset: { index: indexDataset(mini), worldSummary: "The mini world: a bridge, a lantern." },
    studio: {
      keys: build.keys,
      cards: () => STUDIO_CARDS,
      ...(opts.derive ? { derive: opts.derive } : {}),
    },
    onEvent: (e) => events.push(e),
    config: { newBuildId: () => "b-studio", debounceMs: 20 },
  });
  return { engine, clock, executor, records, events, checks: checksLog, moves: [] };
}

/** Lets every pending promise chain settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await new Promise<void>((r) => setImmediate(r));
}

/**
 * Advances the clock in `step` ms steps, settling promises and letting the customer move after each, until `until`
 * holds or `maxMs` passed. Returns whether `until` held.
 */
export async function drive(
  b: StudioBuild,
  until: () => boolean,
  opts: { maxMs?: number; step?: number; customer?: boolean } = {},
): Promise<boolean> {
  const { maxMs = 120_000, step = 100, customer = true } = opts;
  await flush();
  for (let t = 0; t <= maxMs; t += step) {
    if (until()) return true;
    if (customer) {
      const move = customerStep(b.engine);
      if (move) b.moves.push(move);
    }
    b.clock.advance(step);
    await flush();
  }
  return until();
}
