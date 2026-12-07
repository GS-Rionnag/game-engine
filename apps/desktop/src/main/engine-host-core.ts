import { stat } from "node:fs/promises";
import path from "node:path";
import type {
  AccountStatus,
  BriefEdits,
  BuildFailReason,
  CardContext,
  CrewSize,
  CriticPanel,
  DatasetWorld,
  EngineEvent,
  ProjectPath,
  ProjectRef,
  ProviderStatus,
  ReadProjectFileResponse,
  Sha256,
  SignInProgress,
  StudioAnswer,
  SubmitAnswersRequest,
  UsageUnavailableReason,
} from "@ce/contracts";
import { bySlug, type DatasetIssue, datasetSummary, loadDataset, search } from "@ce/world";
import {
  HostCommand,
  HostMessage,
  type StudioRefusal,
  type UsageProbeResult,
} from "./host-protocol";
import type { HostProvider, ResolvedAccount } from "./host-provider";
import { isTerminalEvent } from "./ipc-routing";

interface HostRunOptions {
  prompt: string;
  /** The dataset world the build runs on. */
  dataset: DatasetWorld;
  worldId: string;
  buildId: string;
  /** The account main resolved for this build; absent means the process's own Claude setup. */
  account?: ResolvedAccount;
  signal: AbortSignal;
  onEvent: (event: EngineEvent) => void;
}

/** What the host needs from a running build (the engine run handle satisfies it). */
export interface HostBuild {
  submitAnswers(answers: SubmitAnswersRequest["answers"]): void;
  /** Settles when the build ends; rejects if it failed. */
  done: Promise<unknown>;
}
export type HostRun = (options: HostRunOptions) => HostBuild;

/** What a studio build needs from the host to start or resume (R2). */
export interface StudioRunInput {
  buildId: string;
  worldId: string;
  prompt: string;
  remixOf?: string;
  /** Resume this game's build. */
  ref?: ProjectRef;
  account?: ResolvedAccount;
  /** The customer's settings (crew size, critic panel; the dev CLI's cap). */
  settings?: { crew?: CrewSize; criticPanel?: CriticPanel; hardCapUsd?: number };
  dataset: DatasetWorld;
  signal: AbortSignal;
  onEvent: (event: EngineEvent) => void;
}

/** A running studio build as the host drives it (the engine's `StudioRun`). */
export interface StudioHandle {
  buildId: string;
  ref: ProjectRef;
  answerRound(round: number, answers: StudioAnswer[]): boolean;
  approveBrief(version: number, edits?: BriefEdits): boolean;
  control(op: Extract<HostCommand, { kind: "crew" }>["op"]): boolean;
  message(text: string): void;
  readFile(path: ProjectPath, hash?: Sha256): Promise<ReadProjectFileResponse>;
  done: Promise<unknown>;
}

export interface StudioHostDeps {
  /** Starts (or, with `ref`, resumes) a build; rejects with a coded error (see `studioRefusal`). */
  run(input: StudioRunInput): Promise<StudioHandle>;
  /** A Peek read of a game that is not building now. */
  readFile(ref: ProjectRef, path: ProjectPath, hash?: Sha256): Promise<ReadProjectFileResponse>;
}

/**
 * The fixed refusal for an error (never its text): `UnsupportedBuildError` → unsupported, the project file errors by
 * code, a missing kit → no-kit, anything else → failed.
 */
export function studioRefusal(e: unknown): StudioRefusal {
  const name = e instanceof Error ? e.name : "";
  const code = (e as { code?: unknown } | null)?.code;
  if (name === "UnsupportedBuildError") return "unsupported";
  if (
    name === "ProjectFileError" &&
    (code === "not-found" || code === "not-recorded" || code === "too-large")
  ) {
    return code;
  }
  if (name === "ProjectError" && code === "not-found") return "not-found";
  if (name === "NoKitError" || name === "KitCorruptError") return "no-kit";
  return "failed";
}

/**
 * The dev CLI's worlds folder (`CE_STUDIO_CLI_WORLDS`, set by `npm run studio:make` to the repo's synthetic fixtures
 * unless overridden). Required, and never the app's worlds dir or anything inside it, so a scripted run can only ever
 * read a synthetic world. Throws a plain message otherwise.
 */
export function studioCliWorldsDir(env: NodeJS.ProcessEnv, appWorldsDir: string): string {
  const raw = env.CE_STUDIO_CLI_WORLDS;
  if (!raw || !path.isAbsolute(raw)) {
    throw new Error("CE_STUDIO_CLI_WORLDS must name the synthetic worlds folder (absolute)");
  }
  const dir = path.resolve(raw);
  const app = path.resolve(appWorldsDir);
  const inside = (a: string, b: string) => {
    const rel = path.relative(b, a);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };
  if (inside(dir, app) || inside(app, dir)) {
    throw new Error(
      "a scripted run never reads the app's worlds folder; use a synthetic worlds folder",
    );
  }
  return dir;
}

/** The round cards' context from a world: its characters and featured candidates (no Codex, no AI audio yet). */
export function cardContextFor(world: DatasetWorld): CardContext {
  const slug = /^[a-z0-9][a-z0-9-]{0,63}$/;
  const characters = world.characters
    .filter((c) => slug.test(c.slug) && c.slug !== "new" && c.name.trim() !== "")
    .slice(0, 60)
    .map((c) => ({ slug: c.slug, name: c.name.trim().slice(0, 80) }));
  const unique = [...new Map(characters.map((c) => [c.slug, c])).values()];
  const featured = [
    ...unique.map((c) => c.slug),
    ...world.landmarks.map((l) => l.slug),
    ...world.locations.map((l) => l.slug),
  ]
    .filter((s) => slug.test(s))
    .slice(0, 24);
  return {
    codexSignedIn: false,
    aiAudioKeySet: false,
    characters: unique,
    featuredCandidates: featured.length > 0 ? [...new Set(featured)] : [world.world.slug],
  };
}

/** The Director's lookups and world map over a loaded dataset (`@ce/world`). */
export function studioLookup(world: DatasetWorld) {
  const card = (e: { slug: string; name: string; type: string }) => ({
    slug: e.slug,
    name: e.name,
    type: e.type,
  });
  return {
    worldSummary: datasetSummary(world),
    lookup: {
      bySlug: (s: string) => {
        const e = bySlug(world, s);
        return e ? card(e) : undefined;
      },
      search: (q: string, limit: number) => search(world, q, { limit }).map(card),
    },
  };
}

export interface HostControllerOptions {
  run: HostRun;
  /**
   * Loads `<worldsDir>/<worldId>/data/` for an id already validated as a safe slug; rejects with a
   * plain, user-facing message (it becomes the `detail` of the build's `build.failed`).
   */
  loadDataset: (worldId: string) => Promise<DatasetWorld>;
  /** A Claude provider for the account (or the plain one when none); built per command. */
  providerFor: (account: ResolvedAccount | undefined) => HostProvider;
  /** Reads Codex usage from the default home (the engine's `readCodexUsage`; never throws there). */
  readCodexUsage: () => Promise<UsageProbeResult>;
  post: (message: HostMessage) => void;
  /** Ends the host process. */
  exit: (code: number) => void;
  /** How long shutdown waits for aborted builds to settle before exiting anyway. */
  shutdownGraceMs?: number;
  /** Studio builds (R2); absent → every studio command is refused with `no-kit`. */
  studio?: StudioHostDeps;
}

interface TrackedBuild {
  controller: AbortController;
  handle?: HostBuild;
}

/** The engine host's command handling, free of Electron so it can be unit-tested. */
/**
 * Dataset loader for the host: reads `<worldsDir>/<worldId>/data/`, logs data issues here (dataset
 * content goes nowhere else) and throws a plain message when the world has no `data/` folder.
 */
export function createDatasetLoader(
  worldsDir: string,
  log: (line: string) => void = (line) => console.warn(line),
): (worldId: string) => Promise<DatasetWorld> {
  return async (worldId) => {
    const dir = path.join(worldsDir, worldId);
    const hasData = await stat(path.join(dir, "data")).then(
      (s) => s.isDirectory(),
      () => false,
    );
    if (!hasData) throw new Error(`World "${worldId}" has no data/ folder to build from.`);
    const { world, issues } = await loadDataset(dir);
    for (const issue of issues) log(`dataset ${worldId}: ${describeIssue(issue)}`);
    return world;
  };
}

function describeIssue(issue: DatasetIssue): string {
  return issue.kind === "duplicate-slug"
    ? `duplicate slug ${issue.slug}`
    : `dangling ${issue.type} ${issue.fromSlug} -> ${issue.toSlug} (missing ${issue.missing.join(", ")})`;
}

/** The only texts an unavailable usage result can carry out of the host: one fixed line per reason. */
const UNAVAILABLE_MESSAGES: Record<UsageUnavailableReason, string> = {
  "signed-out": "Sign in to see usage.",
  unsupported: "This account has no subscription usage limits.",
  "probe-failed": "Couldn't read usage.",
  offline: "Offline.",
  "not-installed": "Not installed.",
};

/**
 * The reply for one usage request; a probe result that is missing or invalid becomes `probe-failed`.
 * Whatever message a probe attached is replaced by the fixed line for its reason, so only numbers and
 * fixed text leave the host.
 */
function usageMessage(requestId: string, result: unknown): HostMessage {
  const message = HostMessage.safeParse({ kind: "usageResult", requestId, result });
  if (message.success && message.data.kind === "usageResult") {
    const { unavailable, ...rest } = message.data.result;
    if (unavailable === undefined) return message.data;
    return {
      kind: "usageResult",
      requestId,
      result: {
        ...rest,
        unavailable: {
          reason: unavailable.reason,
          message: UNAVAILABLE_MESSAGES[unavailable.reason],
        },
      },
    };
  }
  return {
    kind: "usageResult",
    requestId,
    result: { checkedAt: Date.now(), windows: [], unavailable: { reason: "probe-failed" } },
  };
}

export function createHostController({
  run,
  loadDataset: loadDatasetWorld,
  providerFor,
  readCodexUsage,
  post,
  exit,
  shutdownGraceMs = 1_500,
  studio,
}: HostControllerOptions) {
  const builds = new Map<string, TrackedBuild>();
  /** Running studio builds by build id. */
  const studios = new Map<string, StudioHandle>();
  /**
   * The games a studio pipeline holds, pending starts included ("<worldId>/<gameId>"): one opener per game (one
   * journal writer, one blob store), so a second resume, or a resume during a build, is refused as `busy`.
   */
  const openGames = new Set<string>();
  const gameKey = (r: ProjectRef): string => `${r.worldId}/${r.gameId}`;
  /** Every in-flight build pipeline (dataset load + run), so shutdown can wait for them. */
  const pipelines = new Set<Promise<unknown>>();
  const datasets = new Map<string, Promise<DatasetWorld>>();
  /** At most one sign-in per account id. */
  const signIns = new Map<string, AbortController>();
  /** Every in-flight sign-in run (including superseded ones), so shutdown can wait for them. */
  const signInRuns = new Set<Promise<unknown>>();
  /** In-flight usage probes by "provider:accountId": the requestIds waiting on each one's result. */
  const usageProbes = new Map<string, string[]>();
  let shuttingDown = false;

  function dataset(worldId: string): Promise<DatasetWorld> {
    let cached = datasets.get(worldId);
    if (!cached) {
      cached = loadDatasetWorld(worldId);
      // A failed load is not cached, so a fixed dataset is picked up by the next build.
      datasets.set(worldId, cached);
      cached.catch(() => datasets.delete(worldId));
    }
    return cached;
  }

  function start(
    buildId: string,
    prompt: string,
    worldId: string,
    account: ResolvedAccount | undefined,
  ): void {
    if (shuttingDown || builds.has(buildId)) return;
    const tracked: TrackedBuild = { controller: new AbortController() };
    builds.set(buildId, tracked);
    const { signal } = tracked.controller;
    let lastSeq = -1;
    let closed = false;
    const onEvent = (event: EngineEvent): void => {
      lastSeq = event.seq;
      if (isTerminalEvent(event)) closed = true;
      post({ kind: "event", event });
    };
    // The engine reports its own failures as build.failed before rejecting; synthesize one
    // only if it did not (a failed world load, a crash, cancellation before the engine ran).
    const fail = (reason: BuildFailReason, detail?: string): void => {
      if (closed) return;
      onEvent({
        type: "build.failed",
        buildId,
        seq: lastSeq + 1,
        at: new Date().toISOString(),
        reason,
        ...(detail ? { detail } : {}),
      });
    };

    const pipeline = dataset(worldId)
      .then(
        (loaded) => {
          if (signal.aborted) return fail("cancelled");
          tracked.handle = run({
            prompt,
            dataset: loaded,
            worldId,
            buildId,
            signal,
            onEvent,
            ...(account !== undefined && { account }),
          });
          return tracked.handle.done;
        },
        (error: unknown) => fail("exited", error instanceof Error ? error.message : undefined),
      )
      .catch(() => fail(signal.aborted ? "cancelled" : "exited"))
      .finally(() => {
        builds.delete(buildId);
        pipelines.delete(pipeline);
      });
    pipelines.add(pipeline);
  }

  const reply = (
    requestId: string,
    r: { ok: boolean; buildId?: string; ref?: ProjectRef; error?: StudioRefusal },
  ): void => {
    try {
      post({ kind: "studioReply", requestId, ...r });
    } catch {
      // A failing post must not break the build.
    }
  };

  /**
   * A studio build, new (`ref` absent) or resumed. Events go out as they come; an ending the engine did not report
   * (a refused start, a crash) is synthesized like the legacy path, with `unsupported` for an old journal.
   */
  function studioStart(
    requestId: string,
    input: Omit<StudioRunInput, "dataset" | "signal" | "onEvent">,
  ): void {
    if (shuttingDown) {
      reply(requestId, { ok: false, error: "failed" });
      return;
    }
    if (!studio) {
      reply(requestId, { ok: false, error: "no-kit" });
      return;
    }
    const held: string[] = [];
    if (
      (input.buildId !== "" && builds.has(input.buildId)) ||
      (input.ref !== undefined && openGames.has(gameKey(input.ref)))
    ) {
      reply(requestId, { ok: false, error: "busy", ...(input.ref ? { ref: input.ref } : {}) });
      return;
    }
    if (input.ref !== undefined) {
      held.push(gameKey(input.ref));
      openGames.add(gameKey(input.ref));
    }
    const controller = new AbortController();
    const { signal } = controller;
    let buildId = input.buildId;
    let lastSeq = -1;
    let closed = false;
    const onEvent = (event: EngineEvent): void => {
      if (closed) return;
      buildId = event.buildId;
      lastSeq = event.seq;
      if (isTerminalEvent(event)) closed = true;
      post({ kind: "event", event });
    };
    const fail = (reason: BuildFailReason, detail?: string): void => {
      if (closed || buildId === "") return;
      onEvent({
        type: "build.failed",
        buildId,
        seq: lastSeq + 1,
        at: new Date().toISOString(),
        reason,
        ...(detail ? { detail: detail.slice(0, 300) } : {}),
      });
    };
    const tracked: TrackedBuild = { controller };
    if (input.buildId !== "") builds.set(input.buildId, tracked);
    const pipeline = dataset(input.worldId)
      .then(async (loaded) => {
        if (signal.aborted) {
          fail("cancelled");
          return reply(requestId, { ok: false, error: "failed" });
        }
        let handle: StudioHandle;
        try {
          handle = await studio.run({ ...input, dataset: loaded, signal, onEvent });
        } catch (e) {
          const error = studioRefusal(e);
          const known = (e as { buildId?: unknown } | null)?.buildId;
          if (typeof known === "string" && known !== "") buildId = known;
          fail(error === "unsupported" ? "unsupported" : "exited");
          return reply(requestId, { ok: false, error, ...(input.ref ? { ref: input.ref } : {}) });
        }
        buildId = handle.buildId;
        if (!held.includes(gameKey(handle.ref))) {
          held.push(gameKey(handle.ref));
          openGames.add(gameKey(handle.ref));
        }
        builds.set(handle.buildId, tracked);
        studios.set(handle.buildId, handle);
        reply(requestId, { ok: true, buildId: handle.buildId, ref: handle.ref });
        await handle.done;
      })
      .catch(() => fail(signal.aborted ? "cancelled" : "exited"))
      .finally(() => {
        builds.delete(input.buildId);
        builds.delete(buildId);
        studios.delete(buildId);
        for (const k of held) openGames.delete(k);
        pipelines.delete(pipeline);
      });
    pipelines.add(pipeline);
  }

  /** One customer command to a running studio build: refused (`unknown-build`) when it isn't running. */
  function studioCommand(
    requestId: string,
    buildId: string,
    act: (h: StudioHandle) => boolean,
  ): void {
    const h = studios.get(buildId);
    if (!h) {
      reply(requestId, { ok: false, error: "unknown-build" });
      return;
    }
    let ok = false;
    try {
      ok = act(h);
    } catch {
      ok = false;
    }
    reply(requestId, ok ? { ok, buildId } : { ok, buildId, error: "refused" });
  }

  function projectFile(
    requestId: string,
    ref: ProjectRef,
    path: ProjectPath,
    hash: Sha256 | undefined,
  ): void {
    const running = [...studios.values()].find(
      (h) => h.ref.worldId === ref.worldId && h.ref.gameId === ref.gameId,
    );
    const read = running
      ? () => running.readFile(path, hash)
      : studio
        ? () => studio.readFile(ref, path, hash)
        : () => Promise.reject(new Error("no studio"));
    Promise.resolve()
      .then(read)
      .then(
        (file): HostMessage => ({ kind: "projectFile", requestId, file }),
        (e: unknown): HostMessage => ({ kind: "projectFile", requestId, error: studioRefusal(e) }),
      )
      .then((m) => {
        const checked = HostMessage.safeParse(m);
        post(checked.success ? checked.data : { kind: "projectFile", requestId, error: "failed" });
      })
      .catch(() => {});
  }

  function status(): void {
    Promise.resolve()
      .then(() => providerFor(undefined).detect())
      .catch((): ProviderStatus => ({ installed: false }))
      .then((providerStatus) =>
        post({
          kind: "status",
          status: { providers: [{ id: "claude", status: providerStatus }] },
        }),
      );
  }

  function accountStatus(requestId: string, account: ResolvedAccount): void {
    Promise.resolve()
      .then(() => providerFor(account).authStatus())
      .catch(
        // Never the thrown message: it could carry a path or a value.
        (): AccountStatus => ({
          installed: false,
          checkedAt: Date.now(),
          error: "Couldn't check this account.",
        }),
      )
      .then((accountState) => post({ kind: "accountStatus", requestId, status: accountState }));
  }

  function signIn(
    requestId: string,
    method: Extract<HostCommand, { kind: "signIn" }>["method"],
    account: ResolvedAccount,
  ): void {
    if (shuttingDown) return;
    const id = account.accountId;
    signIns.get(id)?.abort();
    const controller = new AbortController();
    signIns.set(id, controller);
    const progress = (update: Omit<SignInProgress, "id">): void =>
      post({ kind: "signInProgress", requestId, progress: { id, ...update } });
    const attempt: Promise<void> = Promise.resolve()
      .then(() => providerFor(account).signIn(method, progress, controller.signal))
      .catch(() => {
        try {
          progress({ state: "failed", error: "Sign-in failed." });
        } catch {
          // A failing post must not turn into an unhandled rejection.
        }
      })
      .finally(() => {
        // A newer sign-in for the same account may already have replaced this one.
        if (signIns.get(id) === controller) signIns.delete(id);
        signInRuns.delete(attempt);
      })
      .catch(() => {});
    signInRuns.add(attempt);
  }

  function signOut(requestId: string, account: ResolvedAccount): void {
    Promise.resolve()
      .then(() => providerFor(account).signOut())
      .catch((): { ok: boolean; error?: string } => ({ ok: false, error: "Sign-out failed." }))
      .then((result) =>
        post({
          kind: "signOutResult",
          requestId,
          ok: result.ok,
          ...(result.error !== undefined && { error: result.error.slice(0, 500) }),
        }),
      );
  }

  /**
   * One probe per key at a time: a request that arrives while one runs waits for its result instead of
   * starting another. A throw (never its text) or a result that fails the schema is `probe-failed`.
   */
  function usage(requestId: string, key: string, probe: () => Promise<UsageProbeResult>): void {
    if (shuttingDown) return;
    const waiting = usageProbes.get(key);
    if (waiting) {
      waiting.push(requestId);
      return;
    }
    usageProbes.set(key, [requestId]);
    Promise.resolve()
      .then(probe)
      .then(
        (result) => result,
        (): unknown => undefined,
      )
      .then((result) => {
        const requestIds = usageProbes.get(key) ?? [];
        usageProbes.delete(key);
        if (shuttingDown) return;
        for (const id of requestIds) {
          try {
            post(usageMessage(id, result));
          } catch {
            // One failing post must not starve the other waiting requests.
          }
        }
      })
      .catch(() => {});
  }

  /** Aborts every build, waits (bounded) for them to settle, then ends the process. */
  function shutdown(): void {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const { controller } of builds.values()) controller.abort();
    for (const controller of signIns.values()) controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, shutdownGraceMs);
    });
    void Promise.race([Promise.allSettled([...pipelines, ...signInRuns]), grace]).then(() => {
      clearTimeout(timer);
      exit(0);
    });
  }

  return {
    /** Handles one raw message from main. Malformed commands are ignored. */
    handle(raw: unknown): void {
      const parsed = HostCommand.safeParse(raw);
      if (!parsed.success) return;
      const cmd = parsed.data;
      switch (cmd.kind) {
        case "start":
          start(cmd.buildId, cmd.prompt, cmd.worldId, cmd.account);
          break;
        case "answers":
          // Legacy (R2): accepted and ignored; the studio's answers come as `answerRound`. R5 deletes it.
          break;
        case "message":
          studios.get(cmd.buildId)?.message(cmd.text);
          break;
        case "studioStart":
          studioStart(cmd.requestId, {
            buildId: cmd.buildId,
            worldId: cmd.worldId,
            prompt: cmd.prompt,
            ...(cmd.remixOf !== undefined ? { remixOf: cmd.remixOf } : {}),
            ...(cmd.account !== undefined ? { account: cmd.account } : {}),
            settings: {
              ...(cmd.crew !== undefined ? { crew: cmd.crew } : {}),
              ...(cmd.criticPanel !== undefined ? { criticPanel: cmd.criticPanel } : {}),
            },
          });
          break;
        case "resume":
          studioStart(cmd.requestId, {
            buildId: "",
            worldId: cmd.ref.worldId,
            prompt: "",
            ref: cmd.ref,
            ...(cmd.account !== undefined ? { account: cmd.account } : {}),
          });
          break;
        case "answerRound":
          studioCommand(cmd.requestId, cmd.buildId, (h) => h.answerRound(cmd.round, cmd.answers));
          break;
        case "approveBrief":
          studioCommand(cmd.requestId, cmd.buildId, (h) => h.approveBrief(cmd.version, cmd.edits));
          break;
        case "crew":
          studioCommand(cmd.requestId, cmd.buildId, (h) => h.control(cmd.op));
          break;
        case "projectFile":
          projectFile(cmd.requestId, cmd.ref, cmd.path, cmd.hash);
          break;
        case "cancel":
          builds.get(cmd.buildId)?.controller.abort();
          break;
        case "status":
          status();
          break;
        case "accountStatus":
          accountStatus(cmd.requestId, cmd.account);
          break;
        case "signIn":
          signIn(cmd.requestId, cmd.method, cmd.account);
          break;
        case "signInCancel":
          signIns.get(cmd.accountId)?.abort();
          break;
        case "signOut":
          signOut(cmd.requestId, cmd.account);
          break;
        case "usage":
          if (cmd.provider === "claude") {
            const { account } = cmd;
            usage(cmd.requestId, `claude:${account.accountId}`, () => providerFor(account).usage());
          } else {
            usage(cmd.requestId, "codex", readCodexUsage);
          }
          break;
        case "shutdown":
          shutdown();
          break;
      }
    },
  };
}
