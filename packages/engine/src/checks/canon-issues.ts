import type { Blueprint } from "@ce/contracts";
import type { CanonIssue } from "./canon";
import type { CanonV2Issue, CanonV2Report } from "./canon-v2";

/** Dialogue problems go back to the Writer; everything else (cast, rooms, clues, titles) to the Designer. */
const stageOf = (issue: CanonV2Issue): CanonIssue["stage"] =>
  issue.path.startsWith("dialogue[") ? "writer" : "designer";

const byPath = (a: CanonV2Issue, b: CanonV2Issue) =>
  a.path < b.path
    ? -1
    : a.path > b.path
      ? 1
      : a.issueId < b.issueId
        ? -1
        : a.issueId > b.issueId
          ? 1
          : 0;

/**
 * Turns a canon v2 report into the `CanonIssue` list the build pipeline's repair round routes on.
 * Errors come first, then warnings; each group is ordered by path so the output is deterministic.
 * The blueprint is accepted for symmetry with `checkCanon` and is not needed for routing.
 */
export function toCanonIssues(report: CanonV2Report, _blueprint: Blueprint): CanonIssue[] {
  return [...[...report.errors].sort(byPath), ...[...report.warnings].sort(byPath)].map((i) => ({
    issueId: i.issueId,
    severity: i.severity,
    message: i.message,
    factIds: [...i.slugs],
    path: i.path,
    stage: stageOf(i),
  }));
}
