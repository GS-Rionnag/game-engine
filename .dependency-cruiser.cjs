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
