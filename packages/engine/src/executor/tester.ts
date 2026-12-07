/**
 * The tester runner (Q2, R/Q plan C28; S3/S3b). A tester plays the current test dist through the `game_*` tools.
 *
 * - **Session.** The engine opens a play session on the dist (its own seed), binds it to the run's tools, and records
 *   what the session froze (`PlaySessionLog`): the route of the first proof-eligible win, with the engine's seed. The
 *   proof (`testerProof` in `studio/play-checks.ts`) replays that route; nothing in the report can stand in for it.
 * - **Limits.** Sonnet, `--max-turns 80`, `--max-budget-usd 1` (catalogue). The prompt (`tester.md`) carries the S3b
 *   hints: frozen between calls, 60 frames = 1 s, short steps near hazards, rewind, report by ~60 calls.
 * - **Unwinnable needs two.** One tester by default. A run that ends `unwinnable` (and froze no route) is followed by a
 *   second, independent run (a fresh session, its own seed, the same neutral prompt, no word of the first). Only when it
 *   agrees does the report stay `unwinnable`; when it wins, its report and route stand; otherwise the report is `stuck`
 *   (the testers disagreed). Both runs' costs count.
 */
import type { GameJson, ProjectRef, TesterVerdict } from "@ce/contracts";
import { MIN_RUN_BUDGET_USD } from "../burrow/constants";
import type { BotRunOutcome, BotRunRequest, Workbench } from "../burrow/types";
import type { DistRef, PlayPort } from "../play";
import type { PlaySessionLog } from "../play/log";
import { openPlaySession, type PlaySession } from "../play/session";
import type { BlobStore } from "../project/blob-store";
import type { BotRun } from "../stages/bots/catalogue";
import { type LlmRunDeps, runLlmBot } from "./llm-run";

/** The play server as the tester and critic runners use it (Q2). */
export interface PlayService {
  port: PlayPort;
  /** The game the build makes (the dist ref's world and game). */
  ref: ProjectRef;
  /** Route and shot blobs (the project's one store). */
  store: Pick<BlobStore, "put" | "has" | "get">;
  log: PlaySessionLog;
  /** Tests only: the seeds sessions get (default: the engine picks a fresh uint32). */
  seed?: () => number;
  readyTimeoutMs?: number;
}

export type PlayDeps = LlmRunDeps & { play: PlayService };

type Done = Extract<BotRunOutcome, { kind: "done" }>;

/** The dist and `game.json` a play run is for, or why there is none. */
export function playTarget(
  wb: Workbench,
  play: Pick<PlayService, "ref">,
): { dist: DistRef; game: GameJson } | string {
  const test = wb.build?.test;
  if (!wb.game) return "there is no game.json yet";
  if (!test?.ok || test.dist === undefined) return "there is no clean test build to play";
  return { dist: { ...play.ref, distKey: test.dist.key }, game: wb.game };
}

/** Opens a session for a run of `purpose` on the target. */
export async function openSession(
  play: PlayService,
  wb: Workbench,
  t: { dist: DistRef; game: GameJson },
  purpose: "tester" | "critic",
): Promise<PlaySession> {
  const seed = play.seed?.();
  return openPlaySession(play.port, t.dist, t.game, play.store, {
    purpose,
    nextRouteId: () => play.log.nextRouteId([wb.proof?.route?.id, wb.passedProof?.route?.id]),
    ...(seed !== undefined ? { seed } : {}),
    ...(play.readyTimeoutMs !== undefined ? { readyTimeoutMs: play.readyTimeoutMs } : {}),
  });
}

const clip = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
};

const verdictOf = (o: BotRunOutcome): TesterVerdict | undefined => {
  if (o.kind !== "done") return undefined;
  const v = (o.report as { verdict?: unknown } | undefined)?.verdict;
  return v === "won" || v === "unwinnable" || v === "stuck" ? v : undefined;
};

export async function runTester(
  d: PlayDeps,
  req: BotRunRequest,
  run: BotRun,
): Promise<BotRunOutcome> {
  const o = req.order;
  const wb = d.store.wb();
  const target = playTarget(wb, d.play);
  if (typeof target === "string") return { kind: "declined", reason: target };

  /** One tester run in its own session; the session's play is recorded under the order. */
  async function once(tag?: string): Promise<{ out: BotRunOutcome; won: boolean }> {
    if (typeof target === "string") throw new Error("unreachable");
    const session = await openSession(d.play, wb, target, "tester");
    try {
      const out = await runLlmBot(d, req, run, undefined, {
        play: session,
        ...(tag !== undefined ? { runTag: tag } : {}),
      });
      const route = session.route;
      if (tag === undefined || route !== undefined) {
        d.play.log.record({
          orderId: o.id,
          dist: target.dist.distKey,
          seed: session.seed,
          ...(route !== undefined ? { route } : {}),
        });
      }
      return { out, won: route !== undefined };
    } finally {
      session.close();
    }
  }

  const first = await once();
  if (first.won || verdictOf(first.out) !== "unwinnable" || first.out.kind !== "done") {
    return first.out;
  }
  // S3b rec. 5: an unwinnable verdict reaches the Director only when a second, independent tester agrees. With too
  // little left of the order's share of the hard cap for it (Z-fix), the first report stands as when it fails.
  if ((req.budget?.left() ?? Number.POSITIVE_INFINITY) < MIN_RUN_BUDGET_USD) return first.out;
  const second = await once("second");
  const a = first.out;
  if (second.out.kind !== "done") return a;
  const b: Done = second.out;
  const costUsd = a.costUsd + b.costUsd;
  if (second.won) return { ...b, costUsd };
  const report = (a.report ?? {}) as Record<string, unknown>;
  const reason = typeof report.reason === "string" ? report.reason : "";
  if (verdictOf(b) === "unwinnable") {
    return {
      ...a,
      report: {
        ...report,
        reason: clip(`${reason} (A second, independent tester agreed.)`, 400),
      },
      costUsd,
    };
  }
  return {
    ...a,
    report: {
      ...report,
      verdict: "stuck",
      reason: clip(
        `Two testers disagreed: the first found it unwinnable (${reason}); a second, independent tester did not confirm it.`,
        400,
      ),
    },
    costUsd,
  };
}
