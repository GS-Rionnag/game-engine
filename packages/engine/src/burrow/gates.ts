/**
 * Finish gates (WO11.B2b3, WO12.B6, Phase N §2.4): the engine-owned guarantees of spec §4.4. `finish` is accepted
 * only when every gate holds at the project's current input keys (`GateKeys`, computed by the caller):
 * `evaluateFinish(wb, keys)`; on refusal the engine schedules what `studioMissingChecks(wb, keys)` returns and tells
 * the Director the `missing` reasons. Pure: no `node:*`, no timers.
 *
 * How a critic fix is recorded: a finding stops blocking once it is no longer `verified`. After the
 * fix cycle the originating persona's re-check sets the finding's status to `dropped` with
 * `droppedReason: "fixed at v<N>"` in the engine's findings store (decision 6). A waiver is a
 * `wb.waivers` entry; a waiver on a `lore` finding is ignored (only the content fix clears it).
 *
 * A random fuzz win becomes a fuzz `FindingRecord` (`fuzzFindings`, stored by the
 * reducer) that blocks `finish` until fixed or waived; a re-check of the last passed route (`wb.passedProof`, kept
 * after a failed re-check) comes before any new tester order. Without keys a finish never passes.
 */
import type {
  CriticPanel,
  CritiqueItem,
  FindingCategory,
  FindingRecord,
  FuzzResult,
  MakerBotType,
  ProofResult,
  RouteId,
  Sha256,
} from "@ce/contracts";
import { approvedBrief } from "./brief-gate";
import type { StudioKeys } from "./ledger";
import type { GateId, Workbench } from "./types";

/** One gate that doesn't hold, in plain words for the Director (and the customer). @public */
export interface GateMiss {
  gate: GateId;
  reason: string;
}

export type FinishVerdict = { ok: true } | { ok: false; missing: GateMiss[] };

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

/**
 * Critic blockers the engine could not verify for an infrastructure failure (status `candidate`, unverified-infra,
 * Q2): they are not the game's fault, so they keep their severity, hold the critic gate and are re-checked (never
 * silently passed, never a fuzz finding). Waivable like a verified one, except lore.
 */
function unverifiedBlockers(wb: Workbench): FindingRecord[] {
  const waived = waivedIds(wb);
  return wb.findings.filter(
    (f) =>
      f.persona !== FUZZ_PERSONA &&
      f.status === "candidate" &&
      f.severity === "blocker" &&
      (f.category === "lore" || !waived.has(f.id)),
  );
}

// ── Studio gates (WO12.B6, Phase N §2.4) ────────────────────────────────────────────────────────

/**
 * The current input keys of a studio project (§2.4), computed outside this pure module (they hash files, the dist
 * and the dataset with `node:crypto`; A3's `BuildChecks.keys`). A record passes only while its `key` equals the
 * current key for its gate; a key the caller doesn't know (absent) never matches.
 * - `project` (files under `src/ assets/ sounds/ game.json` + template, engine pin, kit manifest, toolchain) → build,
 *   strings;
 * - `dist` (every script the test page loads + the proof's `game.json` fields) → proof, fuzz, critics;
 * - `canon` (StringsReport hash + captured text hash + dataset hash) → canon;
 * - `inspector` (the canon report's hash) → the Inspector's ruling.
 * @public
 */
export interface GateKeys {
  project?: Sha256;
  dist?: Sha256;
  canon?: Sha256;
  inspector?: Sha256;
}

/** The ledger's names for the same keys (`buildDirectorSummary({ keys })`). @public */
export function ledgerKeys(k: GateKeys): StudioKeys {
  return {
    ...(k.project !== undefined ? { build: k.project } : {}),
    ...(k.dist !== undefined ? { proof: k.dist } : {}),
    ...(k.canon !== undefined ? { canon: k.canon } : {}),
    ...(k.inspector !== undefined ? { inspector: k.inspector } : {}),
  };
}

/** The persona a fuzz-win finding carries (§2.4: a random win is a bug finding, not a fuzz failure). */
export const FUZZ_PERSONA = "fuzz";

/** A check the engine can schedule in a studio build. `proof` via `run` is a recheck; via `order` a tester order. */
export interface StudioCheck {
  check: "build" | "proof" | "fuzz" | "strings" | "canon" | "inspector" | "critics";
  via: "run" | "order";
  reason: string;
  /** Proof re-check only: the last passed route, replayed on the new dist (same seed) with its control run. */
  recheckOf?: RouteId;
  /** Critic re-check only: the personas whose open blockers need re-checking (sorted). */
  personas?: string[];
}

const short = (k: string | undefined): string => (k === undefined ? "none" : k.slice(0, 8));

/** Whether `recordKey` is the current key (an unknown current key never matches). */
const atKey = (recordKey: string | undefined, current: string | undefined): boolean =>
  current !== undefined && recordKey === current;

/** The dist the gates check against: the caller's key, else the current test build's own dist. */
function distOf(wb: Workbench, keys: GateKeys): Sha256 | undefined {
  return (
    keys.dist ?? (atKey(wb.build?.test?.key, keys.project) ? wb.build?.test?.dist?.key : undefined)
  );
}

/** Open fuzz-win findings: verified, from the fuzz, and not waived (§2.4: they block `finish` until fixed or waived). */
export function openFuzzFindings(wb: Workbench): FindingRecord[] {
  const waived = waivedIds(wb);
  return wb.findings.filter(
    (f) => f.persona === FUZZ_PERSONA && f.status === "verified" && !waived.has(f.id),
  );
}

/** The fuzz seeds a fuzz-win finding names (its `repro` lines "fuzz seed <s> to frame <f>"). @public */
export function fuzzFindingSeeds(f: FindingRecord): number[] {
  const out: number[] = [];
  for (const line of f.repro ?? []) {
    const m = /^fuzz seed (\d{1,10}) to frame \d+$/.exec(line);
    if (m) out.push(Number(m[1]));
  }
  return out;
}

/**
 * The findings after a `fuzz.result` (pure; the reducer stores them). A fuzz whose random play won adds one
 * `FindingRecord` (persona `fuzz`, category `bug`, a verified blocker, its winning seeds in `repro`) unless one is
 * already open or waived — one finding per win check, not per seed.
 *
 * **Clearing (Q2).** A fuzz run's inputs follow from its seed, so a fuzz that re-ran a finding's own seeds
 * (`replayed`) and none of them won any more drops it as fixed. A fuzz that merely happened not to win (other seeds)
 * never clears one. A waiver stays a waiver. Returns `wb.findings` itself when nothing changes.
 */
export function fuzzFindings(
  wb: Workbench,
  fuzz: FuzzResult,
  replayed: readonly number[] = [],
): FindingRecord[] {
  const ran = new Set(replayed);
  const winning = new Set(fuzz.wins.map((w) => w.seed));
  const reason = `fixed: its seeds no longer win on dist ${short(fuzz.key)}`;
  let changed = false;
  const findings = wb.findings.map((f) => {
    if (f.persona !== FUZZ_PERSONA || f.status !== "verified") return f;
    const seeds = fuzzFindingSeeds(f);
    const fixed = seeds.length > 0 && seeds.every((x) => ran.has(x) && !winning.has(x));
    if (!fixed) return f;
    changed = true;
    return { ...f, status: "dropped" as const, droppedReason: reason };
  });
  const live = findings.filter((f) => f.persona === FUZZ_PERSONA && f.status === "verified");
  if (fuzz.wins.length === 0 || live.length > 0) return changed ? findings : wb.findings;
  const next = wb.findings.reduce((m, f) => Math.max(m, Number(f.id.slice(2)) || 0), 0) + 1;
  const shown = fuzz.wins.slice(0, 3);
  const first = shown[0] as { seed: number; frame: number };
  const finding: FindingRecord = {
    id: `f-${next}`,
    persona: FUZZ_PERSONA,
    status: "verified",
    confirmations: 1,
    severity: "blocker",
    category: "bug",
    claim: oneLine(
      `Random play won the game in ${plural(fuzz.wins.length, "fuzz run")} of ${fuzz.runs} (seed ${first.seed} at frame ${first.frame}): the win check does not need the goal.`,
      300,
    ),
    evidence: shown.map((w) => ({ kind: "frame" as const, frame: w.frame })),
    repro: shown.map((w) => oneLine(`fuzz seed ${w.seed} to frame ${w.frame}`, 80)),
    fixHint:
      "Make the win check require the goal the brief names, not a state random input reaches.",
    quip: "A monkey on the keyboard just beat your game.",
  };
  return [...findings, finding];
}

// ── Critic panel results and tester progress (Q2) ───────────────────────────────────────────────

/** Who fixes a critic finding of each category (C30); accessibility and other go to the module's Coder. */
export const FINDING_ROUTES: Readonly<Record<FindingCategory, MakerBotType>> = {
  feel: "coder",
  controls: "coder",
  difficulty: "coder",
  bug: "coder",
  performance: "coder",
  accessibility: "coder",
  other: "coder",
  visuals: "artist",
  sound: "sound",
  readability: "scribe",
  lore: "scribe",
};

const SEVERITY_ORDER: Record<string, number> = { blocker: 3, major: 2, minor: 1, nit: 0 };
const sameClaim = (a: FindingRecord, b: FindingRecord): boolean =>
  a.persona === b.persona &&
  a.category === b.category &&
  oneLine(a.claim, 300).toLowerCase() === oneLine(b.claim, 300).toLowerCase();

/** What a `critics.result` does to the workbench (pure; the reducer applies it). @public */
export interface CriticsMerge {
  findings: FindingRecord[];
  /** The records this result added (ids assigned). */
  added: FindingRecord[];
  passed: boolean;
  /** The verified findings, most severe first (≤ 5), with who fixes each. */
  critique: CritiqueItem[];
}

/**
 * A panel result merged into `wb.findings` (Q2, C30):
 * - Every earlier open finding (verified, unconfirmed or candidate) of a persona that played this time is superseded:
 *   `dropped` with "re-checked on dist <k>" (a blocker the re-check no longer finds is thereby fixed; one it finds
 *   again comes back as a new record). Waived findings stay as they are, and a new finding with the same persona,
 *   category and claim as a waived one is not added again (the customer's waiver holds).
 * - New findings get fresh ids (`f-<n>` past every id in the store). Fuzz findings are never touched.
 * - `passed`: no verified or unverified-infra (`candidate`) critic blocker is open afterwards (lore can't be waived).
 */
export function mergeCriticResult(
  wb: Workbench,
  r: { key: Sha256; findings: readonly FindingRecord[]; personas?: readonly string[] },
): CriticsMerge {
  const waived = waivedIds(wb);
  const played = new Set([...(r.personas ?? []), ...r.findings.map((f) => f.persona)]);
  const reason = `re-checked on dist ${short(r.key)}`;
  const kept = wb.findings.map((f) =>
    f.persona !== FUZZ_PERSONA &&
    played.has(f.persona) &&
    f.status !== "dropped" &&
    !waived.has(f.id)
      ? { ...f, status: "dropped" as const, droppedReason: reason }
      : f,
  );
  let next = wb.findings.reduce((m, f) => Math.max(m, Number(f.id.slice(2)) || 0), 0);
  const waivedRecs = wb.findings.filter((f) => waived.has(f.id));
  const added: FindingRecord[] = [];
  for (const f of r.findings) {
    if (f.persona === FUZZ_PERSONA) continue;
    if (waivedRecs.some((w) => sameClaim(w, f))) continue;
    next = Math.min(next + 1, 999_999);
    added.push({ ...f, id: `f-${next}` });
  }
  const findings = [...kept, ...added];
  const passed = !findings.some(
    (f) =>
      f.persona !== FUZZ_PERSONA &&
      (f.status === "verified" || f.status === "candidate") &&
      f.severity === "blocker" &&
      (f.category === "lore" || !waived.has(f.id)),
  );
  const critique = added
    .filter((f) => f.status === "verified")
    .sort((a, b) => (SEVERITY_ORDER[b.severity] ?? 0) - (SEVERITY_ORDER[a.severity] ?? 0))
    .slice(0, 5)
    .map((f) => ({
      findingId: f.id,
      priority: SEVERITY_ORDER[f.severity] ?? 0,
      severity: f.severity,
      summary: oneLine(f.claim, 200),
      route: FINDING_ROUTES[f.category],
      personas: [f.persona],
    }));
  return { findings, added, passed, critique };
}

/** The panel a `critics.result` records, as gate detail. @public */
export interface CriticsDetail {
  panel: CriticPanel;
  personas: string[];
  findings: number;
  verified: number;
}

/**
 * A tester proof's outcome as `<verdict>:<first failed condition>` (Q2, N §8 B10): the stall counter counts a tester
 * proof as progress only when this changes, so a tester repeating one failure never resets it.
 */
export function testerOutcome(p: ProofResult): string {
  const why = p.passed
    ? "passed"
    : !p.route
      ? "no-route"
      : !p.eligible
        ? "not-eligible"
        : p.guards.wonAtFrame0
          ? "won-at-frame-0"
          : p.guards.inputEvents < 1
            ? "no-input"
            : p.guards.foreignActions > 0
              ? "foreign-actions"
              : !p.guards.engineSeed
                ? "seed"
                : !p.replay
                  ? "no-replay"
                  : !p.replay.won
                    ? "replay-lost"
                    : p.replay.checkpointsMatched < p.replay.checkpointsTotal
                      ? "nondeterministic"
                      : p.control?.won !== false
                        ? "control-won"
                        : "failed";
  return `${p.verdict}:${why}`;
}

/** The last passed proof that has a route: what a re-check replays (kept even when a later re-check failed). */
function lastPassedRoute(wb: Workbench): ProofResult | undefined {
  const p = wb.passedProof;
  return p?.passed && p.route ? p : undefined;
}

function briefMisses(wb: Workbench): string[] {
  const out: string[] = [];
  if (approvedBrief(wb) === undefined) out.push("no brief is approved yet");
  const pending = wb.brief?.records.find((r) => r.status === "proposed");
  if (pending) out.push(`brief version ${pending.version} waits for the customer's approval`);
  return out;
}

function buildMiss(wb: Workbench, keys: GateKeys): string | null {
  const test = wb.build?.test;
  if (!test) return "the test build has not run yet";
  if (!atKey(test.key, keys.project)) {
    return "the test build is for other files than the project has now; it must run again";
  }
  if (!test.ok) {
    // Never a miss without its reason (Z-L1d): the first errors, where they are.
    const first = test.diagnostics
      .filter((d) => d.severity === "error")
      .slice(0, 3)
      .map(
        (d) =>
          `${d.file ?? "?"}${d.line !== undefined ? `:${d.line}` : ""} ${oneLine(d.message, 100)}`,
      );
    return `the test build has ${plural(test.counts.errors, "error")}${first.length > 0 ? `: ${first.join("; ")}` : ""}`;
  }
  return null;
}

function proofMiss(wb: Workbench, keys: GateKeys): string | null {
  const dist = distOf(wb, keys);
  const p = wb.proof;
  if (!p) return "no proof yet: a tester must win the game and the replay must reproduce it";
  if (!atKey(p.key, dist)) {
    return lastPassedRoute(wb)
      ? "the proof ran on an older build; the last passed route must be re-checked on this one"
      : "the proof ran on an older build; a tester must win this one";
  }
  if (p.passed) return null;
  const why = proofWhy(p);
  return p.recheckOf !== undefined
    ? `the re-check of route ${p.recheckOf} failed on this build (${why}); a tester must win it again`
    : `the latest proof did not pass on this build: ${why}`;
}

/** Why a proof did not pass, in words (Z-L1d: a gate miss always carries its reason). */
function proofWhy(p: ProofResult): string {
  if (p.verdict !== "won") return `the tester's verdict was ${p.verdict}`;
  if (!p.eligible) return "the tester's run used investigate moves (no win counts after one)";
  if (p.guards.wonAtFrame0) return "the game was already won at frame 0";
  if (p.guards.inputEvents < 1) return "the route has no input";
  if (p.guards.foreignActions > 0)
    return `the route used ${plural(p.guards.foreignActions, "action")} game.json doesn't define`;
  if (!p.guards.engineSeed) return "the route was not on the engine's seed";
  if (!p.replay) return "the replay did not run";
  if (!p.replay.won) return "the replay in a fresh window did not win";
  if (p.replay.checkpointsMatched < p.replay.checkpointsTotal) {
    return `the replay diverged (${p.replay.checkpointsMatched}/${p.replay.checkpointsTotal} checkpoints matched): the game is not deterministic`;
  }
  if (p.control?.won !== false)
    return "the no-input control run also won: the win check doesn't need the player";
  return "it failed";
}

function fuzzMisses(wb: Workbench, keys: GateKeys): string[] {
  const out: string[] = [];
  const f = wb.fuzz;
  if (!f) out.push("the fuzz has not run yet");
  else if (!atKey(f.key, distOf(wb, keys))) out.push("the fuzz ran on an older build");
  else if (!f.passed) {
    const first = [
      ...f.crashes
        .slice(0, 2)
        .map((c) => `crash at frame ${c.frame} (seed ${c.seed}): ${oneLine(c.message, 100)}`),
      ...f.stuck
        .slice(0, 2)
        .map((s) => `stuck at frame ${s.frame} (seed ${s.seed}): ${oneLine(s.reason, 100)}`),
    ];
    out.push(
      `the fuzz found ${plural(f.crashes.length, "crash", "crashes")} and ${plural(f.stuck.length, "stuck run")}${first.length > 0 ? `: ${first.join("; ")}` : ""}`,
    );
  }
  for (const x of openFuzzFindings(wb)) {
    out.push(`fuzz finding ${x.id} is neither fixed nor waived: ${oneLine(x.claim, 120)}`);
  }
  return out;
}

function canonStudioMiss(wb: Workbench, keys: GateKeys): string | null {
  const captured = wb.proof?.capturedText?.hash;
  if (captured === undefined || wb.strings?.capturedHash !== captured) {
    return "canon needs the text the proof replay captured; extracted strings alone can't pass";
  }
  if (!atKey(wb.strings?.key, keys.project)) {
    return "the strings were extracted from other files than the project has now";
  }
  const c = wb.canon;
  if (!c) return "canon has not run yet";
  if (!atKey(c.key, keys.canon)) return "the canon report is for other text than the game has now";
  const errors = c.report.errors;
  if (errors.length === 0) return null;
  const first = errors
    .slice(0, 3)
    .map((e) => `${e.issueId} ${e.code} @ ${e.path}: ${oneLine(e.message, 100)}`);
  return `canon found ${plural(errors.length, "error")} (${first.join("; ")}${errors.length > 3 ? "; …" : ""}); canon errors can't be waived, the text must be fixed`;
}

function inspectorStudioMiss(wb: Workbench, keys: GateKeys): string | null {
  const g = wb.gates.inspector;
  if (!g) return "the Inspector has not ruled yet";
  if (!atKey(g.key, keys.inspector)) {
    return "the Inspector ruled on another canon report than the current one; it must rule again";
  }
  if (g.passed) return null;
  const why = gateReasons(g.detail);
  return `the Inspector did not pass the game's text${why.length > 0 ? `: ${why.slice(0, 4).join("; ")}` : ""}`;
}

/** The reasons a gate's detail carries (`summary`, then `reasons`), one line each (Z-L1d). */
function gateReasons(detail: unknown): string[] {
  if (typeof detail !== "object" || detail === null) return [];
  const d = detail as { summary?: unknown; reasons?: unknown; noop?: unknown; stale?: unknown };
  const out: string[] = [];
  for (const v of [d.summary, d.noop, d.stale])
    if (typeof v === "string" && v !== "") out.push(oneLine(v, 300));
  if (Array.isArray(d.reasons)) {
    for (const r of d.reasons) if (typeof r === "string" && r !== "") out.push(oneLine(r, 200));
  }
  return out;
}

function criticStudioMisses(wb: Workbench, keys: GateKeys): string[] {
  if (wb.config.critics === "off") return [];
  const panel = wb.gates.critics;
  if (!panel) return ["the critic panel has not played the game yet"];
  const out: string[] = [];
  if (!atKey(panel.key, distOf(wb, keys))) out.push("the critic panel played an older build");
  const waived = waivedIds(wb);
  for (const f of openBlockers(wb)) {
    if (f.persona === FUZZ_PERSONA) continue; // the fuzz gate reports it
    out.push(
      f.category === "lore" && waived.has(f.id)
        ? `verified blocker ${f.id} is about lore, and lore findings can't be waived: fix it (${oneLine(f.claim, 120)})`
        : `verified blocker ${f.id} (${f.category}) is neither fixed nor waived: ${oneLine(f.claim, 120)}`,
    );
  }
  for (const f of unverifiedBlockers(wb)) {
    out.push(
      `blocker ${f.id} (${f.category}) could not be verified (the engine's play windows failed); it is re-checked: ${oneLine(f.claim, 120)}`,
    );
  }
  return out;
}

/**
 * Whether a `finish` can be accepted now (§2.4), in gate order: brief → build → proof → fuzz → canon → inspector →
 * critics. Every record must be at its current input key; unrelated writes (design.md, lore) move no key. An open
 * fuzz-win finding blocks like a verified critic blocker until fixed or waived; canon needs captured text. Nothing
 * the Director wrote (its note, a hint, a waiver) can relax canon, the Inspector or a lore finding.
 */
export function evaluateFinish(wb: Workbench, keys: GateKeys = {}): FinishVerdict {
  const missing: GateMiss[] = [];
  const add = (gate: GateId, reasons: readonly (string | null)[]): void => {
    for (const reason of reasons) if (reason !== null) missing.push({ gate, reason });
  };
  add("brief", briefMisses(wb));
  add("build", [buildMiss(wb, keys)]);
  add("proof", [proofMiss(wb, keys)]);
  add("fuzz", fuzzMisses(wb, keys));
  add("canon", [canonStudioMiss(wb, keys)]);
  add("inspector", [inspectorStudioMiss(wb, keys)]);
  add("critics", criticStudioMisses(wb, keys));
  return missing.length === 0 ? { ok: true } : { ok: false, missing };
}

/**
 * The checks the engine can schedule itself to move a studio `finish` forward, in gate order; each waits for what
 * it depends on, and nothing with a result at its current key runs again (a failure there needs new files, which
 * the Director routes):
 * - build run: no test build at the project key.
 * - proof: no proof at the dist key → a **re-check** run of the last passed route (replay + control, same seed;
 *   `proof.result { recheckOf }`) when one exists, else a tester order. Only a failed re-check orders a tester; a
 *   tester's own failed proof waits for the Director.
 * - fuzz run: the proof passed at the dist and no fuzz ran on it.
 * - strings run: the strings are for other files or another captured text (the passed proof must have captured).
 * - canon run: canon is not at the canon key.
 * - Inspector order: canon is clean at its key and the Inspector hasn't ruled on this report.
 * - critic order (panel not Off): the Inspector passed and the panel hasn't played this dist, or verified blockers
 *   are open and the panel last played another dist (a re-check by the blockers' own personas).
 */
export function studioMissingChecks(wb: Workbench, keys: GateKeys): StudioCheck[] {
  if (wb.status !== "running" || approvedBrief(wb) === undefined) return [];
  if (keys.project === undefined) return [];
  const test = wb.build?.test;
  if (!atKey(test?.key, keys.project)) {
    return [{ check: "build", via: "run", reason: "the test build is not for the current files" }];
  }
  if (!test?.ok) return [];
  const dist = distOf(wb, keys);
  const p = wb.proof;
  if (!atKey(p?.key, dist)) {
    const route = lastPassedRoute(wb)?.route;
    return [
      route
        ? {
            check: "proof",
            via: "run",
            reason: `re-check route ${route.id} on the new build (dist ${short(dist)})`,
            recheckOf: route.id,
          }
        : {
            check: "proof",
            via: "order",
            reason: "no route has passed yet: a tester must win the game",
          },
    ];
  }
  if (!p?.passed) {
    return p?.recheckOf !== undefined
      ? [
          {
            check: "proof",
            via: "order",
            reason: `the re-check of route ${p.recheckOf} failed on this build: a tester must win it again`,
          },
        ]
      : [];
  }
  if (!atKey(wb.fuzz?.key, dist)) {
    return [{ check: "fuzz", via: "run", reason: `the fuzz has not run on dist ${short(dist)}` }];
  }
  if (!wb.fuzz?.passed) return [];
  const captured = p.capturedText?.hash;
  if (captured === undefined) return [];
  if (!atKey(wb.strings?.key, keys.project) || wb.strings?.capturedHash !== captured) {
    return [
      {
        check: "strings",
        via: "run",
        reason: "the strings are not for the current files and text",
      },
    ];
  }
  if (keys.canon === undefined) return [];
  if (!atKey(wb.canon?.key, keys.canon)) {
    return [{ check: "canon", via: "run", reason: "canon has not run on the current text" }];
  }
  if ((wb.canon?.report.errors.length ?? 0) > 0) return [];
  const inspector = wb.gates.inspector;
  if (!atKey(inspector?.key, keys.inspector)) {
    return keys.inspector === undefined
      ? []
      : [
          {
            check: "inspector",
            via: "order",
            reason: inspector
              ? "the Inspector ruled on another canon report"
              : "the Inspector has not ruled yet",
          },
        ];
  }
  if (!inspector?.passed || wb.config.critics === "off") return [];
  const panel = wb.gates.critics;
  if (!panel) {
    return [{ check: "critics", via: "order", reason: "the critic panel has not played the game" }];
  }
  const unverified = unverifiedBlockers(wb);
  if (atKey(panel.key, dist)) {
    return unverified.length === 0
      ? []
      : [
          {
            check: "critics",
            via: "order",
            reason: `re-check ${list(unverified.map((f) => f.id))}: the engine could not verify them`,
            personas: [...new Set(unverified.map((f) => f.persona))].sort(),
          },
        ];
  }
  const open = [...openBlockers(wb).filter((f) => f.persona !== FUZZ_PERSONA), ...unverified];
  if (open.length > 0) {
    return [
      {
        check: "critics",
        via: "order",
        reason: `re-check ${list(open.map((f) => f.id))} on the new build`,
        personas: [...new Set(open.map((f) => f.persona))].sort(),
      },
    ];
  }
  return [{ check: "critics", via: "order", reason: "the critic panel played an older build" }];
}
