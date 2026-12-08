/**
 * The engine-owned checks layer (WO11.B2b5, spec §4.4; WO12.B7a, Phase N §2.4/§2.6, W+T A3): given the workbench
 * after an accepted commit, the `BurrowAction`s the engine takes itself. Deterministic: the clock and the build
 * checks (`BuildChecks`) are injected, it journals nothing and never mutates its input. Engine-origin orders go to a
 * live bot of the type, or one the engine hires (`bot.spawn`); none while an order of that type is live.
 * - `afterOrder(wb, orderId, changed)` (the order's commit is already reduced into `wb`): a completed Inspector
 *   order → `gate.result` inspector at the inspector key (a noop is never a pass); a completed critic order whose
 *   report is the panel outcome (`CriticsOutcome`, Q2) → `critics.result`; when `changed` touches a project
 *   input (`src/ assets/ sounds/ game.json`) and the test build isn't at the project key → `buildCheck("test")` →
 *   `build.result`, and its error diagnostics bounce to each file's last writer (`bounceDiagnostics`); a clean new
 *   build then re-checks the last passed route at once (`replayProof` → `proof.result { recheckOf }`). Every
 *   completed tester order → `proof.result { testerOrder }` (`testerProof`; without it an unproven, not-passed
 *   result at the dist key) (WO12.B10).
 * - **The engine drives the checks (Z-L1b; R/Q plan D33: "the engine orders the Builder, testers, Inspector and
 *   critics … the Director doesn't").** `drive(wb)`, which the order loop calls after every settled order: once no
 *   maker order is live and the test build is clean at the current files, the same check pipeline as a refused
 *   finish (`driveChecks`): the tester order for the first proof, the re-check, fuzz, strings, canon, the Inspector
 *   order, the critic panel — one step at a time, each completion driving the next. Before, only a Director finish
 *   attempt started them, and a Director that waited for the engine (as its prompt told it) stalled the build.
 * - `onFinishRefused` runs `studioMissingChecks` at fresh keys after every run: build; the re-check of the last
 *   passed route (`replayProof` → `proof.result { recheckOf }`) or, only after a failed re-check, a tester order;
 *   `fuzz`; `extractStrings` paired with the proof's captured text; `canon(strings, captured)` (canon requires the
 *   captured entries: without them it doesn't run); the Inspector order (`composeStudioInspectorBrief`); the critics.
 *   A missing optional check function means that check never runs here. With `missing` given, only checks for those
 *   gates are scheduled.
 */
import {
  type BotId,
  type BuildMode,
  type BuildResult,
  CriticPanel,
  type Diagnostic,
  FindingRecord,
  type FuzzResult,
  foldKey,
  globCovers,
  type MakerBotType,
  MODULE_OWNERS,
  type OrderId,
  type ProjectPath,
  type ProofResult,
  type RouteId,
  Sha256,
  type StringsReport,
  type TextEntry,
} from "@ce/contracts";
import { z } from "zod";
import type { CanonV2Issue, CanonV2Report } from "../checks/canon-v2";
import { MAX_BOUNCES_PER_WORK } from "./constants";
import {
  fuzzFindingSeeds,
  type GateKeys,
  type GateMiss,
  openFuzzFindings,
  type StudioCheck,
  studioMissingChecks,
} from "./gates";
import { isTerminal, workKey } from "./order-machine";
import { GATE_LOOP_ASK, reduce } from "./state";
import type { BotRecord, BurrowAction, Clock, OrderRecord, TesterReport, Workbench } from "./types";

export interface ChecksRunnerDeps {
  /** Stamps `queuedAt` on engine orders. */
  clock: Pick<Clock, "now">;
  /** The injected build checks (A3); without them no check runs here. */
  build?: BuildChecks;
}

export interface ChecksRunner {
  /** After an order's commit (already reduced into `wb`), `changed` = the paths it wrote. */
  afterOrder(
    wb: Workbench,
    orderId: OrderId,
    changed: readonly ProjectPath[],
  ): Promise<BurrowAction[]>;
  onFinishRefused(
    wb: Workbench,
    missing?: readonly GateMiss[],
    directorHint?: string,
  ): Promise<BurrowAction[]>;
  /** The engine's own next check, once no maker order is live (Z-L1b); the loop calls it after every settled order. */
  drive?(wb: Workbench): Promise<BurrowAction[]>;
}

/** Where escalations go when no live Director bot is on the workbench. */
const DIRECTOR = "director";
const TASK_MAX = 1200;

const clip = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

// ── Engine orders and bots ──────────────────────────────────────────────────────────────────────

const LIVE_STATES = (o: OrderRecord) => !isTerminal(o.state);

/** The roles whose orders are the engine's checks (D33); every other role makes the game. @public */
export const CHECK_ROLES: ReadonlySet<string> = new Set(["tester", "inspector", "critic"]);

/** A maker order (anything but a check) is still queued, admitted or running: the files may still change. */
const makersLive = (wb: Workbench): boolean =>
  Object.values(wb.orders).some((o) => !CHECK_ROLES.has(o.botType) && LIVE_STATES(o));

/**
 * An engine order for `check` (the tester, Inspector or critic order of a studio check) was already made on the
 * current test dist, in any state (Z-L1b): the engine's own drive orders each at most once per build.
 */
export function checkOrderedAtDist(wb: Workbench, check: string): boolean {
  const tag = wb.build?.test?.dist?.key.slice(0, 8) ?? "build";
  const base =
    check === "proof"
      ? `test-${tag}`
      : check === "inspector"
        ? `inspect-${tag}`
        : `critique-${tag}`;
  return Object.values(wb.orders).some((o) => o.origin === "engine" && o.id.startsWith(base));
}

/** Consecutive test dists one gate may fail on before the engine asks the customer (Z-L1d). */
export const GATE_LOOP_DISTS = 3;

const GATE_NAMES: Readonly<Record<string, string>> = {
  inspector: "The Inspector failed the game's text",
  canon: "Canon found errors in the game's text",
  proof: "The proof did not pass",
};

/**
 * The loop guard (Z-L1d): when one gate failed on `GATE_LOOP_DISTS` consecutive builds, the engine stops the crew paying
 * for rewrites and asks the customer — a question round (the needs-you card), which also holds the Director until it
 * is answered. Once per streak; none while a round is open or before a brief is approved.
 */
export function gateLoopRound(wb: Workbench): BurrowAction | undefined {
  const s = wb.gateStreak;
  if (!s || s.asked || s.dists.length < GATE_LOOP_DISTS) return undefined;
  if (wb.brief?.approved === undefined) return undefined;
  const rounds = wb.questions?.rounds ?? [];
  if (rounds.some((r) => r.answers === undefined)) return undefined;
  const n = rounds.reduce((m, r) => Math.max(m, r.n), 0) + 1;
  const what = GATE_NAMES[s.gate] ?? `The ${s.gate} check failed`;
  return {
    t: "questions.ask",
    round: {
      n,
      questions: [
        {
          id: `${GATE_LOOP_ASK}${n}`,
          text: oneLine(
            `${what} on ${s.dists.length} builds in a row, and the crew's fixes didn't change that. Last reason: ${s.reason}. What should the crew do?`,
            500,
          ),
          topic: "other",
          kind: "free",
          options: [
            {
              value: "simplify",
              label: "Simplify it",
              explain: "Drop the part that keeps failing (for text: no claims about the world).",
            },
            {
              value: "keep-trying",
              label: "Try once more",
              explain: "One more fix with a different approach.",
            },
            {
              value: "stop",
              label: "Stop here",
              explain: "Stop the build; nothing more is spent.",
            },
          ],
          multi: null,
          allowText: true,
          allowYouDecide: true,
          recommended: "simplify",
        },
      ],
    },
  };
}

/**
 * The makers are done (Z-L1b): a design exists, every one of its modules has a file a bot wrote (the seeded starter
 * doesn't count), and no maker order is live. Only then does the engine start its checks by itself.
 */
export function makersDone(wb: Workbench): boolean {
  const design = wb.design;
  if (!design || makersLive(wb)) return false;
  const botFiles = Object.values(wb.files ?? {}).filter(
    (f) => !f.deleted && f.by !== "engine" && f.by !== "customer",
  );
  return design.modules.every((m) =>
    botFiles.some((f) =>
      m.paths.some((g) => {
        try {
          return globCovers(g, f.path);
        } catch {
          return false;
        }
      }),
    ),
  );
}

/** A fresh order id from `base` (lowercase, dashes, ≤ 64 chars), suffixed until it is unused. */
function freshId(wb: Workbench, base: string, taken: ReadonlySet<string> = new Set()): OrderId {
  const root = base
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 56);
  let id = root;
  for (let k = 2; wb.orders[id] || taken.has(id); k++) id = `${root}-${k}`;
  return id;
}

const BOT_NAMES: Partial<Record<MakerBotType, string>> = {
  inspector: "Inspector",
  critic: "Critic",
};

/** The live bots of `type` (by id), or one the engine hires (`spawn`) when there is none. */
function botsOf(wb: Workbench, type: MakerBotType): { bots: BotRecord[]; spawn?: BotRecord } {
  const live = Object.values(wb.bots)
    .filter((b) => b.alive && b.type === type)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (live.length > 0) return { bots: live };
  const names = new Set(
    Object.values(wb.bots)
      .filter((b) => b.alive)
      .map((b) => b.name.trim().toLowerCase()),
  );
  const base = BOT_NAMES[type] ?? type;
  let name = base;
  for (let k = 2; names.has(name.toLowerCase()); k++) name = `${base} ${k}`;
  let n = 1;
  while (wb.bots[`${type}-${n}`]) n++;
  const bot: BotRecord = {
    id: `${type}-${n}`,
    type,
    name,
    lead: false,
    variant: 0,
    alive: true,
    ordersIssued: 0,
  };
  return { bots: [bot], spawn: bot };
}

function directorId(wb: Workbench): BotId {
  const d = Object.values(wb.bots)
    .filter((b) => b.alive && b.type === "director")
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
  return d?.id ?? DIRECTOR;
}

// ── Studio checks (WO12.B7a, Phase N §2.4, §2.6, Phase W+T A3) ──────────────────────────────────

/**
 * The studio build's deterministic checks, injected (A3; T13/T15/T16 implement them, Phase R binds them). The keys
 * hash files, the dist and the dataset with `node:crypto`, so they are computed here, outside the pure gates.
 * `replayProof`, `fuzz` and `capturedText` are optional: a check whose function is missing never runs here.
 * @public
 */
export interface BuildChecks {
  buildCheck(mode: BuildMode): Promise<BuildResult>;
  extractStrings(): Promise<StringsReport>;
  /** Canon over the extracted strings and the text the proof replay captured (canon-strings: never without it). */
  canon(s: StringsReport, captured: readonly TextEntry[]): CanonV2Report;
  /** The project's current input keys (§2.4). */
  keys(wb: Workbench): Promise<GateKeys>;
  /** Replays a passed route on the current test dist (replay + control, same seed); the result carries `recheckOf`. */
  replayProof?(route: ProvenRoute, recheckOf: RouteId): Promise<ProofResult>;
  /**
   * Random play on the current test dist; `replay` = the seeds of open fuzz-win findings, run again first (a run's
   * inputs follow from its seed) so a fix can be shown on them.
   */
  fuzz?(replay?: readonly number[]): Promise<FuzzResult>;
  /** The entries of a proof replay's captured text, by its hash (absent when the store lost them). */
  capturedText?(hash: Sha256): Promise<readonly TextEntry[] | undefined>;
  /**
   * The proof of a completed tester order (WO12.B10; Phase Q implements it): the route the play server recorded for
   * the order, replayed with its control run on the current test dist. Absent → every tester completion records an
   * unproven result (no route, not eligible, not passed) at the dist key.
   */
  testerProof?(order: OrderRecord, report: TesterReport | undefined): Promise<ProofResult>;
}

/**
 * A critic order's report when the panel ran (Q2, C30): engine-made by the critic runner (never the model's own text),
 * journaled after the order completes as `critics.result`. A report of another shape records nothing.
 */
export const CriticsOutcome = z.strictObject({
  panel: CriticPanel,
  key: Sha256,
  personas: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)).max(7),
  findings: z.array(FindingRecord).max(64),
});
export type CriticsOutcome = z.infer<typeof CriticsOutcome>;

/** The `critics.result` of a completed critic order, or nothing when its report is not a panel outcome. */
function criticsResultOf(o: OrderRecord): BurrowAction[] {
  const r = CriticsOutcome.safeParse(o.report);
  if (!r.success) return [];
  return [
    {
      t: "critics.result",
      key: r.data.key,
      panel: r.data.panel,
      findings: r.data.findings,
      personas: r.data.personas,
    },
  ];
}

/** The route of a passed proof, as a re-check replays it. @public */
export type ProvenRoute = NonNullable<ProofResult["route"]>;

/** Paths whose change moves the project key (§2.4): a write anywhere else needs no build. */
const PROJECT_INPUTS = ["src/**", "assets/**", "sounds/**", "game.json"];
const isProjectInput = (p: string): boolean =>
  PROJECT_INPUTS.some((g) => {
    try {
      return globCovers(g, p);
    } catch {
      return false;
    }
  });

/** The most diagnostics one bounce quotes. */
const BOUNCE_LINES = 20;

const diagLine = (d: Diagnostic): string => {
  const at =
    d.file === undefined
      ? ""
      : `${d.file}${d.line !== undefined ? `:${d.line}${d.col !== undefined ? `:${d.col}` : ""}` : ""} `;
  const tag = d.rule ?? d.code;
  return `- ${at}[${d.source}${tag !== undefined ? ` ${tag}` : ""}] ${oneLine(d.message, 300)}`;
};

const oneLine = (s: string, n: number): string => clip(s.replace(/\s+/g, " ").trim(), n);

const MODULE_ROLES: ReadonlySet<string> = new Set(MODULE_OWNERS);

/** An engine-origin order (leases resolved at admission). */
function studioEngineOrder(
  wb: Workbench,
  id: OrderId,
  bot: { id: BotId; type: MakerBotType },
  task: string,
  now: number,
  w: { module?: string; writes?: string[] } = {},
): OrderRecord {
  return {
    id,
    spec: {
      id,
      to: bot.id,
      task: clip(task, TASK_MAX),
      ...(w.module !== undefined ? { module: w.module } : {}),
      ...(w.writes !== undefined ? { writes: w.writes } : {}),
    },
    botId: bot.id,
    botType: bot.type,
    origin: "engine",
    state: "queued",
    attempt: 0,
    createdSeq: wb.seq + 1,
    queuedAt: now,
    costUsd: 0,
    prefixKey: bot.type,
    ...(w.module !== undefined ? { module: w.module } : {}),
  };
}

/** Earlier engine bounces to a bot about orders on work key `key` (escalations to the Director don't count). */
function bouncesOnWork(wb: Workbench, key: string, director: BotId): number {
  return wb.messages.filter((m) => {
    if (m.from !== "engine" || m.kind !== "bounce" || m.to === director) return false;
    const o = m.orderId === undefined ? undefined : wb.orders[m.orderId];
    return o !== undefined && workKey(wb, o) === key;
  }).length;
}

/**
 * The error diagnostics of a failed build, bounced to each file's last writer (§2.6): one `bounce` message per
 * writing order with its errors verbatim, plus an engine-origin fix order to that bot on the same work (its module;
 * the Builder: the diagnosed files) — unless the work already failed or bounced `MAX_BOUNCES_PER_WORK` times, a live
 * order already works it, or the writer is the engine, the customer, unknown or retired: then one escalation to the
 * Director. Errors without a file, or in a file no order wrote, go to the Director too.
 */
function bounceDiagnostics(wb: Workbench, result: BuildResult, now: number): BurrowAction[] {
  const errors = result.diagnostics.filter((d) => d.severity === "error");
  if (errors.length === 0) return [];
  const director = directorId(wb);
  const byWriter = new Map<string, Diagnostic[]>();
  const orphans: Diagnostic[] = [];
  for (const d of errors) {
    const by = d.file === undefined ? undefined : wb.files?.[foldKey(d.file)]?.by;
    const writer = by === undefined ? undefined : wb.orders[by];
    if (!writer) orphans.push(d);
    else byWriter.set(writer.id, [...(byWriter.get(writer.id) ?? []), d]);
  }
  const out: BurrowAction[] = [];
  const escalate = (why: string, ds: readonly Diagnostic[], orderId?: OrderId) =>
    out.push({
      t: "message",
      msg: {
        from: "engine",
        to: director,
        kind: "bounce",
        text: clip(
          [`Escalation: ${why}`, ...ds.slice(0, BOUNCE_LINES).map(diagLine)].join("\n"),
          2000,
        ),
        ...(orderId !== undefined ? { orderId } : {}),
      },
    });
  const taken = new Set<string>();
  let cur = wb;
  for (const [writerId, ds] of [...byWriter.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const writer = wb.orders[writerId] as OrderRecord;
    const bot = wb.bots[writer.botId];
    const key = workKey(wb, writer);
    const body = [
      `The test build failed with ${plural(ds.length, "error")} in files you wrote (order ${writer.id}):`,
      ...ds.slice(0, BOUNCE_LINES).map(diagLine),
      ...(ds.length > BOUNCE_LINES ? [`- … and ${ds.length - BOUNCE_LINES} more`] : []),
    ].join("\n");
    const used =
      key === undefined ? 0 : bouncesOnWork(wb, key, director) + (wb.failuresByWork?.[key] ?? 0);
    const canFix = MODULE_ROLES.has(writer.botType)
      ? writer.module !== undefined
      : writer.botType === "builder";
    const why =
      key === undefined || !canFix
        ? `the build errors in files of order ${writer.id} (${writer.botType}) have no work the engine can re-order.`
        : used >= MAX_BOUNCES_PER_WORK
          ? `work ${key} has been bounced or failed ${used} times (limit ${MAX_BOUNCES_PER_WORK}); the engine won't bounce it again. Re-plan it.`
          : !bot || bot.type === "director"
            ? `the writer of order ${writer.id} is unknown, so the engine can't bounce it.`
            : !bot.alive
              ? `${bot.id}, who wrote these files, is retired, so the engine can't bounce it.`
              : undefined;
    if (why !== undefined || !bot || key === undefined) {
      escalate(why ?? "", ds, writer.id);
      continue;
    }
    out.push({
      t: "message",
      msg: {
        from: "engine",
        to: bot.id,
        kind: "bounce",
        text: clip(body, 2000),
        orderId: writer.id,
      },
    });
    const live = Object.values(cur.orders).some(
      (o) => !isTerminal(o.state) && o.attachedTo === undefined && workKey(cur, o) === key,
    );
    if (live) continue; // the live order on this work gets the message; no second order
    const n = used + 1;
    const id = freshId(cur, `fix-${writer.module ?? "build"}-${n}`, taken);
    taken.add(id);
    const files = [...new Set(ds.flatMap((d) => (d.file === undefined ? [] : [d.file])))];
    const order = studioEngineOrder(
      cur,
      id,
      { id: bot.id, type: writer.botType },
      `Fix the test build (bounce ${n} of ${MAX_BOUNCES_PER_WORK}): correct exactly these errors and keep everything else.\n${body}`,
      now,
      writer.botType === "builder" ? { writes: files } : { module: writer.module as string },
    );
    out.push({ t: "order.create", order });
    cur = { ...cur, orders: { ...cur.orders, [id]: order } };
  }
  if (orphans.length > 0) {
    escalate(
      "the test build has errors in no file a bot wrote; route them (the Builder, or the template).",
      orphans,
    );
  }
  return out;
}

const SUMMARY_MAX = 400;

/**
 * The Inspector's brief in a studio build: the canon report's warnings to rule on by issue id, its errors for
 * context (not waivable), and the Director's non-binding hint. @public (B10 / Phase R may show it)
 */
export function composeStudioInspectorBrief(wb: Workbench, directorHint?: string): string {
  const out = [
    `# Inspector brief (composed by the engine) for build ${wb.buildId}`,
    "",
    "Rule on the game's text against the dataset. Adjudicate every canon warning below by its issue id: uphold",
    "it (it must be fixed) or dismiss it, with a reason. Canon errors are not yours to rule on.",
  ];
  const c = wb.canon;
  if (!c) out.push("", "Canon has not run yet.");
  else {
    const line = (i: CanonV2Issue) =>
      `- ${i.issueId} [${i.code}] @ ${i.path}: ${oneLine(i.message, 300)} (slugs: ${i.slugs.join(", ") || "-"})`;
    out.push("", `## Warnings to adjudicate (${c.report.warnings.length})`);
    out.push(...(c.report.warnings.length > 0 ? c.report.warnings.map(line) : ["(none)"]));
    out.push("", `## Errors (${c.report.errors.length}; no waiver, listed for context)`);
    out.push(...(c.report.errors.length > 0 ? c.report.errors.map(line) : ["(none)"]));
  }
  const hint = directorHint === undefined ? "" : oneLine(directorHint, SUMMARY_MAX);
  if (hint !== "") {
    out.push("", "## Director's hint (non-binding)", `> ${hint}`);
  }
  return out.join("\n");
}

/**
 * The Inspector's ruling as a gate record (§2.4: keyed by the canon report it ruled on). A noop has no verdict and
 * is never a pass; nor is a report without `verdict: "pass"`; nor a ruling on a report older than the current one
 * (a `canon.result` that arrived after the order was created: the ruling was on other text).
 */
/**
 * The Inspector's gate (Z-L1d). Spec (burrow design §canon): contradictions are canon errors (their own gate);
 * unknown-but-plausible items are warnings the Inspector adjudicates. So the gate fails on an UPHELD warning, and an
 * unconfirmed claim (no contradiction, only no evidence) is reported as a warning that doesn't block. A "fail" verdict
 * with nothing upheld does not block either; its summary and claims still reach the Director. A noop or a ruling on
 * an older canon report is never a pass. The detail carries the summary, the upheld rulings, the claims with file:line
 * and the asks, so a failing gate never reaches the Director without its reasons.
 */
function inspectorGate(wb: Workbench, o: OrderRecord, keys: GateKeys): BurrowAction {
  const r = (o.noop === undefined ? o.report : undefined) as
    | {
        verdict?: unknown;
        summary?: unknown;
        asks?: unknown;
        claims?: {
          subject: string;
          relation: string;
          object: string;
          at?: { path?: string; line?: number; frame?: number };
        }[];
        rulings?: { issueId: string; ruling: string; reason: string; route?: string }[];
      }
    | undefined;
  const verdict = r?.verdict;
  const canonSeq = wb.canon?.seq;
  const stale = canonSeq !== undefined && canonSeq > o.createdSeq;
  const upheld = (r?.rulings ?? []).filter((x) => x.ruling === "uphold");
  const ruled = verdict === "pass" || verdict === "fail";
  const passed = ruled && upheld.length === 0 && !stale && wb.canon !== undefined;
  const where = (a: { path?: string; line?: number; frame?: number } | undefined) =>
    a?.path !== undefined
      ? `${a.path}${a.line !== undefined ? `:${a.line}` : ""}`
      : a?.frame !== undefined
        ? `frame ${a.frame}`
        : "?";
  const reasons = [
    ...upheld.map(
      (x) => `upheld ${x.issueId}: ${oneLine(x.reason, 160)}${x.route ? ` (fix: ${x.route})` : ""}`,
    ),
    ...(r?.claims ?? [])
      .slice(0, 8)
      .map((c) => `claim ${c.subject} ${c.relation} ${c.object} at ${where(c.at)}`),
    ...(Array.isArray(r?.asks) ? r.asks : [])
      .filter((a): a is string => typeof a === "string")
      .slice(0, 3)
      .map((a) => `ask: ${oneLine(a, 200)}`),
    ...(verdict === "fail" && upheld.length === 0
      ? ["the Inspector said fail but upheld no warning: its notes are warnings, not a blocker"]
      : []),
  ];
  return {
    t: "gate.result",
    gate: "inspector",
    atVersion: wb.version,
    passed,
    detail: {
      verdict: typeof verdict === "string" ? verdict : "none",
      ...(typeof r?.summary === "string" ? { summary: oneLine(r.summary, 400) } : {}),
      ...(reasons.length > 0 ? { reasons } : {}),
      ...(o.noop !== undefined ? { noop: oneLine(o.noop, 200) } : {}),
      ...(stale ? { stale: "canon re-ran on new text after this Inspector was ordered" } : {}),
    },
    ...(keys.inspector !== undefined ? { key: keys.inspector } : {}),
  };
}

/** The Inspector's ruling for the Director, in words: pass or fail, the summary, every reason with file:line. */
function inspectorMessage(wb: Workbench, o: OrderRecord, gate: BurrowAction): BurrowAction {
  const g = gate as Extract<BurrowAction, { t: "gate.result" }>;
  const d = (g.detail ?? {}) as {
    summary?: string;
    reasons?: string[];
    noop?: string;
    stale?: string;
  };
  const lines = [
    `Inspector ruling (${o.id}): ${g.passed ? "PASS" : "FAIL"}${d.summary ? ` — ${d.summary}` : ""}`,
    ...(d.reasons ?? []).map((r) => `- ${r}`),
    ...(d.noop ? [`- noop: ${d.noop}`] : []),
    ...(d.stale ? [`- ${d.stale}`] : []),
  ];
  return {
    t: "message",
    msg: {
      from: "engine",
      to: directorId(wb),
      kind: "result",
      text: clip(lines.join("\n"), 2000),
      orderId: o.id,
    },
  };
}

// ── The runner ──────────────────────────────────────────────────────────────────────────────────

const reduceAll = (wb: Workbench, actions: readonly BurrowAction[]): Workbench =>
  actions.reduce((cur, a) => reduce(cur, a).wb, wb);

export function createChecksRunner(deps: ChecksRunnerDeps): ChecksRunner {
  const { build } = deps;

  // ── studio (WO12.B7a) ──

  /** The test build and its bounces; nothing when the build checks aren't injected. */
  async function runBuild(wb: Workbench, now: number): Promise<BurrowAction[]> {
    if (!build) return [];
    const result = await build.buildCheck("test");
    const out: BurrowAction[] = [{ t: "build.result", result }];
    const after = reduceAll(wb, out);
    return [...out, ...bounceDiagnostics(after, result, now)];
  }

  /** Every tester completion records a proof (§2.4): the injected one, else an unproven result at the dist. */
  async function testerProofOf(
    wb: Workbench,
    o: OrderRecord,
    keys: GateKeys,
  ): Promise<BurrowAction[]> {
    if (!build) return [];
    const report = wb.testerReports?.[o.id];
    if (build.testerProof) {
      const result = await build.testerProof(o, report);
      return [{ t: "proof.result", result: { ...result, testerOrder: o.id } }];
    }
    const key = keys.dist ?? wb.build?.test?.dist?.key;
    if (key === undefined) return [];
    const unproven: ProofResult = {
      key,
      testerOrder: o.id,
      verdict: report?.verdict ?? "stuck",
      eligible: false,
      guards: { wonAtFrame0: false, inputEvents: 0, foreignActions: 0, engineSeed: false },
      passed: false,
    };
    return [{ t: "proof.result", result: unproven }];
  }

  /**
   * A new clean test build re-checks the last passed route at once (§2.4: before any new tester): replay + control on
   * the new dist → `proof.result { recheckOf }`. Nothing when no route has passed, or the proof is already at the dist.
   */
  async function recheckAfterBuild(wb: Workbench): Promise<BurrowAction[]> {
    const route = wb.passedProof?.route;
    if (!build?.replayProof || !route || !wb.build?.test?.ok) return [];
    const keys = await build.keys(wb);
    const checks = studioMissingChecks(wb, keys);
    const c = checks.find((x) => x.check === "proof" && x.via === "run");
    if (c?.recheckOf === undefined) return [];
    const result = await build.replayProof(route, c.recheckOf);
    return [{ t: "proof.result", result: { ...result, recheckOf: c.recheckOf } }];
  }

  async function afterOrder(
    wb: Workbench,
    orderId: OrderId,
    changed: readonly ProjectPath[],
  ): Promise<BurrowAction[]> {
    if (wb.status !== "running" || !build) return [];
    const o = wb.orders[orderId];
    if (!o) return [];
    const now = deps.clock.now();
    const keys = await build.keys(wb);
    const out: BurrowAction[] = [];
    if (o.botType === "inspector" && o.state === "completed") {
      const gate = inspectorGate(wb, o, keys);
      out.push(gate);
      // The ruling with its reasons reaches the Director as a message too (Z-L1d): the delta and the events carry it.
      out.push(inspectorMessage(wb, o, gate));
    }
    if (o.botType === "tester" && o.state === "completed") {
      out.push(...(await testerProofOf(wb, o, keys)));
    }
    if (o.botType === "critic" && o.state === "completed") out.push(...criticsResultOf(o));
    const stale = keys.project === undefined || wb.build?.test?.key !== keys.project;
    if (stale && changed.some(isProjectInput)) {
      const built = await runBuild(reduceAll(wb, out), now);
      out.push(...built);
      if (built.some((a) => a.t === "build.result")) {
        out.push(...(await recheckAfterBuild(reduceAll(wb, out))));
      }
    }
    return out;
  }

  /**
   * The engine drives its checks (Z-L1b): once no maker order is live, whatever check is next at the current files
   * (nothing while makers work, or before an approved brief, or while the test build is not clean).
   */
  async function drive(wb: Workbench): Promise<BurrowAction[]> {
    const loop = gateLoopRound(wb);
    if (loop) return [loop];
    return makersDone(wb) ? driveChecks(wb, undefined, undefined, true) : [];
  }

  /** One live bot of `type` gets an engine order (none while an order of that type is live). */
  function orderOne(
    wb: Workbench,
    type: MakerBotType,
    base: string,
    task: string,
    now: number,
  ): BurrowAction[] {
    if (Object.values(wb.orders).some((x) => x.botType === type && LIVE_STATES(x))) return [];
    const { bots, spawn } = botsOf(wb, type);
    const bot = bots[0] as BotRecord;
    return [
      ...(spawn ? [{ t: "bot.spawn", bot: spawn } as const] : []),
      {
        t: "order.create",
        order: studioEngineOrder(wb, freshId(wb, base), { id: bot.id, type }, task, now),
      },
    ];
  }

  async function runStudioCheck(
    wb: Workbench,
    c: StudioCheck,
    keys: GateKeys,
    now: number,
  ): Promise<BurrowAction[]> {
    if (!build) return [];
    switch (c.check) {
      case "build":
        return runBuild(wb, now);
      case "proof": {
        const route = wb.passedProof?.route;
        if (!build.replayProof || !route || c.recheckOf === undefined) return [];
        const result = await build.replayProof(route, c.recheckOf);
        return [{ t: "proof.result", result: { ...result, recheckOf: c.recheckOf } }];
      }
      case "fuzz": {
        if (!build.fuzz) return [];
        // The seeds of open fuzz-win findings run again: only they can show the win is fixed (Q2).
        const replayed = [...new Set(openFuzzFindings(wb).flatMap(fuzzFindingSeeds))].sort(
          (a, b) => a - b,
        );
        const result = await build.fuzz(replayed);
        return [{ t: "fuzz.result", result, ...(replayed.length > 0 ? { replayed } : {}) }];
      }
      case "strings": {
        const capturedHash = wb.proof?.capturedText?.hash;
        if (capturedHash === undefined) return [];
        return [{ t: "strings.result", report: await build.extractStrings(), capturedHash }];
      }
      case "canon": {
        // Canon needs the captured text itself: without it (or the store lost it) canon can't run here.
        const hash = wb.strings?.capturedHash;
        const captured =
          hash === undefined || !build.capturedText ? undefined : await build.capturedText(hash);
        if (!wb.strings || captured === undefined) return [];
        const report = build.canon(wb.strings.extracted, captured);
        return [
          {
            t: "canon.result",
            atVersion: wb.version,
            ...(keys.canon !== undefined ? { key: keys.canon } : {}),
            report,
          },
        ];
      }
      default:
        return [];
    }
  }

  function orderStudioCheck(
    wb: Workbench,
    c: StudioCheck,
    hint: string | undefined,
    now: number,
  ): BurrowAction[] {
    const tag = wb.build?.test?.dist?.key.slice(0, 8) ?? "build";
    if (c.check === "proof") {
      return orderOne(
        wb,
        "tester",
        `test-${tag}`,
        `Play the test build and win it: record a route the engine can replay (${c.reason}).`,
        now,
      );
    }
    if (c.check === "inspector") {
      return orderOne(
        wb,
        "inspector",
        `inspect-${tag}`,
        composeStudioInspectorBrief(wb, hint),
        now,
      );
    }
    if (c.check !== "critics") return [];
    if (Object.values(wb.orders).some((x) => x.botType === "critic" && LIVE_STATES(x))) return [];
    // One order runs the whole panel (Q2: the critic runner plays its personas, verifies, votes).
    const { bots, spawn } = botsOf(wb, "critic");
    const bot = bots[0] as BotRecord;
    const personas = c.personas?.length
      ? ` Re-check the findings of: ${c.personas.join(", ")}.`
      : "";
    const task = `Play the game and file your findings (${c.reason}).${personas}`;
    return [
      ...(spawn ? [{ t: "bot.spawn", bot: spawn } as const] : []),
      {
        t: "order.create",
        order: studioEngineOrder(
          wb,
          freshId(wb, `critique-${tag}-${bot.id}`),
          { id: bot.id, type: "critic" },
          task,
          now,
        ),
      },
    ];
  }

  /** `studioMissingChecks` at fresh keys after every run, until nothing new runs (a refused finish's safety net). */
  function onFinishRefused(
    wb: Workbench,
    missing?: readonly GateMiss[],
    hint?: string,
  ): Promise<BurrowAction[]> {
    return driveChecks(wb, missing, hint);
  }

  /**
   * The check pipeline: `studioMissingChecks` at fresh keys after every run (a run check reduces and re-plans), the
   * order checks (tester, Inspector, critics) ordered once each, until nothing new runs. With `missing`, only those
   * gates' checks.
   */
  async function driveChecks(
    wb: Workbench,
    missing?: readonly GateMiss[],
    hint?: string,
    /**
     * The engine's own drive (Z-L1b): each check order at most once per build (dist): a check order that already ran
     * there and left its gate unmet is the Director's to route, never re-ordered in a loop.
     */
    oncePerDist = false,
  ): Promise<BurrowAction[]> {
    if (wb.status !== "running" || !build) return [];
    const allowed = missing ? new Set<string>(missing.map((m) => m.gate)) : undefined;
    const now = deps.clock.now();
    const out: BurrowAction[] = [];
    const done = new Set<string>();
    let cur = wb;
    for (let progressed = true; progressed; ) {
      progressed = false;
      const keys = await build.keys(cur);
      for (const c of studioMissingChecks(cur, keys)) {
        const gate = c.check === "strings" ? "canon" : c.check;
        if (allowed && !allowed.has(gate)) continue;
        const key = `${c.check}/${c.via}@${JSON.stringify(keys)}`;
        if (done.has(key)) continue;
        done.add(key);
        if (oncePerDist && c.via === "order" && checkOrderedAtDist(cur, c.check)) continue;
        const acts =
          c.via === "run"
            ? await runStudioCheck(cur, c, keys, now)
            : orderStudioCheck(cur, c, hint, now);
        if (acts.length === 0) continue;
        out.push(...acts);
        cur = reduceAll(cur, acts);
        if (c.via === "run") {
          progressed = true;
          break; // re-plan at fresh keys: the next check depends on this result
        }
      }
    }
    return out;
  }

  return { afterOrder, onFinishRefused, drive };
}
