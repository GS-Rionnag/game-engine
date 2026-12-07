// Publishing a freshly written staging folder as the kit's final folder, robust on Windows.
//
// A plain `renameSync(staging, out)` fails with EPERM/EBUSY/EACCES when an antivirus scanner or the search indexer is
// still holding files just written (it happened under Documents). So:
//   1. rename, retrying those codes with a growing pause, for a few seconds at most;
//   2. if it still fails, copy the staging folder to `out`, verify every file (path, size and sha256) against the
//      staging folder, and only then remove the staging folder;
//   3. `*.staging-*` siblings are always cleaned up, stale ones from earlier runs included.
// Every filesystem call goes through `fs`, so a test can inject the failures.
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { basename, dirname, join } from "node:path";

const RETRYABLE = new Set(["EPERM", "EBUSY", "EACCES"]);
/** Pauses between rename attempts (ms): 50 + 100 + 200 + 400 + 800 + 1000 + 1000 ≈ 3.5 s at most. */
const BACKOFF_MS = [50, 100, 200, 400, 800, 1000, 1000];

const defaultSleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Removes a folder, retrying the locks Windows reports; never throws (a leftover is only clutter). */
function removeQuietly(fs, path) {
  try {
    fs.rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Still locked: the next run's cleanup takes it.
  }
}

/** Deletes every `<base>.staging-*` folder next to `out`, except `keep`. */
export function cleanStaging(out, { fs = nodeFs, keep } = {}) {
  const dir = dirname(out);
  const prefix = `${basename(out)}.staging-`;
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (name.startsWith(prefix) && join(dir, name) !== keep) removeQuietly(fs, join(dir, name));
  }
}

/** Every file under `dir` as `/`-separated relative path → { size, sha256 }. */
function describeTree(fs, dir) {
  const files = new Map();
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!e.isFile()) continue;
    const full = join(e.parentPath, e.name);
    const bytes = fs.readFileSync(full);
    const rel = full
      .slice(dir.length + 1)
      .split("\\")
      .join("/");
    files.set(rel, {
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return files;
}

function sameTree(a, b) {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const w = b.get(k);
    if (!w || w.size !== v.size || w.sha256 !== v.sha256) return false;
  }
  return true;
}

/**
 * Replaces `out` with `staging`. Returns "rename" or "copy" (how it got there). Throws when neither worked; `out` is
 * then removed (never left half-written). Stale `*.staging-*` folders are removed either way.
 */
export function publishDir(staging, out, { fs = nodeFs, sleep = defaultSleep } = {}) {
  cleanStaging(out, { fs, keep: staging });
  removeQuietly(fs, out);
  fs.mkdirSync(dirname(out), { recursive: true });

  let lastError;
  for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
    try {
      fs.renameSync(staging, out);
      cleanStaging(out, { fs });
      return "rename";
    } catch (e) {
      if (!RETRYABLE.has(e?.code)) throw e;
      lastError = e;
      const pause = BACKOFF_MS[attempt];
      if (pause === undefined) break;
      sleep(pause);
    }
  }

  // Rename stays blocked: copy, verify, then drop the staging folder.
  try {
    removeQuietly(fs, out);
    fs.cpSync(staging, out, { recursive: true });
    if (!sameTree(describeTree(fs, staging), describeTree(fs, out))) {
      throw new Error("the copied kit differs from its staging folder");
    }
  } catch (e) {
    removeQuietly(fs, out);
    cleanStaging(out, { fs });
    throw new Error(
      `could not publish ${basename(out)}: rename failed (${lastError?.code}), copy failed (${e?.message})`,
    );
  }
  removeQuietly(fs, staging);
  cleanStaging(out, { fs });
  return "copy";
}
