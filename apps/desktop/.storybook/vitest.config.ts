import path from "node:path";
import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// Interaction tests run every story in a real browser. Not part of `npm run check` yet: use `npm run test-storybook`.
export default defineConfig({
  root: path.join(import.meta.dirname, ".."),
  plugins: [storybookTest({ configDir: import.meta.dirname })],
  // Vite reuses its dependency cache without re-scanning when the config hash is unchanged, so a dep that only a
  // newly added story/component imports is found mid-run, "new dependencies optimized" reloads the page, and every
  // file importing the old chunk dies with "Failed to fetch dynamically imported module". Pre-declare the deps that
  // were found late across this repo's history (verified by warming the cache on old commits, then running HEAD).
  // Add a dep here only if a cold-cache run on a stale cache shows it under `DEBUG=vite:deps` "new dependencies found".
  optimizeDeps: { include: ["react-dom", "motion/react", "zod"] },
  test: {
    name: "storybook",
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
