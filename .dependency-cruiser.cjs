const NODE_CORE = { dependencyTypes: ["core"] };

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "engine-no-electron",
      comment: "packages/engine must stay runnable outside Electron.",
      severity: "error",
      from: { path: "^packages/engine" },
      to: { path: "^electron$|^apps/|^node_modules/electron/" },
    },
    {
      name: "renderer-no-node",
      comment: "Renderer code must never import Node built-ins.",
      severity: "error",
      from: { path: "^apps/desktop/src/renderer" },
      to: NODE_CORE,
    },
    {
      name: "player-no-node",
      comment: "Player code runs in a sandboxed iframe and must not import Node built-ins.",
      severity: "error",
      from: { path: "^packages/player" },
      to: NODE_CORE,
    },
    {
      name: "world-only-contracts",
      comment: "@ce/world is Node-only data tooling: it may import only @ce/contracts.",
      severity: "error",
      from: { path: "^packages/world/src" },
      to: { path: "^packages/(?!world/)|^apps/|^node_modules/electron/" },
    },
    {
      name: "burrow-pure-layer",
      comment:
        "The pure burrow modules (types, constants, state machines, reducers, planners) import no Node core module, " +
        "no I/O adapter, no engine shell and nothing from ../pipeline. Listed by name, so the rule also covers " +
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
          "^packages/engine/src/pipeline/",
        ],
      },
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
      path: "^(docs|tools|\\.claude|\\.agents|\\.codex)(/|$)|(^|/)(\\.vite|out|dist|storybook-static)(/|$)",
    },
    tsPreCompilationDeps: true,
  },
};
