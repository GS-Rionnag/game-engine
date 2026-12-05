#!/usr/bin/env node
// Project-local MCP launcher used by .mcp.json (Claude Code) and .codex/config.toml (Codex).
//
//   node tools/mcp/run.mjs <npm-package@version> [args...]
//
// - Loads KEY=VALUE pairs from <repo>/.env.local (git-ignored) into the child's environment,
//   so workspace-specific secrets (e.g. CONTEXT7_API_KEY) never live in global config.
//   Variables already set in the environment win over .env.local.
// - Runs the package through npx in a way that works on Windows, macOS and Linux.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const envFile = resolve(repoRoot, ".env.local");

const env = { ...process.env };
if (existsSync(envFile)) {
  for (const rawLine of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    if (env[key] === undefined || env[key] === "") env[key] = value;
  }
}

const [pkg, ...args] = process.argv.slice(2);
if (!pkg) {
  console.error("usage: node tools/mcp/run.mjs <npm-package@version> [args...]");
  process.exit(2);
}

const npxArgs = ["-y", pkg, ...args];
const child =
  process.platform === "win32"
    ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npx", ...npxArgs], {
        stdio: "inherit",
        env,
        cwd: repoRoot,
      })
    : spawn("npx", npxArgs, { stdio: "inherit", env, cwd: repoRoot });

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("error", (err) => {
  console.error(`[tools/mcp/run] failed to start ${pkg}: ${err.message}`);
  process.exit(1);
});
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
