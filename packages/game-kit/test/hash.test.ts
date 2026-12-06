import { describe, expect, it } from "vitest";
import {
  CANONICAL_LIMITS,
  CanonicalJsonError,
  canonicalJson,
  type HashedState,
  hashText,
  stateHash,
} from "../src/runtime/hash";

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof CanonicalJsonError ? e.code : `other:${String(e)}`;
  }
  return undefined;
};

describe("canonicalJson", () => {
  it("sorts keys at every depth, by UTF-16 code units", () => {
    expect(canonicalJson({ b: 1, a: { d: 1, c: 2 }, B: 3 })).toBe(
      '{"B":3,"a":{"c":2,"d":1},"b":1}',
    );
    expect(canonicalJson({ é: 1, z: 2, "😀": 3 })).toBe('{"z":2,"é":1,"😀":3}');
  });

  it("keeps array order and writes primitives like JSON", () => {
    expect(canonicalJson([3, "x", true, false, null, []])).toBe('[3,"x",true,false,null,[]]');
    expect(canonicalJson({})).toBe("{}");
    expect(canonicalJson('a"b\n')).toBe('"a\\"b\\n"');
  });

  it("is independent of key insertion order", () => {
    const a = { x: 1, y: { p: 1, q: 2 }, z: [1, 2] };
    const b = { z: [1, 2], y: { q: 2, p: 1 }, x: 1 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
  });

  it("writes -0 as 0 and numbers as the shortest round-trip form", () => {
    expect(canonicalJson(-0)).toBe("0");
    expect(canonicalJson([-0, 0])).toBe("[0,0]");
    expect(canonicalJson([0.1, 1 / 3, 1e21, 1e-7, 5e-324, -1.5, 2 ** 53])).toBe(
      "[0.1,0.3333333333333333,1e+21,1e-7,5e-324,-1.5,9007199254740992]",
    );
  });

  it("refuses NaN and the infinities", () => {
    expect(codeOf(() => canonicalJson(Number.NaN))).toBe("number");
    expect(codeOf(() => canonicalJson({ a: [Number.POSITIVE_INFINITY] }))).toBe("number");
    expect(codeOf(() => canonicalJson(Number.NEGATIVE_INFINITY))).toBe("number");
  });

  it("refuses undefined, functions, symbols and bigints", () => {
    expect(codeOf(() => canonicalJson(undefined))).toBe("type");
    expect(codeOf(() => canonicalJson({ a: undefined }))).toBe("type");
    expect(codeOf(() => canonicalJson([() => 1]))).toBe("type");
    expect(codeOf(() => canonicalJson(Symbol("s")))).toBe("type");
    expect(codeOf(() => canonicalJson(10n))).toBe("type");
  });

  it("refuses class instances, Map/Set/Date, typed arrays, symbol keys, accessors and sparse arrays", () => {
    class P {
      x = 1;
    }
    for (const v of [new P(), new Map(), new Set(), new Date(0), new Uint8Array(2)]) {
      expect(codeOf(() => canonicalJson(v))).toBe("type");
    }
    expect(codeOf(() => canonicalJson({ [Symbol("k")]: 1 }))).toBe("type");
    expect(
      codeOf(() =>
        canonicalJson({
          get a() {
            return 1;
          },
        }),
      ),
    ).toBe("type");
    // biome-ignore lint/suspicious/noSparseArray: the point of the test
    expect(codeOf(() => canonicalJson([1, , 3]))).toBe("type");
    const withProp = Object.assign([1], { extra: 1 });
    expect(codeOf(() => canonicalJson(withProp))).toBe("type");
  });

  it("accepts null-prototype objects", () => {
    const o = Object.create(null) as Record<string, number>;
    o.b = 1;
    o.a = 2;
    expect(canonicalJson(o)).toBe('{"a":2,"b":1}');
  });

  it("refuses cycles, direct and indirect", () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(codeOf(() => canonicalJson(a))).toBe("cycle");
    const arr: unknown[] = [];
    arr.push({ inner: [arr] });
    expect(codeOf(() => canonicalJson(arr))).toBe("cycle");
  });

  it("allows a shared (non-cyclic) reference", () => {
    const shared = { v: 1 };
    expect(canonicalJson({ a: shared, b: shared })).toBe('{"a":{"v":1},"b":{"v":1}}');
  });

  it("bounds depth: a root container is depth 1", () => {
    const nest = (n: number): unknown => (n === 0 ? 1 : [nest(n - 1)]);
    expect(codeOf(() => canonicalJson(nest(CANONICAL_LIMITS.maxDepth)))).toBeUndefined();
    expect(codeOf(() => canonicalJson(nest(CANONICAL_LIMITS.maxDepth + 1)))).toBe("depth");
    expect(codeOf(() => canonicalJson(nest(5), { maxDepth: 4 }))).toBe("depth");
  });

  it("bounds size, including one huge string and many small values", () => {
    expect(codeOf(() => canonicalJson("x".repeat(100), { maxChars: 50 }))).toBe("size");
    expect(canonicalJson("x".repeat(48), { maxChars: 50 })).toHaveLength(50);
    expect(codeOf(() => canonicalJson("x".repeat(49), { maxChars: 50 }))).toBe("size");
    expect(
      codeOf(() =>
        canonicalJson(
          Array.from({ length: 100 }, () => 12345),
          { maxChars: 100 },
        ),
      ),
    ).toBe("size");
    expect(codeOf(() => canonicalJson("x".repeat(CANONICAL_LIMITS.maxChars)))).toBe("size");
  });

  it("a shared-reference blow-up is stopped by the size cap", () => {
    let v: unknown = "abcdefgh";
    for (let i = 0; i < 40; i++) v = [v, v];
    expect(codeOf(() => canonicalJson(v))).toBe("size");
  });

  it("turns hostile proxies into a refusal, not a crash", () => {
    const p = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("boom");
        },
      },
    );
    expect(codeOf(() => canonicalJson(p))).toBe("type");
  });
});

describe("hashText", () => {
  // Reference values from an independent BigInt FNV-1a: lane A (standard) then lane B (offset 0xcbf29ce4, reversed bytes).
  it.each([
    ["", "811c9dc5cbf29ce4"],
    ["a", "e40c292c93ec655f"],
    ["foobar", "bf9cf968e9abed7b"],
    ['{"a":1}', "8b9e4511dc7ec0d6"],
    ["héllo✓", "bb9f1247a2db6c5c"],
    ["😀", "33a29608a658616b"],
    ["x".repeat(1000), "07d18165f7fb5c64"],
  ])("%j -> %s", (text, expected) => {
    expect(hashText(text)).toBe(expected);
  });

  it("matches the StateHash shape (16 lowercase hex)", () => {
    expect(hashText("anything")).toMatch(/^[0-9a-f]{16}$/);
  });

  it("treats a lone surrogate as U+FFFD", () => {
    expect(hashText("\ud800")).toBe(hashText("�"));
  });
});

const BASE: HashedState = {
  frame: 60,
  rng: { game: 12345 },
  held: ["left", "right"],
  won: false,
  lost: false,
  entities: [{ id: "p", x: 1.5 }],
  bodies: [],
  store: { score: 3 },
};

describe("stateHash", () => {
  it("has a known answer over the canonical text", () => {
    expect(stateHash(BASE)).toBe("99aa593c03236a1f");
  });

  it("is stable across key insertion order, at every level", () => {
    const reordered = {
      store: { score: 3 },
      bodies: [],
      entities: [{ x: 1.5, id: "p" }],
      lost: false,
      won: false,
      held: ["left", "right"],
      rng: { game: 12345 },
      frame: 60,
    } as HashedState;
    expect(stateHash(reordered)).toBe(stateHash(BASE));
  });

  it("does not depend on the order actions were pressed, and does not mutate held", () => {
    const held = ["right", "left"];
    expect(stateHash({ ...BASE, held })).toBe(stateHash(BASE));
    expect(held).toEqual(["right", "left"]);
  });

  it("changes when any covered part changes", () => {
    const base = stateHash(BASE);
    const variants: HashedState[] = [
      { ...BASE, frame: 61 },
      { ...BASE, rng: { game: 12346 } },
      { ...BASE, rng: { game: 12345, physics: 1 } },
      { ...BASE, held: ["left"] },
      { ...BASE, won: true },
      { ...BASE, lost: true },
      { ...BASE, entities: [{ id: "p", x: 1.5000000000000002 }] },
      { ...BASE, bodies: [{ id: "b", vx: 1 }] },
      { ...BASE, store: { score: 4 } },
    ];
    const hashes = new Set([base, ...variants.map(stateHash)]);
    expect(hashes.size).toBe(variants.length + 1);
  });

  it("treats -0 and 0 alike", () => {
    expect(stateHash({ ...BASE, store: { v: -0 } })).toBe(stateHash({ ...BASE, store: { v: 0 } }));
  });

  it("refuses a pending input queue, unknown keys and missing keys", () => {
    expect(
      codeOf(() => stateHash({ ...BASE, queue: [{ f: 61, a: "jump", d: true }] } as never)),
    ).toBe("type");
    expect(codeOf(() => stateHash({ ...BASE, pending: [] } as never))).toBe("type");
    const { store: _store, ...noStore } = BASE;
    expect(codeOf(() => stateHash(noStore as never))).toBe("type");
  });

  it("validates its own fields", () => {
    expect(codeOf(() => stateHash({ ...BASE, frame: -1 }))).toBe("type");
    expect(codeOf(() => stateHash({ ...BASE, frame: 1.5 }))).toBe("type");
    expect(codeOf(() => stateHash({ ...BASE, rng: { game: -1 } }))).toBe("type");
    expect(codeOf(() => stateHash({ ...BASE, rng: { game: 2 ** 32 } }))).toBe("type");
    expect(codeOf(() => stateHash({ ...BASE, held: [1] as never }))).toBe("type");
    expect(codeOf(() => stateHash({ ...BASE, won: 1 as never }))).toBe("type");
  });

  it("propagates canonical JSON refusals from the store", () => {
    expect(codeOf(() => stateHash({ ...BASE, store: { v: Number.NaN } }))).toBe("number");
    const cyc: Record<string, unknown> = {};
    cyc.self = cyc;
    expect(codeOf(() => stateHash({ ...BASE, store: cyc as never }))).toBe("cycle");
    expect(codeOf(() => stateHash({ ...BASE, store: "x".repeat(CANONICAL_LIMITS.maxChars) }))).toBe(
      "size",
    );
  });
});
