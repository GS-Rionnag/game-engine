/**
 * Content-addressed memo of bot run results: key = sha256 of the canonical JSON of
 * `{promptFileHash, model, effort, inputSlice}` (object keys sorted at every depth, so key order never matters).
 * The file memo keeps one `<key>.json` per result, written to a temp file and renamed into place; an unreadable or
 * malformed file is a miss.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BotRunOutcome } from "./types";

export interface MemoKeyInput {
  promptFileHash: string;
  model: string;
  effort: string;
  inputSlice: unknown;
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
  const { promptFileHash, model, effort, inputSlice } = input;
  return createHash("sha256")
    .update(canonicalJson({ promptFileHash, model, effort, inputSlice }))
    .digest("hex");
}

const KEY = /^[0-9a-f]{64}$/;

function isOutcome(v: unknown): v is BotRunOutcome {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  switch (o.kind) {
    case "done":
      return typeof o.costUsd === "number";
    case "declined":
      return typeof o.reason === "string";
    case "needs-input":
      return typeof o.question === "string";
    default:
      return false;
  }
}

export function createFileMemo(dir: string): ResultMemo {
  const file = (key: string) => join(dir, `${key}.json`);
  return {
    async get(key) {
      if (!KEY.test(key)) return undefined;
      try {
        const v: unknown = JSON.parse(await readFile(file(key), "utf8"));
        return isOutcome(v) ? v : undefined;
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
