/**
 * The Director's per-turn context (design spec §4.2 "Director memory", WO11.B2b2). Every turn is a fresh
 * run, so the summary is a pure function of the workbench in a fixed order that caches:
 *
 *   static  rules + world map. Byte-identical for the same inputs: the cached prefix.
 *   ledger  request, answers, game digest, order table, open issues, budgets left.
 *   delta   what happened since the last turn the Director saw (`sinceSeq`).
 *
 * No timestamps, no random ids and no wall-clock values go in, so the same workbench always renders the
 * same text. Pure: no `node:*`, no timers.
 *
 * Studio (R2): the request is followed by `remix: yes|no`, then `=== ANSWERS ===` (every question round with the
 * customer's answers, bounded) and `=== BRIEF ===` (every field of the approved brief and who decided it); the design
 * line names each module's `dependsOn`.
 *
 * The Game section (WO12.B8) has one line each for the brief, the design, the build, the proof and canon; gate
 * freshness is judged by input key (§2.4) against the optional `keys`; the bounce table reads `failuresByWork`; and
 * orders show their module, else their writes.
 */
import { BRIEF_FIELDS, type QuestionRound, type StudioAnswer } from "@ce/contracts";
import { approvedBrief } from "./brief-gate";
import { budgetLimits } from "./budgets";
import { LEDGER_CAP_TOKENS, MAX_BOUNCES_PER_WORK } from "./constants";
import type { DirectorSummary, LogMessage, OrderRecord, Workbench } from "./types";

export interface DirectorSummaryOpts {
  /** The `seq` of the last journal record the Director has already seen; the delta is everything after it. */
  sinceSeq: number;
  /** The compact world map (spec §4.4); part of the cached static prefix. */
  worldSummary: string;
  /** The Director's rules, catalogue and playbook; part of the cached static prefix. */
  staticRules?: string;
  /** Token cap of the whole summary. Protected items may push `tokens` over it; `tokens` stays honest. */
  capTokens?: number;
  /**
   * The input keys the project has now (§2.4). A record computed for another key is marked stale; with no key
   * given nothing is called stale.
   */
  keys?: StudioKeys;
  /**
   * The `## Next` section (Z-L1b, `nextStep` in director.ts): the gates still missing, who runs each piece of pending
   * work, and the one next required step. Never dropped.
   */
  next?: readonly string[];
}

/**
 * The current input key of each studio gate (project key → build; dist key → proof; canon key → canon, inspector).
 * @public
 */
export interface StudioKeys {
  build?: string;
  proof?: string;
  canon?: string;
  inspector?: string;
}

/** A cheap token estimate: one token per four characters, rounded up. Deterministic and good enough for a cap. */
export function estimateTokens(s: string): number {
  return Math.ceil(s.length / 4);
}

// ── Text helpers ────────────────────────────────────────────────────────────────────────────────

/** Collapse whitespace to one line and cut to `max` characters. */
function oneLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, Math.max(0, max - 1))}…`;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

/** Messages found in a gate's free-form `detail` (strings, `{message|reason}` objects, nested lists). */
function detailLines(detail: unknown, depth = 0): string[] {
  if (depth > 3 || detail === null || detail === undefined) return [];
  if (typeof detail === "string") return detail === "" ? [] : [detail];
  if (Array.isArray(detail)) return detail.flatMap((d) => detailLines(d, depth + 1));
  if (typeof detail !== "object") return [];
  const o = detail as Record<string, unknown>;
  const own = str(o.message) ?? str(o.reason);
  if (own) return [own];
  return ["summary", "issues", "errors", "reasons"].flatMap((k) => detailLines(o[k], depth + 1));
}

// ── Ledger ──────────────────────────────────────────────────────────────────────────────────────

const STATE_ORDER = [
  "queued",
  "admitted",
  "running",
  "input-required",
  "completed",
  "failed",
  "canceled",
  "rejected",
  "interrupted",
] as const;
/** Terminal states that mean something went wrong; the Director must always see them. */
const FAILURE_STATES: ReadonlySet<string> = new Set(["failed", "rejected", "interrupted"]);

function sortedOrders(wb: Workbench): OrderRecord[] {
  return Object.values(wb.orders).sort(
    (a, b) => a.createdSeq - b.createdSeq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** What an order works on: its module, else its writes (a few). */
function workLabel(o: OrderRecord): string {
  if (o.module !== undefined) return `module ${o.module}`;
  if (o.writes?.length) {
    const shown = o.writes.slice(0, 3).join(" ");
    return o.writes.length > 3 ? `writes ${shown} +${o.writes.length - 3}` : `writes ${shown}`;
  }
  return "-";
}

function orderFlags(o: OrderRecord): string {
  const flags: string[] = [];
  if (o.noop !== undefined) flags.push("noop");
  if (o.waitReason && (o.state === "queued" || o.state === "input-required"))
    flags.push(`waiting:${o.waitReason}`);
  if (o.attachedTo) flags.push(`rides:${o.attachedTo}`);
  return flags.join(",");
}

function orderRow(o: OrderRecord): string {
  const cols = [o.id, o.botId, workLabel(o), o.state, oneLine(o.spec.task, 80)];
  const flags = orderFlags(o);
  if (flags) cols.push(flags);
  return `- ${cols.join(" | ")}`;
}

function orderTable(wb: Workbench, mode: "full" | "counts"): string[] {
  const orders = sortedOrders(wb);
  if (orders.length === 0) return ["(no orders yet)"];
  if (mode === "full") return orders.map(orderRow);
  const counts = new Map<string, number>();
  for (const o of orders) counts.set(o.state, (counts.get(o.state) ?? 0) + 1);
  const lines = STATE_ORDER.filter((s) => counts.has(s)).map((s) => `- ${s}: ${counts.get(s)}`);
  for (const o of orders) {
    if (!FAILURE_STATES.has(o.state)) continue;
    lines.push(`- ! ${o.id} ${o.state} [${workLabel(o)}]${o.reason ? `: ${o.reason}` : ""}`);
  }
  return lines;
}

// ── The game section ────────────────────────────────────────────────────────────────────

/** A record computed for another key than the current one. No key on either side: unknown, so not stale. */
const moved = (recorded: string | undefined, current: string | undefined): boolean =>
  recorded !== undefined && current !== undefined && recorded !== current;

const STALE = " — STALE (inputs changed since)";

const plural = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

function briefLine(wb: Workbench, short: boolean): string {
  const b = wb.brief;
  if (!b || b.records.length === 0) return "brief: none yet";
  const approved =
    b.approved === undefined ? undefined : b.records.find((r) => r.version === b.approved);
  const pending = b.records
    .filter((r) => r.status === "proposed" && (!approved || r.version > approved.version))
    .sort((x, y) => y.version - x.version)[0];
  const parts = [
    approved
      ? `approved v${approved.version} "${oneLine(approved.brief.title, short ? 30 : 60)}" (engine ${approved.brief.engine.value})`
      : "not approved yet",
  ];
  if (pending) parts.push(`v${pending.version} proposed by ${pending.by}, awaiting approval`);
  return `brief: ${parts.join("; ")}`;
}

function designLine(wb: Workbench): string {
  const d = wb.design;
  if (!d) return "design: none yet";
  const shown = d.modules
    .slice(0, 12)
    .map(
      (m) =>
        `${m.id} (${m.owner}${m.dependsOn.length > 0 ? `; dependsOn ${m.dependsOn.join(", ")}` : ""})`,
    );
  const more = d.modules.length > 12 ? `, +${d.modules.length - 12} more` : "";
  return `design: ${plural(d.modules.length, "module")}: ${shown.join(", ")}${more}; physics ${d.physics}`;
}

function buildLine(wb: Workbench, keys: StudioKeys | undefined): string {
  const parts: string[] = [];
  for (const mode of ["test", "play"] as const) {
    const r = wb.build?.[mode];
    if (!r) continue;
    const detail = r.ok
      ? `ok (${plural(r.counts.errors, "error")}, ${plural(r.counts.warnings, "warning")})`
      : `FAILED (${plural(r.counts.errors, "error")})`;
    parts.push(`${mode} ${detail}${moved(r.key, keys?.build) ? STALE : ""}`);
  }
  return `build: ${parts.length > 0 ? parts.join("; ") : "not run yet"}`;
}

function proofLine(wb: Workbench, keys: StudioKeys | undefined): string {
  const p = wb.proof;
  if (!p) return "proof: not run yet";
  const stale = moved(p.key, keys?.proof) ? STALE : "";
  if (p.passed) return `proof: passed${p.route ? ` (route ${p.route.id})` : ""}${stale}`;
  const why =
    p.verdict !== "won"
      ? `tester verdict ${p.verdict}`
      : p.control?.won
        ? "the control run also won"
        : p.replay && !p.replay.won
          ? "the replay did not win"
          : p.replay && p.replay.checkpointsMatched < p.replay.checkpointsTotal
            ? "the replay drifted from the route"
            : "a guard tripped";
  return `proof: not passed (${why})${stale}`;
}

function canonLine(wb: Workbench, keys: StudioKeys | undefined): string {
  const c = wb.canon;
  if (!c) return "canon: not run yet";
  const { errors, warnings } = c.report;
  const stale = moved(c.key, keys?.canon) ? STALE : "";
  if (errors.length + warnings.length === 0) return `canon: clean${stale}`;
  return `canon: ${plural(errors.length, "error")}, ${plural(warnings.length, "warning")}${stale}`;
}

function gameDigest(wb: Workbench, short: boolean, keys: StudioKeys | undefined): string {
  return [
    briefLine(wb, short),
    designLine(wb),
    buildLine(wb, keys),
    proofLine(wb, keys),
    canonLine(wb, keys),
  ]
    .map((l) => `- ${l}`)
    .join("\n");
}

/** Inspector, canon and verified critic findings at the current inputs; messages verbatim. */
function openIssues(wb: Workbench, keys: StudioKeys | undefined): string[] {
  const lines: string[] = [];
  // A record is stale when its input key moved (§2.4).
  if (!wb.canon) {
    lines.push("- canon: not run yet");
  } else if (moved(wb.canon.key, keys?.canon)) {
    lines.push(
      "- canon report is for other inputs than the project has now: stale, wait for a fresh run",
    );
  } else {
    const { errors, warnings } = wb.canon.report;
    for (const i of errors)
      lines.push(`- [canon error] ${i.code} @ ${i.path} (${i.issueId}): ${i.message}`);
    for (const i of warnings)
      lines.push(`- [canon warning] ${i.code} @ ${i.path} (${i.issueId}): ${i.message}`);
    if (errors.length + warnings.length === 0) lines.push("- canon: clean");
  }
  const inspector = wb.gates.inspector;
  const inspectorStale = moved(inspector?.key, keys?.inspector);
  if (inspector && !inspectorStale && !inspector.passed) {
    const msgs = detailLines(inspector.detail);
    if (msgs.length === 0) lines.push("- [inspector] failed without a stated reason");
    for (const m of msgs) lines.push(`- [inspector] ${m}`);
  } else if (inspector && inspectorStale) {
    lines.push("- inspector ruling is for other inputs than the project has now: stale");
  } else if (inspector?.passed) {
    // A pass can still carry notes (unconfirmed claims, asks, Z-L1d): warnings, not blockers.
    for (const m of detailLines(inspector.detail)) lines.push(`- [inspector note] ${m}`);
  }
  const waived = new Set(wb.waivers.map((w) => w.findingId));
  for (const f of wb.findings) {
    if (f.status !== "verified" || waived.has(f.id)) continue;
    lines.push(`- [critic ${f.severity}] ${f.id} ${f.category}: ${f.claim}`);
  }
  return lines.length > 0 ? lines : ["(none)"];
}

/** A `failuresByWork` key (a module id, or up to 200 joined paths) in short form: the first 3 paths + "+N more". */
function workKeyLabel(key: string): string {
  const paths = key.split(",");
  if (paths.length <= 3) return key;
  return `${paths.slice(0, 3).join(",")} +${paths.length - 3} more`;
}

function budgets(wb: Workbench): string[] {
  const cfg = wb.config;
  const limits = budgetLimits(wb);
  const lines = [
    `- turns: ${wb.turns.length}/${limits.maxDirectorTurns} used`,
    `- orders: ${Object.keys(wb.orders).length}/${limits.maxOrders} used`,
    `- cost: $${wb.costUsd.toFixed(2)} spent (soft $${cfg.softCapUsd.toFixed(2)}, hard $${limits.hardCapUsd.toFixed(2)})${
      wb.costUsd >= cfg.softCapUsd ? " SOFT CAP REACHED" : ""
    }`,
  ];
  // Failures per work item (a module, else the sorted writes).
  const failures = wb.failuresByWork ?? {};
  const keys = Object.keys(failures).sort();
  if (keys.length > 0) {
    lines.push(`- bounces/failures per work item (limit ${MAX_BOUNCES_PER_WORK}):`);
    for (const k of keys) {
      lines.push(`  - ${workKeyLabel(k)}: ${failures[k]}/${MAX_BOUNCES_PER_WORK}`);
    }
  } else {
    lines.push(`- bounces/failures per work item (limit ${MAX_BOUNCES_PER_WORK}): none`);
  }
  if (wb.crew.paused) lines.push(`- crew paused: ${wb.crew.paused.reason}`);
  if (wb.status !== "running") lines.push(`- build status: ${wb.status}`);
  return lines;
}

interface LedgerShape {
  table: "full" | "counts";
  /** Shorten the request, answers and game digest (last resort). */
  short: boolean;
}

/** Rounds shown in `=== ANSWERS ===` (the latest ones; earlier rounds are summarised in one line). */
const ANSWER_ROUNDS = 6;

/** One answer as the customer gave it: option labels (values), their text, or "you decide". */
function answerText(
  q: QuestionRound["questions"][number],
  a: StudioAnswer | undefined,
  max: number,
): string {
  if (!a) return "(no answer)";
  const v = a.answer;
  if (v.kind === "you-decide") return "you decide";
  if (v.kind === "text") return `"${oneLine(v.value, max)}"`;
  return v.values
    .map((x) => {
      const label = q.options.find((o) => o.value === x)?.label;
      return label && label !== x ? `${oneLine(label, 60)} (${x})` : x;
    })
    .join(", ");
}

/** `=== ANSWERS ===`: each round's questions and the customer's answers (bounded). */
function answersSection(wb: Workbench, short: boolean): string[] {
  const rounds = wb.questions?.rounds ?? [];
  if (rounds.length === 0) return ["(no rounds asked yet)"];
  const shown = rounds.slice(-ANSWER_ROUNDS);
  const out: string[] = [];
  if (rounds.length > shown.length) {
    out.push(
      `(rounds 1-${rounds.length - shown.length} answered earlier; their answers fed the brief)`,
    );
  }
  const qMax = short ? 80 : 160;
  const aMax = short ? 120 : 300;
  for (const r of shown) {
    out.push(`round ${r.n}${r.answers ? "" : " (open: waiting for the customer)"}:`);
    for (const q of r.questions) {
      const a = r.answers?.find((x) => x.questionId === q.id);
      const ans = r.answers ? answerText(q, a, aMax) : "(waiting)";
      out.push(`- [${q.topic}] ${oneLine(q.text, qMax)} → ${ans}`);
    }
  }
  return out;
}

/** A brief field's value in one line. */
function fieldText(v: unknown, max: number): string {
  if (typeof v === "string") return oneLine(v, max);
  if (Array.isArray(v)) return v.length > 0 ? v.map((x) => fieldText(x, max)).join(", ") : "(none)";
  if (v !== null && typeof v === "object") {
    return oneLine(
      Object.entries(v as Record<string, unknown>)
        .map(([k, x]) => `${k}: ${fieldText(x, max)}`)
        .join("; "),
      max,
    );
  }
  return String(v);
}

/** `=== BRIEF ===`: every field of the approved brief and who decided it. */
function briefSection(wb: Workbench, short: boolean): string[] {
  const rec = approvedBrief(wb);
  if (!rec) return ["(no approved brief yet)"];
  const max = short ? 120 : 300;
  const b = rec.brief as Record<string, unknown>;
  const out = [
    `approved v${rec.version} by ${rec.by}${rec.editedFields ? `; the customer edited: ${rec.editedFields.join(", ")}` : ""}`,
  ];
  for (const f of BRIEF_FIELDS) {
    const raw = b[f];
    if (raw !== null && typeof raw === "object" && "value" in raw && "decided" in raw) {
      const field = raw as { value: unknown; decided: unknown };
      out.push(`- ${f}: ${fieldText(field.value, max)} (decided by ${String(field.decided)})`);
    } else {
      out.push(`- ${f}: ${fieldText(raw, max)}`);
    }
  }
  return out;
}

function renderLedger(
  wb: Workbench,
  shape: LedgerShape,
  keys: StudioKeys | undefined,
  next: readonly string[] = [],
): string {
  const prompt = shape.short ? oneLine(wb.request.prompt, 400) : wb.request.prompt;
  return [
    "# LEDGER",
    "## Request",
    prompt,
    `remix: ${wb.importedFrom ? "yes" : "no"}`,
    "=== ANSWERS ===",
    ...answersSection(wb, shape.short),
    "=== BRIEF ===",
    ...briefSection(wb, shape.short),
    "## Game",
    gameDigest(wb, shape.short, keys),
    "## Orders",
    ...orderTable(wb, shape.table),
    "## Open issues",
    ...openIssues(wb, keys),
    "## Budgets",
    ...budgets(wb),
    ...(next.length > 0 ? ["## Next", ...next] : []),
  ].join("\n");
}

// ── Delta ───────────────────────────────────────────────────────────────────────────────────────

interface DeltaItem {
  seq: number;
  text: string;
  /** Customer messages, failures, bounces, rejections, lookup answers: never dropped. */
  keep: boolean;
}

/** Where an order's last event sits in the journal: its latest message, else its creation. */
function orderEventSeq(wb: Workbench, o: OrderRecord): number {
  // Its end too (Z-L1d): a failure (e.g. empty-without-noop) with no message after it must still reach the delta.
  let seq = Math.max(o.createdSeq, o.endedSeq ?? 0);
  for (const m of wb.messages) if (m.orderId === o.id && m.seq > seq) seq = m.seq;
  return seq;
}

/** A lookup answer renders whole up to this: the Director's own clip of the answer (director.ts). */
const LOOKUP_MAX = 600;

/** An engine `result` to the Director: a lookup answer (spec §4.4). */
function isLookupAnswer(wb: Workbench, m: LogMessage): boolean {
  return (
    m.from === "engine" &&
    m.kind === "result" &&
    (m.to === "director" || wb.bots[m.to]?.type === "director")
  );
}

/**
 * A lookup answer on one line, at most `LOOKUP_MAX` characters, never cut mid-entry: a query answer
 * (`lookup "q": slug (type), …`) keeps only whole `slug (type)` entries, so the Director never sees a
 * half slug; a part already cut upstream (trailing `…`) is dropped the same way.
 */
function lookupText(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  const isQuery = t.startsWith('lookup "');
  if (!isQuery) return oneLine(t, LOOKUP_MAX);
  const cutUpstream = t.endsWith("…");
  if (t.length <= LOOKUP_MAX && !cutUpstream) return t;
  let body = cutUpstream ? t.slice(0, -1) : t;
  const marker = ", …";
  for (;;) {
    const at = body.lastIndexOf(", ");
    if (at < 0) return oneLine(t, LOOKUP_MAX); // a single entry: nothing whole to keep
    body = body.slice(0, at);
    if (body.length + marker.length <= LOOKUP_MAX) return `${body}${marker}`;
  }
}

function messageItem(wb: Workbench, m: LogMessage): DeltaItem | undefined {
  const route = `${m.from} → ${m.to}${m.orderId ? ` (${m.orderId})` : ""}`;
  if (m.from === "customer")
    return { seq: m.seq, keep: true, text: `[#${m.seq}] CUSTOMER: ${m.text}` };
  if (m.kind === "bounce")
    return { seq: m.seq, keep: true, text: `[#${m.seq}] BOUNCE ${route}: ${m.text}` };
  if (m.kind === "task") return undefined; // the Director's own orders: it knows them
  if (isLookupAnswer(wb, m))
    return { seq: m.seq, keep: true, text: `[#${m.seq}] ${route} result: ${lookupText(m.text)}` };
  return {
    seq: m.seq,
    keep: false,
    text: `[#${m.seq}] ${route} ${m.kind}: ${oneLine(m.text, 160)}`,
  };
}

function deltaItems(wb: Workbench, sinceSeq: number): DeltaItem[] {
  const items: DeltaItem[] = [];
  for (const m of wb.messages) {
    if (m.seq <= sinceSeq) continue;
    const item = messageItem(wb, m);
    if (item) items.push(item);
  }
  for (const o of sortedOrders(wb)) {
    const seq = orderEventSeq(wb, o);
    if (seq <= sinceSeq) continue;
    if (o.state !== "completed" && o.state !== "canceled" && !FAILURE_STATES.has(o.state)) continue;
    const flags = orderFlags(o);
    const detail = o.reason ?? (o.noop !== undefined ? `noop: ${o.noop}` : undefined);
    items.push({
      seq,
      keep: FAILURE_STATES.has(o.state),
      text: `[#${seq}] ORDER ${o.id} ${o.state} (${o.botId}, ${workLabel(o)})${detail ? `: ${detail}` : ""}${
        flags ? ` [${flags}]` : ""
      }`,
    });
  }
  for (const t of wb.turns) {
    // The previous turn (at `sinceSeq` itself) is included (Z-L1): its rejections were made after its output, so the
    // Director has never seen them; without them it repeats the same mistake.
    if (t.seq < sinceSeq) continue;
    for (const r of t.rejections) {
      items.push({
        seq: t.seq,
        keep: true,
        text: `[#${t.seq}] REJECTED in turn ${t.n} ${r.path}: ${r.reason}`,
      });
    }
    if (t.finishRefused?.length) {
      items.push({
        seq: t.seq,
        keep: true,
        text: `[#${t.seq}] FINISH REFUSED in turn ${t.n}: ${t.finishRefused.join(", ")}`,
      });
    }
  }
  const shown = new Set(
    items
      .filter((i) => i.text.includes("] CUSTOMER: "))
      .map((i) => i.text.split("] CUSTOMER: ")[1]),
  );
  for (const text of wb.pendingCustomer) {
    if (shown.has(text)) continue;
    items.push({ seq: Number.MAX_SAFE_INTEGER, keep: true, text: `[pending] CUSTOMER: ${text}` });
  }
  return items.sort((a, b) => a.seq - b.seq); // stable: ties keep insertion order
}

function renderDelta(sinceSeq: number, items: readonly DeltaItem[], omitted: number): string {
  const lines = [`# DELTA since seq ${sinceSeq}`];
  if (omitted > 0) lines.push(`(${omitted} older items omitted)`);
  else if (items.length === 0) lines.push("(nothing new)");
  for (const i of items) lines.push(i.text);
  return lines.join("\n");
}

// ── Entry point ─────────────────────────────────────────────────────────────────────────────────

function renderStatic(opts: DirectorSummaryOpts): string {
  const parts: string[] = [];
  if (opts.staticRules !== undefined) parts.push("# RULES", opts.staticRules);
  parts.push("# WORLD", opts.worldSummary);
  return parts.join("\n");
}

/**
 * Build the Director's summary. Over the cap it shrinks in this order: (1) drop the oldest delta items
 * that are not protected, (2) collapse the order table to counts per state (failed orders stay listed),
 * (3) shorten the request, answers and game digest. Customer messages, failures, bounces, rejections,
 * lookup answers and open issues are never dropped, so `tokens` can exceed the cap; it is always honest.
 */
export function buildDirectorSummary(wb: Workbench, opts: DirectorSummaryOpts): DirectorSummary {
  const cap = opts.capTokens ?? LEDGER_CAP_TOKENS;
  const staticText = renderStatic(opts);
  const all = deltaItems(wb, opts.sinceSeq);
  const droppable = all.filter((i) => !i.keep);

  const render = (omitted: number, shape: LedgerShape): DirectorSummary => {
    const gone = new Set(droppable.slice(0, omitted));
    const delta = renderDelta(
      opts.sinceSeq,
      all.filter((i) => !gone.has(i)),
      omitted,
    );
    const ledger = renderLedger(wb, shape, opts.keys, opts.next);
    return {
      static: staticText,
      ledger,
      delta,
      tokens: estimateTokens(staticText) + estimateTokens(ledger) + estimateTokens(delta),
    };
  };

  let shape: LedgerShape = { table: "full", short: false };
  let out = render(0, shape);
  for (let omitted = 1; out.tokens > cap && omitted <= droppable.length; omitted++)
    out = render(omitted, shape);
  if (out.tokens > cap) {
    shape = { table: "counts", short: false };
    out = render(droppable.length, shape);
  }
  if (out.tokens > cap) out = render(droppable.length, { table: "counts", short: true });
  return out;
}
