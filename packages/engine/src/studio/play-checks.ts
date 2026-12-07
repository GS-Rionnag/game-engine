/**
 * The play checks of a studio build (Q2, R/Q plan B13 + C26/C27): `replayProof`, `fuzz` and `testerProof`, bound to
 * the host's `PlayPort`. `runStudio` spreads them into the build checks (`createStudioBuildChecks`).
 *
 * - **`testerProof(order, report)`** proves the route the tester's play session froze (`PlaySessionLog`, written by
 *   the tester runner): replay + control + capture on the **current** test dist (`proveRoute`). No route (the tester
 *   never won while proof-eligible) → an unproven result at the dist key; a claimed win without a route is `stuck`.
 *   The route is never taken from the report.
 * - **`replayProof(route, recheckOf)`** re-checks the last passed route on a new dist: its JSON from the blob store
 *   (content-addressed: a blob that doesn't hash to `route.hash` or parse as a `Route` fails the re-check).
 * - **`fuzz(replay)`** random play on the current dist; the seeds of open fuzz-win findings run first.
 *
 * **Nothing here throws** (B13: a throw inside `afterOrder` fails the build as `engine-crashed`): every failure is a
 * failed `ProofResult` / `FuzzResult` at the dist key.
 */
import { createHash } from "node:crypto";
import {
  type FuzzResult,
  type GameJson,
  type ProjectRef,
  type ProofResult,
  Route,
  type Sha256,
} from "@ce/contracts";
import type { BuildChecks, ProvenRoute } from "../burrow/checks-runner";
import type { Workbench } from "../burrow/types";
import type { DistRef, PlayPort } from "../play";
import { fuzz } from "../play/fuzz";
import type { PlaySessionLog } from "../play/log";
import { proveRoute, unprovenResult } from "../play/proof";
import type { OpenOptions } from "../play/window";
import type { BlobStore } from "../project/blob-store";

/** A key that is never a dist's: a result without a dist can't pass any gate. */
const NO_DIST: Sha256 = "0".repeat(64);

export interface PlayChecksOptions extends OpenOptions {
  port: PlayPort;
  ref: ProjectRef;
  /** The live workbench (the current test dist and `game.json`). */
  wb(): Workbench | undefined;
  /** The project's blob store: routes in, captured text out. */
  blobs: Pick<BlobStore, "get" | "put">;
  sessions: PlaySessionLog;
  log?: (line: string) => void;
  /** Tests only: fuzz seeds and frames. */
  fuzz?: { seeds?: number[]; frames?: number };
}

export type PlayChecks = Required<Pick<BuildChecks, "replayProof" | "fuzz" | "testerProof">>;

export function createPlayChecks(o: PlayChecksOptions): PlayChecks {
  const open: OpenOptions = {
    ...(o.readyTimeoutMs !== undefined ? { readyTimeoutMs: o.readyTimeoutMs } : {}),
    ...(o.busyRetries !== undefined ? { busyRetries: o.busyRetries } : {}),
    ...(o.busyDelayMs !== undefined ? { busyDelayMs: o.busyDelayMs } : {}),
  };

  /** The current clean test dist and `game.json`. */
  function target(): { dist: DistRef; game: GameJson } | undefined {
    const wb = o.wb();
    const test = wb?.build?.test;
    if (!wb?.game || !test?.ok || test.dist === undefined) return undefined;
    return { dist: { ...o.ref, distKey: test.dist.key }, game: wb.game };
  }

  async function loadRoute(r: ProvenRoute): Promise<Route | undefined> {
    try {
      const bytes = await o.blobs.get(r.hash);
      if (createHash("sha256").update(bytes).digest("hex") !== r.hash) return undefined;
      const parsed = Route.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  return {
    async testerProof(order, report): Promise<ProofResult> {
      try {
        const t = target();
        const rec = o.sessions.tester(order.id);
        const key = t?.dist.distKey ?? rec?.dist ?? NO_DIST;
        if (!t || !rec?.route) {
          return unprovenResult(key, report?.verdict, { testerOrder: order.id });
        }
        return await proveRoute(
          o.port,
          t.dist,
          t.game,
          { id: rec.route.id, route: rec.route.route, seed: rec.seed },
          { ...open, testerOrder: order.id, store: o.blobs },
        );
      } catch (e) {
        o.log?.(`tester proof: ${e instanceof Error ? e.name : "error"}`);
        return unprovenResult(target()?.dist.distKey ?? NO_DIST, report?.verdict, {
          testerOrder: order.id,
        });
      }
    },

    async replayProof(route, recheckOf): Promise<ProofResult> {
      const key = target()?.dist.distKey ?? NO_DIST;
      try {
        const t = target();
        const full = await loadRoute(route);
        if (!t || !full) {
          // The route is gone or damaged: the re-check fails, so a tester is ordered (§2.4).
          return unprovenResult(key, "won", { recheckOf });
        }
        return await proveRoute(
          o.port,
          t.dist,
          t.game,
          { id: route.id, route: full, seed: route.seed },
          { ...open, recheckOf, store: o.blobs },
        );
      } catch (e) {
        o.log?.(`re-check: ${e instanceof Error ? e.name : "error"}`);
        return unprovenResult(key, "won", { recheckOf });
      }
    },

    async fuzz(replay = []): Promise<FuzzResult> {
      const t = target();
      const key = t?.dist.distKey ?? NO_DIST;
      const failed = (message: string): FuzzResult => ({
        key,
        runs: 1,
        frames: 1,
        crashes: [{ seed: 0, frame: 0, message }],
        stuck: [],
        wins: [],
        passed: false,
      });
      if (!t) return failed("there is no clean test build to fuzz");
      try {
        return await fuzz(o.port, t.dist, t.game, { ...open, ...o.fuzz, replaySeeds: replay });
      } catch (e) {
        o.log?.(`fuzz: ${e instanceof Error ? e.name : "error"}`);
        return failed("the fuzz could not run in the engine");
      }
    },
  };
}
