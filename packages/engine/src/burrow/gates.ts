/**
 * Finish gates (WO11.B2b3): the engine-owned guarantees of spec §4.4. `finish` is accepted only when
 * every gate holds at the current `Workbench.version`; on refusal the engine schedules what
 * `missingChecks` returns and tells the Director the `missing` reasons. Pure: no `node:*`, no timers.
 *
 * Where each gate reads from:
 * - canon:        `wb.canon` (the canon v2 report) at `wb.version` with 0 errors, whatever the Inspector
 *                 ruled. Canon errors have no waiver.
 * - inspector:    a passing `inspector` GateRecord at `wb.version` (decision 3: the Inspector's own
 *                 `report` write doesn't bump the version, so it can't invalidate its own pass).
 * - tester:       the `blueprint` slot parses as a `Blueprint`, and the tester won at `wb.version`
 *                 (the `tester` GateRecord at the version, else `wb.tester` at the version).
 * - completeness: from the case and dialogue slots: at least one non-player cast member, every
 *                 non-player cast member (`role !== "player"`) has a `dialogue/<id>` slot with ≥ 1
 *                 node, and the case file has ≥ `MIN_CLUES` clues.
 * - playtest:     the deterministic playtest passed at `wb.version` (GateRecord, else `wb.playtest`).
 *                 It runs even when the critic panel is Off.
 * - critics:      skipped when `config.critics === "off"`. Otherwise the panel has reported at least
 *                 once (a `critics` GateRecord at any version: findings carry over, and only the
 *                 originating personas re-check them) and no verified blocker is open.
 *
 * How a critic fix is recorded: a finding stops blocking once it is no longer `verified`. After the
 * fix cycle the originating persona's re-check sets the finding's status to `dropped` with
 * `droppedReason: "fixed at v<N>"` in the engine's findings store (decision 6). A waiver is a
 * `wb.waivers` entry; a waiver on a `lore` finding is ignored (only the content fix clears it).
 */
import { Blueprint, type FindingRecord, type PlaytestResult } from "@ce/contracts";
import type { TestResult } from "../checks/tester";
import { slotKind } from "./constants";
import type { GateId, Workbench } from "./types";

/**
 * Completeness minimum: clues in the case file. Three is the smallest set that lets a deduction
 * corroborate (two clues point at the culprit, one rules out a red herring), so a win is never a
 * single lucky find; the tester's "non-trivial" check sits on top of it.
 */
export const MIN_CLUES = 3;

/** One gate that doesn't hold, in plain words for the Director (and the customer). @public */
export interface GateMiss {
  gate: GateId;
  reason: string;
}

export type FinishVerdict = { ok: true } | { ok: false; missing: GateMiss[] };

/** A check the engine can schedule itself: a deterministic run, or an engine-origin order. */
export interface ScheduledCheck {
  check: Exclude<GateId, "completeness">;
  via: "run" | "order";
  reason: string;
  /** Critic re-check only: the personas whose open blockers need re-checking (sorted). */
  personas?: string[];
}

const LIST_MAX = 5;

function list(xs: readonly string[]): string {
  return xs.length <= LIST_MAX
    ? xs.join(", ")
    : `${xs.slice(0, LIST_MAX).join(", ")} and ${xs.length - LIST_MAX} more`;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Collapse whitespace to one line and cut to `max` characters. */
function oneLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, Math.max(0, max - 1))}…`;
}

// ── Per-gate state ──────────────────────────────────────────────────────────────────────────────

type Outcome = { at: number; passed: boolean; reasons: string[] };

/** The latest known outcome of a gate: its GateRecord, else the stored result for tester/playtest. */
function outcomeOf(wb: Workbench, gate: "inspector" | "tester" | "playtest"): Outcome | undefined {
  const v = wb.version;
  const rec = wb.gates[gate];
  if (rec?.atVersion === v) return { at: v, passed: rec.passed, reasons: [] };
  if (gate === "tester" && wb.tester?.atVersion === v) return testerOutcome(v, wb.tester.result);
  if (gate === "playtest" && wb.playtest?.atVersion === v) {
    return playtestOutcome(v, wb.playtest.result);
  }
  return rec ? { at: rec.atVersion, passed: rec.passed, reasons: [] } : undefined;
}

const testerOutcome = (at: number, r: TestResult): Outcome => ({
  at,
  passed: r.ok,
  reasons: r.reasons,
});

const playtestOutcome = (at: number, r: PlaytestResult): Outcome => ({
  at,
  passed: r.passed,
  reasons: r.failures.map((f) => `${f.kind}: ${f.detail}`),
});

/** Why `outcome` doesn't count as a pass at the current version, or `null` when it does. */
function notPassedAt(wb: Workbench, what: string, outcome: Outcome | undefined): string | null {
  const v = wb.version;
  if (!outcome) return `the ${what} has not run yet`;
  if (outcome.at !== v) {
    return `the ${what} last ran at v${outcome.at}; the content changed since (now v${v}), so it must run again`;
  }
  if (outcome.passed) return null;
  const why = outcome.reasons.length > 0 ? `: ${list(outcome.reasons)}` : "";
  return `the ${what} did not pass at v${v}${why}`;
}

function canonMiss(wb: Workbench): string | null {
  const c = wb.canon;
  if (!c) return "canon v2 has not run yet";
  if (c.atVersion !== wb.version) {
    return `the canon v2 report is for v${c.atVersion}; the content changed since (now v${wb.version}), so it must run again`;
  }
  const errors = c.report.errors;
  if (errors.length === 0) return null;
  return `canon v2 found ${plural(errors.length, "error")} (${list(errors.map((e) => e.issueId))}); canon errors can't be waived, the lore must be fixed`;
}

function inspectorMiss(wb: Workbench): string | null {
  const o = outcomeOf(wb, "inspector");
  if (!o) {
    return "the Inspector has not ruled yet; it must run at least once and adjudicate the canon warnings";
  }
  if (o.at !== wb.version) {
    return `the Inspector ruled at v${o.at}; the content changed since (now v${wb.version}), so it must rule again`;
  }
  return o.passed ? null : `the Inspector did not pass the lore at v${wb.version}`;
}

function testerMiss(wb: Workbench): string | null {
  const bp = wb.slots.blueprint;
  if (!bp) return "there is no blueprint yet";
  const parsed = Blueprint.safeParse(bp.value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? ` at ${issue.path.join(".")}` : "";
    return `the blueprint doesn't match the schema${where}${issue ? `: ${issue.message}` : ""}`;
  }
  return notPassedAt(wb, "tester", outcomeOf(wb, "tester"));
}

/** The case file's cast as `{ id, player }` (entries without a string id are skipped). */
function castOf(wb: Workbench): { id: string; player: boolean }[] {
  const cast = wb.slots.case?.value.cast;
  if (!Array.isArray(cast)) return [];
  const out: { id: string; player: boolean }[] = [];
  for (const c of cast) {
    const m = c as { id?: unknown; role?: unknown } | null;
    if (typeof m?.id === "string") out.push({ id: m.id, player: m.role === "player" });
  }
  return out;
}

function completenessMisses(wb: Workbench): string[] {
  const c = wb.slots.case;
  if (!c) return ["there is no case file yet"];
  const out: string[] = [];
  const others = castOf(wb).filter((m) => !m.player);
  if (others.length === 0) out.push("the case file has no one to talk to: no non-player cast");
  const mute = others
    .filter((m) => {
      const nodes = wb.slots[`dialogue/${m.id}`]?.value.nodes;
      return !Array.isArray(nodes) || nodes.length === 0;
    })
    .map((m) => m.id);
  if (mute.length > 0) {
    out.push(
      `${plural(mute.length, "cast member has", "cast members have")} no dialogue yet: ${list(mute)}`,
    );
  }
  const clues = Array.isArray(c.value.clues) ? c.value.clues.length : 0;
  if (clues < MIN_CLUES) {
    out.push(`the case file has ${plural(clues, "clue")}; at least ${MIN_CLUES} are needed`);
  }
  return out;
}

const waivedIds = (wb: Workbench): Set<string> => new Set(wb.waivers.map((w) => w.findingId));

/** Verified blockers that are neither fixed (no longer verified) nor validly waived (never lore). */
function openBlockers(wb: Workbench): FindingRecord[] {
  const waived = waivedIds(wb);
  return wb.findings.filter(
    (f) =>
      f.status === "verified" &&
      f.severity === "blocker" &&
      (f.category === "lore" || !waived.has(f.id)),
  );
}

function criticMisses(wb: Workbench): string[] {
  if (wb.config.critics === "off") return [];
  if (!wb.gates.critics) return ["the critic panel has not played the game yet"];
  const waived = waivedIds(wb);
  return openBlockers(wb).map((f) =>
    f.category === "lore" && waived.has(f.id)
      ? `verified blocker ${f.id} is about lore, and lore findings can't be waived: fix it (${oneLine(f.claim, 120)})`
      : `verified blocker ${f.id} (${f.category}) is neither fixed nor waived: ${oneLine(f.claim, 120)}`,
  );
}

// ── Public API ──────────────────────────────────────────────────────────────────────────────────

/**
 * Whether a `finish` can be accepted now, at `wb.version`. Gates are reported in a fixed order:
 * canon, inspector, tester, completeness, playtest, critics. Nothing the Director wrote (its note,
 * a hint, a waiver) can relax canon, the Inspector or a lore finding.
 */
export function evaluateFinish(wb: Workbench): FinishVerdict {
  const missing: GateMiss[] = [];
  const add = (gate: GateId, reasons: readonly (string | null)[]): void => {
    for (const reason of reasons) if (reason !== null) missing.push({ gate, reason });
  };
  add("canon", [canonMiss(wb)]);
  add("inspector", [inspectorMiss(wb)]);
  add("tester", [testerMiss(wb)]);
  add("completeness", completenessMisses(wb));
  add("playtest", [notPassedAt(wb, "deterministic playtest", outcomeOf(wb, "playtest"))]);
  add("critics", criticMisses(wb));
  return missing.length === 0 ? { ok: true } : { ok: false, missing };
}

/**
 * The checks the engine can schedule itself to move `finish` forward at `wb.version`, in run order.
 * Each one waits for what it depends on, and nothing that already has a result at the version is
 * re-run (a failure there needs a content change, which the Director routes):
 * - canon run: the report is missing or for an older version (and some content exists).
 * - Inspector order: canon is fresh with 0 errors (errors bounce to the authors, not the Inspector)
 *   and the Inspector hasn't ruled at this version.
 * - tester run: a blueprint exists and the tester hasn't run at this version.
 * - playtest run: the tester won at this version and the playtest hasn't run at it.
 * - critic order (panel not Off): the playtest passed at this version, and either the panel never
 *   reported, or verified blockers are open and the content moved since the panel last reported
 *   (a re-check by the blockers' own personas).
 * Completeness is never schedulable: it needs new content from the Director's crew.
 */
export function missingChecks(wb: Workbench): ScheduledCheck[] {
  if (wb.status !== "running" || wb.version === 0) return [];
  const v = wb.version;
  const out: ScheduledCheck[] = [];

  const canonFresh = wb.canon?.atVersion === v;
  if (!canonFresh) {
    out.push({
      check: "canon",
      via: "run",
      reason: wb.canon
        ? `canon v2 is for v${wb.canon.atVersion}, content is at v${v}`
        : "canon v2 has not run",
    });
  } else if (wb.canon?.report.errors.length === 0 && outcomeOf(wb, "inspector")?.at !== v) {
    out.push({
      check: "inspector",
      via: "order",
      reason: wb.gates.inspector
        ? `the Inspector ruled at v${wb.gates.inspector.atVersion}, content is at v${v}`
        : "the Inspector has not ruled yet",
    });
  }

  if (!wb.slots.blueprint) return out;
  const tester = outcomeOf(wb, "tester");
  if (tester?.at !== v) {
    out.push({ check: "tester", via: "run", reason: `the tester has not run at v${v}` });
    return out;
  }
  if (!tester.passed) return out;

  const playtest = outcomeOf(wb, "playtest");
  if (playtest?.at !== v) {
    out.push({ check: "playtest", via: "run", reason: `the playtest has not run at v${v}` });
    return out;
  }
  if (!playtest.passed || wb.config.critics === "off") return out;

  const panel = wb.gates.critics;
  if (!panel) {
    out.push({
      check: "critics",
      via: "order",
      reason: "the critic panel has not played the game",
    });
    return out;
  }
  const open = openBlockers(wb);
  if (open.length > 0 && panel.atVersion < v) {
    out.push({
      check: "critics",
      via: "order",
      reason: `re-check ${list(open.map((f) => f.id))} after the fixes (panel reported at v${panel.atVersion}, content is at v${v})`,
      personas: [...new Set(open.map((f) => f.persona))].sort(),
    });
  }
  return out;
}

// ── Inspector brief ─────────────────────────────────────────────────────────────────────────────

interface ClaimRow {
  subject: string;
  relation: string;
  object: string;
  line: string;
}

const CLAIM_ROWS_MAX = 40;
const HINT_MAX = 400;

/** The claims carried by items of content slots (`{ id, claims: CanonClaim[] }`), slot by slot. */
function claimsTable(wb: Workbench): ClaimRow[] {
  const rows: ClaimRow[] = [];
  for (const slot of Object.keys(wb.slots).sort()) {
    if (slotKind(slot) === "report") continue;
    const value = wb.slots[slot]?.value ?? {};
    for (const field of Object.keys(value).sort()) {
      const items = value[field];
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const it = item as { id?: unknown; claims?: unknown } | null;
        if (!Array.isArray(it?.claims)) continue;
        for (const c of it.claims) {
          const cl = c as Record<string, unknown> | null;
          if (
            typeof cl?.subject !== "string" ||
            typeof cl.relation !== "string" ||
            typeof cl.object !== "string"
          ) {
            continue;
          }
          const lineId =
            typeof cl.lineId === "string" ? cl.lineId : typeof it.id === "string" ? it.id : "?";
          rows.push({
            subject: cl.subject,
            relation: cl.relation,
            object: cl.object,
            line: `${slot}#${lineId}`,
          });
        }
      }
    }
  }
  return rows;
}

/**
 * The Inspector's brief, composed by the engine (spec §4.4): the canon v2 warnings verbatim with their
 * issue ids (errors listed too, marked not waivable), a digest of the claims table, and the Director's
 * hint, flattened to one line and clearly labelled non-binding. Deterministic for the same input.
 */
export function composeInspectorBrief(wb: Workbench, directorHint?: string): string {
  const v = wb.version;
  const out: string[] = [
    `# Inspector brief (composed by the engine) for build ${wb.buildId} at v${v}`,
    "",
    "You rule on lore; you are read-only and write only your report. Adjudicate every canon warning",
    "below by its issue id: uphold it (it must be fixed) or dismiss it, with a reason. Canon errors are",
    "not yours to rule on: they have no waiver and block the finish until the content is fixed.",
    "",
    "## Canon v2",
  ];

  const c = wb.canon;
  if (!c) {
    out.push("Canon v2 has not run yet; rule on the claims and content as they stand.");
  } else {
    if (c.atVersion !== v) {
      out.push(
        `This report is stale: it is for v${c.atVersion}, older than the workbench (v${v}).`,
      );
    }
    const { errors, warnings } = c.report;
    out.push("", `### Warnings to adjudicate (${warnings.length})`);
    if (warnings.length === 0) out.push("(none)");
    for (const i of warnings) {
      out.push(
        `- ${i.issueId} [${i.code}] @ ${i.path}: ${i.message} (slugs: ${i.slugs.join(", ") || "-"})`,
      );
    }
    out.push("", `### Errors (${errors.length}; no waiver, listed for context)`);
    if (errors.length === 0) out.push("(none)");
    for (const i of errors) {
      out.push(
        `- ${i.issueId} [${i.code}] @ ${i.path}: ${i.message} (slugs: ${i.slugs.join(", ") || "-"})`,
      );
    }
  }

  const claims = claimsTable(wb);
  const lines = new Set(claims.map((r) => r.line)).size;
  out.push(
    "",
    "## Claims table",
    `${plural(claims.length, "claim")} across ${plural(lines, "line")}.`,
  );
  for (const r of claims.slice(0, CLAIM_ROWS_MAX)) {
    out.push(`- ${r.subject} ${r.relation} ${r.object} (${r.line})`);
  }
  if (claims.length > CLAIM_ROWS_MAX) out.push(`- … and ${claims.length - CLAIM_ROWS_MAX} more`);

  const hint = directorHint === undefined ? "" : oneLine(directorHint, HINT_MAX);
  if (hint !== "") {
    out.push(
      "",
      "## Director's hint (non-binding)",
      "The Director plans but never rules on lore. This hint can point you somewhere; it can't relax a",
      "ruling, dismiss a warning or waive anything.",
      `> ${hint}`,
    );
  }
  return out.join("\n");
}
