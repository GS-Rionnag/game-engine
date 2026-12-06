/**
 * WO12.B3b: the lease readers — scheduler admission by path leases, the work-key duplicate guard, cost lines by role and
 * module, and path / module subjects in the mailbox (Phase N §2.2, §2.6, §8 B3a entry).
 */
import { readFileSync } from "node:fs";
import { DesignMeta, type OrderState } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  checkPeerMessage,
  costLines,
  dupGuard,
  flagsFor,
  notices,
  type OrderRecord,
  resolveRecipient,
  type SchedulerInput,
  schedule,
  type Workbench,
} from "../../src/burrow";
import { makeBot, makeConfig, makeOrder, makeWb } from "./helpers";

const design = DesignMeta.parse(
  JSON.parse(
    readFileSync(new URL("../../../contracts/fixtures/design-meta.json", import.meta.url), "utf8"),
  ),
);

const NOW = 100_000;

interface Opts {
  type?: OrderRecord["botType"];
  module?: string;
  writes?: string[];
  state?: OrderState;
  queuedAt?: number;
  deps?: string[];
  /** Set the resolved record fields too (as `order.admit` leaves them). */
  resolved?: boolean;
}

/** A studio order: no slot, its module and writes on the spec (and the record when `resolved`). */
function sord(id: string, o: Opts = {}): OrderRecord {
  const botType = o.type ?? "coder";
  const base = makeOrder({ id, botType, botId: `${botType}-1` });
  return {
    ...base,
    spec: {
      ...base.spec,
      ...(o.module !== undefined ? { module: o.module } : {}),
      ...(o.writes !== undefined ? { writes: o.writes } : {}),
      ...(o.deps !== undefined ? { dependsOn: o.deps } : {}),
    },
    slot: null,
    state: o.state ?? "queued",
    queuedAt: o.queuedAt ?? 0,
    prefixKey: id,
    ...(o.resolved && o.writes !== undefined ? { writes: o.writes } : {}),
    ...(o.resolved && o.module !== undefined ? { module: o.module } : {}),
  };
}

function studioWb(
  orders: OrderRecord[],
  held: { glob: string; order: string }[] = [],
  extra: Partial<Workbench> = {},
): Workbench {
  return makeWb({
    config: makeConfig({ crew: "large", studio: true }),
    design,
    orders: Object.fromEntries(orders.map((o) => [o.id, o])),
    leases: { writers: {}, held },
    ...extra,
  });
}

function inp(wb: Workbench): SchedulerInput {
  return {
    wb,
    now: NOW,
    res: { at: NOW, freeMemMb: 64_000, cpus: 16 },
    throttle: Number.POSITIVE_INFINITY,
    prefix: {},
    lastSpawnAt: Number.NEGATIVE_INFINITY,
    mcpOrders: new Set(),
  };
}

describe("scheduler under config.studio: path leases", () => {
  it("a blocked admit waits, then admits once the holder releases", () => {
    const a = sord("a", { module: "game-core", state: "running", resolved: true });
    const b = sord("b", { module: "game-core", writes: ["src/game/player.ts"] });
    const held = [
      { glob: "src/game/**", order: "a" },
      { glob: "src/main.ts", order: "a" },
    ];
    const blocked = schedule(inp(studioWb([a, b], held)));
    expect(blocked.admit).toEqual([]);
    expect(blocked.waits).toEqual({ b: "scope" });
    expect(blocked.refused).toBeUndefined();

    const done = { ...a, state: "completed" as const };
    const free = schedule(inp(studioWb([done, b], [])));
    expect(free.admit).toEqual(["b"]);
    expect(free.waits).toEqual({});
  });

  it("two queued orders on overlapping globs: only the better-ranked is admitted", () => {
    const first = sord("a", { module: "game-core", queuedAt: 1 });
    const second = sord("b", { module: "game-core", writes: ["src/game/x.ts"], queuedAt: 2 });
    const r = schedule(inp(studioWb([first, second])));
    expect(r.admit).toEqual(["a"]);
    expect(r.waits).toEqual({ b: "scope" });
  });

  it("disjoint globs are admitted together", () => {
    const r = schedule(
      inp(studioWb([sord("a", { module: "game-core" }), sord("b", { module: "hud" })])),
    );
    expect(r.admit.sort()).toEqual(["a", "b"]);
  });

  it("a refused admit is reported once, never admitted and never a wait", () => {
    const bad = sord("bad", { module: "no-such-module" });
    const wb = studioWb([bad, sord("ok", { module: "hud" })]);
    const r = schedule(inp(wb));
    expect(r.admit).toEqual(["ok"]);
    expect(r.waits).toEqual({});
    expect(Object.keys(r.refused ?? {})).toEqual(["bad"]);
    expect(r.refused?.bad).toMatch(/^unknown-module: /);

    // Once the engine fails it, the order is terminal and the scheduler never mentions it again.
    const failed = studioWb([{ ...bad, state: "failed" }, sord("ok", { module: "hud" })]);
    expect(schedule(inp(failed)).refused).toBeUndefined();
  });

  it("refuses writes outside the role and read-only paths", () => {
    const wb = studioWb([
      sord("ro", { module: "game-core", writes: ["src/ce/index.ts"] }),
      sord("outside", { type: "scribe", module: "text", writes: ["src/game/a.ts"] }),
    ]);
    const r = schedule(inp(wb));
    expect(r.admit).toEqual([]);
    expect(Object.keys(r.refused ?? {}).sort()).toEqual(["outside", "ro"]);
  });

  it("an order whose dependency is not done waits before its writes are checked", () => {
    const dep = sord("dep", { module: "hud" });
    const late = sord("late", { module: "no-such-module", deps: ["dep"] });
    const r = schedule(inp(studioWb([dep, late])));
    expect(r.waits).toEqual({ late: "dependency" });
    expect(r.refused).toBeUndefined();
  });

  it("an admitted order already holds its lease: it is not re-checked or blocked by it", () => {
    const a = sord("a", { module: "game-core", state: "admitted", resolved: true });
    const held = [{ glob: "src/game/**", order: "a" }];
    const r = schedule(inp(studioWb([a], held)));
    expect(r.start).toEqual(["a"]);
    expect(r.refused).toBeUndefined();
  });

  it("a mystery build ignores modules and writes: no refusals, slot leases as before", () => {
    const o = { ...sord("m", { module: "no-such-module" }), slot: "lore" };
    const wb = makeWb({
      config: makeConfig({ crew: "large" }),
      orders: { m: o },
      leases: { writers: {} },
    });
    const r = schedule(inp(wb));
    expect(r.admit).toEqual(["m"]);
    expect(r.refused).toBeUndefined();
  });
});

describe("dupGuard by work key (studio)", () => {
  it("attaches a second order on the same module", () => {
    const live = sord("a", { module: "hud", state: "running", resolved: true });
    const wb = studioWb([live]);
    const next = sord("b", { module: "hud" });
    expect(dupGuard(wb, null, next)).toEqual({ kind: "attach", to: "a" });
    expect(dupGuard(wb, null, sord("c", { module: "game-core" }))).toEqual({ kind: "new" });
  });

  it("attaches orders on the same writes that differ only in case, order and nothing else", () => {
    const live = sord("a", {
      type: "builder",
      writes: ["src/Foo.ts", "src/bar.ts"],
      resolved: true,
    });
    const wb = studioWb([live]);
    const same = sord("b", { type: "builder", writes: ["src/bar.ts", "src/foo.ts"] });
    expect(dupGuard(wb, null, same)).toEqual({ kind: "attach", to: "a" });
    const other = sord("c", { type: "builder", writes: ["src/bar.ts"] });
    expect(dupGuard(wb, null, other)).toEqual({ kind: "new" });
  });

  it("ignores terminal and already-attached orders; attaches to the earliest live one", () => {
    const done = { ...sord("a", { module: "hud" }), state: "completed" as const, createdSeq: 1 };
    const attached = { ...sord("b", { module: "hud" }), attachedTo: "c", createdSeq: 2 };
    const live = { ...sord("c", { module: "hud" }), createdSeq: 3 };
    expect(dupGuard(studioWb([done, attached, live]), null, sord("d", { module: "hud" }))).toEqual({
      kind: "attach",
      to: "c",
    });
    expect(dupGuard(studioWb([done]), null, sord("d", { module: "hud" }))).toEqual({
      kind: "new",
    });
  });

  it("escalates a work key with two failures, by module or by writes", () => {
    const wb = studioWb([], [], { failuresByWork: { hud: 2, "src/foo.ts": 3 } });
    expect(dupGuard(wb, null, sord("a", { module: "hud" }))).toEqual({
      kind: "escalate",
      failures: 2,
    });
    expect(dupGuard(wb, null, sord("b", { type: "builder", writes: ["src/FOO.ts"] }))).toEqual({
      kind: "escalate",
      failures: 3,
    });
    expect(dupGuard(wb, null, sord("c", { module: "game-core" }))).toEqual({ kind: "new" });
  });

  it("an order that writes nothing is always new; a mystery build keys on the slot", () => {
    expect(dupGuard(studioWb([]), null, sord("a", { type: "critic" }))).toEqual({ kind: "new" });
    const live = makeOrder({ id: "a", slot: "lore", state: "running" });
    const wb = makeWb({ orders: { a: live } });
    expect(dupGuard(wb, "lore")).toEqual({ kind: "attach", to: "a" });
    // a studio order handed to a mystery build is still keyed by its slot
    expect(dupGuard(wb, "lore", sord("b", { module: "hud" }))).toEqual({
      kind: "attach",
      to: "a",
    });
  });
});

describe("cost lines by role and module", () => {
  it("groups spend by role and module, biggest first", () => {
    const orders = [
      { ...sord("a", { module: "hud" }), costUsd: 0.5 },
      { ...sord("b", { module: "hud" }), costUsd: 0.25 },
      { ...sord("c", { module: "game-core" }), costUsd: 1 },
      { ...sord("d", { type: "builder" }), costUsd: 0.1 },
    ];
    const lines = costLines(studioWb(orders));
    expect(lines).toEqual([
      { role: "coder", module: "game-core", orders: 1, usd: 1 },
      { role: "coder", module: "hud", orders: 2, usd: 0.75 },
      { role: "builder", orders: 1, usd: 0.1 },
    ]);
  });

  it("the independent-orders notice counts path-disjoint orders, not slots", () => {
    const wb = studioWb(
      [
        sord("a", { module: "game-core", queuedAt: 1 }),
        sord("b", { module: "game-core", writes: ["src/game/x.ts"], queuedAt: 2 }),
        sord("c", { module: "hud", queuedAt: 3 }),
      ],
      [],
      { config: makeConfig({ crew: "large", studio: true }) },
    );
    expect(notices(wb).join(" ")).toContain("2 independent orders");
  });

  it("a lease held by a running order blocks overlapping orders in the notice", () => {
    const run = sord("r", { module: "game-core", state: "running", resolved: true });
    const wb = studioWb(
      [
        run,
        sord("b", { module: "game-core", writes: ["src/game/x.ts"] }),
        sord("c", { module: "hud" }),
      ],
      [{ glob: "src/game/**", order: "r" }],
    );
    // running (1) + hud (1); b is blocked by r's lease (it would be 3 without the path check)
    expect(notices(wb).join(" ")).toContain("although 2 independent orders");
  });
});

describe("mailbox subjects are project paths or `module <id>` (studio)", () => {
  const crew = (): Workbench => {
    const hud = sord("o-hud", { module: "hud", state: "running", resolved: true });
    const core = sord("o-core", { module: "game-core", state: "running", resolved: true });
    return studioWb(
      [
        { ...hud, botId: "coder-hud" },
        { ...core, botId: "coder-core" },
      ],
      [
        { glob: "src/hud/**", order: "o-hud" },
        { glob: "src/game/**", order: "o-core" },
      ],
      {
        bots: {
          "coder-hud": makeBot({ id: "coder-hud", type: "coder" }),
          "coder-core": makeBot({ id: "coder-core", type: "coder" }),
          "artist-1": makeBot({ id: "artist-1", type: "artist" }),
        },
      },
    );
  };

  it("resolves a type address to the owner of a path", () => {
    expect(resolveRecipient(crew(), "artist-1", "coder", { path: "src/hud/bar.ts" })).toEqual({
      ok: true,
      botId: "coder-hud",
    });
    expect(resolveRecipient(crew(), "artist-1", "coder", { path: "SRC/Game/a.ts" })).toEqual({
      ok: true,
      botId: "coder-core",
    });
  });

  it("resolves a type address to the owner of a module", () => {
    expect(resolveRecipient(crew(), "artist-1", "coder", { module: "game-core" })).toEqual({
      ok: true,
      botId: "coder-core",
    });
  });

  it("two coders and no subject stays ambiguous", () => {
    const r = resolveRecipient(crew(), "artist-1", "coder");
    expect(r.ok).toBe(false);
  });

  it("flags a scope conflict named by path and by module", () => {
    const wb = crew();
    const send = (from: string, text: string) => ({
      seq: wb.seq + 1,
      from,
      to: "artist-1",
      kind: "heads-up" as const,
      text,
    });
    wb.messages = [
      send("coder-core", "I'll rewrite src/hud/bar.ts to fit."),
      send("coder-hud", "I will fix module game-core soon."),
    ].map((m, i) => ({ ...m, seq: i + 1 }));
    const subjects = flagsFor(wb, { sinceSeq: 0 })
      .filter((f) => f.kind === "scope-conflict")
      .map((f) => f.subject)
      .sort();
    expect(subjects).toEqual(["module game-core", "src/hud/bar.ts"]);
  });

  it("flags a disagreement on one path (case-folded)", () => {
    const wb = crew();
    wb.messages = [
      {
        seq: 1,
        from: "coder-hud",
        to: "artist-1",
        kind: "heads-up",
        text: "src/hud/bar.ts is fine.",
      },
      {
        seq: 2,
        from: "coder-core",
        to: "artist-1",
        kind: "heads-up",
        text: "I disagree: SRC/hud/bar.ts is wrong.",
      },
    ];
    const f = flagsFor(wb, { sinceSeq: 0 }).find((x) => x.kind === "disagreement");
    expect(f?.subject).toBe("src/hud/bar.ts");
  });

  it("checkPeerMessage routes a type address by a path subject", () => {
    const wb = crew();
    const r = checkPeerMessage(wb, {
      from: "artist-1",
      to: "coder",
      kind: "heads-up",
      text: "the sprite sheet moved",
      subject: { path: "src/hud/bar.ts" },
    });
    expect(r.ok && r.routed.to).toBe("coder-hud");
  });

  it("a mystery build does not read paths as subjects", () => {
    const wb = { ...crew(), config: makeConfig({ crew: "large" }) };
    wb.messages = [
      {
        seq: 1,
        from: "coder-core",
        to: "artist-1",
        kind: "heads-up",
        text: "I'll rewrite src/hud/bar.ts.",
      },
    ];
    expect(flagsFor(wb, { sinceSeq: 0 })).toEqual([]);
  });
});
