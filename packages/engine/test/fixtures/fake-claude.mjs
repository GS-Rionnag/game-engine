#!/usr/bin/env node
// Fake `claude` CLI for adapter tests.
//   --version                  prints "2.1.330 (Claude Code)" and exits
//   FAKE_CLAUDE_FIXTURE        .jsonl to replay on stdout (absolute, or relative to this file)
//   FAKE_CLAUDE_FIXTURE_DIR    dir holding <stage>.jsonl; the stage is read from the "You are the <Stage>" line of
//                              the --append-system-prompt text (used when FAKE_CLAUDE_FIXTURE is unset)
//   FAKE_CLAUDE_SLEEP_MS       delay before replaying the fixture
//   FAKE_CLAUDE_SLEEP_STAGE    limit the sleep to this stage (default: every stage)
//   FAKE_CLAUDE_PID_FILE       append this process pid (one per line) so tests can check nothing is left running
//   FAKE_CLAUDE_SPAWN_CHILD=1  spawn a long-lived grandchild; pids are reported as a text delta "pids:<self>,<child>"
//   FAKE_CLAUDE_REPORT_CWD=1   reports cwd + its files as a text delta "cwd:<json>"
//   FAKE_CLAUDE_DUMP_ENV=1     reports process.env as a text delta "env:<json>"
//   FAKE_CLAUDE_STDERR        text written to stderr
//   FAKE_CLAUDE_EXIT_CODE      exit code (default 0)
// The prompt read from stdin is echoed back as one text_delta stream_event.
import { spawn } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const env = process.env;

if (process.argv.slice(2).includes("--version")) {
  process.stdout.write("2.1.330 (Claude Code)\n");
  process.exit(0);
}

const stageOf = (argv) => {
  const i = argv.indexOf("--append-system-prompt");
  const text = i >= 0 ? (argv[i + 1] ?? "") : "";
  return /You are the (Director|Lorekeeper|Designer|Writer)/.exec(text)?.[1]?.toLowerCase();
};
const stage = stageOf(process.argv.slice(2));
if (env.FAKE_CLAUDE_PID_FILE) appendFileSync(env.FAKE_CLAUDE_PID_FILE, `${process.pid}\n`);

const out = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const delta = (text) =>
  out({
    type: "stream_event",
    event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
  });

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const prompt = Buffer.concat(chunks).toString("utf8");

if (env.FAKE_CLAUDE_SPAWN_CHILD === "1") {
  // On Windows, detach so libuv's kill-on-close job object does not reap it for us (a real,
  // non-Node CLI has no such job); on POSIX stay in our process group.
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"], {
    stdio: "ignore",
    detached: process.platform === "win32",
  });
  delta(`pids:${process.pid},${child.pid}`);
}

if (env.FAKE_CLAUDE_REPORT_CWD === "1") {
  const files = {};
  for (const entry of readdirSync(".", { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    files[relative(".", full).split(sep).join("/")] = readFileSync(full, "utf8");
  }
  delta(`cwd:${JSON.stringify({ cwd: process.cwd(), files })}`);
}

if (env.FAKE_CLAUDE_DUMP_ENV === "1") delta(`env:${JSON.stringify(env)}`);

delta(prompt);

const sleepMs = Number(env.FAKE_CLAUDE_SLEEP_MS ?? 0);
const sleepHere = !env.FAKE_CLAUDE_SLEEP_STAGE || env.FAKE_CLAUDE_SLEEP_STAGE === stage;
if (sleepMs > 0 && sleepHere) await new Promise((r) => setTimeout(r, sleepMs));

if (env.FAKE_CLAUDE_FIXTURE) {
  const here = dirname(fileURLToPath(import.meta.url));
  const file = isAbsolute(env.FAKE_CLAUDE_FIXTURE)
    ? env.FAKE_CLAUDE_FIXTURE
    : resolve(here, env.FAKE_CLAUDE_FIXTURE);
  process.stdout.write(readFileSync(file, "utf8"));
}

if (!env.FAKE_CLAUDE_FIXTURE && env.FAKE_CLAUDE_FIXTURE_DIR) {
  if (!stage) {
    process.stderr.write("fake-claude: could not detect the stage from --append-system-prompt\n");
    process.exit(2);
  }
  process.stdout.write(readFileSync(join(resolve(env.FAKE_CLAUDE_FIXTURE_DIR), `${stage}.jsonl`), "utf8"));
}

if (env.FAKE_CLAUDE_STDERR) process.stderr.write(env.FAKE_CLAUDE_STDERR);
process.exitCode = Number(env.FAKE_CLAUDE_EXIT_CODE ?? 0);
