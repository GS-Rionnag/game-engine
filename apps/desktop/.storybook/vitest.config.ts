import path from "node:path";
import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// Interaction tests run every story in a real browser. Not part of `npm run check` yet: use `npm run test-storybook`.
export default defineConfig({
  root: path.join(import.meta.dirname, ".."),
  plugins: [storybookTest({ configDir: import.meta.dirname })],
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
