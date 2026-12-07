/**
 * Publishing a dist under its key, robust on Windows (R2 fix; the same rules as `tools/game-kit/publish-dir.mjs`):
 *
 * 1. the files are written to a fresh staging folder in the project's `tmp/`;
 * 2. the staging folder is renamed to `dist/<key>`, retrying EPERM/EBUSY/EACCES (an antivirus scanner or the search
 *    indexer holding a file just written) with a growing pause, about 3.5 s at most;
 * 3. if the rename stays blocked, the staging folder is copied to `dist/<key>` and every file is read back and
 *    compared with the bytes the build made; a copy that differs is removed and the publish fails;
 * 4. the staging folder is always removed.
 *
 * A dist is content-addressed: when `dist/<key>` already exists (before or during the publish) it is kept as is.
 * Every filesystem call goes through `fs`, so a test can inject the failures.
 */
import { randomBytes } from "node:crypto";
import * as nodeFs from "node:fs/promises";
import { dirname, join } from "node:path";

/** The `node:fs/promises` calls the publish makes. */
export interface DistFs {
  mkdir(path: string, o: { recursive: true }): Promise<unknown>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  readFile(path: string): Promise<Uint8Array>;
  rename(from: string, to: string): Promise<void>;
  cp(from: string, to: string, o: { recursive: true }): Promise<void>;
  rm(path: string, o: { recursive: true; force: true }): Promise<void>;
  stat(path: string): Promise<{ isDirectory(): boolean }>;
}

const RETRYABLE = new Set(["EPERM", "EBUSY", "EACCES"]);
/** Pauses between rename attempts (ms): ≈ 3.5 s at most. */
const BACKOFF_MS = [50, 100, 200, 400, 800, 1000, 1000];

const codeOf = (e: unknown): string | undefined =>
  typeof e === "object" && e !== null ? (e as { code?: string }).code : undefined;

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

export async function publishDist(o: {
  tmpDir: string;
  distDir: string;
  key: string;
  files: ReadonlyMap<string, Uint8Array>;
  fs?: DistFs;
  sleep?: (ms: number) => Promise<void>;
}): Promise<"exists" | "rename" | "copy"> {
  const fs = o.fs ?? nodeFs;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const target = join(o.distDir, o.key);
  const exists = () =>
    fs.stat(target).then(
      (s) => s.isDirectory(),
      () => false,
    );
  if (await exists()) return "exists";
  const staging = join(o.tmpDir, `dist-${randomBytes(6).toString("hex")}`);
  const removeQuietly = (p: string) => fs.rm(p, { recursive: true, force: true }).catch(() => {});
  try {
    for (const [rel, bytes] of o.files) {
      const p = join(staging, rel);
      await fs.mkdir(dirname(p), { recursive: true });
      await fs.writeFile(p, bytes);
    }
    await fs.mkdir(o.distDir, { recursive: true });
    let lastCode: string | undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(staging, target);
        return "rename";
      } catch (e) {
        if (await exists()) return "exists"; // another writer published the same content first
        lastCode = codeOf(e);
        if (!RETRYABLE.has(lastCode ?? "")) throw e;
        const pause = BACKOFF_MS[attempt];
        if (pause === undefined) break;
        await sleep(pause);
      }
    }
    // The rename stays blocked: copy, then verify every file against the bytes the build made.
    try {
      await fs.cp(staging, target, { recursive: true });
      for (const [rel, bytes] of o.files) {
        if (!sameBytes(await fs.readFile(join(target, rel)), bytes)) {
          throw new Error(`${rel} differs after the copy`);
        }
      }
    } catch (e) {
      await removeQuietly(target);
      throw new Error(
        `could not publish dist ${o.key.slice(0, 12)}: rename failed (${lastCode}), copy failed (${e instanceof Error ? e.message : String(e)})`,
      );
    }
    return "copy";
  } finally {
    await removeQuietly(staging);
  }
}
