/**
 * `BuildChecks` bound to the real build worker (R2, B13).
 *
 * - **`keys(wb)`** (N §2.4): `project` from the live files, `game.json` and the baked kit manifest (`projectKey`);
 *   `dist` = the test build's dist while that build is at the project key; `canon` over the extracted strings' key, the
 *   proof's captured-text hash and the dataset hash, once the strings were paired with the current capture; `inspector`
 *   = the canon key and the canon report, while the report is at the canon key (Z-L1d: the report alone was the same
 *   empty report for every text, so a stale fail kept ruling on every new text and no Inspector was ever re-ordered). No `game.json` record → no keys (nothing can pass).
 * - **`buildCheck(mode)`** builds the live workbench's committed files through the worker (a gate build) and writes a
 *   passing build's dist to `dist/<distKey>/` (a temp folder in `tmp/`, renamed into place; an existing dist of the same
 *   key is content-addressed, so it is kept).
 * - **`extractStrings`** through the worker; **`canon`** is canon-strings over the dataset; **`capturedText`** reads the
 *   proof's captured-text blob.
 * - **`playBuild()`** (B15): a `play` build at the current project key, off the engine queue, for the board.
 *
 * **Nothing here throws** (B13; B10: a throw inside `afterOrder` fails the whole build as `engine-crashed`). A failure
 * becomes a failed `BuildResult` carrying an engine code (`isEngineFailure`: internal or kit), whose one diagnostic has
 * no file, so the checks runner never bounces it to a bot (it escalates to the Director); a failed extraction answers a
 * report at a key that is never the project key, so the strings gate stays open.
 */
import { createHash } from "node:crypto";
import {
  type BuildMode,
  type BuildResult,
  type DatasetWorld,
  type Sha256,
  type StringsReport,
  TextEntry,
} from "@ce/contracts";
import { z } from "zod";
import { BUILD_INTERNAL_MESSAGE, failedBuild, viewKey } from "../build/build-check";
import type { DistOutput } from "../build/dist";
import { projectKey, stableJson } from "../build/keys";
import type { KitManifest } from "../build/kit";
import type { BuildView, BuildWorkerClient } from "../build/worker-client";
import type { BuildChecks } from "../burrow/checks-runner";
import type { GateKeys } from "../burrow/gates";
import type { FileRecord, Workbench } from "../burrow/types";
import { checkCanonStrings } from "../checks/canon-strings";
import { indexDataset } from "../checks/canon-v2";
import type { OpenedProject } from "../project/lifecycle";
import { publishDist } from "./publish-dist";
import type { ProjectQueue } from "./queue";

/** The project a studio build runs on: its folder, its one blob store, and the live workbench. */
export interface OpenProject {
  readonly opened: OpenedProject;
  wb(): Workbench | undefined;
}

export interface StudioBuildChecks extends BuildChecks {
  /** A `play` build at the current project key (undefined before there is a `game.json`); never throws. */
  playBuild(): Promise<BuildResult | undefined>;
}

const hashOf = (tag: string, v: unknown): Sha256 =>
  createHash("sha256").update(`${tag}\n`).update(stableJson(v)).digest("hex");

const CapturedEntries = z.array(TextEntry).max(100_000);

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Publishes `dist` as `<distDir>/<key>/` (staging in `tmp/`, rename with retries, verified copy fallback). */
async function writeDist(o: OpenedProject, dist: DistOutput): Promise<void> {
  await publishDist({ tmpDir: o.dirs.tmp, distDir: o.dirs.dist, key: dist.key, files: dist.files });
}

export function createStudioBuildChecks(o: {
  project: OpenProject;
  worker: Pick<BuildWorkerClient, "build" | "strings">;
  /** The kit manifest baked into the host (the project key covers it). */
  manifest: KitManifest;
  dataset: DatasetWorld;
  queue: ProjectQueue;
  log?: (line: string) => void;
}): StudioBuildChecks {
  const { opened } = o.project;
  const datasetHash = hashOf("ce-dataset-1", o.dataset);
  let index: ReturnType<typeof indexDataset> | undefined;

  const filesOf = (wb: Workbench | undefined): FileRecord[] => Object.values(wb?.files ?? {});
  const view = (): BuildView => ({
    files: filesOf(o.project.wb()),
    read: (h) => opened.blobs.get(h),
  });

  function keysOf(wb: Workbench): GateKeys {
    if (!wb.game) return {};
    const project = projectKey(filesOf(wb), wb.game, o.manifest);
    const test = wb.build?.test;
    const dist = test?.key === project && test.ok ? test.dist?.key : undefined;
    const captured = wb.proof?.capturedText?.hash;
    const strings = wb.strings;
    const canon =
      strings &&
      strings.key === project &&
      captured !== undefined &&
      strings.capturedHash === captured
        ? hashOf("ce-canon-key-1", { strings: strings.key, captured, dataset: datasetHash })
        : undefined;
    const inspector =
      canon !== undefined && wb.canon?.key === canon
        ? hashOf("ce-inspector-key-2", { canon, report: wb.canon.report })
        : undefined;
    return {
      project,
      ...(dist !== undefined ? { dist } : {}),
      ...(canon !== undefined ? { canon } : {}),
      ...(inspector !== undefined ? { inspector } : {}),
    };
  }

  /** One gate build of the live files; a passing one's dist is on disk before the result is answered. */
  async function gateBuild(mode: BuildMode): Promise<BuildResult> {
    const v = view();
    try {
      const out = await o.worker.build(v, { mode, purpose: "gate" });
      if (out.result.ok && out.dist) {
        const dist = out.dist;
        await o.queue.run(() => writeDist(opened, dist));
      }
      return out.result;
    } catch (e) {
      o.log?.(`build ${mode}: ${errorText(e)}`);
      return failedBuild({ files: v.files, mode, purpose: "gate" }, BUILD_INTERNAL_MESSAGE);
    }
  }

  return {
    async keys(wb) {
      try {
        return keysOf(wb);
      } catch (e) {
        o.log?.(`keys: ${errorText(e)}`);
        return {};
      }
    },

    buildCheck: (mode) => gateBuild(mode),

    async playBuild() {
      if (!o.project.wb()?.game) return undefined;
      return gateBuild("play");
    },

    async extractStrings(): Promise<StringsReport> {
      const v = view();
      const unusable = (): StringsReport => ({
        key: viewKey([...v.files, { path: "strings-failed", hash: "0".repeat(64) } as FileRecord]),
        strings: [],
        truncated: true,
      });
      try {
        const r = await o.worker.strings(v);
        if (r.ok) return r.report;
        o.log?.("strings: the extraction failed in the engine");
        return unusable();
      } catch (e) {
        o.log?.(`strings: ${errorText(e)}`);
        return unusable();
      }
    },

    canon(s, captured) {
      try {
        index ??= indexDataset(o.dataset);
        const r = checkCanonStrings(index, { extracted: s.strings, captured });
        return { errors: r.errors, warnings: r.warnings };
      } catch (e) {
        o.log?.(`canon: ${errorText(e)}`);
        return {
          errors: [
            {
              issueId: "engine-canon",
              severity: "error",
              code: "unsupported",
              message:
                "Canon could not run inside the engine; it runs again after the next change.",
              slugs: [],
              path: "(engine)",
            },
          ],
          warnings: [],
        };
      }
    },

    async capturedText(hash) {
      try {
        const bytes = await opened.blobs.get(hash);
        const parsed = CapturedEntries.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
        return parsed.success ? parsed.data : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
