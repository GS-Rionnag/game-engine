// Built-ins captured once, when the kit evaluates: in `ce-bridge.js` before `game.js` loads, and in `game.js` through
// register.ts (the first import of `ce:entry`) before any bot module runs. Kit code on the tester, route, input and
// text paths uses only these helpers and index loops: no live `.map`/`.filter`/`.slice`/`.find`/`.push`/`.sort`,
// no `for…of` or spread over arrays (Array.prototype[Symbol.iterator]), no `RegExp#test` (it calls a patchable
// `exec`), no `Map`/`Set` methods, no live `JSON`. Arrays grow with `append` (defineProperty), so a setter planted on
// `Array.prototype` cannot intercept writes; dictionaries have a null prototype and use the `in`/`delete` operators.
// So bot code that monkeypatches built-ins after load cannot rewrite hashes, routes or snapshots.

export const $apply = Reflect.apply;
export const $keys = Object.keys;
export const $freeze = Object.freeze;
export const $isFrozen = Object.isFrozen;
export const $defineProperty = Object.defineProperty;
export const $getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
export const $getPrototypeOf = Object.getPrototypeOf;
export const $isArray = Array.isArray;
export const $isFinite = Number.isFinite;
export const $isInteger = Number.isInteger;
export const $isSafeInteger = Number.isSafeInteger;
export const $String = String;
export const $parse = JSON.parse;
export const $stringify = JSON.stringify;
export const $ArrayProto = Array.prototype;
export const $ObjectProto = Object.prototype;
export const $structuredClone: (<T>(v: T) => T) | undefined =
  typeof structuredClone === "function" ? structuredClone : undefined;

const $create = Object.create;
const $sort = Array.prototype.sort;
const $charCodeAt = String.prototype.charCodeAt;
const $strSlice = String.prototype.slice;
const $trim = String.prototype.trim;
const $fromCharCode = String.fromCharCode;
const $hasOwnProperty = Object.prototype.hasOwnProperty;

/** Own-property test that ignores anything planted on prototypes (unlike the `in` operator on plain objects). */
export const hasOwn = (o: object, k: PropertyKey): boolean =>
  $apply($hasOwnProperty, o, [k]) as boolean;

/** A descriptor of a data property (an own `value`), safe against a `value` getter planted on Object.prototype. */
export const isDataDescriptor = (d: PropertyDescriptor | undefined): d is PropertyDescriptor =>
  d !== undefined && hasOwn(d, "value");

/** Appends `v` as an own data property (no inherited setter can intercept it). */
export function append<T>(arr: T[], v: T): void {
  $defineProperty(arr, arr.length, {
    value: v,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/** A copy of `src[start..end)`. */
export function copyRange<T>(src: readonly T[], start = 0, end: number = src.length): T[] {
  const out: T[] = [];
  for (let i = start; i < end && i < src.length; i++) append(out, src[i] as T);
  return out;
}

/** Sorts strings in place by UTF-16 code units (the default comparator). */
export function sortStrings(a: string[]): string[] {
  return $apply($sort, a, []) as string[];
}

export const charCodeAt = (s: string, i: number): number => $apply($charCodeAt, s, [i]) as number;
export const strSlice = (s: string, start: number, end?: number): string =>
  $apply($strSlice, s, end === undefined ? [start] : [start, end]) as string;
export const strTrim = (s: string): string => $apply($trim, s, []) as string;

/** ASCII-only lower case (key codes and slugs are ASCII). */
export function asciiLower(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = charCodeAt(s, i);
    out += c >= 65 && c <= 90 ? $fromCharCode(c + 32) : s[i];
  }
  return out;
}

/** A dictionary with no prototype: `k in d` and `delete d[k]` never consult built-ins. */
export function dict<T>(): Record<string, T> {
  return $create(null) as Record<string, T>;
}

/** A deep copy of a JSON value through the captured JSON functions. */
export function jsonClone<T>(v: T): T {
  return $parse($stringify(v)) as T;
}

/** `^[a-z][a-z0-9-]{0,31}$` (ActionId), without RegExp. */
export function isActionId(s: unknown): s is string {
  if (typeof s !== "string" || s.length < 1 || s.length > 32) return false;
  for (let i = 0; i < s.length; i++) {
    const c = charCodeAt(s, i);
    const lower = c >= 97 && c <= 122;
    if (i === 0 ? !lower : !(lower || (c >= 48 && c <= 57) || c === 45)) return false;
  }
  return true;
}

/** `^[a-z][a-z0-9.-]{0,31}$` (GameEvent.type), without RegExp. */
export function isEventType(s: unknown): s is string {
  if (typeof s !== "string" || s.length < 1 || s.length > 32) return false;
  for (let i = 0; i < s.length; i++) {
    const c = charCodeAt(s, i);
    const lower = c >= 97 && c <= 122;
    if (i === 0 ? !lower : !(lower || (c >= 48 && c <= 57) || c === 45 || c === 46)) return false;
  }
  return true;
}

/** Lowercase hex of `min..max` chars, without RegExp. */
export function isLowerHex(s: unknown, min: number, max: number): s is string {
  if (typeof s !== "string" || s.length < min || s.length > max) return false;
  for (let i = 0; i < s.length; i++) {
    const c = charCodeAt(s, i);
    if (!((c >= 48 && c <= 57) || (c >= 97 && c <= 102))) return false;
  }
  return true;
}
