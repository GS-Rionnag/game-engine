import { defineConfig } from "vite";
import pkg from "./package.json" with { type: "json" };

// Forge's plugin-vite supplies entry, CJS output (.vite/build/preload.cjs) and externals.
export default defineConfig({
  define: {
    __CE_VERSION__: JSON.stringify(pkg.version),
  },
});
