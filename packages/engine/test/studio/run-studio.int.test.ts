/**
 * F40 (R2): one studio build end to end inside the engine, no window — `runStudio` with the real composition and the
 * REAL `ClaudeProvider` driving fake CLI v2 (`fixtures/fake-claude.mjs` in studio mode: a real MCP client over loopback
 * HTTP with the run's bearer token, the W0 handshake, `system/init`, the scripted tool calls, the structured report).
 * The bots' scripts are `bots/*.json`: the designer writes `design.md` and a one-module design, the coder writes the
 * module through `fs_write`. Then: the store port and fs tools, the executor, the engine files (game.json, brief.md,
 * the seeded Canvas starter, the world module), the build checks on the real build worker (in-process, real esbuild +
 * tsc over the Canvas kit), up to a clean test build of the Canvas starter plus one module, and the board's play build.
 *
 * The Director's turns are the engine's fallback playbook over the live workbench (`FallbackDirector`): fake CLI v2's
 * director script is one static turn, and this test is about the bots' path through the CLI. The customer answers
 * the rounds (Canvas) and approves the brief through the `StudioRun`'s host commands.
 *
 * Then resume (B19): a journal cut mid-order (the process killed while the coder ran) continues to the same build.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AgentProvider,
  type AgentRunRequest,
  type AgentRunResult,
  type EngineEvent,
  foldKey,
  type GameJson,
  type ProjectRef,
  type QuestionRound,
  type StudioAnswer,
  type StudioQuestion,
} from "@ce/contracts";
import { bySlug, datasetSummary, loadDataset, search } from "@ce/world";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { esbuildPin } from "../../src/build/esbuild-service";
import { createBuildWorkerClient, inProcessWorkers } from "../../src/build/worker-client";
import { fallbackTurn } from "../../src/burrow/director";
import { readJournal } from "../../src/burrow/journal";
import { UnsupportedBuildError } from "../../src/burrow/resume";
import type { JournalRecord, Workbench } from "../../src/burrow/types";
import { indexDataset } from "../../src/checks";
import { loadStudioKit } from "../../src/kit";
import { gameJsonBytes } from "../../src/project/engine-files";
import { projectDirs } from "../../src/project/layout";
import { ClaudeProvider } from "../../src/providers/claude/adapter";
import { checkSupported, listGameFiles, runStudio, type StudioRun } from "../../src/studio";
import { canvasKit, devEsbuildBinary, fixtureManifest } from "../build/helpers";
import { STUDIO_CARDS } from "../fixtures/studio-runner";
import { defaultRoles, defaultSkills, fixtureKit } from "../kit/fixture-kit";

const MINI = fileURLToPath(new URL("../../../world/test/fixtures/mini-dataset", import.meta.url));
const FAKE = fileURLToPath(new URL("../fixtures/fake-claude.mjs", import.meta.url));
const BOTS = fileURLToPath(new URL("./bots", import.meta.url));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const GLOW = readFileSync(join(BOTS, "files", "glow.ts.txt"), "utf8");

/**
 * The real `ClaudeProvider` for every bot run (fake CLI v2 behind it); the Director's turns from the fallback
 * playbook over the live workbench.
 */
class FallbackDirector implements AgentProvider {
  readonly id = "claude" as const;
  readonly bots: string[] = [];
  readonly claude = new ClaudeProvider();
  constructor(private readonly wb: () => Workbench | undefined) {}
  detect() {
    return this.claude.detect();
  }
  async run<T>(req: AgentRunRequest<T>): Promise<AgentRunResult<T>> {
    if (req.prompt.startsWith("[[bot:director]]")) {
      const wb = this.wb();
      if (!wb) throw new Error("no workbench");
      req.onInit?.({ tools: ["StructuredOutput"], skills: [], plugins: [], mcpServers: [] });
      return { output: req.output.parse(fallbackTurn(wb)), durationMs: 1, costUsd: 0.01 };
    }
    this.bots.push(/^\[\[bot:([a-z]+)/.exec(req.prompt)?.[1] ?? "?");
    return this.claude.run(req);
  }
}

const FREE: Readonly<Record<string, string>> = {
  "game-kind": "A tiny box-pushing game on the old bridge",
  "core-loop": "Move the box onto the goal.",
  goal: "Reach the goal.",
  "win-lose": "Reach the goal to win.",
  tone: "Quiet and moonlit.",
};

function answerFor(q: StudioQuestion): StudioAnswer {
  const text = FREE[q.topic];
  if (q.kind === "free" && q.allowText && text !== undefined) {
    return { questionId: q.id, answer: { kind: "text", value: text } };
  }
  const values = q.options.map((o) => o.value);
  const pick = q.topic === "engine" ? "canvas" : (q.recommended ?? undefined);
  if (pick !== undefined && values.includes(pick)) {
    return { questionId: q.id, answer: { kind: "options", values: [pick] } };
  }
  if (q.allowYouDecide) return { questionId: q.id, answer: { kind: "you-decide" } };
  return { questionId: q.id, answer: { kind: "options", values: values.slice(0, 1) } };
}

const until = async (cond: () => boolean, ms: number, step?: () => void): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    step?.();
    await new Promise((r) => setTimeout(r, 25));
  }
  return cond();
};

const roots: string[] = [];
afterAll(() => {
  for (const r of roots)
    rmSync(r, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
afterEach(() => vi.unstubAllEnvs());

/** Fake CLI v2 in studio mode on this test's bot scripts (plus `env`, e.g. a fault). */
function useFake(env: Record<string, string> = {}): void {
  vi.stubEnv("CE_CLAUDE_PATH", FAKE);
  vi.stubEnv("FAKE_CLAUDE_STUDIO", "1");
  vi.stubEnv("FAKE_CLAUDE_BOT_DIR", BOTS);
  vi.stubEnv("FAKE_CLAUDE_BOT_FAULTS", "");
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
}

/** Everything the builds of one test share: the games folder, the kits, the world, the worker. */
async function setup() {
  const gamesRoot = mkdtempSync(join(tmpdir(), "ce-studio-"));
  roots.push(gamesRoot);
  const kitFiles = fixtureKit(defaultSkills());
  roots.push(kitFiles.dir);
  const studioKit = await loadStudioKit(kitFiles.dir, kitFiles.lock, defaultRoles());
  const world = (await loadDataset(MINI)).world;
  const kit = await canvasKit();
  const worker = createBuildWorkerClient({
    spawn: inProcessWorkers(),
    pin: esbuildPin(fixtureManifest(), devEsbuildBinary()),
    kit: canvasKit,
  });
  const card = (e: { slug: string; name: string; type: string }) => ({
    slug: e.slug,
    name: e.name,
    type: e.type,
  });

  /** One `runStudio` (new, or a resume with `ref`), recording its events. */
  const start = async (o: { ref?: ProjectRef } = {}) => {
    const events: EngineEvent[] = [];
    let run: StudioRun | undefined;
    const provider = new FallbackDirector(() => run?.workbench());
    const ctl = new AbortController();
    run = await runStudio({
      gamesRoot,
      ...(o.ref ? { ref: o.ref } : {}),
      worldId: "mini",
      prompt: "  a lantern on the old bridge  ",
      provider,
      dataset: {
        index: indexDataset(world),
        worldSummary: datasetSummary(world),
        lookup: {
          bySlug: (slug) => {
            const e = bySlug(world, slug);
            return e ? card(e) : undefined;
          },
          search: (q, limit) => search(world, q, { limit }).map(card),
        },
      },
      world,
      worker,
      kit: canvasKit,
      manifest: kit.manifest,
      studioKit,
      cards: () => STUDIO_CARDS,
      settings: { crew: "medium" },
      onEvent: (e) => events.push(e),
      signal: ctl.signal,
      debounceMs: 10,
    });
    const r = run;
    /** The customer: answer each open round, approve each proposal (host commands → origin host). */
    const customer = () => {
      const wb = r.workbench();
      if (wb?.status !== "running") return;
      const open: QuestionRound | undefined = wb.questions?.rounds.find((x) => !x.answers);
      if (open) r.answerRound(open.n, open.questions.map(answerFor));
      const pending = wb.brief?.records.find((x) => x.status === "proposed");
      if (pending) r.approveBrief(pending.version);
    };
    const lanternBuilt = () => {
      const wb = r.workbench();
      return (
        wb?.files?.[foldKey("src/lantern/glow.ts")] !== undefined &&
        wb.build?.test?.ok === true &&
        wb.build.play?.key === wb.build.test.key
      );
    };
    /** `CE_DEBUG_F40=1`: why a build did not get there. */
    const debug = () => {
      if (!process.env.CE_DEBUG_F40) return;
      console.log(provider.bots.join(","));
      for (const e of events.slice(-30)) console.log(JSON.stringify(e).slice(0, 300));
    };
    return { run: r, provider, ctl, events, customer, lanternBuilt, debug };
  };
  return { gamesRoot, world, kit, worker, start };
}

describe("runStudio (F40: engine integration over the real ClaudeProvider and fake CLI v2)", () => {
  it("builds the Canvas starter plus one module to a clean test build, then the board's play build", async () => {
    useFake();
    const s = await setup();
    const b = await s.start();
    const r = b.run;
    try {
      const built = await until(b.lanternBuilt, 120_000, b.customer);
      if (!built) b.debug();
      expect(built).toBe(true);

      const wb = r.workbench();
      if (!wb?.game) throw new Error("no game");
      // The build ran in the game's own folder; the prompt is trimmed; the config pins the quick panel (owner) and
      // the fake CLI's version.
      expect(wb.request.prompt).toBe("a lantern on the old bridge");
      expect(wb.config.critics).toBe("quick");
      expect(wb.config.pins.cliVersions.claude).toBe("2.1.330");
      expect(wb.game.engine).toBe("canvas");
      expect(wb.game.gameId).toBe(r.ref.gameId);
      expect(wb.game.briefVersion).toBe(wb.brief?.approved);
      expect(wb.game.winCheck.module).toBe("src/lantern/win.ts");
      // Engine files: game.json equals the record; brief.md, the seeded starter and the world module exist.
      const gameFile = wb.files?.["game.json"];
      expect(gameFile?.hash).toBe(sha(gameJsonBytes(wb.game)));
      expect(gameFile?.by).toBe("engine");
      for (const p of ["brief.md", "src/main.ts", "src/game/rules.ts", "src/ce/world-data.ts"]) {
        expect(wb.files?.[foldKey(p)], p).toBeDefined();
      }
      // The bots ran through the CLI; their files came over MCP (the coder's are by its order).
      expect(b.provider.bots).toEqual(expect.arrayContaining(["designer", "coder"]));
      const coderOrder = wb.files?.[foldKey("src/lantern/win.ts")]?.by;
      expect(wb.orders[coderOrder ?? ""]?.botType).toBe("coder");
      // A clean gate test build whose dist is on disk, and the play build at the same project key.
      const test = wb.build?.test;
      const play = wb.build?.play;
      expect(test?.ok).toBe(true);
      expect(play?.mode).toBe("play");
      expect(play?.key).toBe(test?.key);
      const dirs = projectDirs(s.gamesRoot, r.ref);
      for (const d of [test?.dist?.key, play?.dist?.key]) {
        expect(d).toBeDefined();
        expect(existsSync(join(dirs.dist, d as string, "index.html"))).toBe(true);
      }
      expect(b.events.some((e) => e.type === "build.result" && e.result.mode === "play")).toBe(
        true,
      );
      // A Peek read through the host: the coder's file, whole.
      expect(await r.readFile("src/lantern/glow.ts")).toMatchObject({ kind: "text", text: GLOW });
      // Peek's listing (Z): every live file once, sorted, with its last writer.
      const listed = r.listFiles().files;
      expect(listed.map((f) => f.path)).toEqual([...listed.map((f) => f.path)].sort());
      expect(listed.find((f) => f.path === "src/lantern/glow.ts")).toMatchObject({
        hash: sha(Buffer.from(GLOW)),
        by: coderOrder,
      });
      expect(listed.find((f) => f.path === "game.json")?.by).toBe("engine");
    } finally {
      b.ctl.abort();
      const result = await r.done;
      await s.worker.close();
      expect(result.status).toBe("canceled");
      // The journal is on disk; the head was written at the end; GC kept the dists the workbench names.
      const dirs = projectDirs(s.gamesRoot, r.ref);
      const { records } = await readJournal(dirs.journal);
      expect(records.length).toBeGreaterThan(20);
      const approval = records.find((x) => "a" in x && x.a.t === "brief.approve");
      expect(approval && "a" in approval ? approval.origin : undefined).toBe("host");
      const head = JSON.parse(readFileSync(dirs.head, "utf8")) as { seq: number };
      expect(head.seq).toBe(r.workbench()?.seq);
      const test = r.workbench()?.build?.test?.dist?.key;
      if (test) expect(existsSync(join(dirs.dist, test))).toBe(true);
      // The listing of a game that is not building now comes from its journal, the same as the live one.
      expect(await listGameFiles({ gamesRoot: s.gamesRoot, ref: r.ref })).toEqual(r.listFiles());
      await expect(
        listGameFiles({ gamesRoot: s.gamesRoot, ref: { worldId: "mini", gameId: "nope" } }),
      ).rejects.toThrow(/No such game/);
    }
  }, 180_000);

  it("resumes a build killed mid-order (the order re-runs), and refuses an unsupported journal", async () => {
    // The coder's first run stalls: the "app dies" while it runs.
    useFake({ FAKE_CLAUDE_BOT_FAULTS: JSON.stringify([{ kind: "stall", bot: "coder" }]) });
    const s = await setup();
    const first = await s.start();
    const ref = first.run.ref;
    const dirs = projectDirs(s.gamesRoot, ref);
    const coderRunning = () =>
      Object.values(first.run.workbench()?.orders ?? {}).some(
        (o) => o.botType === "coder" && o.state === "running",
      );
    const running = await until(coderRunning, 120_000, first.customer);
    if (!running) first.debug();
    expect(running).toBe(true);
    // The journal as a killed process leaves it: up to the coder's order.start, nothing after.
    const coderId = Object.values(first.run.workbench()?.orders ?? {}).find(
      (o) => o.botType === "coder" && o.state === "running",
    )?.id;
    const startLine = (l: string) => l.includes('"t":"order.start"') && l.includes(`"${coderId}"`);
    let lines: string[] = [];
    await until(() => {
      lines = readFileSync(dirs.journal, "utf8")
        .split("\n")
        .filter((l) => l !== "");
      return lines.some(startLine);
    }, 10_000);
    const lastStart = lines.findIndex(startLine);
    expect(lastStart).toBeGreaterThan(0);
    first.ctl.abort();
    await first.run.done;
    writeFileSync(dirs.journal, `${lines.slice(0, lastStart + 1).join("\n")}\n`);

    useFake();
    const second = await s.start({ ref });
    try {
      expect(second.run.buildId).toBe(first.run.buildId);
      expect(second.run.ref).toEqual(ref);
      const built = await until(second.lanternBuilt, 120_000, second.customer);
      if (!built) second.debug();
      expect(built).toBe(true);
      const wb = second.run.workbench();
      expect(wb?.files?.["brief.md"]?.by).toBe("engine");
      expect(wb?.files?.["game.json"]?.hash).toBe(sha(gameJsonBytes(wb?.game as GameJson)));
      const { records } = await readJournal(dirs.journal);
      expect(records.some((x) => "a" in x && x.a.t === "order.requeue")).toBe(true);
    } finally {
      second.ctl.abort();
      await second.run.done;
      await s.worker.close();
    }

    // Another kit template version: unsupported (B19), naming the build.
    const { records: now } = await readJournal(dirs.journal);
    const other = { ...s.kit.manifest, templateVersion: "9.9.9" };
    let refused: unknown;
    try {
      checkSupported(now, other);
    } catch (e) {
      refused = e;
    }
    expect(refused).toBeInstanceOf(UnsupportedBuildError);
    expect((refused as { buildId?: string }).buildId).toBe(first.run.buildId);
    // A journal from before the studio path (no per-provider CLI pins): unsupported.
    const legacy = now.map((x) =>
      "a" in x && x.a.t === "build.start"
        ? {
            ...x,
            a: { ...x.a, config: { ...x.a.config, pins: { promptHashes: {}, cliVersion: "1" } } },
          }
        : x,
    ) as JournalRecord[];
    expect(() => checkSupported(legacy, s.kit.manifest)).toThrow(/not a studio build/);
    await expect(
      s.start({ ref: { worldId: "mini", gameId: "nope-20261207-aaaaaa" } }),
    ).rejects.toThrow(/No such game/);
  }, 300_000);
});
