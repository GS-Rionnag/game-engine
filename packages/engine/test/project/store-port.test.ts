/**
 * WO12.W9: FsPort over the live workbench — B3a's held leases bound writes, `wb.files` is re-read on every call (an
 * engine write stales a reader), the Builder writes only diagnosed files, and the outcome commits through the reducer.
 */
import type { BuildResult } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { type BurrowAction, reduce, type Workbench } from "../../src/burrow";
import { applyEngineWrites } from "../../src/burrow/files";
import type { FileWrite } from "../../src/burrow/types";
import { openStorePort, StorePortError } from "../../src/project/store-port";
import { makeBot, makeConfig, makeOrder, makeWb } from "../burrow/helpers";
import { MemoryBlobs } from "../fixtures/memory-fs-port";

const enc = (s: string) => new TextEncoder().encode(s);

/** A studio workbench whose files hold `seed` (engine-written), with one running `botType` order leasing `globs`. */
function studio(
  seed: Record<string, string>,
  botType: "coder" | "builder",
  globs: string[],
  extra: Partial<Workbench> = {},
) {
  const blobs = new MemoryBlobs();
  const writes: FileWrite[] = Object.entries(seed).map(([path, text]) => ({
    path,
    ...blobs.putSync(enc(text)),
  }));
  const seeded = applyEngineWrites({ files: {}, version: 0, writes });
  if (!seeded.ok) throw new Error(seeded.refusal.message);
  const order = makeOrder({
    id: "o-1",
    botType,
    botId: `${botType}-1`,
    slot: null,
    state: "running",
    attempt: 1,
    readVersions: {},
    writes: globs,
    ...(botType === "coder" ? { module: "game-core" } : {}),
  });
  let wb = makeWb({
    config: makeConfig({ studio: true }),
    version: seeded.version,
    files: seeded.files,
    orders: { "o-1": order },
    bots: { [`${botType}-1`]: makeBot({ type: botType }) },
    leases: { writers: {}, held: globs.map((glob) => ({ glob, order: "o-1" })) },
    ...extra,
  });
  const apply = (a: BurrowAction) => {
    wb = reduce(wb, a).wb;
  };
  const port = openStorePort({ wb: () => wb, orderId: "o-1", blobs });
  return { port, blobs, apply, wb: () => wb };
}

describe("openStorePort", () => {
  it("writes inside the order's held leases only, and commits through the reducer", async () => {
    const s = studio({ "src/game/main.ts": "main", "brief.md": "# B" }, "coder", ["src/game/**"]);
    expect((await s.port.write("src/game/new.ts", "export {};")).ok).toBe(true);
    expect(await s.port.write("src/ui/hud.ts", "x")).toMatchObject({
      ok: false,
      code: "not-leased",
    });
    expect((await s.port.read("brief.md")).ok).toBe(true);

    const { writes, reads } = s.port.outcome();
    s.apply({
      t: "order.complete",
      orderId: "o-1",
      writes,
      reads,
      costUsd: 0,
      report: { summary: "Added new.ts." },
    });
    expect(s.wb().files?.["src/game/new.ts"]).toMatchObject({ by: "o-1", bytes: 10 });
    expect(s.wb().orders["o-1"]?.state).toBe("completed");
  });

  it("re-reads wb.files on every call: an engine write stales the reader", async () => {
    const s = studio({ "src/game/main.ts": "main", "brief.md": "# B" }, "coder", ["src/game/**"]);
    expect((await s.port.read("brief.md")).ok).toBe(true);
    const next = s.blobs.putSync(enc("# B2"));
    s.apply({ t: "files.engine", reason: "brief", files: [{ path: "brief.md", ...next }] });
    const r = await s.port.write("src/game/main.ts", "x");
    expect(r).toMatchObject({ ok: false, code: "stale", stalePaths: ["brief.md"] });
  });

  it("gives the Builder only the failing build's error files", async () => {
    const failing: BuildResult = {
      mode: "test",
      key: "a".repeat(64),
      ok: false,
      diagnostics: [
        { source: "tsc", severity: "error", file: "src/game/main.ts", line: 1, message: "bad" },
        { source: "tsc", severity: "warning", file: "src/game/warn.ts", line: 1, message: "meh" },
      ],
      counts: { errors: 1, warnings: 1 },
      truncated: false,
      durationMs: 1,
    };
    const s = studio(
      { "src/game/main.ts": "main", "src/game/warn.ts": "w" },
      "builder",
      ["src/game/main.ts"],
      { build: { test: failing } },
    );
    expect((await s.port.write("src/game/main.ts", "fixed")).ok).toBe(true);
    expect((await s.port.write("src/game/warn.ts", "x")).ok).toBe(false);
  });

  it("refuses an unknown, idle or mystery order", () => {
    const blobs = new MemoryBlobs();
    const wb = makeWb({
      orders: {
        q: makeOrder({ id: "q", botType: "coder", state: "queued" }),
        p: makeOrder({ id: "p", botType: "planner", state: "running" }),
      },
    });
    const open = (orderId: string) => () => openStorePort({ wb: () => wb, orderId, blobs });
    expect(open("none")).toThrow(StorePortError);
    expect(open("q")).toThrow(/queued, not running/);
    expect(open("p")).toThrow(/planner order has no file tools/);
  });
});
