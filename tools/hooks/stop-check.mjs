// Claude Code Stop hook: run `npm run check`; on failure exit 2 with the failing tail on stderr
// so Claude keeps working. Works on Windows (Git Bash/cmd) and POSIX.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

let input = {};
try {
  input = JSON.parse(readFileSync(0, "utf8") || "{}");
} catch {}
// Already continuing because of this hook: do not loop forever.
if (input.stop_hook_active) process.exit(0);
// Orchestrator sessions run checks themselves before each commit; parallel workers' half-written files would otherwise block it.
if (existsSync(resolve(root, ".claude/orchestrating"))) process.exit(0);

const result = spawnSync("npm run check", {
  cwd: root,
  shell: true,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
if (result.status === 0) process.exit(0);

const tail = `${result.stdout ?? ""}\n${result.stderr ?? ""}`
  .trim()
  .split("\n")
  .slice(-60)
  .join("\n");
process.stderr.write(
  `npm run check failed (exit ${result.status}). Fix before finishing:\n${tail}\n`,
);
process.exit(2);
