/**
 * Content-addressed memo of bot run results: key = sha256 of the canonical JSON of
 * `{promptFileHash, model, effort, inputSlice}` (object keys sorted at every depth, so key order never matters).
 * The file memo keeps one `<key>.json` per result, written to a temp file and renamed into place; an unreadable or
 * malformed file is a miss.
 *
 * Studio (WO12.B8): the key adds the provider (always `"claude"`: every bot runs on Claude) and the CLI version, so a
 * new CLI never hits an old result. A result stores the commit's `writes` (and `reads`, `report`); a hit is valid only
 * if every blob those writes name still exists, which the host checks through the injected `hasBlob` (this module
 * never imports the blob store). A result with writes and no `hasBlob` is a miss: it cannot be verified.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BotRunOutcome, OrderRecord } from "./types";

/** Every bot runs on Claude (owner direction): a constant key field, never a per-role choice. */
const MEMO_PROVIDER = "claude";

export interface MemoKeyInput {
  promptFileHash: string;
  model: string;
  effort: string;
  inputSlice: unknown;
  /** Studio: the CLI version the run used. Present → the key also carries the provider. Mystery leaves it out. */
  cliVersion?: string | undefined;
}

export interface ResultMemo {
  get(key: string): Promise<BotRunOutcome | undefined>;
  put(key: string, outcome: BotRunOutcome): Promise<void>;
}

/** JSON with object keys sorted recursively; `undefined` members are dropped as `JSON.stringify` does. */
function canonicalJson(v: unknown): string {
  return JSON.stringify(v, (_k, value: unknown) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) sorted[k] = (value as Record<string, unknown>)[k];
    return sorted;
  });
}

export function memoKey(input: MemoKeyInput): string {
  const { promptFileHash, model, effort, inputSlice, cliVersion } = input;
  const studio = cliVersion === undefined ? {} : { provider: MEMO_PROVIDER, cliVersion };
  return createHash("sha256")
    .update(canonicalJson({ promptFileHash, model, effort, inputSlice, ...studio }))
    .digest("hex");
}

/**
 * The `memoKey` an order's `order.complete` carries. Mystery keeps the first key an order got (absent when it already
 * has one). Studio always records the fresh key (absent for a memo hit): `order.rerun` drops a stale run's key, and
 * the re-run records the key it was computed with. A noop keeps its key like any other result (the engine adds it
 * to every studio `order.complete`, noop or not).
 * @public
 */
export function completionMemoKey(
  order: Pick<OrderRecord, "memoKey">,
  fresh: string | undefined,
  studio: boolean,
): string | undefined {
  if (studio) return fresh;
  return order.memoKey === undefined ? fresh : undefined;
}

const KEY = /^[0-9a-f]{64}$/;
const MAX_WRITES = 200;

function isWrite(v: unknown): boolean {
  if (typeof v !== "object" || v === null) return false;
  const w = v as Record<string, unknown>;
  if (typeof w.path !== "string") return false;
  if (w.deleted === true) return true;
  return (
    typeof w.hash === "string" &&
    KEY.test(w.hash) &&
    typeof w.bytes === "number" &&
    Number.isInteger(w.bytes) &&
    w.bytes >= 0
  );
}

function isOutcome(v: unknown): v is BotRunOutcome {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  switch (o.kind) {
    case "done":
      return (
        typeof o.costUsd === "number" &&
        (o.writes === undefined ||
          (Array.isArray(o.writes) && o.writes.length <= MAX_WRITES && o.writes.every(isWrite))) &&
        (o.reads === undefined || Array.isArray(o.reads)) &&
        (o.report === undefined || (typeof o.report === "object" && o.report !== null))
      );
    case "declined":
      return typeof o.reason === "string";
    case "needs-input":
      return typeof o.question === "string";
    default:
      return false;
  }
}

export interface FileMemoDeps {
  /** Whether the blob store still holds `hash`. Without it a result that wrote files is never a hit. */
  hasBlob?: (hash: string) => Promise<boolean>;
}

/** Every blob the result's writes name exists (deletions name none). Nothing written → nothing to check. */
async function blobsExist(o: BotRunOutcome, deps: FileMemoDeps): Promise<boolean> {
  if (o.kind !== "done") return true;
  const hashes = new Set<string>();
  for (const w of o.writes ?? []) if ("hash" in w) hashes.add(w.hash);
  if (hashes.size === 0) return true;
  const { hasBlob } = deps;
  if (!hasBlob) return false;
  const found = await Promise.all([...hashes].map((h) => hasBlob(h).catch(() => false)));
  return found.every(Boolean);
}

export function createFileMemo(dir: string, deps: FileMemoDeps = {}): ResultMemo {
  const file = (key: string) => join(dir, `${key}.json`);
  return {
    async get(key) {
      if (!KEY.test(key)) return undefined;
      try {
        const v: unknown = JSON.parse(await readFile(file(key), "utf8"));
        if (!isOutcome(v)) return undefined;
        return (await blobsExist(v, deps)) ? v : undefined;
      } catch {
        return undefined; // missing or corrupt → miss
      }
    },
    async put(key, outcome) {
      if (!KEY.test(key)) throw new Error(`Not a memo key: ${key}`);
      await mkdir(dir, { recursive: true });
      const tmp = join(dir, `${key}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
      await writeFile(tmp, JSON.stringify(outcome));
      try {
        await rename(tmp, file(key));
      } catch (e) {
        await rm(tmp, { force: true });
        // Windows refuses to replace a file another reader holds open. The key is content-addressed, so the
        // result already there is an equally valid answer.
        if (!(await stat(file(key)).catch(() => undefined))) throw e;
      }
    },
  };
}
