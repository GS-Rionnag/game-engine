import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AssetProvenance, CreditsFile, FILE_LIMITS, OPENVERSE_NOTICE } from "@ce/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reduce } from "../../src/burrow/state";
import type { FileRecord } from "../../src/burrow/types";
import { type BlobStore, openBlobStore } from "../../src/project/blob-store";
import { creditsAction, importProject, RemixRefusedError } from "../../src/project/remix";
import { game } from "../build/helpers";
import { makeConfig, makeWb } from "../burrow/helpers";
import { approved } from "../burrow/studio-fixtures";

let root: string;
let parent: BlobStore;
let child: BlobStore;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ce-remix-"));
  parent = openBlobStore(join(root, "parent"));
  child = openBlobStore(join(root, "child"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const enc = (s: string) => new TextEncoder().encode(s);

async function rec(
  path: string,
  text: string,
  over: Partial<FileRecord> = {},
): Promise<FileRecord> {
  const { hash, bytes } = await parent.put(enc(text));
  return { path, hash, bytes, version: 3, by: "coder-1", ...over };
}

async function childFiles(): Promise<string[]> {
  try {
    return (await readdir(join(root, "child"), { recursive: true, withFileTypes: true }))
      .filter((e) => e.isFile())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

describe("importProject (remix)", () => {
  it("copies the parent's bot files (never links), leaving engine-made files behind", async () => {
    const files = [
      await rec("src/main.ts", "import './game/sim';\n"),
      await rec("src/game/sim.ts", "export const sim = 1;\n"),
      await rec("assets/hero.png", "\u0089PNG fake"),
      await rec("src/ce/index.ts", "// the parent's old kit\n", { by: "engine" }),
      await rec("src/ce/world-data.ts", "// old world\n", { by: "engine" }),
      await rec("game.json", "{}", { by: "engine" }),
      await rec("brief.md", "# brief\n", { by: "engine" }),
      await rec("src/old.ts", "gone\n", { deleted: true }),
    ];
    const out = await importProject({ files, blobs: parent }, child);
    expect(out.files.map((f) => f.path)).toEqual([
      "assets/hero.png",
      "src/game/sim.ts",
      "src/main.ts",
    ]);
    for (const f of out.files) {
      expect(await child.has(f.hash)).toBe(true);
      const p = join(root, "child", f.hash.slice(0, 2), f.hash.slice(2));
      expect((await stat(p)).nlink).toBe(1); // a copy, not a hard link
    }
    // The reducer takes the result as the remix's first action.
    const wb = reduce(makeWb({ config: makeConfig(), seq: 0 }), {
      t: "build.start",
      buildId: "remix-1",
      prompt: "remix",
      config: makeConfig(),
    } as never).wb;
    const imported = reduce(
      wb,
      {
        t: "project.import",
        from: { worldId: "synthetic", gameId: "parent-20261206-abc123" },
        files: out.files,
        brief: approved,
        game: game(),
      },
      { origin: "host" },
    ).wb;
    expect(Object.keys(imported.files ?? {}).sort()).toEqual([
      "assets/hero.png",
      "src/game/sim.ts",
      "src/main.ts",
    ]);
  });

  it.each([
    ["a path outside the project", { path: "../escape.ts" }, "invalid-path"],
    ["node_modules anywhere", { path: "src/node_modules/x.ts" }, "reserved-folder"],
    ["a bad extension", { path: "src/run.exe" }, "extension-not-allowed"],
    ["a hash that is a path", { hash: "../../../../etc/passwd" }, "invalid-hash"],
    ["a negative size", { bytes: -1 }, "invalid-size"],
    ["a size past the text cap", { bytes: FILE_LIMITS.textBytes + 1 }, "too-large"],
  ] as const)("refuses a hostile parent index: %s", async (_name, over, code) => {
    const good = await rec("src/main.ts", "ok\n");
    const bad = { ...(await rec("src/x.ts", "x\n")), ...over } as FileRecord;
    const err = await importProject({ files: [good, bad], blobs: parent }, child).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RemixRefusedError);
    expect((err as RemixRefusedError).code).toBe(code);
    expect(await childFiles()).toEqual([]); // refused before a byte was copied
  });

  it("refuses folded duplicates, too many files, an over-full project and malformed entries", async () => {
    const a = await rec("src/Game.ts", "a\n");
    const b = await rec("src/game.ts", "b\n");
    const refusal = (files: unknown[]) =>
      importProject({ files: files as FileRecord[], blobs: parent }, child).catch(
        (e: RemixRefusedError) => e.code,
      );
    expect(await refusal([a, b])).toMatch(/^(folded-duplicate|case-collision)$/);
    const many = Array.from({ length: FILE_LIMITS.files + 1 }, (_, i) => ({
      ...a,
      path: `src/f${i}.ts`,
    }));
    expect(await refusal(many)).toBe("too-many-files");
    const big = Array.from({ length: 13 }, (_, i) => ({
      ...a,
      path: `assets/a${i}.png`,
      bytes: FILE_LIMITS.binaryBytes,
    }));
    expect(await refusal(big)).toBe("project-full");
    expect(await refusal([a, null])).toBe("invalid-entry");
    expect(await childFiles()).toEqual([]);
  });

  it("refuses an index whose sizes lie or whose blobs are missing", async () => {
    const lying = { ...(await rec("src/main.ts", "0123456789\n")), bytes: 3 };
    const e1 = await importProject({ files: [lying], blobs: parent }, child).catch(
      (e: RemixRefusedError) => e,
    );
    expect(e1).toBeInstanceOf(RemixRefusedError);
    expect(["invalid-size", "copy-failed"]).toContain((e1 as RemixRefusedError).code);

    const missing = { ...(await rec("src/a.ts", "a\n")), hash: "f".repeat(64) };
    const e2 = await importProject({ files: [missing], blobs: parent }, child).catch(
      (e: RemixRefusedError) => e,
    );
    expect((e2 as RemixRefusedError).code).toBe("copy-failed");
  });
});

describe("importProject: provenance and credits (A4)", () => {
  const fixture = (): AssetProvenance[] =>
    (
      JSON.parse(
        readFileSync(
          new URL("../../../contracts/fixtures/provenance.json", import.meta.url),
          "utf8",
        ),
      ) as { files: AssetProvenance[] }
    ).files;

  it("keeps only the records of imported files, leaves CREDITS.json behind and re-renders it", async () => {
    const [coinP, rainP] = fixture() as [AssetProvenance, AssetProvenance];
    const coin = await rec("sounds/coin-pickup.ogg", "OggS coin");
    const rain = await rec("sounds/music/rain-loop.mp3", "ID3 rain");
    const credits = await rec("sounds/CREDITS.json", '{"files":[]}', { by: "engine" });
    const main = await rec("src/main.ts", "ok\n");
    const provenance = [
      { ...coinP, sha256: coin.hash },
      { ...rainP, sha256: "e".repeat(64) }, // the file changed after download: no longer this file's record
      { ...coinP, path: "sounds/gone.ogg", sha256: coin.hash }, // names no imported file
    ];
    const out = await importProject(
      { files: [coin, rain, credits, main], blobs: parent, provenance },
      child,
    );
    expect(out.files.map((f) => f.path)).toEqual([
      "sounds/coin-pickup.ogg",
      "sounds/music/rain-loop.mp3",
      "src/main.ts",
    ]);
    expect(out.provenance).toEqual([{ ...coinP, sha256: coin.hash }]);

    const a = await creditsAction(child, out.provenance);
    expect(a?.reason).toBe("credits");
    expect(a?.files.map((f) => f.path)).toEqual(["sounds/CREDITS.json"]);
    const written = a?.files[0] as { hash: string };
    const parsed = CreditsFile.parse(
      JSON.parse(new TextDecoder().decode(await child.get(written.hash))),
    );
    expect(parsed.files.map((f) => f.path)).toEqual(["sounds/coin-pickup.ogg"]);
    expect(await creditsAction(child, [])).toBeNull();

    // The reducer takes the import with its provenance, then the credits write.
    const wb = reduce(makeWb({ config: makeConfig(), seq: 0 }), {
      t: "build.start",
      buildId: "remix-2",
      prompt: "remix",
      config: makeConfig(),
    } as never).wb;
    const imported = reduce(
      wb,
      {
        t: "project.import",
        from: { worldId: "synthetic", gameId: "parent-20261206-abc123" },
        files: out.files,
        provenance: out.provenance,
        brief: approved,
        game: game(),
      },
      { origin: "host" },
    ).wb;
    const after = reduce(imported, a as never).wb;
    expect(after.files?.["sounds/credits.json"]?.by).toBe("engine");
  });

  it("renders the Openverse notice when a credited file came through Openverse", async () => {
    const [, rainP] = fixture() as [AssetProvenance, AssetProvenance];
    const rain = await rec("sounds/music/rain-loop.mp3", "ID3 rain");
    const out = await importProject(
      { files: [rain], blobs: parent, provenance: [{ ...rainP, sha256: rain.hash }] },
      child,
    );
    const a = await creditsAction(child, out.provenance);
    const written = a?.files[0] as { hash: string };
    const parsed = CreditsFile.parse(
      JSON.parse(new TextDecoder().decode(await child.get(written.hash))),
    );
    expect(parsed.notices).toEqual([OPENVERSE_NOTICE]);
  });
});
