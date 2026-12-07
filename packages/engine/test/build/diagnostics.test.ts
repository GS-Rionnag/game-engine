import { Diagnostic } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { diagnostic, projectFile, sortDiagnostics } from "../../src/build/diagnostics";
import { currentTarget } from "../../src/build/toolchain";

describe("diagnostic mapping (N §8 N2)", () => {
  it("keeps project locations and drops everything else, never failing the contract", () => {
    expect(projectFile("src/main.ts")).toBe("src/main.ts");
    for (const outside of [
      "ce:game",
      "/kit/node_modules/phaser/index.d.ts",
      "../x.ts",
      "",
      undefined,
    ]) {
      expect(projectFile(outside)).toBeUndefined();
    }
    const kept = diagnostic({
      source: "tsc",
      file: "src/a.ts",
      line: 3,
      col: 7,
      message: "m",
      code: "TS2322",
    });
    expect(kept).toEqual({
      source: "tsc",
      severity: "error",
      file: "src/a.ts",
      line: 3,
      col: 7,
      message: "m",
      code: "TS2322",
    });
    const dropped = diagnostic({
      source: "tsc",
      file: "/ts-lib/lib.dom.d.ts",
      line: 9,
      col: 1,
      message: "lib",
    });
    expect(dropped).toEqual({ source: "tsc", severity: "error", message: "lib" });
    const long = diagnostic({
      source: "esbuild",
      message: "x".repeat(900),
      file: "src/a.ts",
      line: 0,
    });
    expect(long.message).toHaveLength(500);
    expect(long.line).toBeUndefined();
    for (const d of [kept, dropped, long]) expect(Diagnostic.safeParse(d).success).toBe(true);
  });

  it("sorts errors first, then by file (none last), line, column", () => {
    const ds = [
      diagnostic({ source: "tsc", severity: "warning", file: "src/a.ts", line: 1, message: "w" }),
      diagnostic({ source: "map", message: "global" }),
      diagnostic({ source: "tsc", file: "src/b.ts", line: 2, message: "b2" }),
      diagnostic({ source: "tsc", file: "src/b.ts", line: 1, col: 5, message: "b1" }),
      diagnostic({ source: "tsc", file: "src/a.ts", line: 9, message: "a9" }),
    ];
    expect(sortDiagnostics(ds).map((d) => d.message)).toEqual(["a9", "b1", "b2", "global", "w"]);
  });

  it("names this host's packaging target, or null for an unpinned one", () => {
    expect(currentTarget("win32", "x64")).toBe("win32-x64");
    expect(currentTarget("linux", "arm64")).toBeNull();
  });
});
