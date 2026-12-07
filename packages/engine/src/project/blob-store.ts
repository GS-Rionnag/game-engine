/**
 * The per-game content-addressed blob store (WO12.W4, Phase W §1.11–13). A blob is named by its sha256 and lives at the
 * fixed-length path `<dir>/<2 hex>/<62 hex>`. Node `fs` only, behind `FsDeps`; the engine never imports Electron.
 *
 * - **Durable put.** Temp file in the destination folder (`.tmp-<rand>`, exclusive create) → write → fsync → close →
 *   rename onto the final name → fsync the folder (and any folder the put just created, up to the one that holds the
 *   first of them). Folder fsync is skipped on win32, which cannot open a directory. A crash leaves at most a stray
 *   temp file: nothing reads it, and `gc` removes it. A blob is therefore complete or absent, never torn.
 * - **Verified read.** Every read checks the sha256, but a *verified cache* remembers `hash → {size, mtimeMs, ino}`
 *   from when the blob last hashed clean and re-hashes only when that stat changes, so `fs_search` over 96 MiB does not
 *   hash it again per call. The threat is corruption, not an attacker: a same-size rewrite that also restores mtime and
 *   inode would pass (use a fresh store to force a full re-hash).
 * - **No links.** `copyInto` is a read plus a `put`, never `link`/`copyFile`, and a blob whose `nlink` is above 1 is
 *   refused on read (S2's reader does the same). `put` replaces such a file with a fresh single-link one.
 * - **Transient errors.** EBUSY/EPERM/EACCES (antivirus holding a fresh file) are retried 3 times with a short backoff.
 * - **Caps.** One blob is at most `FILE_LIMITS.binaryBytes`, the largest a project file may be. Per-file and project
 *   totals are the file store's to enforce; this is the backstop.
 * - **GC hook.** `gc(live)` deletes every blob outside `live` plus torn temp files; `pruneChildren` is the same idea
 *   for the play dists. The policy (what is live, which dists stay) belongs to the caller.
 *
 * **For W5 (lifecycle):** open ONE store per game directory (the in-flight bookkeeping and the verified cache are per
 * instance), and run `gc` only while no orders are running. A `put` pins its hash until it returns, so a concurrent
 * `gc` never removes a blob a put is about to report. But the window between a put returning and the journal record
 * that names the hash is NOT protected: a `gc` there, with a `live` set that does not yet include it, deletes the blob.
 */
import { createHash, randomBytes } from "node:crypto";
import { dirname, join, normalize } from "node:path";
import { FILE_LIMITS, Sha256 } from "@ce/contracts";
import { type FsDeps, type FsStat, nodeFs } from "./fs-deps";

export type BlobErrorCode = "invalid-hash" | "too-large" | "missing" | "corrupt" | "linked";

/** A refusal the store decided; raw I/O failures (ENOSPC, EIO, …) surface as Node's own errors. */
export class BlobStoreError extends Error {
  constructor(
    readonly code: BlobErrorCode,
    message: string,
    readonly hash?: string,
  ) {
    super(message);
    this.name = "BlobStoreError";
  }
}

export interface BlobStore {
  /** Hash, write durably (a no-op if the identical blob is already there and intact), and answer the hash. */
  put(b: Uint8Array): Promise<{ hash: Sha256; bytes: number }>;
  /**
   * The blob's bytes, hash-checked. Throws `BlobStoreError`: `missing`, `corrupt`, `linked` (nlink > 1) or
   * `too-large` (above `maxBytes`, itself never above the store cap; decided from stat, before reading).
   */
  get(h: Sha256, maxBytes?: number): Promise<Uint8Array>;
  /** A regular, single-link blob file exists. Existence only: `verify` checks the bytes. */
  has(h: Sha256): Promise<boolean>;
  /** The hashes (deduped, in input order) that are missing, corrupt, linked, oversized or not hashes at all. */
  verify(hs: Iterable<Sha256>): Promise<Sha256[]>;
  /** Delete every blob not in `live`, and torn temp files of puts that are not in flight. Answers blobs deleted. */
  gc(live: ReadonlySet<Sha256>): Promise<number>;
  /** Copy each blob (verified read, then `dst.put`) into `dst`. Never a link. */
  copyInto(dst: BlobStore, hs: Iterable<Sha256>): Promise<void>;
}

/** Retries after the first attempt, and the first backoff (doubling). */
const RETRIES = 3;
const BACKOFF_MS = 10;
const TRANSIENT = new Set(["EBUSY", "EPERM", "EACCES"]);
/** Folder fsync is a best effort: these mean "this platform or file system cannot". */
const NO_DIR_FSYNC = new Set(["EINVAL", "ENOTSUP", "EPERM", "EISDIR", "EBADF", "EACCES"]);
const TEMP_PREFIX = ".tmp-";
const SHARD = /^[0-9a-f]{2}$/;
const REST = /^[0-9a-f]{62}$/;

const errCode = (e: unknown): string | undefined =>
  typeof e === "object" && e !== null ? (e as { code?: string }).code : undefined;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Run `fn`, retrying the transient Windows errors (EBUSY/EPERM/EACCES) a bounded number of times. */
export async function retrying<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const code = errCode(e);
      if (attempt >= RETRIES || code === undefined || !TRANSIENT.has(code)) throw e;
      await sleep(BACKOFF_MS * 2 ** attempt);
    }
  }
}

const sha256 = (b: Uint8Array): Sha256 => createHash("sha256").update(b).digest("hex");

interface Seen {
  size: number;
  mtimeMs: number;
  ino: number;
}

const seenOf = (s: FsStat): Seen => ({ size: s.size, mtimeMs: s.mtimeMs, ino: s.ino });
const sameStat = (a: Seen, b: Seen): boolean =>
  a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino;

/** Open the store rooted at `dir` (created on first write). `fs` defaults to Node's. */
export function openBlobStore(dir: string, fs: FsDeps = nodeFs): BlobStore {
  const cap = FILE_LIMITS.binaryBytes;
  /** hash → the stat it had when it last hashed clean. */
  const verified = new Map<string, Seen>();
  /** Temp files of puts in flight, so `gc` never removes them. */
  const inFlight = new Set<string>();
  /** hash → how many `put`s of it are running (a refcount): `gc` leaves those blobs alone. */
  const pinned = new Map<string, number>();
  /** hash → the `gc` unlink in progress, which a `put` of the same hash waits out before it looks at the file. */
  const collecting = new Map<string, Promise<void>>();

  const shardOf = (h: string): string => join(dir, h.slice(0, 2));
  const pathOf = (h: string): string => join(dir, h.slice(0, 2), h.slice(2));

  function checkHash(h: string): asserts h is Sha256 {
    if (!Sha256.safeParse(h).success) {
      throw new BlobStoreError("invalid-hash", "Not a sha256 hash", String(h));
    }
  }

  /**
   * One verified read. The handle's own stat decides the link, size and cache questions, so they describe the bytes
   * that follow; the hash is computed only when the cache cannot vouch for that stat.
   */
  async function read(h: Sha256, maxBytes: number): Promise<Uint8Array> {
    const limit = Math.min(maxBytes, cap);
    let out: { st: FsStat; data: Uint8Array };
    try {
      out = await retrying(async () => {
        const f = await fs.open(pathOf(h), "r");
        try {
          const st = await f.stat();
          if (!st.isFile() || st.nlink > 1) {
            throw new BlobStoreError("linked", `Blob ${h} is not a single-link file`, h);
          }
          if (st.size > limit) {
            throw new BlobStoreError(
              "too-large",
              `Blob ${h} is ${st.size} bytes (limit ${limit})`,
              h,
            );
          }
          return { st, data: await f.readFile() };
        } finally {
          await f.close().catch(() => {});
        }
      });
    } catch (e) {
      if (errCode(e) === "ENOENT") throw new BlobStoreError("missing", `Blob ${h} is missing`, h);
      throw e;
    }
    const now = seenOf(out.st);
    const known = verified.get(h);
    if (known && sameStat(known, now) && out.data.byteLength === now.size) return out.data;
    if (sha256(out.data) !== h) {
      verified.delete(h);
      throw new BlobStoreError("corrupt", `Blob ${h} does not match its hash`, h);
    }
    verified.set(h, now);
    return out.data;
  }

  type Health = "ok" | "missing" | "bad";

  /** Is the blob there and intact? Answers from stat alone when the cache vouches for it. */
  async function health(h: string): Promise<Health> {
    if (!Sha256.safeParse(h).success) return "bad";
    const hash = h as Sha256;
    let st: FsStat;
    try {
      st = await retrying(() => fs.stat(pathOf(hash)));
    } catch (e) {
      if (errCode(e) === "ENOENT") return "missing";
      throw e;
    }
    if (!st.isFile() || st.nlink > 1) return "bad";
    const known = verified.get(hash);
    if (known && sameStat(known, seenOf(st))) return "ok";
    try {
      await read(hash, cap);
      return "ok";
    } catch (e) {
      if (e instanceof BlobStoreError) return e.code === "missing" ? "missing" : "bad";
      throw e;
    }
  }

  /** Fsync a folder; skipped on win32 and on file systems that cannot. */
  async function syncDir(path: string): Promise<void> {
    if (fs.platform === "win32") return;
    try {
      const f = await fs.open(path, "r");
      try {
        await f.sync();
      } finally {
        await f.close().catch(() => {});
      }
    } catch (e) {
      const code = errCode(e);
      if (code === undefined || !NO_DIR_FSYNC.has(code)) throw e;
    }
  }

  /** The folders a put changed: its shard, and every folder it created above it, up to the one holding the first. */
  async function syncFolders(shard: string, created: string | undefined): Promise<void> {
    await syncDir(shard);
    if (created === undefined) return;
    // Windows answers an extended-length (`\\?\`-prefixed) path from a recursive mkdir.
    const stop = normalize(dirname(created.replace(/^\\\\\?\\/, "")));
    for (let p = normalize(dirname(shard)); ; p = dirname(p)) {
      await syncDir(p);
      if (p === stop || p === dirname(p)) return;
    }
  }

  /** Write `b` to a fresh temp file in `shard`, fsynced. A failure removes the temp file and rethrows. */
  async function writeTemp(shard: string, b: Uint8Array): Promise<string> {
    return retrying(async () => {
      const tmp = join(shard, `${TEMP_PREFIX}${randomBytes(8).toString("hex")}`);
      inFlight.add(tmp);
      try {
        const f = await fs.open(tmp, "wx");
        try {
          await f.writeFile(b);
          await f.sync();
        } finally {
          await f.close().catch(() => {});
        }
        return tmp;
      } catch (e) {
        await fs.unlink(tmp).catch(() => {});
        inFlight.delete(tmp);
        throw e;
      }
    });
  }

  async function put(b: Uint8Array): Promise<{ hash: Sha256; bytes: number }> {
    if (b.byteLength > cap) {
      throw new BlobStoreError("too-large", `A blob is at most ${cap} bytes (got ${b.byteLength})`);
    }
    const hash = sha256(b);
    // Pinned from here (synchronously, before any await) until the put settles.
    pinned.set(hash, (pinned.get(hash) ?? 0) + 1);
    try {
      await collecting.get(hash); // a gc unlink that began before the pin must finish first
      return await putPinned(b, hash);
    } finally {
      const n = (pinned.get(hash) ?? 1) - 1;
      if (n > 0) pinned.set(hash, n);
      else pinned.delete(hash);
    }
  }

  async function putPinned(b: Uint8Array, hash: Sha256): Promise<{ hash: Sha256; bytes: number }> {
    const result = { hash, bytes: b.byteLength };
    if ((await health(hash)) === "ok") return result;

    const shard = shardOf(hash);
    const created = await retrying(() => fs.mkdir(shard));
    const tmp = await writeTemp(shard, b);
    try {
      await retrying(() => fs.rename(tmp, pathOf(hash)));
    } catch (e) {
      await fs.unlink(tmp).catch(() => {});
      // Antivirus can hold the target after the rename took effect: if the blob is there and verifies, it is done.
      if (errCode(e) === "EPERM" && (await health(hash)) === "ok") return result;
      throw e;
    } finally {
      inFlight.delete(tmp);
    }
    await syncFolders(shard, created);
    verified.set(hash, seenOf(await retrying(() => fs.stat(pathOf(hash)))));
    return result;
  }

  async function get(h: Sha256, maxBytes: number = cap): Promise<Uint8Array> {
    checkHash(h);
    return read(h, maxBytes);
  }

  async function has(h: Sha256): Promise<boolean> {
    if (!Sha256.safeParse(h).success) return false;
    try {
      const st = await retrying(() => fs.stat(pathOf(h)));
      return st.isFile() && st.nlink <= 1;
    } catch (e) {
      if (errCode(e) === "ENOENT") return false;
      throw e;
    }
  }

  async function verify(hs: Iterable<Sha256>): Promise<Sha256[]> {
    const bad: Sha256[] = [];
    for (const h of new Set(hs)) if ((await health(h)) !== "ok") bad.push(h);
    return bad;
  }

  async function names(path: string): Promise<string[]> {
    try {
      return await retrying(() => fs.readdir(path));
    } catch (e) {
      if (errCode(e) === "ENOENT") return [];
      throw e;
    }
  }

  /** Unlink, retrying transient errors; a file already gone is fine. Answers whether it was there. */
  async function unlinkQuietly(path: string): Promise<boolean> {
    try {
      await retrying(() => fs.unlink(path));
      return true;
    } catch (e) {
      if (errCode(e) === "ENOENT") return false;
      throw e;
    }
  }

  async function gc(live: ReadonlySet<Sha256>): Promise<number> {
    let deleted = 0;
    for (const shard of await names(dir)) {
      if (!SHARD.test(shard)) continue;
      for (const name of await names(join(dir, shard))) {
        const path = join(dir, shard, name);
        if (name.startsWith(TEMP_PREFIX)) {
          if (!inFlight.has(path)) await unlinkQuietly(path).catch(() => {});
          continue;
        }
        const hash = `${shard}${name}`;
        if (!REST.test(name) || live.has(hash as Sha256) || pinned.has(hash)) continue;
        // Announce the unlink before it starts, so a put that pins the hash meanwhile waits for it.
        const unlinking = unlinkQuietly(path).then((existed) => {
          verified.delete(hash);
          if (existed) deleted++;
        });
        collecting.set(
          hash,
          unlinking.then(
            () => {},
            () => {},
          ),
        );
        try {
          await unlinking;
        } finally {
          collecting.delete(hash);
        }
      }
    }
    return deleted;
  }

  async function copyInto(dst: BlobStore, hs: Iterable<Sha256>): Promise<void> {
    for (const h of new Set(hs)) {
      const copy = await dst.put(await get(h));
      if (copy.hash !== h)
        throw new BlobStoreError("corrupt", `Copy of ${h} hashed to ${copy.hash}`, h);
    }
  }

  return { put, get, has, verify, gc, copyInto };
}

/**
 * The play-dist half of GC: remove every child of `dir` (a `dist/` folder) whose name is not in `keep`, recursively.
 * Answers how many were removed; a missing `dir` is none. Which dists stay is the caller's policy.
 */
export async function pruneChildren(
  dir: string,
  keep: ReadonlySet<string>,
  fs: FsDeps = nodeFs,
): Promise<number> {
  let entries: string[];
  try {
    entries = await retrying(() => fs.readdir(dir));
  } catch (e) {
    if (errCode(e) === "ENOENT") return 0;
    throw e;
  }
  let removed = 0;
  for (const name of entries) {
    if (keep.has(name)) continue;
    await retrying(() => fs.rm(join(dir, name)));
    removed++;
  }
  return removed;
}
