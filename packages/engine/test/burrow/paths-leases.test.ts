/**
 * WO12.B3a: path leases (folded glob overlap, acquire / release) and `checkWrites` (Phase N §2.1, §2.2, §8).
 */
import { readFileSync } from "node:fs";
import { type BuildResult, DesignMeta, type PathGlob } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  acquire,
  blocker,
  canAcquire,
  checkWrites,
  heldBy,
  overlaps,
  PathLeaseHeld,
  release,
  WRITE_REFUSAL_CODES,
  type WriteCheck,
} from "../../src/burrow/paths-leases";
import type { LeaseTable, Workbench } from "../../src/burrow/types";

const design = DesignMeta.parse(
  JSON.parse(
    readFileSync(new URL("../../../contracts/fixtures/design-meta.json", import.meta.url), "utf8"),
  ),
);

const g = (...xs: string[]): PathGlob[] => xs;

function failingBuild(...files: string[]): BuildResult {
  return {
    mode: "test",
    key: "a".repeat(64),
    ok: false,
    diagnostics: [
      ...files.map((file) => ({
        source: "tsc" as const,
        severity: "error" as const,
        file,
        line: 1,
        message: "Type error",
      })),
      {
        source: "tsc" as const,
        severity: "warning" as const,
        file: "src/hud/warn.ts",
        line: 2,
        message: "Unused",
      },
    ],
    counts: { errors: files.length, warnings: 1 },
    truncated: false,
    durationMs: 10,
  };
}

const wbWith = (w: Partial<Pick<Workbench, "design" | "build">> = {}) => ({ design, ...w });

const code = (r: WriteCheck): string => (r.ok ? "ok" : r.code);

describe("overlaps (folded, whole segments)", () => {
  it("folds letter case and compares whole segments", () => {
    expect(overlaps("src/Game/**", "src/game/a.ts")).toBe(true);
    expect(overlaps("SRC/game/a.ts", "src/GAME/A.ts")).toBe(true);
    expect(overlaps("src/ce/**", "src/**")).toBe(true);
    expect(overlaps("src/ce/**", "src/cell/x.ts")).toBe(false);
    expect(overlaps("src/game/**", "src/hud/**")).toBe(false);
  });

  it("fails closed on a glob that does not parse", () => {
    expect(overlaps("../x", "src/a.ts")).toBe(true);
  });
});

describe("acquire / release", () => {
  const empty: LeaseTable = { writers: {} };

  it("acquires iff no folded overlap with another order's glob", () => {
    const a = acquire(empty, "o-a", g("src/Game/**"));
    expect(a.held).toEqual([{ glob: "src/Game/**", order: "o-a" }]);
    expect(a.writers).toEqual({});
    expect(canAcquire(a, "o-b", g("src/game/a.ts"))).toBe(false);
    expect(blocker(a, "o-b", g("src/hud/x.ts", "src/game/a.ts"))).toEqual({
      glob: "src/game/a.ts",
      held: { glob: "src/Game/**", order: "o-a" },
    });
    let thrown: unknown;
    try {
      acquire(a, "o-b", g("src/game/a.ts"));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(PathLeaseHeld);
    expect((thrown as PathLeaseHeld).held.order).toBe("o-a");
  });

  it("lets disjoint globs run together, and the holder overlap itself", () => {
    const a = acquire(empty, "o-a", g("src/game/**"));
    const b = acquire(a, "o-b", g("src/hud/**", "assets/sprites/**"));
    expect(heldBy(b, "o-b")).toEqual(["src/hud/**", "assets/sprites/**"]);
    const again = acquire(b, "o-a", g("src/game/**", "src/game/a.ts"));
    expect(heldBy(again, "o-a")).toEqual(["src/game/**", "src/game/a.ts"]);
  });

  it("no globs leaves the table as it was", () => {
    expect(acquire(empty, "o-a", [])).toBe(empty);
  });

  it("release drops every glob of the order and nothing else; a slot-only table is untouched", () => {
    const t = acquire(acquire(empty, "o-a", g("src/game/**")), "o-b", g("src/hud/**"));
    const r = release(t, "o-a");
    expect(r.held).toEqual([{ glob: "src/hud/**", order: "o-b" }]);
    expect(canAcquire(r, "o-c", g("src/game/a.ts"))).toBe(true);
    expect(release(empty, "o-a")).toBe(empty);
  });

  it("never mutates its input", () => {
    const t: LeaseTable = Object.freeze({
      writers: Object.freeze({}),
      held: Object.freeze([Object.freeze({ glob: "src/a.ts", order: "o-a" })]),
    });
    expect(() => acquire(t, "o-b", g("src/b.ts"))).not.toThrow();
    expect(() => release(t, "o-a")).not.toThrow();
    expect(t.held).toHaveLength(1);
  });
});

describe("checkWrites (§2.1)", () => {
  it("module roles default to their module's paths", () => {
    expect(checkWrites("coder", { module: "game-core" }, wbWith())).toEqual({
      ok: true,
      globs: ["src/game/**", "src/main.ts"],
      module: "game-core",
    });
    expect(checkWrites("artist", { module: "sprites" }, wbWith())).toMatchObject({
      ok: true,
      globs: ["assets/sprites/**", "src/assets/**"],
    });
    expect(checkWrites("sound", { module: "sfx" }, wbWith())).toMatchObject({ ok: true });
    expect(checkWrites("scribe", { module: "text" }, wbWith())).toMatchObject({ ok: true });
  });

  it("module roles may narrow their writes inside the module (folded)", () => {
    expect(
      checkWrites("coder", { module: "game-core", writes: ["src/Game/player.ts"] }, wbWith()),
    ).toEqual({ ok: true, globs: ["src/Game/player.ts"], module: "game-core" });
  });

  it("refuses a module role without a module, a design, or a known module", () => {
    expect(code(checkWrites("coder", {}, wbWith()))).toBe("module-required");
    expect(code(checkWrites("coder", { writes: ["src/game/**"] }, wbWith()))).toBe(
      "module-required",
    );
    expect(code(checkWrites("coder", { module: "game-core" }, {}))).toBe("no-design");
    expect(code(checkWrites("coder", { module: "nope" }, wbWith()))).toBe("unknown-module");
  });

  it("refuses another role's module", () => {
    expect(code(checkWrites("coder", { module: "sprites" }, wbWith()))).toBe("module-owner");
    expect(code(checkWrites("scribe", { module: "game-core" }, wbWith()))).toBe("module-owner");
  });

  it("refuses a write outside the module (still inside the role's roots)", () => {
    const r = checkWrites("coder", { module: "game-core", writes: ["src/hud/x.ts"] }, wbWith());
    expect(code(r)).toBe("outside-module");
    expect(code(checkWrites("coder", { module: "game-core", writes: ["src/**"] }, wbWith()))).toBe(
      "read-only",
    );
  });

  it("refuses writes outside the role's roots and malformed globs", () => {
    expect(
      code(checkWrites("scribe", { module: "text", writes: ["src/game/a.ts"] }, wbWith())),
    ).toBe("outside-role");
    expect(code(checkWrites("coder", { module: "game-core", writes: ["../x.ts"] }, wbWith()))).toBe(
      "invalid-glob",
    );
  });

  it("refuses read-only paths by overlap: a module covering src/ce/** is refused", () => {
    const wide = {
      ...design,
      modules: [{ ...design.modules[0], id: "all", paths: ["src/**"] }],
    } as DesignMeta;
    expect(code(checkWrites("coder", { module: "all" }, { design: wide }))).toBe("read-only");
    expect(
      code(checkWrites("coder", { module: "all", writes: ["src/CE/index.ts"] }, { design: wide })),
    ).toBe("read-only");
  });

  it("the designer is exempt from module and writes exactly design.md", () => {
    expect(checkWrites("designer", {}, {})).toEqual({ ok: true, globs: ["design.md"] });
    expect(checkWrites("designer", { writes: ["design.md"] }, {})).toMatchObject({ ok: true });
    expect(code(checkWrites("designer", { writes: ["design.md", "src/a.ts"] }, {}))).toBe(
      "design-only",
    );
    expect(code(checkWrites("designer", { writes: ["src/a.ts"] }, {}))).toBe("design-only");
    expect(code(checkWrites("designer", { module: "game-core" }, wbWith()))).toBe(
      "module-not-allowed",
    );
  });

  it("the archivist and roles without roots write nothing", () => {
    for (const role of ["archivist", "director", "inspector", "tester", "critic"]) {
      expect(checkWrites(role, {}, {})).toEqual({ ok: true, globs: [] });
      expect(checkWrites(role, { writes: [] }, {})).toEqual({ ok: true, globs: [] });
      expect(code(checkWrites(role, { writes: ["lore/a.md"] }, {}))).toBe("writes-nothing");
    }
  });

  it("the Builder is exempt from module: exact files named by errors of the failing test build", () => {
    const build = { test: failingBuild("src/game/a.ts", "src/hud/b.ts", "src/ce/index.ts") };
    expect(checkWrites("builder", {}, { build })).toEqual({
      ok: true,
      globs: ["src/game/a.ts", "src/hud/b.ts"],
    });
    expect(checkWrites("builder", { writes: ["src/hud/b.ts"] }, { build })).toEqual({
      ok: true,
      globs: ["src/hud/b.ts"],
    });
    expect(code(checkWrites("builder", { writes: ["src/game/**"] }, { build }))).toBe(
      "not-diagnosed",
    );
    expect(code(checkWrites("builder", { writes: ["src/hud/warn.ts"] }, { build }))).toBe(
      "not-diagnosed",
    );
    expect(code(checkWrites("builder", { writes: ["src/other.ts"] }, { build }))).toBe(
      "not-diagnosed",
    );
    expect(code(checkWrites("builder", { module: "game-core" }, { build, design }))).toBe(
      "module-not-allowed",
    );
  });

  it("the Builder's exemption does not cover read-only paths (§8: src/CE/index.ts)", () => {
    const build = { test: failingBuild("src/CE/index.ts") };
    expect(code(checkWrites("builder", { writes: ["src/CE/index.ts"] }, { build }))).toBe(
      "read-only",
    );
    expect(code(checkWrites("builder", {}, { build }))).toBe("not-diagnosed");
    // …and a coder whose module would cover it is refused too.
    const wide = {
      ...design,
      modules: [{ ...design.modules[0], id: "all", paths: ["src/**"] }],
    } as DesignMeta;
    expect(
      code(checkWrites("coder", { module: "all", writes: ["src/CE/index.ts"] }, { design: wide })),
    ).toBe("read-only");
  });

  it("the Builder needs a failing test build", () => {
    expect(code(checkWrites("builder", {}, {}))).toBe("no-failing-build");
    const passed = { ...failingBuild(), ok: true, counts: { errors: 0, warnings: 1 } };
    expect(
      code(checkWrites("builder", { writes: ["src/a.ts"] }, { build: { test: passed } })),
    ).toBe("no-failing-build");
  });

  it("refuses a role with no write rule", () => {
    expect(code(checkWrites("planner", {}, {}))).toBe("unknown-role");
  });

  it("every refusal uses a listed code", () => {
    const codes = new Set<string>(WRITE_REFUSAL_CODES);
    for (const r of [
      checkWrites("coder", {}, wbWith()),
      checkWrites("planner", {}, {}),
      checkWrites("builder", {}, {}),
    ]) {
      expect(r.ok).toBe(false);
      if (!r.ok) expect(codes.has(r.code)).toBe(true);
    }
  });
});
