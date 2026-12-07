/**
 * Director-turn validation (WO11.B2b1). Pure: no `node:*`, no timers. Spec §4.2 "Order validation",
 * §4.3 (alive caps, leads + styleNote), §4.4 (lore can't be waived), §4.5 (≤ 30 orders, ≤ 2 question cards).
 *
 * A turn is accepted item by item: a bad item is rejected with a plain reason and a path into the turn
 * (`orders[2].refs[0]`); the rest stands. Items are checked in this order, each seeing the effect of the
 * ones before: cancel → retire → spawn → brief → orders → mute → ask → waive. So a retire may count a same-turn
 * cancel, a spawn may use room a retire freed, and an order may go to a bot spawned this turn.
 *
 * Orders (WO12.B4, Phase N §2.1, §2.3, §2.6) write files, not slots. Each one passes, in order,
 * the brief gate (`orderGateProblem`: only Archivist orders before the first approval; a pending revision, or a brief
 * proposed in the same turn, holds every other role), a non-empty `writes`, `checkWrites` (module roles need their own
 * design module; designer/Builder/archivist may not name one; the Builder only while the test build fails), and the
 * role's readiness: makers need the design to fit the approved brief (`designProblems`), the Inspector captured text,
 * the tester a clean test build, a critic a passed proof. A studio order can't be met by a dependency: the Director
 * orders it once its inputs exist. The ask takes a studio round (`ask.studio`). A turn's
 * `brief` is checked with `canPropose`.
 * With the current input keys (`GateKeys`, WO12.B6) readiness is judged at them: the tester needs a clean test build
 * of the current files, a critic a passed proof of the current dist, the Inspector captured text from a proof of the
 * current dist — a stale `test.ok` or proof satisfies none of them. Without keys only the records' own links count.
 */
import {
  type BotId,
  type Brief,
  type DesignMeta,
  type DirectorTurn,
  ENGINE_PINS,
  type MakerBotType,
  MODULE_OWNERS,
  type ModuleId,
  type OrderId,
  type OrderSpec,
  type OrderState,
  type PathGlob,
  refusePath,
  STUDIO_ROLES,
} from "@ce/contracts";
import {
  approvedBrief,
  type BriefGateCode,
  canPropose,
  orderGateProblem,
  stampDecided,
  studioAskProblems,
} from "./brief-gate";
import { budgetLimits } from "./budgets";
import { CREW_CAPS } from "./constants";
import { FUZZ_PERSONA, type GateKeys } from "./gates";
import { isTerminal } from "./order-machine";
import { checkWrites, type WriteRefusalCode, type WriteSpec } from "./paths-leases";
import type { BotRecord, DatasetIndex, OrderRecord, Rejection, Workbench } from "./types";

export interface TurnValidation {
  /** The turn with every rejected item removed (an emptied list is dropped). */
  accepted: DirectorTurn;
  rejections: Rejection[];
  /** New orders, dependencies before dependents (ties in the Director's order). */
  orders: OrderRecord[];
  /** New bots, ids `<type>-<n>` (lowest n not yet taken, retired bots included). */
  bots: BotRecord[];
  /** The accepted brief's entities found in the world (`brief.propose.worldSlugs`, Z-L1). */
  worldSlugs?: string[];
}

const IN_FLIGHT: readonly OrderState[] = ["admitted", "running", "input-required"];
/** Existing orders that will never complete. */
const DEAD: readonly OrderState[] = ["failed", "canceled", "rejected"];

const isMaker = (t: string): t is MakerBotType => t !== "director";
const STUDIO_ROLE_SET: ReadonlySet<string> = new Set(STUDIO_ROLES);
/** Whether `type` can be spawned and ordered (every studio role but the director); else the plain reason. */
const roleProblem = (type: string): string | null =>
  type !== "director" && STUDIO_ROLE_SET.has(type) ? null : `the ${type} is not a studio role`;
const nameKey = (n: string) => n.trim().toLowerCase();

/** Why an item is rejected: `at` is appended to the item's path (`""`, `.to`, `.refs[1]`). */
interface Problem {
  at: string;
  reason: string;
}
const bad = (at: string, reason: string): Problem => ({ at, reason });

interface Cand {
  i: number;
  spec: OrderSpec;
  bot: BotRecord;
  type: MakerBotType;
}

/** What an accepted order resolved to (`writes` absent: decided at admission). */
interface Granted {
  writes?: PathGlob[];
  module?: ModuleId;
}

// ── studio (WO12.B4) ────────────────────────────────────────────────────────────────────────────

/** Why a design doesn't fit the approved brief, or names paths no bot may write. @public */
export type DesignProblemCode = "design-physics" | "design-path";
/** Why a studio order was refused. @public */
export type StudioOrderCode =
  | BriefGateCode
  | WriteRefusalCode
  | DesignProblemCode
  | "writes-empty"
  | "no-clean-build"
  | "no-captured-text"
  | "no-passed-proof";
/** @public */
export interface StudioProblem<C extends string = StudioOrderCode> {
  code: C;
  message: string;
}

const problem = <C extends string>(code: C, message: string): StudioProblem<C> => ({
  code,
  message,
});
const NO_FILES: ReadonlyMap<string, string> = new Map();

/**
 * `refusePath` for a module path. A `dir/**` glob is checked through a probe file in its folder (shape, reserved
 * folders, the bridge's name), not for the probe's extension.
 */
function pathRefusal(p: string): string | null {
  if (!p.endsWith("/**")) return refusePath(p, NO_FILES)?.message ?? null;
  const r = refusePath(`${p.slice(0, -3)}/probe`, NO_FILES);
  return r && r.code !== "extension-not-allowed" ? r.message : null;
}

/**
 * Why `design` doesn't fit `brief` (empty = it does): its physics must be one `ENGINE_PINS[brief.engine]` supports
 * (DesignMeta has no engine, so its schema can't check it), and `refusePath` must accept every module path and each
 * check module (never a `.d.ts` declaration). Pure; `design.set` should run it before the commit (§8 B5 review).
 * @public (state.ts `design.set`, B10)
 */
export function designProblems(
  design: DesignMeta,
  brief: Brief,
): StudioProblem<DesignProblemCode>[] {
  const out: StudioProblem<DesignProblemCode>[] = [];
  const engine = brief.engine.value;
  const pin = ENGINE_PINS[engine];
  if (!(pin.physics as readonly string[]).includes(design.physics)) {
    out.push(
      problem(
        "design-physics",
        `physics "${design.physics}" is not available on ${engine} (only ${pin.physics.join(", ")})`,
      ),
    );
  }
  for (const m of design.modules) {
    for (const p of m.paths) {
      const why = pathRefusal(p);
      if (why) out.push(problem("design-path", `module "${m.id}": ${why}`));
    }
  }
  const checks = [
    ["win", design.winCheck],
    ["lose", design.loseCheck],
  ] as const;
  for (const [name, check] of checks) {
    if (!check) continue;
    const why = check.module.toLowerCase().endsWith(".d.ts")
      ? `"${check.module}" is a type declaration file, not code`
      : refusePath(check.module, NO_FILES)?.message;
    if (why) out.push(problem("design-path", `the ${name} check: ${why}`));
  }
  return out;
}

const MODULE_ROLES: ReadonlySet<string> = new Set(MODULE_OWNERS);

/** The role's own readiness once the gate and the write check passed, at `keys` when given; null when ready. */
function readiness(type: string, wb: Workbench, keys?: GateKeys): StudioProblem | null {
  if (MODULE_ROLES.has(type)) {
    const brief = approvedBrief(wb)?.brief;
    const bad = wb.design && brief ? designProblems(wb.design, brief)[0] : undefined;
    return bad
      ? problem(
          bad.code,
          `The design does not fit the approved brief: ${bad.message}; have the designer fix design.md first`,
        )
      : null;
  }
  const test = wb.build?.test;
  const staleBuild = keys?.project !== undefined && test !== undefined && test.key !== keys.project;
  switch (type) {
    case "inspector":
      if (!wb.proof?.capturedText) {
        return problem(
          "no-captured-text",
          "The Inspector needs the captured text of a proof replay; there is none yet (a tester's proof first)",
        );
      }
      return keys?.dist === undefined || wb.proof.key === keys.dist
        ? null
        : problem(
            "no-captured-text",
            "The Inspector needs text captured on the current build; the latest proof ran on an older one (a re-check first)",
          );
    case "tester":
      if (test?.ok && !staleBuild) return null;
      return problem(
        "no-clean-build",
        !test
          ? "The tester needs a clean test build; there is none yet"
          : staleBuild
            ? "The tester needs a clean test build of the current files; the latest is for older files (a build first)"
            : `The tester needs a clean test build; the latest has ${test.counts.errors} error(s) (the Builder first)`,
      );
    case "critic": {
      // The proof must have run on the current test dist: a proof of an older dist doesn't count.
      const dist = keys?.dist ?? (staleBuild ? undefined : test?.dist?.key);
      if (wb.proof?.passed && dist !== undefined && wb.proof.key === dist) return null;
      return problem(
        "no-passed-proof",
        !wb.proof
          ? "A critic needs a passed proof; there is none yet (a tester first)"
          : !wb.proof.passed
            ? "A critic needs a passed proof; the latest proof failed (a tester first)"
            : "A critic needs a passed proof of the current test build; the latest one ran on an older build (a re-check first)",
      );
    }
    default:
      return null;
  }
}

type StudioOrder = ({ ok: true } & Granted) | ({ ok: false } & StudioProblem);

/**
 * A studio order for a `type` bot (§2.1, §2.3, §2.6), resolved or refused: the brief gate, a non-empty `writes`,
 * `checkWrites`, then the role's readiness. `pending`: a brief proposed in the same turn (it holds makers too).
 */
function studioOrder(
  type: string,
  spec: WriteSpec,
  wb: Workbench,
  pending?: "this-turn",
  keys?: GateKeys,
): StudioOrder {
  const gate = orderGateProblem(wb, type, pending);
  if (gate) return { ok: false, ...gate };
  if (spec.writes !== undefined && spec.writes.length === 0) {
    return {
      ok: false,
      ...problem(
        "writes-empty",
        `writes: [] names nothing for the ${type} to write; leave writes out to use the default`,
      ),
    };
  }
  const w = checkWrites(type, spec, wb);
  if (!w.ok) return { ok: false, code: w.code, message: w.message };
  const notReady = readiness(type, wb, keys);
  if (notReady) return { ok: false, ...notReady };
  // The Builder's files follow the failing build at admission; the others are fixed by the spec or the module.
  const pin = type !== "builder" || spec.writes !== undefined;
  return {
    ok: true,
    ...(pin && w.globs.length > 0 ? { writes: w.globs } : {}),
    ...(w.module !== undefined ? { module: w.module } : {}),
  };
}

/**
 * Why a studio order for a `type` bot may not be created now, or null (what `validateTurn` reports for it).
 * @public (tests; the reducer's own checks are `orderGateProblem` and admission's `checkWrites`)
 */
export function studioOrderProblem(
  type: string,
  spec: WriteSpec,
  wb: Workbench,
  keys?: GateKeys,
): StudioProblem | null {
  const r = studioOrder(type, spec, wb, undefined, keys);
  return r.ok ? null : { code: r.code, message: r.message };
}

/**
 * Validate a Director turn against the workbench at `now`. Deterministic. Rejections come grouped by
 * field (ask, brief, spawn, retire, orders, cancel, mute, waive), each in item order, one per item.
 * `say`, `lookup`, `finish` and the assessment pass through (finish gates are checked elsewhere). `keys`: a studio
 * build's current input keys (§2.4), so stale records don't make a role ready.
 */
export function validateTurn(
  turn: DirectorTurn,
  wb: Workbench,
  idx: DatasetIndex,
  now: number,
  keys?: GateKeys,
): TurnValidation {
  const rej: Record<string, Rejection[]> = {};
  /** Keeps the items without a problem; records a rejection for each one with. In item order. */
  const sift = <T>(
    field: string,
    items: readonly T[] | undefined,
    check: (x: T) => Problem | null,
  ): T[] =>
    (items ?? []).filter((x, i) => {
      const p = check(x);
      if (p)
        rej[field] = [...(rej[field] ?? []), { path: `${field}[${i}]${p.at}`, reason: p.reason }];
      return p === null;
    });

  // cancel: known, non-terminal, once.
  const canceled = new Set<OrderId>();
  sift("cancel", turn.cancel, (id) => {
    const o = wb.orders[id];
    if (!o) return bad("", `there is no order ${id}`);
    if (canceled.has(id)) return bad("", `order ${id} is already canceled in this turn`);
    if (isTerminal(o.state)) return bad("", `order ${id} has already ended (${o.state})`);
    canceled.add(id);
    return null;
  });

  // retire: a live maker bot with no running order and no queued order left uncanceled.
  const bots = new Map<BotId, BotRecord>(Object.entries(wb.bots));
  const retired = sift("retire", turn.retire, (id) => {
    const b = bots.get(id);
    if (!b) return bad("", `there is no bot ${id}`);
    if (!b.alive) return bad("", `bot ${id} is already retired`);
    if (b.type === "director") return bad("", "the director can't be retired");
    const mine = Object.values(wb.orders).filter((o) => o.botId === id);
    const running = mine.find((o) => IN_FLIGHT.includes(o.state));
    if (running) return bad("", `bot ${id} has a running order ${running.id}; wait for it to end`);
    const queued = mine.find((o) => o.state === "queued" && !canceled.has(o.id));
    if (queued) return bad("", `bot ${id} has a queued order ${queued.id}; cancel it first`);
    bots.set(id, { ...b, alive: false });
    return null;
  });

  // spawn: a maker type, a 1–32 character name unique among live bots, room under the crew cap.
  const cap = CREW_CAPS[wb.config.crew].alive;
  const newBots: BotRecord[] = [];
  const spawned = sift("spawn", turn.spawn, (s) => {
    const name = s.name.trim();
    if (!isMaker(s.type)) return bad(".type", `${s.type} can't be spawned`);
    const role = roleProblem(s.type);
    if (role) return bad(".type", role);
    if (name.length === 0 || name.length > 32) {
      return bad(".name", "a bot name must be 1 to 32 characters");
    }
    const alive = [...bots.values()].filter((b) => b.alive && b.type !== "director");
    if (alive.some((b) => nameKey(b.name) === nameKey(name))) {
      return bad(".name", `a live bot is already named ${name}`);
    }
    if (alive.length >= cap) return bad("", `the ${wb.config.crew} crew allows ${cap} live bots`);
    let n = 1;
    while (bots.has(`${s.type}-${n}`)) n++;
    const bot: BotRecord = {
      id: `${s.type}-${n}`,
      type: s.type,
      name,
      lead: s.lead ?? false,
      variant: [...bots.values()].filter((b) => b.type === s.type).length,
      alive: true,
      ordersIssued: 0,
    };
    bots.set(bot.id, bot);
    newBots.push(bot);
    return null;
  });

  // brief: the engine stamps the `decided` marks from the answers (Z-L1), then the reducer's own `canPropose`, with the
  // world entities the brief names (a "you decide" picker may name any of them). One rejection per problem, so the
  // next turn's ledger lists each one on its own line.
  let brief = turn.brief === undefined ? undefined : (stampDecided(wb, turn.brief) as Brief);
  let worldSlugs: string[] = [];
  if (brief !== undefined) {
    worldSlugs = namedSlugs(brief).filter((s) => idx.bySlug.has(s));
    const why = canPropose(wb, brief, worldSlugs);
    if (why.length > 0) {
      rej.brief = why.map((r) => ({ path: "brief", reason: `${r.code}: ${r.message}` }));
      brief = undefined;
      worldSlugs = [];
    }
  }

  const {
    records,
    acceptedIdx,
    rejections: orderRej,
  } = validateOrders(turn, wb, idx, now, bots, brief !== undefined, keys);
  if (orderRej.length > 0) rej.orders = orderRej;

  // mute: the thread has messages; the bot(s) exist.
  const muted = sift("mute", turn.mute, (m) => {
    if (m.thread !== undefined && !wb.messages.some((x) => x.threadId === m.thread)) {
      return bad(".thread", `there is no thread ${m.thread}`);
    }
    if (m.bot !== undefined && !bots.has(m.bot)) return bad(".bot", `there is no bot ${m.bot}`);
    const j = m.pair?.findIndex((b) => !bots.has(b)) ?? -1;
    return j === -1 ? null : bad(`.pair[${j}]`, `there is no bot ${m.pair?.[j]}`);
  });

  // ask: a studio round (§2.3).
  let ask = turn.ask;
  if (ask !== undefined) {
    const why = studioAskProblems(wb, ask.studio);
    if (why.length > 0) {
      rej.ask = [{ path: "ask.studio", reason: why.map((r) => r.message).join("; ") }];
      ask = undefined;
    }
  }

  // waive: a known finding that isn't about lore, and not a fuzz win (only the customer waives one, §2.4).
  const waived = sift("waive", turn.waive, (w) => {
    const f = wb.findings.find((x) => x.id === w.findingId);
    if (!f) return bad("", `there is no finding ${w.findingId}`);
    if (f.category === "lore")
      return bad("", `finding ${f.id} is about lore; lore can't be waived`);
    if (f.persona === FUZZ_PERSONA) {
      return bad("", `finding ${f.id} is a fuzz win; only the customer can waive it`);
    }
    return null;
  });

  const accepted: DirectorTurn = { assessment: turn.assessment };
  const put = <K extends keyof DirectorTurn>(k: K, v: DirectorTurn[K]) => {
    if (v !== undefined && (!Array.isArray(v) || v.length > 0)) accepted[k] = v;
  };
  put("say", turn.say);
  put("ask", ask);
  put("brief", brief);
  put("spawn", spawned);
  put("retire", retired);
  put(
    "orders",
    turn.orders?.filter((_, i) => acceptedIdx.has(i)),
  );
  put("cancel", [...canceled]);
  put("mute", muted);
  put("lookup", turn.lookup);
  put("waive", waived);
  put("finish", turn.finish);

  const fields = ["ask", "brief", "spawn", "retire", "orders", "cancel", "mute", "waive"];
  const rejections = fields.flatMap((f) => rej[f] ?? []);
  return {
    accepted,
    rejections,
    orders: records,
    bots: newBots,
    ...(worldSlugs.length > 0 ? { worldSlugs } : {}),
  };
}

/** The entity slugs a brief names: the player character's and the featured ones. */
function namedSlugs(b: Brief): string[] {
  const r = b.playerRole.value;
  return [...new Set([...(r.kind === "character" ? [r.slug] : []), ...b.featured.value])];
}

/** Checks that need only the order itself: id, bot, refs, known and live dependencies. */
function checkOrder(
  spec: OrderSpec,
  wb: Workbench,
  idx: DatasetIndex,
  bots: ReadonlyMap<BotId, BotRecord>,
  turnIds: ReadonlySet<OrderId>,
): Problem | Omit<Cand, "i" | "spec"> {
  if (wb.orders[spec.id]) return bad(".id", `order id ${spec.id} already exists`);
  const bot = bots.get(spec.to);
  if (!bot) return bad(".to", `there is no bot ${spec.to}`);
  if (!bot.alive) return bad(".to", `bot ${spec.to} is retired`);
  if (!isMaker(bot.type)) return bad(".to", `${bot.type} ${spec.to} takes no orders`);
  const role = roleProblem(bot.type);
  if (role) return bad(".to", role);
  const r = (spec.refs ?? []).findIndex((s) => !idx.bySlug.has(s));
  if (r !== -1) return bad(`.refs[${r}]`, `unknown dataset slug ${spec.refs?.[r]}`);
  // `checkWrites` and the role's preconditions run in `decide`.
  return dependsOnProblem(spec, wb, turnIds) ?? { bot, type: bot.type };
}

/** Every dependency is an existing order that may still complete, or one of this turn's; else the problem. */
function dependsOnProblem(
  spec: OrderSpec,
  wb: Workbench,
  turnIds: ReadonlySet<OrderId>,
): Problem | null {
  for (const [j, d] of (spec.dependsOn ?? []).entries()) {
    const old = wb.orders[d];
    if (old && DEAD.includes(old.state)) {
      return bad(`.dependsOn[${j}]`, `order ${d} ended ${old.state}; it won't complete`);
    }
    if (!old && !turnIds.has(d)) return bad(`.dependsOn[${j}]`, `there is no order ${d}`);
  }
  return null;
}

/** The `orders` part of `validateTurn`: item checks, then cycles, then dependency order. */
function validateOrders(
  turn: DirectorTurn,
  wb: Workbench,
  idx: DatasetIndex,
  now: number,
  bots: ReadonlyMap<BotId, BotRecord>,
  briefThisTurn: boolean,
  keys?: GateKeys,
): { records: OrderRecord[]; acceptedIdx: Set<number>; rejections: Rejection[] } {
  const specs = turn.orders ?? [];
  const byIdx = new Map<number, Rejection>();
  const reject = (i: number, p: Problem) =>
    byIdx.set(i, { path: `orders[${i}]${p.at}`, reason: p.reason });
  const turnIds = new Set(specs.map((s) => s.id));
  const cands = new Map<OrderId, Cand>();

  // 1. Item checks. A repeated id is rejected even when its first use was.
  for (const [i, spec] of specs.entries()) {
    const c =
      specs.findIndex((s) => s.id === spec.id) < i
        ? bad(".id", `order id ${spec.id} is used earlier in this turn`)
        : checkOrder(spec, wb, idx, bots, turnIds);
    if ("reason" in c) reject(i, c);
    else cands.set(spec.id, { i, spec, ...c });
  }

  // 2. Cycles among this turn's orders (existing orders can't depend on new ones).
  for (const cycle of cyclesOf(cands)) {
    const reason = `dependsOn forms a cycle: ${[...cycle, cycle[0]].join(" → ")}`;
    for (const id of cycle) {
      const c = cands.get(id);
      if (c) reject(c.i, bad(".dependsOn", reason));
    }
  }

  // 3. In dependency order (ties by position): cascade, order budget, lead style note, preconditions.
  const accepted = new Map<OrderId, Cand>();
  const records: OrderRecord[] = [];
  const open = (c: Cand) => !accepted.has(c.spec.id) && !byIdx.has(c.i);
  const ready = (c: Cand) =>
    (c.spec.dependsOn ?? []).every((d) => {
      const dep = cands.get(d);
      return dep === undefined || !open(dep);
    });
  for (let next = [...cands.values()].filter(open); next.length > 0; ) {
    // Cycles are gone, so some open order is always ready; `next[0]` only satisfies the type checker.
    const c = next.find(ready) ?? (next[0] as Cand);
    const p = decide(c, wb, accepted, records.length, briefThisTurn, keys);
    if ("reason" in p) reject(c.i, p);
    else {
      accepted.set(c.spec.id, c);
      records.push({
        id: c.spec.id,
        spec: c.spec,
        botId: c.bot.id,
        botType: c.type,
        origin: "director",
        state: "queued",
        attempt: 0,
        createdSeq: wb.seq + 1 + records.length,
        queuedAt: now,
        costUsd: 0,
        prefixKey: c.type,
        ...p,
      });
    }
    next = [...cands.values()].filter(open);
  }

  const rejections = [...byIdx.entries()].sort(([a], [b]) => a - b).map(([, r]) => r);
  return { records, acceptedIdx: new Set([...accepted.values()].map((c) => c.i)), rejections };
}

/**
 * The checks that need the turn's other decisions (`c`'s same-turn dependencies are decided): the problem, or what
 * the accepted order resolved to (its writes and module).
 */
function decide(
  c: Cand,
  wb: Workbench,
  accepted: ReadonlyMap<OrderId, Cand>,
  acceptedCount: number,
  briefThisTurn: boolean,
  keys?: GateKeys,
): Problem | Granted {
  const deps = c.spec.dependsOn ?? [];
  // Item checks made every dependency existing or same-turn; a same-turn one not accepted was rejected.
  const j = deps.findIndex((d) => !wb.orders[d] && !accepted.has(d));
  if (j !== -1) return bad(`.dependsOn[${j}]`, `depends on order ${deps[j]}, which was rejected`);
  const maxOrders = budgetLimits(wb).maxOrders;
  if (Object.keys(wb.orders).length + acceptedCount >= maxOrders) {
    return bad("", `the build has used its ${maxOrders} orders`);
  }
  const first =
    c.bot.ordersIssued === 0 &&
    !Object.values(wb.orders).some((o) => o.botId === c.bot.id) &&
    ![...accepted.values()].some((o) => o.bot.id === c.bot.id);
  if (c.bot.lead && first && !c.spec.styleNote?.trim()) {
    return bad(
      ".styleNote",
      `${c.bot.name} leads the ${c.type}s: its first order needs a styleNote`,
    );
  }
  const r = studioOrder(c.type, c.spec, wb, briefThisTurn ? "this-turn" : undefined, keys);
  if (!r.ok) return bad("", r.message);
  const { ok: _ok, ...granted } = r;
  return granted;
}

/** Cycles among the candidates' same-turn dependency edges (Tarjan), each in discovery order. */
function cyclesOf(cands: ReadonlyMap<OrderId, Cand>): OrderId[][] {
  const index = new Map<OrderId, number>();
  const low = new Map<OrderId, number>();
  const onStack = new Set<OrderId>();
  const stack: OrderId[] = [];
  const out: OrderId[][] = [];
  const edges = (id: OrderId) => (cands.get(id)?.spec.dependsOn ?? []).filter((d) => cands.has(d));
  const visit = (v: OrderId) => {
    index.set(v, index.size);
    low.set(v, index.get(v) ?? 0);
    stack.push(v);
    onStack.add(v);
    for (const w of edges(v)) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v) ?? 0, low.get(w) ?? 0));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v) ?? 0, index.get(w) ?? 0));
      }
    }
    if (low.get(v) !== index.get(v)) return;
    const scc: OrderId[] = [];
    for (let w = stack.pop(); w !== undefined; w = stack.pop()) {
      onStack.delete(w);
      scc.push(w);
      if (w === v) break;
    }
    if (scc.length > 1 || edges(v).includes(v)) out.push(scc.reverse());
  };
  for (const id of cands.keys()) if (!index.has(id)) visit(id);
  return out;
}
