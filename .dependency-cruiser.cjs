const NODE_CORE = { dependencyTypes: ["core"] };

// Workspace packages are resolved through their `exports` (see options.enhancedResolveOptions), so an import of
// `@ce/engine` reaches the rules as `packages/engine/src/index.ts`, the same as a relative import would. The `^@ce/`
// alternatives stay as a fallback for a name that does not resolve (e.g. @ce/desktop, which has no `exports`).
// `([/?]|$)`: a subpath or a Vite query suffix (`@ce/engine?url`, `?raw`, `?worker`) is still that package.
const pkg = (name) => `^packages/${name}/|^@ce/${name}([/?]|$)`;
const DESKTOP = "^apps/|^@ce/desktop([/?]|$)";
const ELECTRON = "^electron([/?]|$)|^node_modules/electron/";

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "contracts-imports-nothing-internal",
      comment:
        "@ce/contracts is the shared base: it imports no other workspace package and no apps.",
      severity: "error",
      from: { path: "^packages/contracts/" },
      to: { path: `^packages/(?!contracts/)|${DESKTOP}|^@ce/(?!contracts$)` },
    },
    {
      name: "engine-no-electron",
      comment: "packages/engine must stay runnable outside Electron.",
      severity: "error",
      from: { path: "^packages/engine/" },
      to: { path: `${ELECTRON}|${DESKTOP}` },
    },
    {
      name: "engine-only-contracts",
      comment:
        "Engine source may import @ce/contracts only (tests may also use @ce/world fixtures). @ce/game-kit is " +
        "governed by game-kit-unused-by-product-code.",
      severity: "error",
      from: { path: "^packages/engine/src/" },
      to: { path: `^packages/(?!engine/|contracts/|game-kit/)|^@ce/(?!contracts$|game-kit$)` },
    },
    {
      name: "world-only-contracts",
      comment: "@ce/world is Node-only data tooling: it may import only @ce/contracts.",
      severity: "error",
      from: { path: "^packages/world/src/" },
      to: { path: `^packages/(?!world/|contracts/)|^@ce/(?!contracts$)|${DESKTOP}|${ELECTRON}` },
    },
    {
      name: "desktop-engine-only-in-main",
      comment:
        "Only the main process and the engine host (apps/desktop/src/main) may import the Node-side packages " +
        "@ce/engine and @ce/world. The renderer, preload, shared and player-frame code never does. Only the JSON " +
        "story fixtures under packages/engine/test/fixtures are allowed (data, not engine code).",
      severity: "error",
      from: { path: "^apps/desktop/src/", pathNot: "^apps/desktop/src/main/" },
      to: {
        path: `${pkg("engine")}|${pkg("world")}`,
        pathNot: "^packages/engine/test/fixtures/.*\\.json$",
      },
    },
    {
      name: "renderer-no-node",
      comment:
        "Sandboxed code never imports Node built-ins: the renderer, the sandboxed preload, the player frame and " +
        "the shared modules they all import.",
      severity: "error",
      from: { path: "^apps/desktop/src/(renderer|preload|player-frame|shared)/" },
      to: NODE_CORE,
    },
    {
      name: "burrow-pure-layer",
      comment:
        "The pure burrow modules (types, constants, state machines, reducers, planners) import no Node core module, " +
        "no I/O adapter, no engine shell. Listed by name, so the rule also covers " +
        "modules that don't exist yet. See docs/superpowers/work-orders/2026-12-06-m11-b2-split.md.",
      severity: "error",
      from: {
        path: "^packages/engine/src/burrow/(types|constants|order-machine|slots|workbench|state|journal-codec|validate|ledger|gates|budgets|wake|scheduler|quota|cost|retry|mailbox)\\.ts$",
      },
      to: {
        // One condition per rule is AND-ed, so Node core is matched by name here: `node:x` and bare `x`.
        path: [
          `^(node:.*|${require("node:module").builtinModules.join("|")})$`,
          "^packages/engine/src/burrow/(engine|index|journal|watchdog|pid-ledger|memo|resources|director|checks-runner|resume)\\.ts$",
        ],
      },
    },
    {
      name: "game-kit-imports-nothing-else",
      comment:
        "@ce/game-kit ships into the sandboxed player and the kit builder: its src, templates and adapters import no " +
        "other package and no apps. Only @ce/contracts, and only as types (game-kit-contracts-types-only; " +
        "test/contract-imports.test.ts checks the same). Tests may import more.",
      severity: "error",
      from: { path: "^packages/game-kit/(src|templates|adapters)/" },
      to: {
        path: `^packages/(?!game-kit/|contracts/)|${DESKTOP}|${ELECTRON}|^@ce/(?!contracts$)`,
      },
    },
    {
      name: "game-kit-contracts-types-only",
      comment:
        "@ce/game-kit runtime code imports @ce/contracts with `import type` only: no zod at run time.",
      severity: "error",
      from: { path: "^packages/game-kit/(src|templates|adapters)/" },
      to: { path: pkg("contracts"), dependencyTypesNot: ["type-only"] },
    },
    {
      name: "game-kit-no-node",
      comment: "@ce/game-kit runs in the browser player: no Node built-ins (`node:x` or bare `x`).",
      severity: "error",
      from: { path: "^packages/game-kit/(src|templates|adapters)/" },
      to: NODE_CORE,
    },
    {
      name: "game-kit-unused-by-product-code",
      comment:
        "Only the engine's build code (packages/engine/src/build/, WO12.T7) and tests import @ce/game-kit; the " +
        "rest of packages/ and apps/ do not.",
      severity: "error",
      from: {
        path: "^(packages|apps)/",
        pathNot: [
          "^packages/game-kit/",
          "^packages/engine/src/build/",
          "(^|/)test/",
          "\\.test\\.tsx?$",
        ],
      },
      to: { path: pkg("game-kit") },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    // Do not exclude node_modules: `exclude` also drops resolved dependencies, which would hide
    // imports like electron (node_modules/electron/) from the rules above. doNotFollow suffices.
    exclude: {
      path: "^(docs|tools|\\.claude|\\.agents|\\.codex)(/|$)|(^|/)(\\.vite|out|dist|storybook-static|build-assets)(/|$)",
    },
    tsPreCompilationDeps: true,
    // Not set: exoticRequireStrings. It only matches `name("literal")` calls, so "createRequire" would read the
    // path argument of `createRequire(import.meta.url)` and never see the module. Known blind spots, therefore:
    // `createRequire(import.meta.url)("electron")` called inline, a require bound to another name
    // (`const req = createRequire(...)`), and `new URL("../x", import.meta.url)` asset references. The usual
    // `const require = createRequire(...); require("electron")` is caught as a plain require (tested).
    enhancedResolveOptions: {
      // The workspace packages declare only `exports` (each "." maps straight to a .ts file). Without this,
      // no `@ce/*` import resolves and every package-name rule above is blind. TypeScript (Bundler resolution)
      // and Vite read the same field; the conditions below only matter for third-party packages.
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
    },
  },
};
