// Canonical JSON and the state hash for the game runtime (plan item 27; Phase N §1.3 `HASH_COVERS`).
//
// Canonical JSON: object keys sorted by UTF-16 code units, numbers as the shortest round-trip form (`String(n)`) with
// -0 written as 0, strings as `JSON.stringify` writes them (lone surrogates escaped). Refused with a
// `CanonicalJsonError`: undefined, NaN and ±Infinity, functions, symbols, bigints, class instances and other
// non-plain objects, accessor properties, sparse arrays, cycles, nesting past `maxDepth`, output past `maxChars`.
// `undefined` is refused rather than dropped because a store that round-trips through JSON (replay, rewind) would
// lose it and its hash would change.
//
// Hash: two-lane FNV-1a over the canonical text's UTF-8 bytes, 16 lowercase hex chars (8 + 8). Lane A is standard
// 32-bit FNV-1a; lane B is FNV-1a with offset basis 0xcbf29ce4 over the bytes in reverse order. Synchronous, no
// crypto API, so it works in the sandboxed game frame under the S1 CSP. Not a security hash: it detects replay drift.
// Runs inside the game sandbox: type-only imports, no Node APIs.
import type { JsonValue } from "@ce/contracts";
import type { RngState } from "./rng";

export type CanonicalJsonErrorCode = "type" | "number" | "cycle" | "depth" | "size";

export class CanonicalJsonError extends Error {
  readonly code: CanonicalJsonErrorCode;
  constructor(code: CanonicalJsonErrorCode, message: string) {
    super(message);
    this.name = "CanonicalJsonError";
    this.code = code;
  }
}

export interface CanonicalLimits {
  /** Nesting depth; a root object or array is depth 1. */
  maxDepth: number;
  /** Length of the canonical text, in UTF-16 code units. */
  maxChars: number;
}

export const CANONICAL_LIMITS: Readonly<CanonicalLimits> = Object.freeze({
  maxDepth: 64,
  maxChars: 4 * 1024 * 1024,
});

/** Canonical JSON text of `value`. Throws `CanonicalJsonError` for anything that is not plain, bounded JSON. */
export function canonicalJson(value: unknown, limits: Partial<CanonicalLimits> = {}): string {
  const maxDepth = limits.maxDepth ?? CANONICAL_LIMITS.maxDepth;
  const maxChars = limits.maxChars ?? CANONICAL_LIMITS.maxChars;
  const parts: string[] = [];
  const ancestors = new Set<object>();
  let length = 0;

  const tooBig = (): never => {
    throw new CanonicalJsonError("size", `canonical JSON exceeds ${maxChars} characters`);
  };
  const emit = (s: string): void => {
    length += s.length;
    if (length > maxChars) tooBig();
    parts.push(s);
  };
  const emitString = (s: string): void => {
    // Reject before escaping so a huge string cannot allocate past the cap.
    if (length + s.length + 2 > maxChars) tooBig();
    emit(JSON.stringify(s));
  };

  const walk = (x: unknown, depth: number, path: string): void => {
    switch (typeof x) {
      case "string":
        emitString(x);
        return;
      case "boolean":
        emit(x ? "true" : "false");
        return;
      case "number":
        if (!Number.isFinite(x)) {
          throw new CanonicalJsonError("number", `${String(x)} at ${path} is not allowed`);
        }
        emit(x === 0 ? "0" : String(x));
        return;
      case "object":
        break;
      default:
        throw new CanonicalJsonError("type", `${typeof x} at ${path} is not JSON`);
    }
    if (x === null) {
      emit("null");
      return;
    }
    if (depth > maxDepth) {
      throw new CanonicalJsonError("depth", `nesting deeper than ${maxDepth} at ${path}`);
    }
    if (ancestors.has(x)) throw new CanonicalJsonError("cycle", `cycle at ${path}`);
    ancestors.add(x);
    if (Array.isArray(x)) {
      if (Object.getPrototypeOf(x) !== Array.prototype || Object.keys(x).length !== x.length) {
        throw new CanonicalJsonError("type", `non-plain or sparse array at ${path}`);
      }
      emit("[");
      for (let i = 0; i < x.length; i++) {
        if (i > 0) emit(",");
        walk(x[i], depth + 1, `${path}[${i}]`);
      }
      emit("]");
    } else {
      const proto = Object.getPrototypeOf(x);
      if (proto !== Object.prototype && proto !== null) {
        throw new CanonicalJsonError("type", `non-plain object at ${path}`);
      }
      if (Object.getOwnPropertySymbols(x).length > 0) {
        throw new CanonicalJsonError("type", `symbol key at ${path}`);
      }
      emit("{");
      const keys = Object.keys(x).sort();
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i] as string;
        const desc = Object.getOwnPropertyDescriptor(x, k);
        if (desc === undefined || !("value" in desc)) {
          throw new CanonicalJsonError("type", `accessor property at ${path}.${k}`);
        }
        if (i > 0) emit(",");
        emitString(k);
        emit(":");
        walk(desc.value, depth + 1, `${path}.${k}`);
      }
      emit("}");
    }
    ancestors.delete(x);
  };

  try {
    walk(value, 1, "$");
  } catch (e) {
    if (e instanceof CanonicalJsonError) throw e;
    // Hostile getters or proxies.
    throw new CanonicalJsonError("type", `value could not be read: ${String(e)}`);
  }
  return parts.join("");
}

/** UTF-8 bytes of `s`; a lone surrogate (never present in canonical text) becomes U+FFFD. */
function utf8(s: string): Uint8Array {
  const out = new Uint8Array(s.length * 3);
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (next - 0xdc00);
        i++;
      } else c = 0xfffd;
    } else if (c >= 0xdc00 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x80) out[n++] = c;
    else if (c < 0x800) {
      out[n++] = 0xc0 | (c >> 6);
      out[n++] = 0x80 | (c & 0x3f);
    } else if (c < 0x10000) {
      out[n++] = 0xe0 | (c >> 12);
      out[n++] = 0x80 | ((c >> 6) & 0x3f);
      out[n++] = 0x80 | (c & 0x3f);
    } else {
      out[n++] = 0xf0 | (c >> 18);
      out[n++] = 0x80 | ((c >> 12) & 0x3f);
      out[n++] = 0x80 | ((c >> 6) & 0x3f);
      out[n++] = 0x80 | (c & 0x3f);
    }
  }
  return out.subarray(0, n);
}

const FNV_PRIME = 0x01000193;
const hex8 = (n: number): string => (n >>> 0).toString(16).padStart(8, "0");

/** Two-lane FNV-1a of `s`'s UTF-8 bytes, as 16 lowercase hex chars (lane A then lane B; see the file header). */
export function hashText(s: string): string {
  const bytes = utf8(s);
  let a = 0x811c9dc5;
  let b = 0xcbf29ce4;
  for (let i = 0; i < bytes.length; i++) {
    a = Math.imul(a ^ (bytes[i] as number), FNV_PRIME);
    b = Math.imul(b ^ (bytes[bytes.length - 1 - i] as number), FNV_PRIME);
  }
  return hex8(a) + hex8(b);
}

/**
 * The full canonical state a hash covers (`HASH_COVERS`). Deliberately has no field for the pending input queue:
 * checkpoints are taken after the frame's inputs apply, so scheduled input is excluded, and `stateHash` refuses any
 * key it does not know so the queue cannot be hashed by accident.
 */
export interface HashedState {
  /** The committed sim frame number. */
  frame: number;
  /** Every RNG state by name: the game's seeded RNG and each engine or physics RNG the template seeds. */
  rng: Readonly<Record<string, RngState>>;
  /** Actions held down; sorted before hashing, so press order does not matter. */
  held: readonly string[];
  won: boolean;
  lost: boolean;
  /** Template-listed entities from the scene graph: pose, velocity, state. List order is the template's. */
  entities: JsonValue;
  /** The physics world's bodies (`adapter.bodies()`): pose, velocity, body state. */
  bodies: JsonValue;
  /** The whole sim store. */
  store: JsonValue;
}

const STATE_KEYS = ["frame", "rng", "held", "won", "lost", "entities", "bodies", "store"] as const;

function badState(message: string): never {
  throw new CanonicalJsonError("type", `stateHash: ${message}`);
}

/** Hash of the full canonical state: 16 lowercase hex chars, stable across key insertion order. */
export function stateHash(state: HashedState): string {
  const s = state as unknown as Record<string, unknown>;
  for (const k of Object.keys(s)) {
    if (!(STATE_KEYS as readonly string[]).includes(k)) badState(`unknown key "${k}"`);
  }
  for (const k of STATE_KEYS) if (!(k in s)) badState(`missing key "${k}"`);
  if (!Number.isSafeInteger(state.frame) || state.frame < 0) {
    badState("frame must be an integer >= 0");
  }
  if (typeof state.won !== "boolean" || typeof state.lost !== "boolean") {
    badState("won and lost must be booleans");
  }
  if (!Array.isArray(state.held) || state.held.some((a) => typeof a !== "string")) {
    badState("held must be an array of action ids");
  }
  if (typeof state.rng !== "object" || state.rng === null) badState("rng must be an object");
  for (const [name, v] of Object.entries(state.rng)) {
    if (!Number.isInteger(v) || v < 0 || v > 0xffff_ffff) {
      badState(`rng "${name}" must be a uint32`);
    }
  }
  return hashText(canonicalJson({ ...state, held: [...state.held].sort() }));
}
