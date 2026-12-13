import { describe, expect, it } from "vitest";
import {
  CREDITS_FILES,
  ENGINE_OWNED,
  FILE_LIMITS,
  FILE_RULES,
  foldedIndex,
  foldKey,
  globCovers,
  globsOverlap,
  PATH_REFUSAL_CODES,
  PathGlob,
  PROJECT_ROOTS,
  ProjectPath,
  READ_ONLY_FOR_BOTS,
  refusePath,
} from "../src/paths";

/** A valid `src/...` path of exactly `n` characters (segments ≤ 64 chars). */
function pathOfLength(n: number): string {
  const segs = ["src"];
  let remaining = n - 3;
  while (remaining > 0) {
    const take = Math.min(64, remaining - 1);
    segs.push("a".repeat(take));
    remaining -= take + 1;
  }
  return segs.join("/");
}

/** Case variants of a path: as is, all upper, alternating. */
function caseVariants(p: string): string[] {
  const alt = [...p].map((c, i) => (i % 2 ? c.toUpperCase() : c.toLowerCase())).join("");
  const alt2 = [...p].map((c, i) => (i % 2 ? c.toLowerCase() : c.toUpperCase())).join("");
  return [p, p.toUpperCase(), alt, alt2];
}

const ok = (p: string) => ProjectPath.safeParse(p).success;
const okGlob = (g: string) => PathGlob.safeParse(g).success;

describe("ProjectPath", () => {
  it("accepts project-relative POSIX paths under a known root", () => {
    for (const p of [
      "game.json",
      "brief.md",
      "design.md",
      "src",
      "src/main.ts",
      "src/ce/bridge.ts",
      "src/CE/bridge.ts",
      "SRC/ce/x.ts",
      "Lore/x.md",
      "src/cell/x.ts",
      "src/Ce.d.ts",
      "src/game/package.json",
      "assets/UPLOADS/a.png",
      "assets/sprites/hero_1.png",
      "sounds/sfx/jump-2.ogg",
      "dist/index.html",
      "src/_private/x.ts",
      "src/a/b/c/d/e/f/g.ts", // depth 8
      "src/console.ts", // device name only as a whole base, not a prefix
      "src/com10.ts",
      "src/lpt.ts",
      "src/nul_x.ts",
      pathOfLength(200),
    ]) {
      expect(ok(p), p).toBe(true);
    }
  });

  it("rejects traversal, absolute, Windows-shaped and malformed paths", () => {
    for (const p of [
      "",
      ".",
      "..",
      "../src/x.ts",
      "src/../x.ts",
      "src/..",
      "./x",
      "./src/x.ts",
      "src/./x.ts",
      "/abs",
      "/src/x.ts",
      "C:/x",
      "c:/src/x.ts",
      "C:",
      "src/C:x.ts",
      "a\\b",
      "src\\x.ts",
      "src/x\\y.ts",
      "//server/share",
      "src//x",
      "src/x/",
      "src/",
      "/",
      "src/x.",
      "src/x..",
      "src/.hidden",
      "src/.npmrc",
      ".npmrc",
      "src/-x.ts",
      "src/ x.ts",
      "src/x .ts",
      "src/x\t.ts",
      "src/x\n.ts",
      "src/x\0.ts",
      "src/x:y",
      "src/x~1.ts",
      "src/x*.ts",
      "src/x?.ts",
      "src/x%2e.ts",
      "src/é.ts",
      "src/\u212A.ts", // Kelvin sign: lowercases to "k" in Unicode
      "src/\u017Fx.ts", // long s: uppercases to "S"
      "src/\u0130.ts", // dotted capital I
      "src/ｘ.ts", // fullwidth
      `src/${"a".repeat(65)}`,
      pathOfLength(201),
      "src/a/b/c/d/e/f/g/h.ts", // depth 9
      "node_modules/x.js",
      "other/x.ts",
      "srcx/x.ts",
      "game.json/x",
      "brief.md/x.md",
      "Design.md/x",
    ]) {
      expect(ok(p), JSON.stringify(p)).toBe(false);
    }
  });

  it("rejects Windows device names with or without an extension, in any case", () => {
    const names = ["CON", "PRN", "AUX", "NUL"];
    for (let i = 0; i <= 9; i++) names.push(`COM${i}`, `LPT${i}`);
    for (const name of names) {
      for (const v of caseVariants(name)) {
        for (const seg of [v, `${v}.ts`, `${v}.tar.gz`]) {
          expect(ok(`src/${seg}`), seg).toBe(false);
          expect(ok(`src/${seg}/x.ts`), `${seg}/x.ts`).toBe(false);
        }
      }
    }
    expect(ok("src/con.ts")).toBe(false);
    expect(ok("src/LPT1")).toBe(false);
  });

  it("is a string-only schema", () => {
    for (const v of [undefined, null, 1, ["src/x.ts"], { p: "src/x.ts" }]) {
      expect(ProjectPath.safeParse(v).success).toBe(false);
    }
  });
});

describe("foldKey", () => {
  it("lowercases ASCII letters only, segment by segment", () => {
    expect(foldKey("SRC/Ce/Bridge.TS")).toBe("src/ce/bridge.ts");
    expect(foldKey("src/ce/x.ts")).toBe("src/ce/x.ts");
    expect(foldKey("Lore/X_1-a.MD")).toBe("lore/x_1-a.md");
  });

  it("never folds non-ASCII (and ProjectPath never lets non-ASCII in)", () => {
    for (const c of ["\u212A", "\u017F", "\u0130", "É", "Σ", "ｘ"]) {
      expect(foldKey(c)).toBe(c);
    }
    for (let cp = 0x80; cp < 0x3000; cp += 7) {
      const c = String.fromCodePoint(cp);
      expect(ok(`src/a${c}.ts`), `U+${cp.toString(16)}`).toBe(false);
    }
    for (const c of ["\u{1F600}", "\uFF41", "\u2024", "\u2215", "\uFF0F", "\u00A0"]) {
      expect(ok(`src/a${c}.ts`), c).toBe(false);
    }
  });

  it("is idempotent and agrees with ASCII toLowerCase on valid paths", () => {
    for (const p of ["SRC/Ce/x.TS", "Assets/UPLOADS/A.png", "game.json", pathOfLength(200)]) {
      expect(ok(p)).toBe(true);
      expect(foldKey(foldKey(p))).toBe(foldKey(p));
      expect(foldKey(p)).toBe(p.toLowerCase());
    }
  });
});

describe("constants", () => {
  it("lists the project roots", () => {
    expect(PROJECT_ROOTS).toEqual([
      "game.json",
      "brief.md",
      "design.md",
      "lore",
      "src",
      "assets",
      "sounds",
      "dist",
    ]);
  });

  it("engine-owned and read-only lists are valid globs; read-only extends engine-owned", () => {
    expect(ENGINE_OWNED).toEqual([
      "game.json",
      "brief.md",
      "dist/**",
      "src/ce/**",
      "lore/**",
      "assets/CREDITS.json",
      "sounds/CREDITS.json",
    ]);
    expect(CREDITS_FILES).toEqual(["assets/CREDITS.json", "sounds/CREDITS.json"]);
    expect(READ_ONLY_FOR_BOTS).toEqual([...ENGINE_OWNED, "assets/uploads/**", "sounds/uploads/**"]);
    for (const g of READ_ONLY_FOR_BOTS) expect(okGlob(g), g).toBe(true);
  });

  it("file rules never allow script, page, style or wasm-like files", () => {
    for (const exts of Object.values(FILE_RULES)) {
      for (const bad of [
        ".js",
        ".mjs",
        ".cjs",
        ".html",
        ".htm",
        ".css",
        ".wasm",
        ".ktx2",
        ".basis",
      ]) {
        expect(exts as readonly string[]).not.toContain(bad);
      }
      for (const e of exts) expect(e).toMatch(/^\.[a-z0-9]+$/);
    }
    expect(Object.keys(FILE_RULES).sort()).toEqual([
      "assets",
      "design.md",
      "lore",
      "sounds",
      "src",
    ]);
  });

  it("file limits", () => {
    expect(FILE_LIMITS).toEqual({
      textBytes: 512 * 1024,
      binaryBytes: 8 * 1024 * 1024,
      projectBytes: 96 * 1024 * 1024,
      files: 2000,
      bundledAssetBytes: 24 * 1024 * 1024,
      assetFilesPerOrder: 10,
    });
  });
});

describe("PathGlob", () => {
  it("accepts an exact path or a whole subtree", () => {
    for (const g of [
      "game.json",
      "src/main.ts",
      "src/**",
      "src/ce/**",
      "assets/uploads/**",
      "SRC/**",
    ]) {
      expect(okGlob(g), g).toBe(true);
    }
  });

  it("rejects every other wildcard shape", () => {
    for (const g of [
      "",
      "**",
      "/**",
      "*",
      "src/*",
      "src/*.ts",
      "src/**/x.ts",
      "src/**/**",
      "src/***",
      "src/ce/**/",
      "src/ce**",
      "src/**.ts",
      "src/x?.ts",
      "src/[ab].ts",
      "src/{a,b}.ts",
      "src/!x.ts",
      "../**",
      "../src/**",
      "src/../**",
      "game.json/**",
      "Brief.md/**",
      "design.md/**",
      "other/**",
      "src\\**",
      `${pathOfLength(201)}/**`,
      "src/a/b/c/d/e/f/g/h/**",
    ]) {
      expect(okGlob(g), g).toBe(false);
    }
  });
});

describe("globCovers", () => {
  it("matches folded keys by whole segments", () => {
    const yes: [string, string][] = [
      ["src/ce/**", "src/CE/bridge.ts"],
      ["src/ce/**", "SRC/ce/x.ts"],
      ["src/ce/**", "src/ce/a/b/c.ts"],
      ["src/ce/**", "src/ce"],
      ["lore/**", "Lore/x.md"],
      ["assets/uploads/**", "assets/UPLOADS/a.png"],
      ["game.json", "GAME.JSON"],
      ["src/main.ts", "src/main.ts"],
      ["src/**", "src/ce/**"],
      ["src/**", "src/main.ts"],
      ["src/ce/**", "src/CE/**"],
    ];
    const no: [string, string][] = [
      ["src/ce/**", "src/cell/x.ts"],
      ["src/ce/**", "src/ce.ts"],
      ["src/ce/**", "src/Ce.d.ts"],
      ["src/ce/**", "src/cex"],
      ["src/ce", "src/ce/x.ts"],
      ["src/ce", "src/ce/**"],
      ["src/main.ts", "src/main.tsx"],
      ["src/main.ts", "src/main.ts/x"],
      ["src/ce/**", "src/**"],
      ["src/ce/**", "src"],
      ["lore/**", "src/lore/x.md"],
      ["dist/**", "src/dist/x.ts"],
      ["game.json", "src/game.json"],
    ];
    for (const [g, p] of yes) expect(globCovers(g, p), `${g} ⊇ ${p}`).toBe(true);
    for (const [g, p] of no) expect(globCovers(g, p), `${g} ⊉ ${p}`).toBe(false);
  });

  it("every read-only glob covers all case variants of itself and its children", () => {
    for (const g of READ_ONLY_FOR_BOTS) {
      const base = g.endsWith("/**") ? g.slice(0, -3) : g;
      for (const v of caseVariants(base)) {
        expect(globCovers(g, v), `${g} ⊇ ${v}`).toBe(true);
        if (g.endsWith("/**")) {
          expect(globCovers(g, `${v}/Deep/X.ts`), `${g} ⊇ ${v}/Deep/X.ts`).toBe(true);
          expect(globCovers(g, `${v}/**`)).toBe(true);
        }
      }
    }
  });

  it("no glob covers a sibling that only shares a prefix", () => {
    for (const g of READ_ONLY_FOR_BOTS) {
      const base = g.endsWith("/**") ? g.slice(0, -3) : g;
      const segs = base.split("/");
      const last = segs.pop() ?? "";
      for (const sib of [`${last}x`, `${last}_`, `${last}-1`, `${last}.ts`, `x${last}`]) {
        const p = [...segs, sib].join("/");
        if (!ok(p)) continue;
        expect(globCovers(g, p), `${g} ⊉ ${p}`).toBe(false);
        expect(globCovers(g, `${p}/x.ts`), `${g} ⊉ ${p}/x.ts`).toBe(false);
      }
    }
  });

  it("throws on input that is not a glob or a path", () => {
    expect(() => globCovers("src/*", "src/x.ts")).toThrow();
    expect(() => globCovers("src/**", "../x.ts")).toThrow();
    expect(() => globCovers("src/**", "src\\x.ts")).toThrow();
  });
});

describe("globsOverlap", () => {
  it("overlaps by whole folded segments and is symmetric", () => {
    const yes: [string, string][] = [
      ["src/**", "src/ce/**"],
      ["src/ce/**", "src/CE/bridge.ts"],
      ["src/ce/**", "SRC/CE/**"],
      ["src/ce/**", "src/ce"],
      ["src/main.ts", "SRC/Main.ts"],
      ["assets/**", "assets/uploads/**"],
      ["game.json", "Game.json"],
    ];
    const no: [string, string][] = [
      ["src/ce/**", "src/cell/**"],
      ["src/ce/**", "src/cell/x.ts"],
      ["src/ce/**", "src/ce.ts"],
      ["src/ce", "src/ce/x.ts"],
      ["src/main.ts", "src/main.tsx"],
      ["src/game/**", "src/gameplay/**"],
      ["assets/**", "sounds/**"],
      ["src/a.ts", "src/b.ts"],
      ["game.json", "src/game.json"],
    ];
    for (const [a, b] of yes) {
      expect(globsOverlap(a, b), `${a} ∩ ${b}`).toBe(true);
      expect(globsOverlap(b, a), `${b} ∩ ${a}`).toBe(true);
    }
    for (const [a, b] of no) {
      expect(globsOverlap(a, b), `${a} ∩ ${b}`).toBe(false);
      expect(globsOverlap(b, a), `${b} ∩ ${a}`).toBe(false);
    }
  });

  it("a src/** module overlaps the read-only bridge folder; src/game/** does not", () => {
    expect(READ_ONLY_FOR_BOTS.some((r) => globsOverlap(r, "src/**"))).toBe(true);
    expect(READ_ONLY_FOR_BOTS.some((r) => globsOverlap(r, "src/game/**"))).toBe(false);
    expect(READ_ONLY_FOR_BOTS.some((r) => globsOverlap(r, "Assets/Uploads/x.png"))).toBe(true);
    expect(READ_ONLY_FOR_BOTS.some((r) => globsOverlap(r, "assets/sprites/**"))).toBe(false);
  });

  it("covers implies overlaps", () => {
    const globs = [
      "src/**",
      "src/ce/**",
      "src/ce",
      "src/cell/x.ts",
      "SRC/CE/x.ts",
      "lore/**",
      "game.json",
    ];
    for (const a of globs) {
      for (const b of globs) {
        if (globCovers(a, b)) expect(globsOverlap(a, b), `${a} ${b}`).toBe(true);
      }
    }
  });

  it("throws on input that is not a glob", () => {
    expect(() => globsOverlap("src/**/x", "src/x.ts")).toThrow();
    expect(() => globsOverlap("src/x.ts", "**")).toThrow();
  });
});

describe("refusePath", () => {
  const none = new Map<string, string>();
  const code = (p: string, existing = none) => refusePath(p, existing)?.code ?? null;

  it("defines a small, stable set of reason codes", () => {
    expect(PATH_REFUSAL_CODES).toEqual([
      "invalid-path",
      "reserved-folder",
      "config-file",
      "shadows-bridge",
      "case-collision",
      "file-folder-clash",
      "extension-not-allowed",
    ]);
  });

  it("allows ordinary files in each writable root", () => {
    for (const p of [
      "src/main.ts",
      "src/game/player.ts",
      "src/cell/x.ts",
      "src/config.ts",
      "src/types.d.ts",
      "src/data/levels.json",
      "src/shaders/water.glsl",
      "src/shaders/water.wgsl",
      "src/game/Hero.TS",
      "assets/sprites/hero.png",
      "assets/a.webp",
      "assets/a.jpg",
      "assets/a.jpeg",
      "assets/a.svg",
      "assets/a.glb",
      "assets/a.json",
      "assets/font.woff2",
      "assets/Hero.PNG",
      "sounds/jump.wav",
      "sounds/a.mp3",
      "sounds/a.ogg",
      "sounds/a.json",
      "lore/tamsin.md",
      "design.md",
    ]) {
      expect(refusePath(p, none), p).toBeNull();
    }
  });

  it("refuses invalid paths first", () => {
    for (const p of [
      "..",
      "./x",
      "/abs",
      "C:/x",
      "a\\b",
      "src//x",
      "src/x/",
      "src/con.ts",
      "src/LPT1",
      ".npmrc",
    ]) {
      expect(code(p), p).toBe("invalid-path");
    }
    expect(code(pathOfLength(201))).toBe("invalid-path");
    expect(code("src/a/b/c/d/e/f/g/h.ts")).toBe("invalid-path");
  });

  it("refuses config-like basenames anywhere, folded", () => {
    for (const p of [
      "src/game/package.json",
      "src/package.json",
      "src/PACKAGE.JSON",
      "src/tsconfig.json",
      "src/a/TsConfig.json",
      "assets/jsconfig.json",
      "src/vite.config.ts",
      "src/Vite.Config.JSON",
      "src/x.config.js",
      "src/esbuild.config.json",
      "src/vite.config.mts",
      "src/eslint.config.cjs",
      "src/babel.config.mjs",
      "src/ce.config.ts", // config wins over the bridge rule
      "lore/package.json",
    ]) {
      expect(code(p), p).toBe("config-file");
    }
  });

  it("refuses anything that would shadow the bridge module", () => {
    for (const p of [
      "src/ce.ts",
      "src/Ce.d.ts",
      "src/CE.json",
      "src/ce",
      "SRC/ce.ts",
      "src/ce.js",
      "src/ce.glsl",
    ]) {
      expect(code(p), p).toBe("shadows-bridge");
    }
    expect(code("src/cell/x.ts")).toBeNull();
    expect(code("src/game/ce.ts")).toBeNull();
    expect(code("src/cex.ts")).toBeNull();
    // Inside the bridge folder is a lease/ownership question, not a shape one.
    expect(code("src/ce/bridge.ts")).toBeNull();
  });

  it("refuses mixed-spelling folders and files", () => {
    const existing = foldedIndex([
      "src/game/main.ts",
      "src/game/Player.ts",
      "assets/Sprites/hero.png",
    ]);
    expect(existing.get("src/game/player.ts")).toBe("src/game/Player.ts");
    expect(code("src/Game/x.ts", existing)).toBe("case-collision");
    expect(code("src/GAME/main.ts", existing)).toBe("case-collision");
    expect(code("src/game/Main.ts", existing)).toBe("case-collision");
    expect(code("src/game/player.ts", existing)).toBe("case-collision");
    expect(code("assets/sprites/x.png", existing)).toBe("case-collision");
    expect(code("assets/Sprites/x.png", existing)).toBeNull();
    expect(code("src/game/main.ts", existing)).toBeNull(); // same spelling = overwrite
    expect(code("src/game/Player.ts", existing)).toBeNull();
    expect(code("src/game/x.ts", existing)).toBeNull();
    expect(code("src/gameplay/x.ts", existing)).toBeNull();
  });

  it("refuses a root spelled differently from its canonical name", () => {
    for (const p of [
      "SRC/main.ts",
      "Src/x.ts",
      "Lore/x.md",
      "Assets/a.png",
      "SOUNDS/a.ogg",
      "Design.md",
      "DESIGN.MD",
    ]) {
      expect(code(p), p).toBe("case-collision");
    }
  });

  it("refuses a file where a folder is, and a folder where a file is", () => {
    const existing = foldedIndex(["src/game/main.ts", "src/data.json"]);
    expect(code("src/game", existing)).toBe("file-folder-clash");
    expect(code("src/Game", existing)).toBe("case-collision");
    expect(code("src/data.json/x.ts", existing)).toBe("file-folder-clash");
    expect(code("src/game/main.ts/x.ts", existing)).toBe("file-folder-clash");
  });

  it("refuses extensions not allowed for the root (and roots bots never write)", () => {
    for (const p of [
      "src/x.js",
      "src/x.mjs",
      "src/x.tsx",
      "src/x.html",
      "src/x.css",
      "src/x.wasm",
      "src/Makefile",
      "src/x.png",
      "assets/x.ktx2",
      "assets/x.basis",
      "assets/x.ts",
      "assets/x.js",
      "sounds/x.png",
      "sounds/x.flac",
      "lore/x.txt",
      "lore/x.json",
      "game.json",
      "brief.md",
      "dist/index.js",
      "dist/x.json",
      "src",
      "lore",
    ]) {
      expect(code(p), p).toBe("extension-not-allowed");
    }
  });

  it("refuses any node_modules folder, at any depth and in any case", () => {
    for (const p of [
      "src/game/node_modules/phaser/index.d.ts",
      "src/Node_Modules/x.ts",
      "src/NODE_MODULES/pixi.js/index.d.ts",
      "src/node_modules",
      "assets/node_modules/a.png",
      "sounds/a/b/node_modules/x.ogg",
      "lore/node_modules/x.md",
      "src/node_modules/package.json", // the folder wins over the config rule
    ]) {
      expect(code(p), p).toBe("reserved-folder");
    }
    for (const p of [
      "src/node_modules_helper.ts",
      "src/modules/x.ts",
      "src/my_node_modules/x.ts",
      "src/node/modules.ts",
    ]) {
      expect(code(p), p).toBeNull();
    }
  });

  it("refuses tsconfig.*.json and jsconfig.*.json variants", () => {
    for (const p of [
      "src/tsconfig.base.json",
      "src/game/TSConfig.app.json",
      "src/tsconfig.build.json",
      "assets/jsconfig.base.json",
      "src/JsConfig.x.json",
    ]) {
      expect(code(p), p).toBe("config-file");
    }
    for (const p of ["src/tsconfigs.json", "src/my_tsconfig.json", "src/tsconfig_notes.json"]) {
      expect(code(p), p).toBeNull();
    }
  });

  it("checks in the documented order", () => {
    const existing = foldedIndex(["src/game/main.ts"]);
    expect(code("src/Game/package.json", existing)).toBe("config-file");
    expect(code("SRC/ce.ts", existing)).toBe("shadows-bridge");
    expect(code("src/Game/x.js", existing)).toBe("case-collision");
    expect(code("src/game/x.js", existing)).toBe("extension-not-allowed");
  });

  it("gives a plain message with every code", () => {
    for (const p of [
      "..",
      "src/node_modules/x.ts",
      "src/package.json",
      "src/ce.ts",
      "SRC/x.ts",
      "src/x.js",
    ]) {
      const r = refusePath(p, none);
      expect(r?.message.length ?? 0).toBeGreaterThan(10);
      expect(r?.message.length ?? 0).toBeLessThanOrEqual(300);
    }
  });
});
