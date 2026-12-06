/**
 * The Director's per-turn context (design spec §4.2 "Director memory", WO11.B2b2). Every turn is a fresh
 * run, so the summary is a pure function of the workbench in a fixed order that caches:
 *
 *   static  rules + world map. Byte-identical for the same inputs: the cached prefix.
 *   ledger  request, answers, case digest, order table, open issues, budgets left.
 *   delta   what happened since the last turn the Director saw (`sinceSeq`).
 *
 * No timestamps, no random ids and no wall-clock values go in, so the same workbench always renders the
 * same text. Pure: no `node:*`, no timers.
 */
import {
  LEDGER_CAP_TOKENS,
  MAX_BOUNCES_PER_SLOT,
  MAX_DIRECTOR_TURNS,
  MAX_ORDERS,
  MAX_QUESTION_CARDS,
} from "./constants";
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
  return ["issues", "errors", "reasons"].flatMap((k) => detailLines(o[k], depth + 1));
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

function orderFlags(o: OrderRecord): string {
  const flags: string[] = [];
  if (o.stale) flags.push("stale");
  if (o.noop !== undefined) flags.push("noop");
  if (o.waitReason && (o.state === "queued" || o.state === "input-required"))
    flags.push(`waiting:${o.waitReason}`);
  if (o.attachedTo) flags.push(`rides:${o.attachedTo}`);
  return flags.join(",");
}

function orderRow(o: OrderRecord): string {
  const cols = [o.id, o.botId, o.slot ?? "-", o.state, oneLine(o.spec.task, 80)];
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
    lines.push(`- ! ${o.id} ${o.state} [${o.slot ?? "-"}]${o.reason ? `: ${o.reason}` : ""}`);
  }
  return lines;
}

function caseDigest(wb: Workbench, short: boolean): string {
  const value = wb.slots.case?.value;
  if (!value) return "(no case file yet)";
  const m = (
    typeof value.mystery === "object" && value.mystery !== null ? value.mystery : value
  ) as Record<string, unknown>;
  const clues = Array.isArray(m.clues) ? m.clues : Array.isArray(value.clues) ? value.clues : [];
  const parts = [
    `culprit: ${str(m.culprit) ?? str(m.culpritId) ?? "?"}`,
    `motive: ${oneLine(str(m.motive) ?? "?", short ? 60 : 140)}`,
    `clues: ${clues.length}`,
  ];
  if (wb.slots.case?.locked) parts.push("locked");
  return parts.join(" | ");
}

/** Inspector, canon, tester and verified critic findings for the *current* version; messages verbatim. */
function openIssues(wb: Workbench): string[] {
  const lines: string[] = [];
  const v = wb.version;
  if (!wb.canon) {
    lines.push("- canon: not run yet");
  } else if (wb.canon.atVersion !== v) {
    lines.push(
      `- canon report is for v${wb.canon.atVersion}, workbench is at v${v}: stale, wait for a fresh run`,
    );
  } else {
    const { errors, warnings } = wb.canon.report;
    for (const i of errors)
      lines.push(`- [canon error] ${i.code} @ ${i.path} (${i.issueId}): ${i.message}`);
    for (const i of warnings)
      lines.push(`- [canon warning] ${i.code} @ ${i.path} (${i.issueId}): ${i.message}`);
    if (errors.length + warnings.length === 0) lines.push(`- canon: clean at v${v}`);
  }
  const inspector = wb.gates.inspector;
  if (inspector && inspector.atVersion === v && !inspector.passed) {
    const msgs = detailLines(inspector.detail);
    if (msgs.length === 0) lines.push("- [inspector] failed without a stated reason");
    for (const m of msgs) lines.push(`- [inspector] ${m}`);
  } else if (inspector && inspector.atVersion !== v) {
    lines.push(`- inspector ruling is for v${inspector.atVersion}, workbench is at v${v}: stale`);
  }
  if (wb.tester && wb.tester.atVersion === v && !wb.tester.result.ok) {
    for (const r of wb.tester.result.reasons) lines.push(`- [tester] ${r}`);
  }
  const waived = new Set(wb.waivers.map((w) => w.findingId));
  for (const f of wb.findings) {
    if (f.status !== "verified" || waived.has(f.id)) continue;
    lines.push(`- [critic ${f.severity}] ${f.id} ${f.category}: ${f.claim}`);
  }
  return lines.length > 0 ? lines : ["(none)"];
}

function budgets(wb: Workbench): string[] {
  const cfg = wb.config;
  const lines = [
    `- turns: ${wb.turns.length}/${MAX_DIRECTOR_TURNS} used`,
    `- orders: ${Object.keys(wb.orders).length}/${MAX_ORDERS} used`,
    `- cost: $${wb.costUsd.toFixed(2)} spent (soft $${cfg.softCapUsd.toFixed(2)}, hard $${cfg.hardCapUsd.toFixed(2)})${
      wb.costUsd >= cfg.softCapUsd ? " SOFT CAP REACHED" : ""
    }`,
    `- cards: ${wb.questionCards.used}/${MAX_QUESTION_CARDS} used${wb.questionCards.open ? ", one open" : ""}`,
  ];
  const slots = Object.keys(wb.failuresBySlot).sort();
  if (slots.length > 0) {
    lines.push(`- bounces/failures per slot (limit ${MAX_BOUNCES_PER_SLOT}):`);
    for (const s of slots) lines.push(`  - ${s}: ${wb.failuresBySlot[s]}/${MAX_BOUNCES_PER_SLOT}`);
  } else {
    lines.push(`- bounces/failures per slot (limit ${MAX_BOUNCES_PER_SLOT}): none`);
  }
  if (wb.crew.paused) lines.push(`- crew paused: ${wb.crew.paused.reason}`);
  if (wb.status !== "running") lines.push(`- build status: ${wb.status}`);
  return lines;
}

interface LedgerShape {
  table: "full" | "counts";
  /** Shorten the request, answers and case motive (last resort). */
  short: boolean;
}

function renderLedger(wb: Workbench, shape: LedgerShape): string {
  const prompt = shape.short ? oneLine(wb.request.prompt, 400) : wb.request.prompt;
  const answers = wb.request.answers.map(
    (a) => `- ${a.questionId}: ${shape.short ? oneLine(a.answer, 120) : a.answer}`,
  );
  return [
    "# LEDGER",
    "## Request",
    prompt,
    "## Answers",
    ...(answers.length > 0 ? answers : ["(none)"]),
    "## Case",
    caseDigest(wb, shape.short),
    "## Orders",
    ...orderTable(wb, shape.table),
    "## Open issues",
    ...openIssues(wb),
    "## Budgets",
    ...budgets(wb),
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
  let seq = o.createdSeq;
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
      text: `[#${seq}] ORDER ${o.id} ${o.state} (${o.botId}, ${o.slot ?? "-"})${detail ? `: ${detail}` : ""}${
        flags ? ` [${flags}]` : ""
      }`,
    });
  }
  for (const t of wb.turns) {
    if (t.seq <= sinceSeq) continue;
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
 * (3) shorten the request, answers and case motive. Customer messages, failures, bounces, rejections,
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
    const ledger = renderLedger(wb, shape);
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
