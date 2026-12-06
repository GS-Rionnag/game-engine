import { describe, expect, it } from "vitest";
import {
  buildDirectorSummary,
  estimateTokens,
  LEDGER_CAP_TOKENS,
  type LogMessage,
  type OrderRecord,
  type Workbench,
} from "../../src/burrow";
import type { CanonV2Issue } from "../../src/checks/canon-v2";
import { makeBot, makeOrder, makeWb } from "./helpers";

const WORLD = "WORLD MAP: Moth Warden (character), The Lantern Fen (place).";
const RULES = "RULES: you are the Director. Issue orders; never write content yourself.";

function issue(n: number, severity: "error" | "warning", message: string): CanonV2Issue {
  return {
    issueId: `i-${n}`,
    severity,
    code: "unknown-slug",
    message,
    slugs: [],
    path: `cast[${n}]`,
  };
}

function msg(seq: number, over: Partial<LogMessage> = {}): LogMessage {
  return {
    seq,
    from: "scribe-1",
    to: "archivist-1",
    kind: "say",
    text: `peer note ${seq}`,
    ...over,
  };
}

/** A small, realistic workbench: a request, an answer, a case, three orders, a canon error. */
function smallWb(): Workbench {
  return makeWb({
    version: 3,
    seq: 20,
    request: {
      prompt: "A mystery in a moth-lit fen",
      answers: [{ questionId: "tone", answer: "cozy" }],
    },
    slots: {
      case: {
        value: {
          culprit: "moth-warden",
          motive: "to keep the lantern lit",
          clues: [{ id: "c1" }, { id: "c2" }],
        },
        version: 2,
        fieldVersions: {},
        by: "o-1",
      },
    },
    bots: { "archivist-1": makeBot() },
    orders: {
      "o-1": makeOrder({
        id: "o-1",
        state: "completed",
        createdSeq: 2,
        spec: { id: "o-1", to: "archivist-1", task: "Draft lore" },
      }),
      "o-2": makeOrder({
        id: "o-2",
        slot: "case",
        state: "running",
        createdSeq: 4,
        botType: "planner",
        botId: "planner-1",
        stale: true,
      }),
      "o-3": makeOrder({
        id: "o-3",
        slot: "board",
        state: "queued",
        createdSeq: 6,
        noop: "nothing to do",
      }),
    },
    canon: {
      atVersion: 3,
      report: {
        errors: [issue(1, "error", "Unknown slug 'moth-king' in cast.")],
        warnings: [issue(2, "warning", "Name drift: 'Warden Moth'.")],
      },
    },
    questionCards: { used: 1, open: false },
    failuresBySlot: { case: 1 },
    costUsd: 1.234,
    messages: [
      msg(8),
      msg(12, {
        from: "customer",
        to: "director-1",
        kind: "say",
        text: "Make it spookier, please!",
      }),
    ],
    turns: [
      {
        n: 1,
        seq: 10,
        forced: false,
        appliedWritesBefore: 0,
        rejections: [{ path: "orders[2]", reason: "unknown ref moth-king" }],
      },
    ],
  });
}

const headings = (s: string) => s.split("\n").filter((l) => /^#{1,3} /.test(l));

describe("estimateTokens", () => {
  it("is chars/4 rounded up", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
  });
});

describe("buildDirectorSummary: layout", () => {
  it("emits fixed headings in a fixed order", () => {
    const s = buildDirectorSummary(smallWb(), {
      sinceSeq: 5,
      worldSummary: WORLD,
      staticRules: RULES,
    });
    expect(headings(s.static)).toEqual(["# RULES", "# WORLD"]);
    expect(headings(s.ledger)).toEqual([
      "# LEDGER",
      "## Request",
      "## Answers",
      "## Case",
      "## Orders",
      "## Open issues",
      "## Budgets",
    ]);
    expect(headings(s.delta)).toEqual(["# DELTA since seq 5"]);
  });

  it("static is the rules plus the world summary, nothing else", () => {
    const s = buildDirectorSummary(smallWb(), {
      sinceSeq: 0,
      worldSummary: WORLD,
      staticRules: RULES,
    });
    expect(s.static).toContain(RULES);
    expect(s.static).toContain(WORLD);
    expect(s.static.indexOf(RULES)).toBeLessThan(s.static.indexOf(WORLD));
  });

  it("renders request, answers, case digest, order table, issues and budgets", () => {
    const s = buildDirectorSummary(smallWb(), { sinceSeq: 0, worldSummary: WORLD });
    expect(s.ledger).toContain("A mystery in a moth-lit fen");
    expect(s.ledger).toContain("tone: cozy");
    expect(s.ledger).toMatch(/culprit: moth-warden/);
    expect(s.ledger).toMatch(/clues: 2/);
    expect(s.ledger).toMatch(/o-1 \| archivist-1 \| lore \| completed \| Draft lore/);
    expect(s.ledger).toMatch(/o-2 .*running.*stale/);
    expect(s.ledger).toMatch(/o-3 .*queued.*noop/);
    expect(s.ledger).toContain("Unknown slug 'moth-king' in cast.");
    expect(s.ledger).toContain("Name drift: 'Warden Moth'.");
    expect(s.ledger).toMatch(/turns: 1\/16/);
    expect(s.ledger).toMatch(/orders: 3\/30/);
    expect(s.ledger).toMatch(/cards: 1\/2/);
    expect(s.ledger).toMatch(/case: 1\/2/);
    expect(s.ledger).toContain("$1.23");
  });

  it("flags a canon report that is not for the current version", () => {
    const wb = smallWb();
    wb.version = 5;
    const s = buildDirectorSummary(wb, { sinceSeq: 0, worldSummary: WORLD });
    expect(s.ledger).not.toContain("Unknown slug 'moth-king'");
    expect(s.ledger).toMatch(/canon report is for v3/);
  });

  it("forwards inspector gate and tester reasons verbatim at the current version", () => {
    const wb = smallWb();
    wb.gates.inspector = {
      gate: "inspector",
      atVersion: 3,
      passed: false,
      detail: [
        "The butler is mentioned but never introduced.",
        { message: "Clue c2 contradicts the motive." },
      ],
    };
    wb.tester = {
      atVersion: 3,
      result: { ok: false, reasons: ["Ending unreachable from node n4."] },
    };
    const s = buildDirectorSummary(wb, { sinceSeq: 0, worldSummary: WORLD });
    expect(s.ledger).toContain("The butler is mentioned but never introduced.");
    expect(s.ledger).toContain("Clue c2 contradicts the motive.");
    expect(s.ledger).toContain("Ending unreachable from node n4.");
  });

  it("works on an empty workbench", () => {
    const s = buildDirectorSummary(makeWb(), { sinceSeq: 0, worldSummary: WORLD });
    expect(s.ledger).toContain("test prompt");
    expect(s.ledger).toMatch(/turns: 0\/16/);
    expect(s.delta).toContain("nothing new");
    expect(s.tokens).toBe(
      estimateTokens(s.static) + estimateTokens(s.ledger) + estimateTokens(s.delta),
    );
    expect(s.tokens).toBeLessThan(LEDGER_CAP_TOKENS);
  });
});

describe("buildDirectorSummary: delta", () => {
  it("includes only what happened after sinceSeq, customer messages verbatim", () => {
    const s = buildDirectorSummary(smallWb(), { sinceSeq: 10, worldSummary: WORLD });
    expect(s.delta).toContain("Make it spookier, please!");
    expect(s.delta).not.toContain("peer note 8");
    expect(s.delta).not.toContain("unknown ref moth-king"); // the turn at seq 10 is not after 10
    const earlier = buildDirectorSummary(smallWb(), { sinceSeq: 5, worldSummary: WORLD });
    expect(earlier.delta).toContain("peer note 8");
    expect(earlier.delta).toContain("unknown ref moth-king");
  });

  it("reports completions, failures, bounces and pending customer messages", () => {
    const wb = smallWb();
    wb.orders["o-4"] = makeOrder({
      id: "o-4",
      slot: "board",
      state: "failed",
      reason: "schema twice",
      createdSeq: 14,
    });
    wb.orders["o-5"] = makeOrder({ id: "o-5", slot: "lore", state: "completed", createdSeq: 15 });
    wb.messages.push(
      msg(16, {
        kind: "bounce",
        from: "tinker-1",
        orderId: "o-5",
        text: "Clue c1 has no reachable source.",
      }),
    );
    wb.pendingCustomer = ["Also add a dog."];
    const s = buildDirectorSummary(wb, { sinceSeq: 13, worldSummary: WORLD });
    expect(s.delta).toMatch(/o-4 failed.*schema twice/);
    expect(s.delta).toMatch(/o-5 completed/);
    expect(s.delta).toContain("Clue c1 has no reachable source.");
    expect(s.delta).toContain("Also add a dog.");
  });

  it("does not repeat a pending customer message already in the log", () => {
    const wb = smallWb();
    wb.pendingCustomer = ["Make it spookier, please!"];
    const s = buildDirectorSummary(wb, { sinceSeq: 0, worldSummary: WORLD });
    expect(s.delta.split("Make it spookier, please!").length - 1).toBe(1);
  });
});

describe("buildDirectorSummary: caching and determinism", () => {
  it("static is byte-identical across turns with different deltas", () => {
    const wb1 = smallWb();
    const wb2 = smallWb();
    wb2.seq = 99;
    wb2.messages.push(msg(50, { from: "customer", text: "new request" }));
    const a = buildDirectorSummary(wb1, { sinceSeq: 0, worldSummary: WORLD, staticRules: RULES });
    const b = buildDirectorSummary(wb2, { sinceSeq: 40, worldSummary: WORLD, staticRules: RULES });
    expect(a.delta).not.toBe(b.delta);
    expect(a.static).toBe(b.static);
  });

  it("is deterministic and ignores timestamps", () => {
    const a = buildDirectorSummary(smallWb(), {
      sinceSeq: 3,
      worldSummary: WORLD,
      staticRules: RULES,
    });
    const wb = smallWb();
    for (const o of Object.values(wb.orders)) {
      o.queuedAt = 123456;
      o.startedAt = 234567;
      o.endedAt = 345678;
    }
    const b = buildDirectorSummary(wb, { sinceSeq: 3, worldSummary: WORLD, staticRules: RULES });
    expect(b).toEqual(a);
    expect(
      buildDirectorSummary(smallWb(), { sinceSeq: 3, worldSummary: WORLD, staticRules: RULES }),
    ).toEqual(a);
  });

  it("does not mutate the workbench", () => {
    const wb = smallWb();
    const before = structuredClone(wb);
    buildDirectorSummary(wb, { sinceSeq: 0, worldSummary: WORLD });
    expect(wb).toEqual(before);
  });
});

/** 30 orders, 50 messages (10 from the customer, long peer chatter), a few canon issues. */
function bigWb(): { wb: Workbench; customer: string[]; issues: string[] } {
  const wb = makeWb({ version: 7, seq: 400, request: { prompt: "big build", answers: [] } });
  for (let i = 1; i <= 30; i++) {
    const id = `o-${i}`;
    const o: OrderRecord = makeOrder({
      id,
      slot: i % 3 === 0 ? "board" : "lore",
      state: i % 5 === 0 ? "running" : "completed",
      createdSeq: i,
      spec: {
        id,
        to: "archivist-1",
        task: `Task ${i}: ${"describe the lantern fen in detail ".repeat(30)}`,
      },
    });
    wb.orders[id] = o;
  }
  const customer: string[] = [];
  for (let i = 1; i <= 50; i++) {
    if (i % 5 === 0) {
      const text = `Customer wish number ${i}: ${"keep the moths friendly ".repeat(6)}`.trim();
      customer.push(text);
      wb.messages.push(msg(10 + i, { from: "customer", to: "director-1", text }));
    } else {
      wb.messages.push(
        msg(10 + i, { text: `peer ${i}: ${"long chatter about doors ".repeat(40)}` }),
      );
    }
  }
  const issues = [1, 2, 3, 4, 5].map(
    (n) => `Inspector issue ${n}: the ${"ghost ".repeat(20)}contradicts canon.`,
  );
  wb.canon = {
    atVersion: 7,
    report: { errors: issues.map((m, k) => issue(k, "error", m)), warnings: [] },
  };
  return { wb, customer, issues };
}

describe("buildDirectorSummary: cap", () => {
  it("keeps 30 orders + 50 messages within 8K tokens, customer messages and issues verbatim", () => {
    const { wb, customer, issues } = bigWb();
    const s = buildDirectorSummary(wb, { sinceSeq: 0, worldSummary: WORLD, staticRules: RULES });
    expect(s.tokens).toBeLessThanOrEqual(8000);
    expect(s.tokens).toBeLessThanOrEqual(LEDGER_CAP_TOKENS);
    for (const c of customer) expect(s.delta).toContain(c);
    for (const m of issues) expect(s.ledger).toContain(m);
  });

  it("drops oldest droppable delta items first, then collapses the order table", () => {
    const { wb } = bigWb();
    const opts = { sinceSeq: 30, worldSummary: WORLD, staticRules: RULES };
    const full = buildDirectorSummary(wb, { ...opts, capTokens: 1_000_000 });
    expect(full.delta).toContain("peer 21:");
    expect(full.ledger).toMatch(/o-1 \| archivist-1/);

    // Just under the full size: only the oldest peer digest goes.
    const slight = buildDirectorSummary(wb, { ...opts, capTokens: full.tokens - 20 });
    expect(slight.delta).not.toContain("peer 21:");
    expect(slight.delta).toContain("peer 49:");
    expect(slight.delta).toMatch(/older items omitted/);
    expect(slight.ledger).toMatch(/o-1 \| archivist-1/);
    expect(slight.tokens).toBeLessThanOrEqual(full.tokens - 20);

    // Far smaller: every droppable delta item is gone and the order table is counts only.
    const tight = buildDirectorSummary(wb, { ...opts, capTokens: 1 });
    expect(tight.delta).not.toMatch(/peer \d+:/);
    expect(tight.ledger).not.toMatch(/o-1 \| archivist-1/);
    expect(tight.ledger).toMatch(/completed: 24/);
    expect(tight.ledger).toMatch(/running: 6/);
  });

  it("never drops protected items; reports tokens honestly when over the cap", () => {
    const { wb, customer, issues } = bigWb();
    wb.orders["o-9"] = makeOrder({
      id: "o-9",
      state: "failed",
      reason: "hit the watchdog",
      createdSeq: 399,
    });
    wb.messages.push(
      msg(401, { kind: "bounce", from: "tinker-1", text: "Bounce: dialogue line l4 is missing." }),
    );
    wb.seq = 401;
    const s = buildDirectorSummary(wb, { sinceSeq: 0, worldSummary: WORLD, capTokens: 1 });
    for (const c of customer) expect(s.delta).toContain(c);
    for (const m of issues) expect(s.ledger).toContain(m);
    expect(s.delta).toContain("Bounce: dialogue line l4 is missing.");
    expect(s.delta).toMatch(/o-9 failed.*hit the watchdog/);
    expect(s.ledger).toMatch(/o-9/); // the failed order survives the collapsed table
    expect(s.tokens).toBeGreaterThan(1);
    expect(s.tokens).toBe(
      estimateTokens(s.static) + estimateTokens(s.ledger) + estimateTokens(s.delta),
    );
  });
});
