import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Builds the main/preload/renderer bundles into .vite (the package step also emits them). */
export default function globalSetup(): void {
  const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  execSync("npx electron-forge package", { cwd: desktop, stdio: "inherit" });
}
