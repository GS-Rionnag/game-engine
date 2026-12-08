/**
 * `runStudio()` (R2, B12): one studio build, composed for the desktop engine host and the dev CLI (`studio:make`).
 *
 * **Composition.** One opener per game (its one `BlobStore`), the journal writer, the result memo, the MCP host (one
 * loopback server; fs, build, kit and world tools) and its sessions, the executor and the Director runner (R1), the
 * build checks bound to the worker (`build-checks.ts`) plus, with a play server (`play`), the play checks
 * (`play-checks.ts`: proof, re-check, fuzz) and the `game_*` tools, the engine files (`engine-files.ts`) and the
 * engine with a `StudioHost` (keys, round cards, `derive`, `beforeFinish`).
 *
 * **New, remix, resume.**
 * - New: a fresh game folder (`createGame`, its id from the prompt), then `build.start`.
 * - Remix (`remixOf`): the parent's live files are checked and copied into the child's store (`importProject`), its
 *   approved brief, design and `game.json` ride on `project.import` (host origin) right after `build.start`; the
 *   engine files then re-make `src/ce/**`, `brief.md`, `game.json` and the credits.
 * - Resume (`ref`): the journal must be a studio build at the shipped kit's template version, else
 *   `UnsupportedBuildError` (the host reports `build.failed { reason: "unsupported" }`, B19); every live file's blob
 *   is verified first; then the engine replays and continues, and the engine files self-heal (`syncDerivedFiles`).
 *
 * **GC (B12, W4).** `collectGarbage` runs only while no order runs: on open (before the engine starts, so nothing
 * runs) and at build end. Live blobs = every hash a journal record names; kept dists = `distsToKeep` plus every
 * pinned dist (the host's open play windows, `pinnedDists`). GC, engine-file writes, dist writes and `writeHead` share
 * the project's serial queue.
 *
 * **The board's play build (B15).** After each clean gate test build (a live `build.result`, not a replayed one) a
 * `play` build runs at the same project key off the engine queue and is journaled as `build.result { mode: "play" }`
 * while that key is still current; `build.finish` is preceded by one at the final key (`beforeFinish`).
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  type AgentProvider,
  type BriefEdits,
  type BuildResult,
  type CardContext,
  type CrewSize,
  type CriticPanel,
  type DatasetWorld,
  type EngineEvent,
  foldKey,
  type GameId,
  type ListProjectFilesResponse,
  type ProjectPath,
  type ProjectRef,
  type ReadProjectFileResponse,
  type Sha256,
  type StudioAnswer,
} from "@ce/contracts";
import type { KitManifest, KitSource } from "../build/kit";
import type { BuildWorkerClient } from "../build/worker-client";
import { approvedBrief } from "../burrow/brief-gate";
import type { BudgetRaise } from "../burrow/budgets";
import { createChecksRunner } from "../burrow/checks-runner";
import { DEFAULT_HARD_CAP_USD, DEFAULT_SOFT_CAP_USD } from "../burrow/constants";
import type { DatasetLookup } from "../burrow/director";
import {
  type BurrowDataset,
  type BurrowEngine,
  type BurrowResult,
  createBurrowEngine,
} from "../burrow/engine";
import { JournalWriter, readJournal } from "../burrow/journal";
import { createFileMemo } from "../burrow/memo";
import type { PidLedger } from "../burrow/pid-ledger";
import { osProbe } from "../burrow/resources";
import { UnsupportedBuildError } from "../burrow/resume";
import { fold } from "../burrow/state";
import type { BurrowAction, BurrowConfig, Clock, JournalRecord, Workbench } from "../burrow/types";
import { createBotExecutor, createDirectorRunner } from "../executor";
import type { StudioKit } from "../kit";
import { createRunContexts } from "../mcp/registry";
import { type McpHost, startMcpHost } from "../mcp/sessions";
import { buildTools, workerBuildToolDeps } from "../mcp/tools/build-tools";
import { FS_READ_TOOLS } from "../mcp/tools/fs-read";
import { FS_WRITE_TOOLS } from "../mcp/tools/fs-write";
import { createKitTools } from "../mcp/tools/kit-tools";
import { createPlayTools } from "../mcp/tools/play-tools";
import { createWorldTools } from "../mcp/tools/world-tools";
import type { PlayPort } from "../play";
import { createPlaySessionLog } from "../play/log";
import { openBlobStore } from "../project/blob-store";
import { projectDirs, writeHead } from "../project/layout";
import {
  collectGarbage,
  createGame,
  distsToKeep,
  namedHashes,
  type OpenedProject,
  openProject,
  ProjectError,
  verifyProjectFiles,
} from "../project/lifecycle";
import { creditsAction, importProject } from "../project/remix";
import { loadCatalogue, promptPins } from "../stages/bots/catalogue";
import { createPromptSource, PROMPT_TEXTS } from "../stages/bots/prompts";
import { createStudioBuildChecks, type StudioBuildChecks } from "./build-checks";
import { deriveEngineFiles } from "./engine-files";
import { createPlayChecks } from "./play-checks";
import { listProjectFiles, RecordedVersions, readProjectFile } from "./project-files";
import { createProjectQueue, type ProjectQueue } from "./queue";
import { worldLoreCard } from "./world-card";

/** The customer's build settings (Settings: crew size, critic panel; the dev CLI sets the cap). */
export interface StudioSettings {
  crew: CrewSize;
  /** `quick` by default (owner, B17). */
  criticPanel?: CriticPanel;
  hardCapUsd?: number;
  softCapUsd?: number;
}

/** A crew control (B17's `CrewControlRequest.op`). */
export type CrewOp =
  | "pause"
  | "resume"
  | { raise: BudgetRaise }
  | { waive: { findingId: string; reason: string } };

export interface RunStudioOptions {
  gamesRoot: string;
  /** Resume this game's build from its journal (then `worldId`/`prompt` are the journal's). */
  ref?: ProjectRef;
  worldId: string;
  prompt: string;
  remixOf?: GameId;
  provider: AgentProvider;
  /** The world: the Director's index, summary and lookups (the host builds them with `@ce/world`). */
  dataset: BurrowDataset & { lookup: DatasetLookup };
  /** The loaded dataset (world module, canon). */
  world: DatasetWorld;
  worker: BuildWorkerClient;
  /** The verified game kit (seeding; may reject with `KitCorruptError`) and the manifest baked into the host. */
  kit(): Promise<KitSource>;
  manifest: KitManifest;
  studioKit: StudioKit;
  /**
   * The play server (Q1's render pool behind the host's parentPort; Q2): testers and critics play through it and the
   * proof, re-check and fuzz run on it. Absent → the play checks stay off (tester and critic orders run without a
   * game, and a studio build can't finish).
   */
  play?: PlayPort;
  /** Dists the host has open in play windows: GC never removes them. */
  pinnedDists?(): Iterable<Sha256>;
  cards(): CardContext;
  settings: StudioSettings;
  onEvent(e: EngineEvent): void;
  signal: AbortSignal;
  /** The host's PID ledger (absent: runs are not recorded). */
  pids?: Pick<PidLedger, "record" | "remove">;
  clock?: Clock;
  newBuildId?: () => string;
  /** The Director wake debounce (tests; the engine's default otherwise). */
  debounceMs?: number;
  /** Lines for the host's log (kinds and ids only, never content). */
  log?(line: string): void;
}

export interface StudioRun {
  buildId: string;
  ref: ProjectRef;
  answerRound(round: number, answers: StudioAnswer[]): boolean;
  approveBrief(version: number, edits?: BriefEdits): boolean;
  control(op: CrewOp): boolean;
  message(text: string): void;
  readFile(path: ProjectPath, hash?: Sha256): Promise<ReadProjectFileResponse>;
  /** Peek's file listing: the live workbench's files (tombstones included). */
  listFiles(): ListProjectFilesResponse;
  /** The live workbench (the dev CLI reads spend and pauses from it). */
  workbench(): Workbench | undefined;
  cancel(): void;
  /** Settles after the ending, GC and the head write; never rejects. */
  done: Promise<BurrowResult>;
}

/** Wall-clock time and timers. */
const systemClock: Clock = {
  now: () => Date.now(),
  setTimer(ms, fn) {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The `build.start` config a studio build pins. */
async function studioConfig(o: RunStudioOptions): Promise<BurrowConfig> {
  const catalogue = loadCatalogue();
  const status = await o.provider.detect().catch(() => ({ installed: false }) as const);
  const version = "version" in status && status.version ? status.version : "unknown";
  const hard = o.settings.hardCapUsd ?? DEFAULT_HARD_CAP_USD;
  return {
    crew: o.settings.crew,
    critics: o.settings.criticPanel ?? "quick",
    softCapUsd: o.settings.softCapUsd ?? Math.min(DEFAULT_SOFT_CAP_USD, hard / 2),
    hardCapUsd: hard,
    pins: {
      promptHashes: promptPins(catalogue, PROMPT_TEXTS) as Record<string, string>,
      cliVersions: { claude: version },
    },
  };
}

/**
 * B19: refuses a journal this app can't continue — one whose `build.start` has no per-provider CLI pins (a build from
 * before the studio path) or that does not fold, or whose game is on another kit template version.
 */
export function checkSupported(
  records: readonly JournalRecord[],
  manifest: KitManifest,
): Workbench {
  const start = records.find((r) => "a" in r && r.a.t === "build.start");
  if (!start || !("a" in start) || start.a.t !== "build.start") {
    throw new UnsupportedBuildError("the journal has no build.start");
  }
  const buildId = start.a.buildId;
  /** The error names the build, so the host can end it with `build.failed { reason: "unsupported" }`. */
  const unsupported = (detail: string) =>
    Object.assign(new UnsupportedBuildError(detail), { buildId });
  const pins = (start.a.config as { pins?: { cliVersions?: unknown } }).pins;
  if (typeof pins?.cliVersions !== "object" || pins.cliVersions === null) {
    throw unsupported("not a studio build");
  }
  let wb: Workbench;
  try {
    wb = fold(records);
  } catch (e) {
    throw unsupported(`the journal does not replay: ${errorText(e)}`);
  }
  const v = wb.game?.template.version;
  if (v !== undefined && v !== manifest.templateVersion) {
    throw unsupported(
      `the game uses kit template ${v}; this app ships ${manifest.templateVersion}`,
    );
  }
  return wb;
}

/** Build results in journal order (GC keeps the newest test dists). */
const buildHistory = (records: readonly JournalRecord[]): BuildResult[] =>
  records.flatMap((r) => ("a" in r && r.a.t === "build.result" ? [r.a.result] : []));

/** GC (no order may run) then the head, both on the project queue. Never throws. */
async function tidy(o: {
  opened: OpenedProject;
  wb: Workbench;
  records: readonly JournalRecord[];
  queue: ProjectQueue;
  pinned: Iterable<Sha256>;
  /** On open nothing runs yet, whatever the journal left in flight. */
  onOpen: boolean;
  log?: (line: string) => void;
}): Promise<void> {
  await o.queue
    .run(async () => {
      const keep = distsToKeep(o.wb, buildHistory(o.records));
      for (const k of o.pinned) keep.add(k);
      await collectGarbage({
        project: o.opened,
        wb: o.onOpen ? { orders: {} } : o.wb,
        live: namedHashes(o.records),
        keepDists: keep,
      });
      await writeHead(o.opened.dirs, {
        seq: o.wb.seq,
        version: o.wb.version,
        files: Object.values(o.wb.files ?? {}),
      });
    })
    .catch((e: unknown) => o.log?.(`tidy: ${errorText(e)}`));
}

/** The remix import: the parent's records and blobs (read-only), copied into the child's store. */
async function remixImport(o: RunStudioOptions, child: OpenedProject) {
  const from = { worldId: o.worldId, gameId: o.remixOf as GameId };
  const parentDirs = projectDirs(o.gamesRoot, from);
  const { records } = await readJournal(parentDirs.journal);
  const parent = fold(records);
  const brief = approvedBrief(parent);
  if (!brief || !parent.game) throw new Error("the game to remix has no approved brief");
  const files = Object.values(parent.files ?? {});
  const imported = await importProject(
    {
      files,
      blobs: openBlobStore(parentDirs.blobs),
      ...(parent.provenance ? { provenance: parent.provenance } : {}),
    },
    child.blobs,
  );
  return {
    from,
    files: imported.files,
    brief,
    ...(parent.design ? { design: parent.design } : {}),
    game: parent.game,
    ...(imported.provenance.length > 0 ? { provenance: imported.provenance } : {}),
  };
}

export async function runStudio(o: RunStudioOptions): Promise<StudioRun> {
  const clock = o.clock ?? systemClock;
  const log = o.log;
  const queue = createProjectQueue();
  const pinned = (): Sha256[] => [...(o.pinnedDists?.() ?? [])];

  // ── The project and its journal ──
  let opened: OpenedProject;
  let ref: ProjectRef;
  let prior: JournalRecord[] = [];
  if (o.ref) {
    ref = o.ref;
    const dirs = projectDirs(o.gamesRoot, ref);
    prior = (await readJournal(dirs.journal)).records;
    if (prior.length === 0) throw new ProjectError("not-found", "No such game");
    const folded = checkSupported(prior, o.manifest);
    opened = await openProject(o.gamesRoot, ref, "open");
    const missing = await verifyProjectFiles(Object.values(folded.files ?? {}), opened.blobs);
    if (missing.length > 0) {
      throw new Error(`project-corrupt: ${missing.length} file(s) are missing or damaged`);
    }
    await tidy({
      opened,
      wb: folded,
      records: prior,
      queue,
      pinned: pinned(),
      onOpen: true,
      ...(log ? { log } : {}),
    });
  } else {
    const created = await createGame(o.gamesRoot, o.worldId, o.prompt, new Date(clock.now()));
    opened = created;
    ref = created.ref;
  }
  const records: JournalRecord[] = [...prior];
  const versions = new RecordedVersions();
  for (const r of prior) versions.add(r);
  const writer = await JournalWriter.open(opened.dirs.journal);
  const journal = {
    append(r: JournalRecord, opts?: { sync?: boolean }) {
      records.push(r);
      versions.add(r);
      return writer.append(r, opts);
    },
  };

  // ── Bots: MCP host, executor, Director ──
  const catalogue = loadCatalogue();
  const prompts = createPromptSource(catalogue);
  const contexts = createRunContexts();
  let mcp: McpHost | undefined;
  let engine: BurrowEngine | undefined;
  const wbOf = (): Workbench | undefined => engine?.workbench();
  try {
    mcp = await startMcpHost({
      tools: [
        ...FS_READ_TOOLS,
        ...FS_WRITE_TOOLS,
        ...buildTools(workerBuildToolDeps(o.worker)),
        ...createKitTools(contexts),
        ...createWorldTools(contexts),
        ...createPlayTools(contexts),
      ],
    });
  } catch (e) {
    await writer.close();
    throw e;
  }
  const host = mcp;
  const pids = o.pids ?? { record: async () => {}, remove: async () => {} };
  /** Tester routes by order (the tester runner writes, the proof reads; Q2). */
  const playLog = createPlaySessionLog();
  const executor = createBotExecutor({
    provider: o.provider,
    catalogue,
    prompts,
    kit: o.studioKit,
    sessions: host.sessions,
    contexts,
    store: {
      wb: () => {
        const wb = wbOf();
        if (!wb) throw new Error("the build has not started");
        return wb;
      },
      blobs: opened.blobs,
    },
    // The full lore card (fields and relations) for world_get and the Archivist (Z-L1d: without it world_get showed
    // no relations and the Inspector failed a true claim as unconfirmed).
    dataset: {
      ...o.dataset.lookup,
      worldSummary: o.dataset.worldSummary,
      loreCard: (slug: string) => worldLoreCard(o.world, slug),
    },
    clock,
    ...(o.play ? { play: { port: o.play, ref, store: opened.blobs, log: playLog } } : {}),
  });
  const director = createDirectorRunner({
    provider: o.provider,
    catalogue,
    prompts,
    pids: {
      record: (pid, spawnedAt) =>
        void pids
          .record({ pid, spawnedAt, buildId: wbOf()?.buildId ?? "", orderId: "director" })
          .catch(() => {}),
      remove: (pid) => void pids.remove(pid).catch(() => {}),
    },
  });

  // ── Checks, engine files, the engine ──
  const project = { opened, wb: wbOf };
  const buildChecks: StudioBuildChecks = createStudioBuildChecks({
    project,
    worker: o.worker,
    manifest: o.manifest,
    dataset: o.world,
    queue,
    ...(log ? { log } : {}),
  });
  // Q2: the proof, re-check and fuzz on the play server; `testerProof` lets a studio build finish (B6/B7a).
  const checks: StudioBuildChecks = o.play
    ? {
        ...buildChecks,
        ...createPlayChecks({
          port: o.play,
          ref,
          wb: wbOf,
          blobs: opened.blobs,
          sessions: playLog,
          ...(log ? { log } : {}),
        }),
      }
    : buildChecks;
  const filesDeps = {
    ref,
    blobs: opened.blobs,
    kit: o.kit,
    world: o.world,
    queue,
    now: () => clock.now(),
    ...(log ? { log } : {}),
  };

  /** The remix's credits, re-rendered from the imported provenance (journaled right after the import). */
  const credits = async (wb: Workbench): Promise<BurrowAction[]> => {
    if (!wb.importedFrom || !wb.provenance?.length) return [];
    const a = await queue.run(() => creditsAction(opened.blobs, wb.provenance ?? []));
    if (!a) return [];
    const same = a.files.every((f) => {
      const cur = wb.files?.[foldKey(f.path)];
      return "hash" in f && cur !== undefined && !cur.deleted && cur.hash === f.hash;
    });
    return same ? [] : [a];
  };

  /** Engine-origin play build at the current project key (B15); none when one is already there. */
  const playAt = async (wb: Workbench): Promise<BurrowAction[]> => {
    const keys = await checks.keys(wb);
    if (keys.project === undefined || wb.build?.play?.key === keys.project) return [];
    if (wb.build?.test?.key !== keys.project || !wb.build.test.ok) return [];
    const r = await checks.playBuild();
    return r && r.key === keys.project ? [{ t: "build.result", result: r }] : [];
  };

  let replaying = true;
  let playRunning = false;
  let playAgain = false;
  /** The board's play build after a clean gate test build: off the engine queue, coalesced. */
  const schedulePlay = (): void => {
    if (playRunning) {
      playAgain = true;
      return;
    }
    playRunning = true;
    void (async () => {
      do {
        playAgain = false;
        const wb = wbOf();
        if (!engine || !wb || wb.status !== "running") break;
        const result = await checks.playBuild();
        if (!result) break;
        await engine.engineWrite(async (live) => {
          const keys = await checks.keys(live);
          const fresh =
            keys.project === result.key &&
            live.build?.test?.key === result.key &&
            live.build?.play?.key !== result.key;
          return fresh ? [{ t: "build.result", result }] : [];
        });
      } while (playAgain);
    })()
      .catch((e: unknown) => log?.(`play build: ${errorText(e)}`))
      .finally(() => {
        playRunning = false;
      });
  };

  const onEvent = (e: EngineEvent): void => {
    o.onEvent(e);
    if (
      !replaying &&
      e.type === "build.result" &&
      e.result.mode === "test" &&
      e.result.ok &&
      e.result.dist !== undefined
    ) {
      schedulePlay();
    }
  };

  const cards = o.cards;
  engine = createBurrowEngine({
    executor,
    director,
    journal,
    clock,
    resources: osProbe,
    memo: createFileMemo(join(opened.dirs.root, "memo"), {
      hasBlob: (h) => opened.blobs.has(h),
    }),
    pidLedger: pids,
    checks: createChecksRunner({ clock, build: checks }),
    dataset: o.dataset,
    studio: {
      keys: (wb) => checks.keys(wb),
      cards: () => cards(),
      derive: async (wb) => {
        const own = await deriveEngineFiles(wb, filesDeps);
        return [...(await credits(wb)), ...own];
      },
      beforeFinish: playAt,
    },
    onEvent,
    config: {
      gameId: ref.gameId,
      newBuildId: o.newBuildId ?? (() => randomUUID()),
      ...(o.debounceMs !== undefined ? { debounceMs: o.debounceMs } : {}),
    },
  });
  const eng = engine;

  // ── Start or resume ──
  try {
    if (o.ref) {
      const plan = eng.resume(prior, (await studioConfig(o)).pins);
      if (plan.replayFrom !== undefined) {
        log?.(
          `resume: results from ${plan.replayFrom} on were made with other prompts or another CLI`,
        );
      }
    } else {
      const config = await studioConfig(o);
      const imp = o.remixOf ? await remixImport(o, opened) : undefined;
      eng.start(o.prompt.trim(), config, imp ? { import: imp } : undefined);
    }
  } catch (e) {
    await host.close().catch(() => {});
    await writer.close().catch(() => {});
    throw e;
  }
  replaying = false;
  const buildId = eng.workbench()?.buildId ?? "";

  const onAbort = () => eng.cancel();
  if (o.signal.aborted) onAbort();
  else o.signal.addEventListener("abort", onAbort, { once: true });

  const done = eng.done
    .then(async (result) => {
      o.signal.removeEventListener("abort", onAbort);
      await host.close().catch(() => {});
      const wb = eng.workbench();
      await writer.close().catch(() => {});
      if (wb) {
        await tidy({
          opened,
          wb,
          records,
          queue,
          pinned: pinned(),
          onOpen: false,
          ...(log ? { log } : {}),
        });
      }
      return result;
    })
    .catch(
      (e: unknown): BurrowResult => ({
        status: "failed",
        reason: `the host failed: ${errorText(e)}`,
      }),
    );

  return {
    buildId,
    ref,
    answerRound: (round, answers) => eng.answerRound(round, answers),
    approveBrief: (version, edits) => eng.approveBrief(version, edits),
    control(op) {
      const wb = eng.workbench();
      if (wb?.status !== "running") return false;
      if (op === "pause") {
        if (wb.crew.paused) return false;
        eng.pause();
        return true;
      }
      if (op === "resume") {
        if (!wb.crew.paused || wb.crew.paused.reason === "quota") return false;
        eng.resumeCrew();
        return true;
      }
      if ("raise" in op) return eng.raiseBudget(op.raise);
      return eng.waiveFinding(op.waive.findingId, op.waive.reason);
    },
    message: (text) => eng.message(text),
    async readFile(path, hash) {
      const wb = eng.workbench();
      return readProjectFile({
        wb: wb ?? {},
        versions,
        blobs: opened.blobs,
        path,
        ...(hash !== undefined ? { hash } : {}),
      });
    },
    listFiles: () => listProjectFiles(eng.workbench() ?? {}),
    workbench: () => eng.workbench(),
    cancel: () => eng.cancel(),
    done,
  };
}
