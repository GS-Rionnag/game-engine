/**
 * WO12.W11: `game.json` / `brief.md` derived from their records (record first, file second): a crash between the
 * two gets exactly one repair, in sync gets none, and the version bump stales an order that read the old file.
 */
import { readFileSync } from "node:fs";
import { Brief, type BriefRecord, GameJson, renderBriefMd as render } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { type BurrowAction, reduce, type Workbench } from "../../src/burrow";
import {
  engineFiles,
  gameJsonBytes,
  renderBriefMd,
  syncDerivedFiles,
} from "../../src/project/engine-files";
import { openStorePort } from "../../src/project/store-port";
import { makeBot, makeConfig, makeOrder, makeWb } from "../burrow/helpers";
import { MemoryBlobs } from "../fixtures/memory-fs-port";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../contracts/fixtures/${name}`, import.meta.url), "utf8"));
const game = GameJson.parse(fixture("game.phaser.json"));
const record: BriefRecord = {
  version: 1,
  brief: Brief.parse(fixture("brief.json")),
  status: "approved",
  by: "director",
  at: "2026-12-06T00:00:00.000Z",
};
const text = (b: Uint8Array) => new TextDecoder().decode(b);

function studio(extra: Partial<Workbench> = {}) {
  const blobs = new MemoryBlobs();
  let wb = makeWb({
    config: makeConfig({ studio: true }),
    game,
    brief: { records: [record], approved: 1, nextVersion: 2 },
    ...extra,
  });
  return {
    blobs,
    wb: () => wb,
    apply: (...actions: BurrowAction[]) => {
      for (const a of actions) wb = reduce(wb, a).wb;
    },
  };
}

describe("rendering", () => {
  it("writes game.json as canonical JSON with LF, whatever the key order", () => {
    const shuffled = Object.fromEntries(Object.entries(game).reverse()) as GameJson;
    const bytes = gameJsonBytes(shuffled);
    expect(bytes).toEqual(gameJsonBytes(game));
    const out = text(bytes);
    expect(out.endsWith("}\n")).toBe(true);
    expect(out).not.toContain("\r");
    expect(Object.keys(JSON.parse(out))).toEqual(Object.keys(game).sort());
    expect(GameJson.parse(JSON.parse(out))).toEqual(game);
    expect(() => gameJsonBytes({ ...game, engineVersion: "0.0.1" })).toThrow();
  });

  it("renders brief.md from the record's brief", () => {
    expect(renderBriefMd(record)).toBe(render(record.brief));
    expect(renderBriefMd(record).startsWith("# Lanternfall Run\n")).toBe(true);
  });

  it("puts every blob before answering the action", async () => {
    const blobs = new MemoryBlobs();
    const a = await engineFiles(blobs, "brief", [
      { path: "game.json", bytes: gameJsonBytes(game) },
    ]);
    expect(a).toMatchObject({ t: "files.engine", reason: "brief", files: [{ path: "game.json" }] });
    const w = a.files[0];
    expect(w !== undefined && "hash" in w && blobs.blobs.has(w.hash)).toBe(true);
    await expect(engineFiles(blobs, "brief", [])).rejects.toThrow(/1 to 200/);
  });
});

describe("syncDerivedFiles", () => {
  it("derives both files once; in sync it writes nothing", async () => {
    const s = studio();
    const first = await syncDerivedFiles(s.wb(), s.blobs);
    expect(first).toHaveLength(1);
    expect(first[0]?.files.map((f) => f.path)).toEqual(["game.json", "brief.md"]);
    s.apply(...first);
    expect(s.wb().files?.["game.json"]).toMatchObject({ by: "engine", version: 1 });

    const puts = s.blobs.puts;
    expect(await syncDerivedFiles(s.wb(), s.blobs)).toEqual([]);
    expect(s.blobs.puts).toBe(puts);
  });

  it("repairs exactly once after a crash between the record and its file", async () => {
    const s = studio();
    s.apply(...(await syncDerivedFiles(s.wb(), s.blobs)));
    // game.write landed (record first); the crash came before its files.engine.
    s.apply({ t: "game.write", game: { ...game, title: "Sample Runner II" } });
    const repair = await syncDerivedFiles(s.wb(), s.blobs);
    expect(repair).toHaveLength(1);
    expect(repair[0]?.files.map((f) => f.path)).toEqual(["game.json"]);
    s.apply(...repair);
    expect(await syncDerivedFiles(s.wb(), s.blobs)).toEqual([]);
    const entry = s.wb().files?.["game.json"];
    const bytes = await s.blobs.get(entry?.hash ?? "");
    expect(JSON.parse(text(bytes)).title).toBe("Sample Runner II");
  });

  it("derives nothing before a record exists", async () => {
    const wb = { brief: { records: [{ ...record, status: "proposed" as const }], nextVersion: 2 } };
    expect(await syncDerivedFiles(wb, new MemoryBlobs())).toEqual([]);
  });

  it("bumps the version so an order that read game.json goes stale", async () => {
    const s = studio({
      orders: {
        "o-1": makeOrder({
          id: "o-1",
          botType: "coder",
          botId: "coder-1",
          slot: null,
          state: "running",
          attempt: 1,
          readVersions: {},
          writes: ["src/game/**"],
          module: "game-core",
        }),
      },
      bots: { "coder-1": makeBot({ type: "coder" }) },
      leases: { writers: {}, held: [{ glob: "src/game/**", order: "o-1" }] },
    });
    s.apply(...(await syncDerivedFiles(s.wb(), s.blobs)));
    const port = openStorePort({ wb: s.wb, orderId: "o-1", blobs: s.blobs });
    expect((await port.read("game.json")).ok).toBe(true);
    expect(port.stalePaths()).toEqual([]);

    s.apply({ t: "game.write", game: { ...game, title: "Retitled" } });
    expect(port.stalePaths()).toEqual([]); // the record alone changes no file
    s.apply(...(await syncDerivedFiles(s.wb(), s.blobs)));
    expect(port.stalePaths()).toEqual(["game.json"]);
    expect(await port.write("src/game/a.ts", "x")).toMatchObject({ ok: false, code: "stale" });
  });
});
