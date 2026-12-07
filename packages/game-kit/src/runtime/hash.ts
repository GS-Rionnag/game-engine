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
//
// Tamper resistance (T2 review): every built-in the hash path calls is captured when this module is evaluated. The
// bridge bundle (`ce-bridge.js`) evaluates it before `game.js` loads, so game code that later monkeypatches
// `Array.prototype.sort`, `Object.keys`, `JSON.stringify`, `Math.imul`, `String.prototype.charCodeAt`, … cannot change
// a hash. The code below calls no prototype method directly (no `.push`, `.join`, `.sort`, `Set`, `toString`).
import type { JsonValue } from "@ce/contracts";
import type { RngState } from "./rng";

const $apply = Reflect.apply;
const $sort = Array.prototype.sort;
const $charCodeAt = String.prototype.charCodeAt;
const $keys = Object.keys;
const $getPrototypeOf = Object.getPrototypeOf;
const $getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const $getOwnPropertySymbols = Object.getOwnPropertySymbols;
const $isArray = Array.isArray;
const $isFinite = Number.isFinite;
const $isInteger = Number.isInteger;
const $isSafeInteger = Number.isSafeInteger;
const $stringify = JSON.stringify;
const $String = String;
const $imul = Math.imul;
const $Uint8Array = Uint8Array;
const $defineProperty = Object.defineProperty;
const $hasOwn = Object.prototype.hasOwnProperty;
/** Own-index write: a setter planted on Array.prototype cannot swallow it. */
const put = (arr: unknown[], i: number, v: unknown): void => {
  $defineProperty(arr, i, { value: v, writable: true, enumerable: true, configurable: true });
};
const isData = (d: PropertyDescriptor | undefined): d is PropertyDescriptor =>
  d !== undefined && ($apply($hasOwn, d, ["value"]) as boolean);
const $ArrayProto = Array.prototype;
const $ObjectProto = Object.prototype;
const HEX = "0123456789abcdef";

const codeAt = (s: string, i: number): number => $apply($charCodeAt, s, [i]) as number;
const sorted = <T>(items: T[]): T[] => $apply($sort, items, []) as T[];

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
  let out = "";
  /** Objects on the current path (cycle check); at most `maxDepth` deep, so a linear scan is cheap. */
  const ancestors: object[] = [];
  let onPath = 0;

  const tooBig = (): never => {
    throw new CanonicalJsonError("size", `canonical JSON exceeds ${maxChars} characters`);
  };
  const emit = (s: string): void => {
    if (out.length + s.length > maxChars) tooBig();
    out += s;
  };
  const emitString = (s: string): void => {
    // Reject before escaping so a huge string cannot allocate past the cap.
    if (out.length + s.length + 2 > maxChars) tooBig();
    emit($stringify(s));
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
        if (!$isFinite(x)) {
          throw new CanonicalJsonError("number", `${$String(x)} at ${path} is not allowed`);
        }
        emit(x === 0 ? "0" : $String(x));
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
    for (let i = 0; i < onPath; i++) {
      if (ancestors[i] === x) throw new CanonicalJsonError("cycle", `cycle at ${path}`);
    }
    put(ancestors, onPath++, x);
    if ($isArray(x)) {
      if ($getPrototypeOf(x) !== $ArrayProto || $keys(x).length !== x.length) {
        throw new CanonicalJsonError("type", `non-plain or sparse array at ${path}`);
      }
      emit("[");
      for (let i = 0; i < x.length; i++) {
        if (i > 0) emit(",");
        walk(x[i], depth + 1, `${path}[${i}]`);
      }
      emit("]");
    } else {
      const proto = $getPrototypeOf(x);
      if (proto !== $ObjectProto && proto !== null) {
        throw new CanonicalJsonError("type", `non-plain object at ${path}`);
      }
      if ($getOwnPropertySymbols(x).length > 0) {
        throw new CanonicalJsonError("type", `symbol key at ${path}`);
      }
      emit("{");
      const keys = sorted($keys(x));
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i] as string;
        const desc = $getOwnPropertyDescriptor(x, k);
        if (!isData(desc)) {
          throw new CanonicalJsonError("type", `accessor property at ${path}.${k}`);
        }
        if (i > 0) emit(",");
        emitString(k);
        emit(":");
        walk(desc.value, depth + 1, `${path}.${k}`);
      }
      emit("}");
    }
    onPath--;
  };

  try {
    walk(value, 1, "$");
  } catch (e) {
    if (e instanceof CanonicalJsonError) throw e;
    // Hostile getters or proxies.
    throw new CanonicalJsonError("type", `value could not be read: ${$String(e)}`);
  }
  return out;
}

/** Writes the UTF-8 bytes of `s` into `out`; returns the count. A lone surrogate becomes U+FFFD. */
function utf8(s: string, out: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    let c = codeAt(s, i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < s.length ? codeAt(s, i + 1) : 0;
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
  return n;
}

const FNV_PRIME = 0x01000193;
const hex8 = (v: number): string => {
  let s = "";
  for (let shift = 28; shift >= 0; shift -= 4) s += HEX[(v >>> shift) & 0xf];
  return s;
};

/** Two-lane FNV-1a of `s`'s UTF-8 bytes, as 16 lowercase hex chars (lane A then lane B; see the file header). */
export function hashText(s: string): string {
  const bytes = new $Uint8Array(s.length * 3);
  const n = utf8(s, bytes);
  let a = 0x811c9dc5;
  let b = 0xcbf29ce4;
  for (let i = 0; i < n; i++) {
    a = $imul(a ^ (bytes[i] as number), FNV_PRIME);
    b = $imul(b ^ (bytes[n - 1 - i] as number), FNV_PRIME);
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
  const keys = $keys(s);
  for (let i = 0; i < keys.length; i++) {
    let known = false;
    for (let j = 0; j < STATE_KEYS.length; j++) if (STATE_KEYS[j] === keys[i]) known = true;
    if (!known) badState(`unknown key "${keys[i]}"`);
  }
  for (let j = 0; j < STATE_KEYS.length; j++) {
    if (!((STATE_KEYS[j] as string) in s)) badState(`missing key "${STATE_KEYS[j]}"`);
  }
  if (!$isSafeInteger(state.frame) || state.frame < 0) {
    badState("frame must be an integer >= 0");
  }
  if (typeof state.won !== "boolean" || typeof state.lost !== "boolean") {
    badState("won and lost must be booleans");
  }
  const held: unknown = state.held;
  if (!$isArray(held)) badState("held must be an array of action ids");
  const heldCopy: string[] = [];
  for (let i = 0; i < (held as unknown[]).length; i++) {
    const a = (held as unknown[])[i];
    if (typeof a !== "string") badState("held must be an array of action ids");
    put(heldCopy, i, a);
  }
  const rng: unknown = state.rng;
  if (typeof rng !== "object" || rng === null) badState("rng must be an object");
  const names = $keys(rng as object);
  for (let i = 0; i < names.length; i++) {
    const v = (rng as Record<string, unknown>)[names[i] as string];
    if (!$isInteger(v) || (v as number) < 0 || (v as number) > 0xffff_ffff) {
      badState(`rng "${names[i]}" must be a uint32`);
    }
  }
  return hashText(
    canonicalJson({
      frame: state.frame,
      rng: state.rng,
      held: sorted(heldCopy),
      won: state.won,
      lost: state.lost,
      entities: state.entities,
      bodies: state.bodies,
      store: state.store,
    }),
  );
}
