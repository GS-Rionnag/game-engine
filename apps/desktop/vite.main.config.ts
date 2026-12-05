import { defineConfig } from "vite";

// Forge's plugin-vite supplies entry, output (.vite/build/[name].cjs), externals and defines.
// One config serves both the main entry and the engine-host entry. The engine's stage
// instructions are `?raw` imports, which Vite bundles natively.
export default defineConfig({});
