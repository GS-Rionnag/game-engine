// Negative tests for .dependency-cruiser.cjs: each rule must fire for a forbidden import by @ce/* name and by
// relative path, and stay quiet for an allowed import. Runs depcruise's API on a throwaway copy of the workspace
// layout in the OS temp dir (package.json `exports`, node_modules/@ce junctions); never touches real sources.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cruise } from "dependency-cruiser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const config = createRequire(import.meta.url)("../../.dependency-cruiser.cjs");

const PACKAGES = {
  contracts: "packages/contracts",
  engine: "packages/engine",
  world: "packages/world",
  "game-kit": "packages/game-kit",
};

let root = "";
let probeId = 0;

function put(rel, text) {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "ce-depcruise-")));
  for (const [name, dir] of Object.entries(PACKAGES)) {
    put(
      `${dir}/package.json`,
      JSON.stringify({ name: `@ce/${name}`, type: "module", exports: { ".": "./src/index.ts" } }),
    );
    put(`${dir}/src/index.ts`, "export const x = 1;\nexport type T = number;\n");
    mkdirSync(join(root, "node_modules/@ce"), { recursive: true });
    symlinkSync(join(root, dir), join(root, `node_modules/@ce/${name}`), "junction");
  }
  // Like the real app: no `exports`, and `main` points at a build output that does not exist.
  put(
    "apps/desktop/package.json",
    JSON.stringify({ name: "@ce/desktop", main: ".vite/build/main.cjs" }),
  );
  put("apps/desktop/src/main/index.ts", "export const app = 1;\n");
  symlinkSync(join(root, "apps/desktop"), join(root, "node_modules/@ce/desktop"), "junction");
  put("packages/engine/test/fixtures/data.json", "{}\n");
  put("packages/engine/src/data.json", "{}\n");
  put("packages/world/test/fixtures/data.json", "{}\n");
  put("node_modules/electron/package.json", JSON.stringify({ name: "electron", main: "index.js" }));
  put("node_modules/electron/index.js", "module.exports = {};\n");
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

/** Writes `body` to a fresh probe under `dir` and returns the rule names it violates (as the probe's importer). */
async function violations(dir, body, name = `probe${++probeId}.ts`) {
  const from = `${dir}/${name}`;
  put(from, body);
  const { output } = await cruise(
    [from],
    {
      ...config.options,
      baseDir: root,
      validate: true,
      ruleSet: { forbidden: config.forbidden },
    },
    undefined,
    undefined,
  );
  const unresolved = output.modules
    .flatMap((m) => m.dependencies.map((d) => ({ from: m.source, ...d })))
    .filter(
      (d) =>
        d.from === from &&
        d.couldNotResolve &&
        /^@ce\/[\w-]+$/.test(d.module) &&
        d.module !== "@ce/desktop",
    );
  expect(unresolved, "workspace names must resolve").toEqual([]);
  return output.summary.violations.filter((v) => v.from === from).map((v) => v.rule.name);
}

const value = (spec) => `import * as m from "${spec}";\nexport const v = m;\n`;
const typeOnly = (spec) => `import type { T } from "${spec}";\nexport type U = T;\n`;

// [rule, importer dir, probe source, should the rule fire?]
const CASES = [
  ["contracts-imports-nothing-internal", "packages/contracts/src", value("@ce/engine"), true],
  [
    "contracts-imports-nothing-internal",
    "packages/contracts/src",
    value("../../world/src/index.ts"),
    true,
  ],
  ["contracts-imports-nothing-internal", "packages/contracts/src", value("./index.ts"), false],

  ["engine-no-electron", "packages/engine/src", value("electron"), true],
  ["engine-no-electron", "packages/engine/src", value("@ce/desktop"), true],
  ["engine-no-electron", "packages/engine/src", value("@ce/desktop?raw"), true],
  ["engine-no-electron", "packages/engine/src", value("electron?url"), true],
  [
    "engine-no-electron",
    "packages/engine/src",
    'import { createRequire } from "node:module";\nconst require = createRequire(import.meta.url);\n' +
      'export const e = require("electron");\n',
    true,
  ],
  [
    "engine-no-electron",
    "packages/engine/src",
    value("../../../apps/desktop/src/main/index.ts"),
    true,
  ],
  ["engine-no-electron", "packages/engine/src", value("@ce/contracts"), false],

  ["engine-only-contracts", "packages/engine/src", value("@ce/world"), true],
  ["engine-only-contracts", "packages/engine/src", value("../../world/src/index.ts"), true],
  ["engine-only-contracts", "packages/engine/src", value("@ce/contracts"), false],
  ["engine-only-contracts", "packages/engine/src", value("../../contracts/src/index.ts"), false],
  ["engine-only-contracts", "packages/engine/test", value("@ce/world"), false],

  ["world-only-contracts", "packages/world/src", value("@ce/engine"), true],
  ["world-only-contracts", "packages/world/src", value("../../engine/src/index.ts"), true],
  ["world-only-contracts", "packages/world/src", value("@ce/contracts"), false],
  ["world-only-contracts", "packages/world/src", value("../../contracts/src/index.ts"), false],

  ["desktop-engine-only-in-main", "apps/desktop/src/renderer", value("@ce/engine"), true],
  [
    "desktop-engine-only-in-main",
    "apps/desktop/src/renderer",
    value("../../../../packages/engine/src/index.ts"),
    true,
  ],
  ["desktop-engine-only-in-main", "apps/desktop/src/renderer", value("@ce/engine?url"), true],
  ["desktop-engine-only-in-main", "apps/desktop/src/renderer", value("@ce/world?raw"), true],
  ["desktop-engine-only-in-main", "apps/desktop/src/renderer", value("@ce/engine?worker"), true],
  [
    "desktop-engine-only-in-main",
    "apps/desktop/src/renderer",
    value("../../../../packages/engine/src/index.ts?url"),
    true,
  ],
  // JSON is exempt only under packages/engine/test/fixtures.
  [
    "desktop-engine-only-in-main",
    "apps/desktop/src/renderer",
    value("../../../../packages/engine/package.json"),
    true,
  ],
  [
    "desktop-engine-only-in-main",
    "apps/desktop/src/renderer",
    value("../../../../packages/engine/src/data.json"),
    true,
  ],
  [
    "desktop-engine-only-in-main",
    "apps/desktop/src/renderer",
    value("../../../../packages/world/test/fixtures/data.json"),
    true,
  ],
  [
    "desktop-engine-only-in-main",
    "apps/desktop/src/renderer",
    value("@ce/world/package.json"),
    true,
  ],
  ["desktop-engine-only-in-main", "apps/desktop/src/preload", value("@ce/world"), true],
  [
    "desktop-engine-only-in-main",
    "apps/desktop/src/shared",
    value("../../../../packages/world/src/index.ts"),
    true,
  ],
  ["desktop-engine-only-in-main", "apps/desktop/src/renderer", value("@ce/contracts"), false],
  ["desktop-engine-only-in-main", "apps/desktop/src/main", value("@ce/engine"), false],
  [
    "desktop-engine-only-in-main",
    "apps/desktop/src/main",
    value("../../../../packages/world/src/index.ts"),
    false,
  ],
  [
    "desktop-engine-only-in-main",
    "apps/desktop/src/renderer",
    value("../../../../packages/engine/test/fixtures/data.json"),
    false,
  ],

  // Node built-ins have no relative-path form: the second forbidden case is the bare core name.
  ["renderer-no-node", "apps/desktop/src/renderer", value("node:fs"), true],
  ["renderer-no-node", "apps/desktop/src/renderer", value("fs"), true],
  ["renderer-no-node", "apps/desktop/src/preload", value("node:path"), true],
  ["renderer-no-node", "apps/desktop/src/shared", value("path"), true],
  ["renderer-no-node", "apps/desktop/src/player-frame", value("node:os"), true],
  ["renderer-no-node", "apps/desktop/src/renderer", value("@ce/contracts"), false],
  ["renderer-no-node", "apps/desktop/src/main", value("node:fs"), false],

  ["burrow-pure-layer", "packages/engine/src/burrow", value("node:fs"), true, "types.ts"],
  ["burrow-pure-layer", "packages/engine/src/burrow", value("@ce/contracts"), false, "state.ts"],

  ["game-kit-imports-nothing-else", "packages/game-kit/src", typeOnly("@ce/engine"), true],
  [
    "game-kit-imports-nothing-else",
    "packages/game-kit/src",
    typeOnly("../../world/src/index.ts"),
    true,
  ],
  ["game-kit-imports-nothing-else", "packages/game-kit/src", value("@ce/desktop"), true],
  ["game-kit-imports-nothing-else", "packages/game-kit/src", value("@ce/engine?worker"), true],
  ["game-kit-unused-by-product-code", "apps/desktop/src/renderer", value("@ce/game-kit?url"), true],
  ["game-kit-imports-nothing-else", "packages/game-kit/src", typeOnly("@ce/contracts"), false],

  ["game-kit-contracts-types-only", "packages/game-kit/src", value("@ce/contracts"), true],
  [
    "game-kit-contracts-types-only",
    "packages/game-kit/src",
    value("../../contracts/src/index.ts"),
    true,
  ],
  ["game-kit-contracts-types-only", "packages/game-kit/src", typeOnly("@ce/contracts"), false],
  [
    "game-kit-contracts-types-only",
    "packages/game-kit/src",
    'import { type T } from "@ce/contracts";\nexport type U = T;\n',
    false,
  ],
  [
    "game-kit-contracts-types-only",
    "packages/game-kit/src",
    typeOnly("../../contracts/src/index.ts"),
    false,
  ],

  ["game-kit-no-node", "packages/game-kit/src", value("node:fs"), true],
  ["game-kit-no-node", "packages/game-kit/templates", value("path"), true],
  ["game-kit-no-node", "packages/game-kit/src", value("./index.ts"), false],

  ["game-kit-unused-by-product-code", "packages/engine/src", value("@ce/game-kit"), true],
  [
    "game-kit-unused-by-product-code",
    "apps/desktop/src/renderer",
    value("../../../../packages/game-kit/src/index.ts"),
    true,
  ],
  ["game-kit-unused-by-product-code", "packages/engine/test", value("@ce/game-kit"), false],
];

describe("dependency-cruiser rules", () => {
  it("every forbidden rule has a firing case and a quiet case", () => {
    const names = config.forbidden.map((r) => r.name).filter((n) => n !== "no-circular");
    for (const n of names) {
      expect(
        CASES.some(([r, , , fires]) => r === n && fires),
        `${n} fires`,
      ).toBe(true);
      expect(
        CASES.some(([r, , , fires]) => r === n && !fires),
        `${n} stays quiet`,
      ).toBe(true);
    }
  });

  it.each(CASES)("%s: %s ← %j fires=%s", async (rule, dir, body, fires, name) => {
    const hit = await violations(dir, body, name);
    if (fires) expect(hit).toContain(rule);
    else expect(hit).toEqual([]);
  });

  it("no-circular fires on a cycle and not on a one-way import", async () => {
    put("packages/world/src/cyc-b.ts", 'import { a } from "./cyc-a.ts";\nexport const b = a;\n');
    expect(
      await violations(
        "packages/world/src",
        'import { b } from "./cyc-b.ts";\nexport const a = 1;\nexport const c = b;\n',
        "cyc-a.ts",
      ),
    ).toContain("no-circular");
    expect(await violations("packages/world/src", value("./index.ts"))).toEqual([]);
  });
});
