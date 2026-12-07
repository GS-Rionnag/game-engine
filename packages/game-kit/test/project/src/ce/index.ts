// The repo stand-in for a game project's `src/ce/index.ts` (the kit runtime's public API). The game-kit tsconfig's
// `rootDirs` and the Vitest resolver (vitest.config.ts) merge `templates/shared`, `templates/canvas` and this folder,
// so template code imports `./ce` / `../ce` exactly as it will inside a game.
export * from "../../../../src/runtime/index";
