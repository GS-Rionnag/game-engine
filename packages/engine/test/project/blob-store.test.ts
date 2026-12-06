import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILE_LIMITS, type Sha256 } from "@ce/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type BlobErrorCode,
  type BlobStore,
  BlobStoreError,
  openBlobStore,
  pruneChildren,
} from "../../src/project/blob-store";
import { type FsDeps, nodeFs } from "../../src/project/fs-deps";

const sha = (b: Uint8Array): Sha256 => createHash("sha256").update(b).digest("hex");
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
const text = (b: Uint8Array): string => new TextDecoder().decode(b);

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}
function deferred(): Deferred {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

let root: string;
let dir: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ce-blobs-"));
  dir = join(root, "blobs");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const pathOf = (h: string): string => join(dir, h.slice(0, 2), h.slice(2));

async function rejectsWith(p: Promise<unknown>, code: BlobErrorCode): Promise<void> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(BlobStoreError);
  expect((err as BlobStoreError).code).toBe(code);
}

/** Every file under `dir` (relative, `/`-joined), sorted. */
async function listAll(d: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(d, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...(await listAll(join(d, e.name), `${prefix}${e.name}/`)));
    else out.push(`${prefix}${e.name}`);
  }
  return out.sort();
}

/** Overwrite a blob's bytes in place (same inode), then restore (or bump) its mtime. */
async function tamper(h: string, content: Uint8Array, mtime?: Date): Promise<void> {
  const p = pathOf(h);
  const before = await stat(p);
  await writeFile(p, content);
  await utimes(p, before.atime, mtime ?? before.mtime);
}

describe("put and get", () => {
  it("round-trips bytes under their sha256, and a second put of the same bytes is a no-op", async () => {
    const s = openBlobStore(dir);
    const data = bytes("hello blob");
    const r = await s.put(data);
    expect(r).toEqual({ hash: sha(data), bytes: data.byteLength });
    expect(text(await s.get(r.hash))).toBe("hello blob");
    expect(await s.has(r.hash)).toBe(true);
    expect(await s.has(sha(bytes("never stored")))).toBe(false);

    const again = await s.put(data);
    expect(again).toEqual(r);
    expect(await listAll(dir)).toEqual([`${r.hash.slice(0, 2)}/${r.hash.slice(2)}`]);
  });

  it("stores the empty blob", async () => {
    const s = openBlobStore(dir);
    const r = await s.put(new Uint8Array(0));
    expect(r.bytes).toBe(0);
    expect((await s.get(r.hash)).byteLength).toBe(0);
  });

  it("names blobs blobs/<2>/<62 hex>, and refuses anything that is not a sha256", async () => {
    const s = openBlobStore(dir);
    const { hash } = await s.put(bytes("x"));
    expect((await stat(join(dir, hash.slice(0, 2), hash.slice(2)))).isFile()).toBe(true);
    for (const bad of ["", "../x", `${hash.slice(0, 63)}G`, hash.toUpperCase(), `${hash}0`]) {
      await rejectsWith(s.get(bad as Sha256), "invalid-hash");
      await expect(s.has(bad as Sha256)).resolves.toBe(false);
    }
  });

  it("reports a missing blob as `missing`", async () => {
    const s = openBlobStore(dir);
    await rejectsWith(s.get(sha(bytes("nope"))), "missing");
  });

  it("heals a corrupt blob when the right bytes are put again", async () => {
    const s = openBlobStore(dir);
    const { hash } = await s.put(bytes("right"));
    await tamper(hash, bytes("wrong"), new Date(Date.now() + 5000));
    await rejectsWith(s.get(hash), "corrupt");
    await s.put(bytes("right"));
    expect(text(await s.get(hash))).toBe("right");
  });
});

describe("durability", () => {
  /** Wraps `nodeFs`, recording the order of the calls that matter for crash safety. */
  function recording(platform: string): { fs: FsDeps; log: string[] } {
    const log: string[] = [];
    const tag = (p: string): string => (p.includes(".tmp-") ? "tmp" : p === dir ? "root" : "x");
    const fs: FsDeps = {
      ...nodeFs,
      platform,
      async open(p, flags) {
        const h = await nodeFs.open(p, flags);
        const kind = flags === "wx" ? "tmp" : p.includes(".tmp-") ? "tmp" : "dir";
        return {
          stat: () => h.stat(),
          readFile: () => h.readFile(),
          writeFile: async (d) => {
            log.push(`write:${kind}`);
            await h.writeFile(d);
          },
          sync: async () => {
            log.push(`fsync:${kind}`);
            await h.sync();
          },
          close: async () => {
            log.push(`close:${kind}`);
            await h.close();
          },
        };
      },
      async rename(a, b) {
        log.push(`rename:${tag(a)}->${tag(b)}`);
        await nodeFs.rename(a, b);
      },
    };
    return { fs, log };
  }

  it("on posix: temp write, file fsync, close, rename, then a folder fsync", async () => {
    const { fs, log } = recording("linux");
    await openBlobStore(dir, fs).put(bytes("durable"));
    expect(log.slice(0, 5)).toEqual([
      "write:tmp",
      "fsync:tmp",
      "close:tmp",
      "rename:tmp->x",
      // the shard folder first…
      "fsync:dir",
    ]);
    // …then each folder the put created on the way up: blobs/ itself, and the folder that holds it
    expect(log.filter((l) => l === "fsync:dir")).toHaveLength(3);
  });

  it("on win32: the same, but no folder fsync", async () => {
    const { fs, log } = recording("win32");
    await openBlobStore(dir, fs).put(bytes("durable"));
    expect(log).toEqual(["write:tmp", "fsync:tmp", "close:tmp", "rename:tmp->x"]);
  });

  it("a write that dies midway leaves no blob and no temp file, and the retry works", async () => {
    let failOnce = true;
    const fs: FsDeps = {
      ...nodeFs,
      async open(p, flags) {
        const h = await nodeFs.open(p, flags);
        if (flags !== "wx") return h;
        return {
          stat: () => h.stat(),
          readFile: () => h.readFile(),
          sync: () => h.sync(),
          close: () => h.close(),
          async writeFile(d) {
            if (failOnce) {
              failOnce = false;
              await h.writeFile(d.subarray(0, 3)); // a torn write
              throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
            }
            await h.writeFile(d);
          },
        };
      },
    };
    const s = openBlobStore(dir, fs);
    const data = bytes("0123456789");
    await expect(s.put(data)).rejects.toThrow("disk full");
    expect(await listAll(dir)).toEqual([]);
    await s.put(data);
    expect(text(await s.get(sha(data)))).toBe("0123456789");
  });

  it("ignores a torn temp file left by a crash, and gc cleans it up", async () => {
    const s = openBlobStore(dir);
    const { hash } = await s.put(bytes("kept"));
    const torn = join(dir, hash.slice(0, 2), ".tmp-deadbeefdeadbeef");
    await writeFile(torn, "half a blo");
    const stray = join(dir, "zz-not-a-shard");
    await mkdir(stray);

    expect(text(await s.get(hash))).toBe("kept");
    expect(await s.verify([hash])).toEqual([]);
    expect(await s.gc(new Set([hash]))).toBe(0); // no blob was collected…
    expect(await listAll(dir)).toEqual([
      `${hash.slice(0, 2)}/${hash.slice(2)}`, // …the torn temp is gone, the blob stays
    ]);
  });

  it("gc spares the temp file of a put in flight", async () => {
    const atRename = deferred();
    const gate = deferred();
    const fs: FsDeps = {
      ...nodeFs,
      async rename(a, b) {
        atRename.resolve();
        await gate.promise;
        await nodeFs.rename(a, b);
      },
    };
    const s = openBlobStore(dir, fs);
    const data = bytes("in flight");
    const put = s.put(data);
    await atRename.promise; // the temp file is written and fsynced; the rename has not happened
    const during = await listAll(dir);
    expect(during).toHaveLength(1);
    expect(during[0]).toMatch(/\/\.tmp-/);
    expect(await s.gc(new Set())).toBe(0);
    expect(await listAll(dir)).toEqual(during);
    gate.resolve();
    await put;
    expect(text(await s.get(sha(data)))).toBe("in flight");
  });
});

describe("gc racing a put", () => {
  it("spares a blob the put found already present", async () => {
    const data = bytes("already here");
    const h = sha(data);
    await openBlobStore(dir).put(data);
    const atStat = deferred();
    const gate = deferred();
    let first = true;
    const fs: FsDeps = {
      ...nodeFs,
      async stat(p) {
        if (first) {
          first = false;
          atStat.resolve();
          await gate.promise; // the put is paused before it has looked at the file
        }
        return nodeFs.stat(p);
      },
    };
    const s = openBlobStore(dir, fs);
    const put = s.put(data);
    await atStat.promise;
    expect(await s.gc(new Set())).toBe(0);
    gate.resolve();
    await expect(put).resolves.toEqual({ hash: h, bytes: data.byteLength });
    expect(await s.has(h)).toBe(true);
  });

  it("spares a blob whose rename just landed", async () => {
    const data = bytes("just renamed");
    const h = sha(data);
    const renamed = deferred();
    const gate = deferred();
    const fs: FsDeps = {
      ...nodeFs,
      async rename(a, b) {
        await nodeFs.rename(a, b);
        renamed.resolve();
        await gate.promise; // the blob is in place; the put has not returned
      },
    };
    const s = openBlobStore(dir, fs);
    const put = s.put(data);
    await renamed.promise;
    expect(await s.gc(new Set())).toBe(0);
    gate.resolve();
    await put;
    expect(await s.has(h)).toBe(true);
    expect(text(await s.get(h))).toBe("just renamed");
  });

  it("two puts of one hash keep the pin until both are done", async () => {
    const data = bytes("twice");
    const h = sha(data);
    const atRename = deferred();
    const gate = deferred();
    let renames = 0;
    const fs: FsDeps = {
      ...nodeFs,
      async rename(a, b) {
        await nodeFs.rename(a, b);
        if (++renames === 1) {
          atRename.resolve();
          await gate.promise;
        }
      },
    };
    const s = openBlobStore(dir, fs);
    const slow = s.put(data);
    await atRename.promise;
    await s.put(data); // finds the blob already there, returns at once
    expect(await s.gc(new Set())).toBe(0); // the slow put still pins it
    gate.resolve();
    await slow;
    expect(await s.has(h)).toBe(true);
    expect(await s.gc(new Set())).toBe(1); // unpinned now
  });

  it("a put that starts while gc is unlinking its blob waits, then rewrites it", async () => {
    const data = bytes("being collected");
    const h = sha(data);
    await openBlobStore(dir).put(data);
    const atUnlink = deferred();
    const gate = deferred();
    const fs: FsDeps = {
      ...nodeFs,
      async unlink(p) {
        if (p.endsWith(h.slice(2))) {
          atUnlink.resolve();
          await gate.promise;
        }
        await nodeFs.unlink(p);
      },
    };
    const s = openBlobStore(dir, fs);
    const collected = s.gc(new Set());
    await atUnlink.promise;
    const put = s.put(data); // pins while the unlink is in flight
    gate.resolve();
    expect(await collected).toBe(1);
    await put;
    expect(await s.has(h)).toBe(true);
    expect(text(await s.get(h))).toBe("being collected");
  });

  it("gc ignores a file that vanished under it", async () => {
    const s0 = openBlobStore(dir);
    const { hash } = await s0.put(bytes("vanishing"));
    const fs: FsDeps = {
      ...nodeFs,
      async unlink(p) {
        await nodeFs.unlink(p);
        throw Object.assign(new Error("ENOENT: already gone"), { code: "ENOENT" });
      },
    };
    expect(await openBlobStore(dir, fs).gc(new Set())).toBe(0);
    expect(await openBlobStore(dir).has(hash)).toBe(false);
  });
});

describe("verify", () => {
  it("detects tampering, a missing blob and a truncated one", async () => {
    const s = openBlobStore(dir);
    const a = (await s.put(bytes("aaaa"))).hash;
    const b = (await s.put(bytes("bbbb"))).hash;
    const c = (await s.put(bytes("cccc"))).hash;
    const gone = sha(bytes("never stored"));
    expect(await s.verify([a, b, c])).toEqual([]);

    // a fresh store has no cache, so it must hash
    await tamper(a, bytes("AAAA"));
    await writeFile(pathOf(b), "bb");
    const fresh = openBlobStore(dir);
    expect(await fresh.verify([a, b, c, gone, a])).toEqual([a, b, gone]);
    await rejectsWith(fresh.get(a), "corrupt");
    await rejectsWith(fresh.get(b), "corrupt");
    expect(text(await fresh.get(c))).toBe("cccc");
  });

  it("reports a bad hash string as bad", async () => {
    const s = openBlobStore(dir);
    expect(await s.verify(["nope" as Sha256])).toEqual(["nope"]);
  });
});

describe("the verified cache", () => {
  it("re-hashes only when stat (size, mtime, inode) changes", async () => {
    const s = openBlobStore(dir);
    const { hash } = await s.put(bytes("original!"));
    const p = pathOf(hash);
    // Pin the mtime to a whole millisecond so it can be restored exactly (a Date is millisecond-precise).
    const pinned = new Date(1_700_000_000_000);
    await utimes(p, pinned, pinned);
    expect(text(await s.get(hash))).toBe("original!"); // stat moved since put: hashes, caches the pinned stat

    // Same size, same mtime, same inode: the cache vouches for it, so no re-hash (the documented trade-off).
    await writeFile(p, bytes("ORIGINAL!"));
    await utimes(p, pinned, pinned);
    expect(text(await s.get(hash))).toBe("ORIGINAL!");
    expect(await s.verify([hash])).toEqual([]);

    // mtime moves: re-hash, and the corruption shows.
    await utimes(p, pinned, new Date(pinned.getTime() + 10_000));
    await rejectsWith(s.get(hash), "corrupt");
    expect(await s.verify([hash])).toEqual([hash]);

    // size moves (mtime restored): re-hash again.
    await s.put(bytes("original!")); // heals; the cache now holds the healed stat
    expect(await s.verify([hash])).toEqual([]);
    const healed = await stat(p);
    await writeFile(p, "short");
    await utimes(p, healed.atime, healed.mtime);
    expect(await s.verify([hash])).toEqual([hash]);
  });

  it("verify answers from stat alone for a clean blob", async () => {
    const reads: string[] = [];
    const fs: FsDeps = {
      ...nodeFs,
      async open(p, flags) {
        if (flags === "r") reads.push(p);
        return nodeFs.open(p, flags);
      },
    };
    const s = openBlobStore(dir, fs);
    const { hash } = await s.put(bytes("stat only"));
    reads.length = 0;
    await s.verify([hash]);
    await s.verify([hash]);
    expect(reads).toEqual([]); // the put already cached it; nothing was opened

    const fresh = openBlobStore(dir, fs);
    await fresh.verify([hash]); // cold: hashes once
    expect(reads).toHaveLength(1);
    await fresh.verify([hash]);
    await fresh.get(hash); // reads the bytes, but the hash is cached
    expect(reads).toHaveLength(2);
  });
});

describe("retry on transient errors", () => {
  const transient = (code: string) => Object.assign(new Error(`${code}: simulated`), { code });

  it("retries an EBUSY rename and succeeds", async () => {
    let calls = 0;
    const fs: FsDeps = {
      ...nodeFs,
      async rename(a, b) {
        calls++;
        if (calls <= 2) throw transient("EBUSY");
        await nodeFs.rename(a, b);
      },
    };
    const s = openBlobStore(dir, fs);
    const data = bytes("antivirus");
    await s.put(data);
    expect(calls).toBe(3);
    expect(text(await s.get(sha(data)))).toBe("antivirus");
    expect(await listAll(dir)).toHaveLength(1); // no temp file left
  });

  it("retries EPERM and EACCES on reads too", async () => {
    const s0 = openBlobStore(dir);
    const { hash } = await s0.put(bytes("readable"));
    const codes = ["EPERM", "EACCES"];
    const fs: FsDeps = {
      ...nodeFs,
      async open(p, flags) {
        const code = flags === "r" ? codes.shift() : undefined;
        if (code) throw transient(code);
        return nodeFs.open(p, flags);
      },
    };
    const fresh = openBlobStore(dir, fs);
    expect(text(await fresh.get(hash))).toBe("readable");
    expect(codes).toEqual([]);
  });

  it("is bounded: three retries, then the error", async () => {
    let calls = 0;
    const fs: FsDeps = {
      ...nodeFs,
      async rename() {
        calls++;
        throw transient("EBUSY");
      },
    };
    const s = openBlobStore(dir, fs);
    await expect(s.put(bytes("stuck"))).rejects.toMatchObject({ code: "EBUSY" });
    expect(calls).toBe(4);
    expect(await listAll(dir)).toEqual([]); // the temp file was removed
  });

  it("treats a persistent EPERM rename as done when the blob landed and verifies", async () => {
    let calls = 0;
    const fs: FsDeps = {
      ...nodeFs,
      async rename(a, b) {
        calls++;
        if (calls === 1) await nodeFs.rename(a, b); // it took effect, but antivirus still reports EPERM
        throw transient("EPERM");
      },
    };
    const s = openBlobStore(dir, fs);
    const data = bytes("landed");
    await expect(s.put(data)).resolves.toEqual({ hash: sha(data), bytes: data.byteLength });
    expect(calls).toBe(4);
    expect(text(await s.get(sha(data)))).toBe("landed");
    expect(await listAll(dir)).toHaveLength(1); // no temp file left
  });

  it("still fails on a persistent EPERM when nothing landed", async () => {
    const fs: FsDeps = {
      ...nodeFs,
      async rename() {
        throw transient("EPERM");
      },
    };
    const s = openBlobStore(dir, fs);
    await expect(s.put(bytes("blocked"))).rejects.toMatchObject({ code: "EPERM" });
    expect(await listAll(dir)).toEqual([]);
  });

  it("does not retry other errors", async () => {
    let calls = 0;
    const fs: FsDeps = {
      ...nodeFs,
      async rename() {
        calls++;
        throw transient("ENOSPC");
      },
    };
    await expect(openBlobStore(dir, fs).put(bytes("x"))).rejects.toMatchObject({ code: "ENOSPC" });
    expect(calls).toBe(1);
  });
});

describe("copies are never links", () => {
  it("copyInto makes a real, independent copy (nlink = 1, different inode)", async () => {
    const src = openBlobStore(join(root, "parent", "blobs"));
    const dst = openBlobStore(join(root, "child", "blobs"));
    const a = (await src.put(bytes("shared one"))).hash;
    const b = (await src.put(bytes("shared two"))).hash;
    await src.copyInto(dst, [a, b, a]);

    for (const h of [a, b]) {
      const sp = join(root, "parent", "blobs", h.slice(0, 2), h.slice(2));
      const dp = join(root, "child", "blobs", h.slice(0, 2), h.slice(2));
      const [ss, ds] = [await stat(sp), await stat(dp)];
      expect(ss.nlink).toBe(1);
      expect(ds.nlink).toBe(1);
      if (ss.ino !== 0 && ds.ino !== 0) expect(ds.ino).not.toBe(ss.ino);
    }
    // The child stands alone once the parent is gone.
    await rm(join(root, "parent"), { recursive: true });
    expect(text(await dst.get(a))).toBe("shared one");
    expect(await dst.verify([a, b])).toEqual([]);
  });

  it("copyInto refuses a corrupt or missing source blob", async () => {
    const src = openBlobStore(join(root, "parent", "blobs"));
    const dst = openBlobStore(join(root, "child", "blobs"));
    const a = (await src.put(bytes("fine"))).hash;
    await rejectsWith(src.copyInto(dst, [sha(bytes("absent")), a]), "missing");
    await writeFile(join(root, "parent", "blobs", a.slice(0, 2), a.slice(2)), "FINE");
    await rejectsWith(openBlobStore(join(root, "parent", "blobs")).copyInto(dst, [a]), "corrupt");
    expect(await dst.has(a)).toBe(false);
  });

  it("refuses to read a blob with nlink > 1 (verify reports it too)", async () => {
    const s = openBlobStore(dir);
    const { hash } = await s.put(bytes("linked"));
    await link(pathOf(hash), join(root, "elsewhere"));
    expect((await stat(pathOf(hash))).nlink).toBe(2);

    const fresh = openBlobStore(dir);
    await rejectsWith(fresh.get(hash), "linked");
    expect(await fresh.verify([hash])).toEqual([hash]);
    expect(await fresh.has(hash)).toBe(false);
    // The cache does not outlive a link made after it was filled.
    await rejectsWith(s.get(hash), "linked");

    // A put heals it: the new file replaces the linked one and has one link.
    await s.put(bytes("linked"));
    expect((await stat(pathOf(hash))).nlink).toBe(1);
    expect(text(await s.get(hash))).toBe("linked");
  });
});

describe("gc", () => {
  it("deletes every blob outside the live set and keeps the live ones", async () => {
    const s = openBlobStore(dir);
    const hashes: Sha256[] = [];
    for (let i = 0; i < 12; i++) hashes.push((await s.put(bytes(`blob ${i}`))).hash);
    const live = new Set(hashes.filter((_, i) => i % 3 === 0));
    expect(await s.gc(live)).toBe(8);
    for (const h of hashes) expect(await s.has(h)).toBe(live.has(h));
    for (const h of live) expect(await s.verify([h])).toEqual([]);
    expect(await s.gc(live)).toBe(0);
    expect(await s.gc(new Set())).toBe(4);
    expect(await listAll(dir)).toEqual([]);
  });

  it("is a no-op on a store that was never written", async () => {
    expect(await openBlobStore(join(root, "none")).gc(new Set())).toBe(0);
  });

  it("a collected blob can be put again", async () => {
    const s = openBlobStore(dir);
    const { hash } = await s.put(bytes("again"));
    await s.gc(new Set());
    await rejectsWith(s.get(hash), "missing");
    await s.put(bytes("again"));
    expect(text(await s.get(hash))).toBe("again");
  });

  it("pruneChildren removes the folders not named (the play dists hook)", async () => {
    const dists = join(root, "dist");
    for (const k of ["aaa", "bbb", "ccc"]) {
      await mkdir(join(dists, k, "assets"), { recursive: true });
      await writeFile(join(dists, k, "assets", "game.js"), k);
    }
    expect(await pruneChildren(dists, new Set(["bbb"]))).toBe(2);
    expect(await readdir(dists)).toEqual(["bbb"]);
    expect(await pruneChildren(join(root, "no-such-dist"), new Set())).toBe(0);
  });
});

describe("size caps", () => {
  const cap = FILE_LIMITS.binaryBytes;

  it("accepts a blob of exactly the cap and refuses one byte more", async () => {
    const s = openBlobStore(dir);
    const exact = new Uint8Array(cap).fill(7);
    const r = await s.put(exact);
    expect(r.bytes).toBe(cap);
    expect((await s.get(r.hash)).byteLength).toBe(cap);
    await rejectsWith(s.put(new Uint8Array(cap + 1)), "too-large");
    expect(await listAll(dir)).toHaveLength(1);
  });

  it("get(h, maxBytes) refuses a larger blob without reading it, and accepts the boundary", async () => {
    const s = openBlobStore(dir);
    const { hash } = await s.put(bytes("12345"));
    expect((await s.get(hash, 5)).byteLength).toBe(5);
    await rejectsWith(s.get(hash, 4), "too-large");
    await rejectsWith(s.get(hash, -1), "too-large");
    expect((await s.get(hash, cap * 2)).byteLength).toBe(5); // never above the store's own cap
  });

  it("refuses to read an on-disk blob above the cap, even with a larger maxBytes", async () => {
    const big = new Uint8Array(cap + 1).fill(1);
    const h = sha(big);
    await mkdir(join(dir, h.slice(0, 2)), { recursive: true });
    await writeFile(pathOf(h), big);
    const s = openBlobStore(dir);
    await rejectsWith(s.get(h, cap + 10), "too-large");
    expect(await s.verify([h])).toEqual([h]);
  });

  it("copyInto copies a blob of exactly the cap", async () => {
    const src = openBlobStore(dir);
    const dst: BlobStore = openBlobStore(join(root, "child"));
    const ok = (await src.put(new Uint8Array(cap))).hash;
    await src.copyInto(dst, [ok]);
    expect(await dst.has(ok)).toBe(true);
  });
});
