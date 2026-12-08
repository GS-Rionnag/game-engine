/**
 * WO12.B7a — studio checks through the injected `BuildChecks` (Phase N §2.4, §2.6; W+T A3): `afterOrder` builds when
 * a project input changed and bounces error diagnostics to each file's last writer; an Inspector noop is never a
 * pass; `onFinishRefused` re-checks the last passed route before ordering a tester, and canon needs captured text.
 */
import { readFileSync } from "node:fs";
import {
  Brief,
  type BriefRecord,
  BuildResult,
  DesignMeta,
  type Diagnostic,
  type FuzzResult,
  ProofResult,
  type Sha256,
  type StringsReport,
  type TextEntry,
} from "@ce/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  type BuildChecks,
  type BurrowAction,
  composeStudioInspectorBrief,
  createChecksRunner,
  type FileRecord,
  type GateKeys,
  type OrderRecord,
  reduce,
  type Workbench,
} from "../../src/burrow";
import { FakeClock, makeBot, makeConfig, makeOrder, makeWb } from "./helpers";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));

const k = (c: string): Sha256 => c.repeat(64);
const P = k("1");
const D = k("2");
const C = k("3");
const I = k("4");

const BRIEF = Brief.parse(fixture("brief.json"));
const approved: BriefRecord = {
  version: 1,
  brief: BRIEF,
  status: "approved",
  by: "director",
  at: "2026-12-06T00:00:00.000Z",
};
const DESIGN = DesignMeta.parse(fixture("design-meta.json"));
const CLEAN = BuildResult.parse({
  ...(fixture("build-result.json") as object),
  key: P,
  dist: { key: D, bytes: 100 },
});
const PROOF = ProofResult.parse({ ...(fixture("proof-passed.json") as object), key: D });
const CAPTURED = PROOF.capturedText?.hash as Sha256;
const ENTRIES: TextEntry[] = [{ f: 3, until: 9, text: "Hello", source: "canvas" }];
const STRINGS: StringsReport = { key: P, strings: [], truncated: false };
const FUZZ: FuzzResult = {
  key: D,
  runs: 10,
  frames: 600,
  crashes: [],
  stuck: [],
  wins: [],
  passed: true,
};

const failing = (diagnostics: Diagnostic[], key: Sha256 = k("6")): BuildResult =>
  BuildResult.parse({
    mode: "test",
    key,
    ok: false,
    diagnostics,
    counts: { errors: diagnostics.filter((d) => d.severity === "error").length, warnings: 0 },
    truncated: false,
    durationMs: 5,
  });
const err = (file?: string, message = "Type 'string' is not assignable."): Diagnostic => ({
  source: "tsc",
  severity: "error",
  ...(file !== undefined ? { file, line: 3, col: 7 } : {}),
  message,
  code: "TS2322",
});

const rec = (path: string, by: string): FileRecord => ({
  path,
  hash: k("a"),
  bytes: 10,
  version: 1,
  by,
});

const coderOrder = (over: Partial<OrderRecord> = {}): OrderRecord =>
  makeOrder({
    id: "o-code",
    botId: "coder-1",
    botType: "coder",
    reads: [],
    state: "completed",
    module: "game-core",
    writes: ["src/game/**", "src/main.ts"],
    spec: { id: "o-code", to: "coder-1", task: "code", module: "game-core" },
    ...over,
  });

function studio(over: Partial<Workbench> = {}): Workbench {
  return makeWb({
    config: makeConfig({ critics: "off" }),
    status: "running",
    brief: { records: [approved], approved: 1, nextVersion: 2 },
    design: DESIGN,
    bots: {
      "director-1": makeBot({ id: "director-1", type: "director", name: "Dee" }),
      "coder-1": makeBot({ id: "coder-1", type: "coder", name: "Cody" }),
      "builder-1": makeBot({ id: "builder-1", type: "builder", name: "Bea" }),
    },
    orders: { "o-code": coderOrder() },
    files: { "src/game/main.ts": rec("src/game/main.ts", "o-code") },
    version: 1,
    ...over,
  });
}

/** Fake build checks: the keys come from `keysOf`; every check is a spy. */
function checks(over: Partial<BuildChecks> = {}, keysOf?: (wb: Workbench) => GateKeys) {
  const b = {
    buildCheck: vi.fn(async () => CLEAN),
    extractStrings: vi.fn(async () => STRINGS),
    canon: vi.fn(() => ({ errors: [], warnings: [] })),
    keys: vi.fn(
      async (wb: Workbench): Promise<GateKeys> =>
        keysOf?.(wb) ?? {
          project: P,
          dist: D,
          ...(wb.strings ? { canon: C } : {}),
          ...(wb.canon ? { inspector: I } : {}),
        },
    ),
    replayProof: vi.fn(async (_route, recheckOf) => ({ ...PROOF, recheckOf })),
    fuzz: vi.fn(async () => FUZZ),
    capturedText: vi.fn(async (hash: Sha256) => (hash === CAPTURED ? ENTRIES : undefined)),
    ...over,
  } satisfies BuildChecks;
  return b;
}

const runner = (build?: BuildChecks) =>
  createChecksRunner({
    clock: new FakeClock(500),
    ...(build ? { build } : {}),
  });

const reduceAll = (wb: Workbench, acts: readonly BurrowAction[]): Workbench =>
  acts.reduce((cur, a) => reduce(cur, a).wb, wb);
const kinds = (acts: readonly BurrowAction[]) => acts.map((a) => a.t);

describe("afterOrder: build on a project change, bounce errors to the last writer", () => {
  it("a clean build after a code write: just build.result", async () => {
    const b = checks();
    const acts = await runner(b).afterOrder(studio(), "o-code", ["src/game/main.ts"]);
    expect(acts).toEqual([{ t: "build.result", result: CLEAN }]);
    expect(b.buildCheck).toHaveBeenCalledWith("test");
  });

  it("no build for unrelated writes, or when the test build is already at the project key", async () => {
    const b = checks();
    expect(await runner(b).afterOrder(studio(), "o-code", ["design.md", "lore/a.md"])).toEqual([]);
    const built = studio({ build: { test: CLEAN } });
    expect(await runner(b).afterOrder(built, "o-code", ["src/game/main.ts"])).toEqual([]);
    expect(b.buildCheck).not.toHaveBeenCalled();
  });

  it("errors bounce to the file's writer: a message and a fix order on the same module", async () => {
    const bad = failing([
      err("src/game/main.ts"),
      err("src/game/main.ts", "Cannot find name 'x'."),
    ]);
    const wb = studio();
    const acts = await runner(checks({ buildCheck: vi.fn(async () => bad) })).afterOrder(
      wb,
      "o-code",
      ["src/game/main.ts"],
    );
    expect(kinds(acts)).toEqual(["build.result", "message", "order.create"]);
    expect(acts[1]).toMatchObject({
      t: "message",
      msg: { from: "engine", to: "coder-1", kind: "bounce", orderId: "o-code" },
    });
    const text = (acts[1] as Extract<BurrowAction, { t: "message" }>).msg.text;
    expect(text).toContain("src/game/main.ts:3:7 [tsc TS2322]");
    expect(text).toContain("Cannot find name 'x'.");
    const order = (acts[2] as Extract<BurrowAction, { t: "order.create" }>).order;
    expect(order).toMatchObject({
      origin: "engine",
      botId: "coder-1",
      botType: "coder",
      module: "game-core",
      spec: { module: "game-core" },
      state: "queued",
    });
    expect(order.spec.task).toMatch(/^Fix the test build \(bounce 1 of 2\)/);
    // The actions reduce in order (the brief gate and the duplicate guard accept the fix order).
    const after = reduceAll(wb, acts);
    expect(after.build?.test).toEqual(bad);
    expect(after.orders[order.id]?.attachedTo).toBeUndefined();
  });

  it("a Builder's file gets a Builder fix order naming exactly the diagnosed files", async () => {
    const builder = makeOrder({
      id: "o-build",
      botId: "builder-1",
      botType: "builder",
      reads: [],
      state: "completed",
      writes: ["src/hud/bar.ts"],
    });
    const wb = studio({
      orders: { "o-code": coderOrder(), "o-build": builder },
      files: { "src/hud/bar.ts": rec("src/hud/bar.ts", "o-build") },
    });
    const bad = failing([err("src/hud/bar.ts")]);
    const acts = await runner(checks({ buildCheck: vi.fn(async () => bad) })).afterOrder(
      wb,
      "o-build",
      ["src/hud/bar.ts"],
    );
    const order = (
      acts.find((a) => a.t === "order.create") as Extract<BurrowAction, { t: "order.create" }>
    ).order;
    expect(order).toMatchObject({ botType: "builder", spec: { writes: ["src/hud/bar.ts"] } });
    expect(order.module).toBeUndefined();
    expect(() => reduceAll(wb, acts)).not.toThrow();
  });

  it("escalates to the Director: engine-written files, files with no writer, and errors without a file", async () => {
    const wb = studio({
      files: {
        "src/game/main.ts": rec("src/game/main.ts", "o-code"),
        "src/ce/index.ts": rec("src/ce/index.ts", "engine"),
      },
    });
    const bad = failing([err("src/ce/index.ts"), err(undefined, "esbuild crashed")]);
    const acts = await runner(checks({ buildCheck: vi.fn(async () => bad) })).afterOrder(
      wb,
      "o-code",
      ["src/game/main.ts"],
    );
    expect(kinds(acts)).toEqual(["build.result", "message"]);
    expect(acts[1]).toMatchObject({ msg: { to: "director-1", kind: "bounce" } });
    expect((acts[1] as Extract<BurrowAction, { t: "message" }>).msg.text).toMatch(
      /^Escalation: .*no file a bot wrote/,
    );
  });

  it("escalates once the work has bounced or failed twice; a live order on the work gets the message only", async () => {
    const bad = failing([err("src/game/main.ts")]);
    const b = checks({ buildCheck: vi.fn(async () => bad) });
    const tired = studio({ failuresByWork: { "game-core": 2 } });
    const a1 = await runner(b).afterOrder(tired, "o-code", ["src/game/main.ts"]);
    expect(kinds(a1)).toEqual(["build.result", "message"]);
    expect(a1[1]).toMatchObject({
      msg: { to: "director-1", text: expect.stringMatching(/work game-core/) },
    });

    const live = coderOrder({ id: "o-live", state: "running" });
    const busy = studio({ orders: { "o-code": coderOrder(), "o-live": live } });
    const a2 = await runner(b).afterOrder(busy, "o-code", ["src/game/main.ts"]);
    expect(kinds(a2)).toEqual(["build.result", "message"]);
    expect(a2[1]).toMatchObject({ msg: { to: "coder-1" } });
  });

  it("the engine's earlier bounces count toward the limit", async () => {
    const bad = failing([err("src/game/main.ts")]);
    const once = studio({
      failuresByWork: { "game-core": 1 },
      messages: [
        { seq: 1, from: "engine", to: "coder-1", kind: "bounce", text: "x", orderId: "o-code" },
      ],
    });
    const acts = await runner(checks({ buildCheck: vi.fn(async () => bad) })).afterOrder(
      once,
      "o-code",
      ["src/game/main.ts"],
    );
    expect(kinds(acts)).toEqual(["build.result", "message"]);
    expect(acts[1]).toMatchObject({ msg: { to: "director-1" } });
  });

  it("nothing without build checks, or after the build ended", async () => {
    expect(await runner().afterOrder(studio(), "o-code", ["src/game/main.ts"])).toEqual([]);
    const b = checks();
    expect(
      await runner(b).afterOrder(studio({ status: "finished" }), "o-code", ["src/a.ts"]),
    ).toEqual([]);
  });
});

describe("afterOrder: the Inspector's ruling is a gate record at the inspector key", () => {
  const inspector = (over: Partial<OrderRecord>): OrderRecord =>
    makeOrder({ id: "o-insp", botType: "inspector", state: "completed", ...over });
  const at = (o: OrderRecord) =>
    studio({
      orders: { "o-insp": o },
      canon: { atVersion: 1, key: C, report: { errors: [], warnings: [] } },
    });

  it("a pass verdict passes, keyed by the canon report it ruled on", async () => {
    const o = inspector({ report: { summary: "ok", verdict: "pass", claims: [], rulings: [] } });
    const acts = await runner(checks()).afterOrder(at(o), "o-insp", []);
    expect(acts).toEqual([
      {
        t: "gate.result",
        gate: "inspector",
        atVersion: 1,
        passed: true,
        detail: { verdict: "pass", summary: "ok" },
        key: I,
      },
      // The ruling reaches the Director as a message too (Z-L1d).
      {
        t: "message",
        msg: {
          from: "engine",
          to: "director-1",
          kind: "result",
          text: "Inspector ruling (o-insp): PASS — ok",
          orderId: "o-insp",
        },
      },
    ]);
  });

  it("an upheld warning, a report without a verdict, and a noop never pass", async () => {
    for (const o of [
      inspector({
        report: {
          verdict: "fail",
          rulings: [
            { issueId: "w-1", ruling: "uphold", reason: "invents a sister", route: "scribe" },
          ],
        },
      }),
      inspector({ report: { summary: "hm" } }),
      inspector({ noop: "nothing to rule on", report: { verdict: "pass" } }),
    ]) {
      const [gate] = await runner(checks()).afterOrder(at(o), "o-insp", []);
      expect(gate).toMatchObject({ t: "gate.result", gate: "inspector", passed: false });
    }
  });

  it("an unconfirmed claim is a warning, not a blocker; every reason reaches the detail with file:line (Z-L1d)", async () => {
    // L1 run 4's ruling: no warnings, one claim the Inspector could not confirm, verdict fail.
    const o = inspector({
      report: {
        summary: "The one asserted relationship is unconfirmed.",
        asks: ["Does the dataset hold wren-ostle-character located_in canal-district-location?"],
        verdict: "fail",
        claims: [
          {
            subject: "wren-ostle-character",
            relation: "located_in",
            object: "canal-district-location",
            at: { path: "src/text/strings.ts", line: 32 },
          },
        ],
        rulings: [],
      },
    });
    const [gate] = await runner(checks()).afterOrder(at(o), "o-insp", []);
    expect(gate).toMatchObject({ t: "gate.result", gate: "inspector", passed: true });
    const detail = JSON.stringify(gate && "detail" in gate ? gate.detail : {});
    expect(detail).toContain("The one asserted relationship is unconfirmed.");
    expect(detail).toContain(
      "claim wren-ostle-character located_in canal-district-location at src/text/strings.ts:32",
    );
    expect(detail).toContain("ask: Does the dataset hold");
    expect(detail).toContain("upheld no warning");

    // An upheld warning fails, and its ruling (with the route) is in the detail.
    const fail = inspector({
      report: {
        summary: "Invents a sister.",
        verdict: "fail",
        claims: [],
        rulings: [
          { issueId: "w-1", ruling: "uphold", reason: "invents a sister", route: "scribe" },
        ],
      },
    });
    const [g2] = await runner(checks()).afterOrder(at(fail), "o-insp", []);
    expect(g2).toMatchObject({ passed: false });
    expect(JSON.stringify(g2)).toContain("upheld w-1: invents a sister (fix: scribe)");
  });
});

describe("onFinishRefused (studio): the checks at fresh keys, in gate order", () => {
  it("runs build → recheck → fuzz → strings → canon, then orders the Inspector", async () => {
    const b = checks();
    const wb = studio({ passedProof: PROOF, proof: { ...PROOF, key: k("7") } });
    const acts = await runner(b).onFinishRefused(wb, undefined, "look at the hats");
    expect(kinds(acts)).toEqual([
      "build.result",
      "proof.result",
      "fuzz.result",
      "strings.result",
      "canon.result",
      "bot.spawn",
      "order.create",
    ]);
    expect(b.replayProof).toHaveBeenCalledWith(PROOF.route, "r-1");
    expect(acts[1]).toMatchObject({ result: { recheckOf: "r-1", key: D, passed: true } });
    expect(acts[3]).toEqual({ t: "strings.result", report: STRINGS, capturedHash: CAPTURED });
    expect(b.canon).toHaveBeenCalledWith(STRINGS, ENTRIES);
    expect(acts[4]).toMatchObject({ t: "canon.result", key: C });
    const order = (acts[6] as Extract<BurrowAction, { t: "order.create" }>).order;
    expect(order).toMatchObject({ botType: "inspector", origin: "engine" });
    expect(order.spec.task).toContain("look at the hats");
    expect(() => reduceAll(wb, acts)).not.toThrow();
  });

  it("only a failed re-check orders a tester", async () => {
    const failed = ProofResult.parse({
      ...PROOF,
      recheckOf: "r-1",
      replay: { ...PROOF.replay, won: false },
      passed: false,
    });
    const b = checks({ replayProof: vi.fn(async () => failed) });
    const wb = studio({
      build: { test: CLEAN },
      passedProof: PROOF,
      proof: { ...PROOF, key: k("7") },
    });
    const acts = await runner(b).onFinishRefused(wb);
    expect(kinds(acts)).toEqual(["proof.result", "bot.spawn", "order.create"]);
    const order = (acts[2] as Extract<BurrowAction, { t: "order.create" }>).order;
    expect(order).toMatchObject({ botType: "tester", origin: "engine" });
    expect(order.spec.task).toMatch(/re-check of route r-1 failed/);
    const after = reduceAll(wb, acts);
    expect(after.passedProof).toEqual(PROOF); // the last passed route is kept
  });

  it("with no passed route the first proof is a tester order; none while a tester order is live", async () => {
    const wb = studio({ build: { test: CLEAN } });
    expect(kinds(await runner(checks()).onFinishRefused(wb))).toEqual([
      "bot.spawn",
      "order.create",
    ]);
    const busy = studio({
      build: { test: CLEAN },
      orders: { "o-t": makeOrder({ id: "o-t", botType: "tester", state: "running" }) },
    });
    expect(await runner(checks()).onFinishRefused(busy)).toEqual([]);
  });

  it("canon never runs without the captured entries", async () => {
    const b = checks({ capturedText: vi.fn(async () => undefined) });
    const wb = studio({
      build: { test: CLEAN },
      proof: PROOF,
      passedProof: PROOF,
      fuzz: FUZZ,
      strings: { key: P, extracted: STRINGS, capturedHash: CAPTURED },
    });
    expect(await runner(b).onFinishRefused(wb)).toEqual([]);
    expect(b.canon).not.toHaveBeenCalled();
  });

  it("`missing` limits what is scheduled", async () => {
    const wb = studio();
    expect(await runner(checks()).onFinishRefused(wb, [{ gate: "canon", reason: "x" }])).toEqual(
      [],
    );
  });

  it("schedules nothing before a brief is approved", async () => {
    const b = checks();
    expect(await runner(b).onFinishRefused(makeWb({ version: 0 }))).toEqual([]);
  });
});

describe("ported from the mystery checks tests", () => {
  const issue = (id: string, severity: "error" | "warning", message: string) => ({
    issueId: id,
    severity,
    code: "unknown-slug" as const,
    message,
    path: "strings[0]",
    slugs: ["moth-king"],
  });

  it("composeStudioInspectorBrief lists warnings to rule on, errors for context, and the Director's hint", () => {
    expect(composeStudioInspectorBrief(studio())).toContain("Canon has not run yet.");
    const wb = studio({
      canon: {
        atVersion: 1,
        key: C,
        report: {
          errors: [issue("e-1", "error", "No such slug.")],
          warnings: [issue("w-1", "warning", "Name   drift\n here.")],
        },
      },
    });
    const brief = composeStudioInspectorBrief(wb, `  ${"look at the hats ".repeat(40)}`);
    expect(brief).toContain(`for build ${wb.buildId}`);
    expect(brief).toContain("## Warnings to adjudicate (1)");
    expect(brief).toContain(
      "- w-1 [unknown-slug] @ strings[0]: Name drift here. (slugs: moth-king)",
    );
    expect(brief).toContain("## Errors (1; no waiver, listed for context)");
    expect(brief).toContain("- e-1 [unknown-slug]");
    const hint = brief.split("> ")[1] ?? "";
    expect(hint.startsWith("look at the hats")).toBe(true);
    expect(hint.length).toBeLessThanOrEqual(400);
    expect(composeStudioInspectorBrief(wb)).not.toContain("Director's hint");
  });

  it("hires an Inspector when none is alive, and orders a live one otherwise", async () => {
    const ready = { passedProof: PROOF, proof: { ...PROOF, key: k("7") } };
    const gone = makeBot({ id: "inspector-1", type: "inspector", name: "Inspector", alive: false });
    const base = studio(ready);
    const hired = await runner(checks()).onFinishRefused(
      { ...base, bots: { ...base.bots, "inspector-1": gone } },
      [{ gate: "inspector", reason: "x" }],
    );
    // Only the Inspector is allowed: canon has not run, so nothing at all is scheduled yet.
    expect(hired).toEqual([]);
    const all = await runner(checks()).onFinishRefused({
      ...base,
      bots: { ...base.bots, "inspector-1": gone },
    });
    const spawn = all.find((a) => a.t === "bot.spawn") as Extract<BurrowAction, { t: "bot.spawn" }>;
    expect(spawn.bot).toMatchObject({ id: "inspector-2", type: "inspector", name: "Inspector" });
    const order = all.find((a) => a.t === "order.create") as Extract<
      BurrowAction,
      { t: "order.create" }
    >;
    expect(order.order.botId).toBe("inspector-2");

    const live = makeBot({ id: "inspector-1", type: "inspector", name: "Ida" });
    const reuse = await runner(checks()).onFinishRefused({
      ...base,
      bots: { ...base.bots, "inspector-1": live },
    });
    expect(reuse.some((a) => a.t === "bot.spawn")).toBe(false);
    expect(reuse.find((a) => a.t === "order.create")).toMatchObject({
      order: { botId: "inspector-1", botType: "inspector" },
    });
  });

  it("afterOrder escalates to the Director when the files' writer is retired", async () => {
    const base = studio();
    const wb = {
      ...base,
      bots: { ...base.bots, "coder-1": makeBot({ id: "coder-1", type: "coder", alive: false }) },
    };
    const bad = failing([err("src/game/main.ts")]);
    const acts = await runner(checks({ buildCheck: vi.fn(async () => bad) })).afterOrder(
      wb,
      "o-code",
      ["src/game/main.ts"],
    );
    expect(kinds(acts)).toEqual(["build.result", "message"]);
    expect(acts[1]).toMatchObject({ msg: { to: "director-1", kind: "bounce" } });
    expect((acts[1] as Extract<BurrowAction, { t: "message" }>).msg.text).toMatch(
      /coder-1, who wrote these files, is retired/,
    );
  });

  it("is deterministic and never mutates its input", async () => {
    const bad = failing([err("src/game/main.ts")]);
    const wb = studio({ passedProof: PROOF, proof: { ...PROOF, key: k("7") } });
    const before = structuredClone(wb);
    const once = async () => ({
      after: await runner(checks({ buildCheck: vi.fn(async () => bad) })).afterOrder(wb, "o-code", [
        "src/game/main.ts",
      ]),
      refused: await runner(checks()).onFinishRefused(wb, undefined, "hint"),
    });
    expect(await once()).toEqual(await once());
    expect(wb).toEqual(before);
  });
});
