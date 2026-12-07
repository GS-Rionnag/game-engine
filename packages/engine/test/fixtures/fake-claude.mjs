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
//
// STUDIO BOT RUNS (fake CLI v2, Phase R F38): stdin starting with `[[bot:<type>]]` (or `[[bot:<type>:<variant>]]`) is a bot
//   run. It is played by studio-bots/runtime.mjs: a real MCP client over HTTP (the `--mcp-config` file's URL and bearer
//   token, W0's handshake), `system/init` with `mcp_servers` and the listed `mcp__ce__*` tools only, the role's scripted
//   MCP calls (real code through `fs_write` etc.), then its structured report. Exits 64 when `--tools` is not `""`, when
//   `--bare` is passed or when `--plugin-dir` is present. Scripts for all 11 roles ship in studio-bots/*.json
//   (FAKE_CLAUDE_BOT_DIR points elsewhere); see runtime.mjs for the script format, the faults and the other FAKE_CLAUDE_BOT_*
//   variables. Runs without the marker behave exactly as before (the legacy echo), unless FAKE_CLAUDE_STUDIO=1
//   or FAKE_CLAUDE_BOT_DIR marks studio mode: then an unmarked stdin exits 64.
//
// `auth` commands (state is the marker file `.fake-signed-in` in CLAUDE_CONFIG_DIR; no dir = signed out):
//   auth status --json         signed in: JSON + exit 0; signed out: JSON + exit 1
//   auth login --claudeai|--console|--sso
//                              prints the four stdout lines of the real CLI (the sign-in URL is the third), then waits
//                              until FAKE_CLAUDE_AUTH_TRIGGER (a file path) exists, a pasted "x#y" line arrives or stdin
//                              closes; then writes the marker and exits 0
//   auth logout                deletes the marker
//   Writes and deletes only happen under the OS temp dir; anywhere else login/logout exit 3 and touch nothing.
//   FAKE_CLAUDE_AUTH_LOGIN_MODE  ok (default) | bad-url (prints a non-allowlisted URL) | fail (exit 1, stderr names
//                              FAKE_CLAUDE_AUTH_SECRET so tests can prove stderr is never echoed)
//   FAKE_CLAUDE_AUTH_STATUS_RAW  status prints this text instead of JSON (exit code from FAKE_CLAUDE_EXIT_CODE)
//   FAKE_CLAUDE_AUTH_STATUS_HANG_MS  status sleeps this long first
//   FAKE_CLAUDE_AUTH_DUMP_FILE   appends {argv, env} as one JSON line per auth call
//   FAKE_CLAUDE_PID_FILE         (see above) also receives the pid of auth calls
//
// Usage probe (`-p --input-format stream-json ...`; signed in = the marker file above, else signed out):
//   reads LF-framed stdin lines; a control_request `get_usage` is answered with ONE control_response line that
//   echoes its request_id (an `initialize` request gets an empty success); exits 0 on stdin EOF
//   FAKE_CLAUDE_USAGE_MODE     ok (default) | no-limits (rate_limits_available:false on a signed-in account, as with
//                              an API-key override) | malformed (an unparseable line, then exit) |
//                              bad-body (matching control_response whose body is not an object) | hang (no reply)
//   FAKE_CLAUDE_USAGE_NOISE=1  extra lines first: non-JSON, other message types, a control_response for another id
//   FAKE_CLAUDE_USAGE_DUMP_FILE  appends {argv, request} as one JSON line
//   FAKE_CLAUDE_PID_FILE       (see above) also receives the pid
import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const env = process.env;

if (process.argv.slice(2).includes("--version")) {
  process.stdout.write("2.1.330 (Claude Code)\n");
  process.exit(0);
}

async function exitAfterFlush(code) {
  await new Promise((r) => process.stdout.write("", r));
  await new Promise((r) => process.stderr.write("", r));
  process.exit(code);
}

// Writes and deletes of the marker are confined to the OS temp dir, so a test that inherits a developer's real
// CLAUDE_CONFIG_DIR can never touch it. The target may not exist yet: resolve its nearest existing ancestor.
const norm = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
function realTarget(p) {
  const missing = [];
  let probe = resolve(p);
  while (!existsSync(probe) && dirname(probe) !== probe) {
    missing.unshift(basename(probe));
    probe = dirname(probe);
  }
  return join(existsSync(probe) ? realpathSync(probe) : probe, ...missing);
}
function insideTempDir(target) {
  const rel = relative(norm(realTarget(tmpdir())), norm(realTarget(target)));
  return rel !== "" && rel.split(sep)[0] !== ".." && !isAbsolute(rel);
}
async function refuseOutsideTempDir() {
  process.stderr.write("fake-claude: refusing to write outside the temp dir\n");
  await exitAfterFlush(3);
}

async function fakeAuth(args) {
  if (env.FAKE_CLAUDE_PID_FILE) appendFileSync(env.FAKE_CLAUDE_PID_FILE, `${process.pid}\n`);
  if (env.FAKE_CLAUDE_AUTH_DUMP_FILE) {
    appendFileSync(env.FAKE_CLAUDE_AUTH_DUMP_FILE, `${JSON.stringify({ argv: args, env })}\n`);
  }
  const [cmd] = args;
  const dir = env.CLAUDE_CONFIG_DIR;
  const marker = dir ? join(dir, ".fake-signed-in") : undefined;
  const signedIn = () => marker !== undefined && existsSync(marker);

  if (cmd === "status") {
    const hang = Number(env.FAKE_CLAUDE_AUTH_STATUS_HANG_MS ?? 0);
    if (hang > 0) await new Promise((r) => setTimeout(r, hang));
    if (env.FAKE_CLAUDE_AUTH_STATUS_RAW !== undefined) {
      process.stdout.write(env.FAKE_CLAUDE_AUTH_STATUS_RAW);
      await exitAfterFlush(Number(env.FAKE_CLAUDE_EXIT_CODE ?? 0));
    }
    if (signedIn()) {
      process.stdout.write(
        `${JSON.stringify({
          loggedIn: true,
          authMethod: "claude.ai",
          email: "fake@example.com",
          orgName: "Fake Org",
          subscriptionType: "max",
          loginExpiresAt: "2027-01-01T00:00:00.000Z",
          configDirectory: dir,
          somethingNew: { ignored: true },
        })}\n`,
      );
      await exitAfterFlush(0);
    }
    process.stdout.write(`${JSON.stringify({ loggedIn: false, authMethod: "none" })}\n`);
    await exitAfterFlush(1);
  }

  if ((cmd === "login" || cmd === "logout") && dir && !insideTempDir(dir)) await refuseOutsideTempDir();

  if (cmd === "logout") {
    if (marker) rmSync(marker, { force: true });
    process.stdout.write("Successfully logged out from your Anthropic account.\n");
    await exitAfterFlush(env.FAKE_CLAUDE_EXIT_CODE ? Number(env.FAKE_CLAUDE_EXIT_CODE) : 0);
  }

  if (cmd === "login") {
    const mode = env.FAKE_CLAUDE_AUTH_LOGIN_MODE ?? "ok";
    const url =
      mode === "bad-url"
        ? "https://evil.example.com/oauth/authorize?code_challenge=fake&state=fake"
        : "https://claude.ai/oauth/authorize?code=true&client_id=fake&state=fake&code_challenge=fake";
    process.stdout.write(
      `Opening browser to sign in…\nIf the browser didn't open, visit:\n${url}\nPaste code here if prompted > `,
    );
    if (mode === "fail") {
      process.stderr.write(`Couldn't log in: rejected ${env.FAKE_CLAUDE_AUTH_SECRET ?? ""}\n`);
      await exitAfterFlush(1);
    }
    await new Promise((done) => {
      const finish = () => done(undefined);
      const timer = setInterval(() => {
        if (env.FAKE_CLAUDE_AUTH_TRIGGER && existsSync(env.FAKE_CLAUDE_AUTH_TRIGGER)) finish();
      }, 25);
      process.stdin.on("data", (d) => {
        if (/\S+#\S+/.test(String(d))) finish();
      });
      process.stdin.on("end", finish);
      process.stdin.on("error", finish);
      process.once("exit", () => clearInterval(timer));
    });
    if (marker) {
      if (!insideTempDir(dir)) await refuseOutsideTempDir();
      mkdirSync(dir, { recursive: true });
      writeFileSync(marker, "signed-in\n");
    }
    process.stdout.write("\nLogin successful.\n");
    await exitAfterFlush(0);
  }

  process.stderr.write("fake-claude: unknown auth command\n");
  await exitAfterFlush(2);
}

if (process.argv[2] === "auth") await fakeAuth(process.argv.slice(3));

const USAGE_BODY = {
  subscription_type: "max",
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 12.4, utilization_precise: 12.37, resets_at: "2026-12-07T10:00:00.000Z" },
    seven_day: { utilization: 54, resets_at: "2026-12-10T00:00:00.000Z" },
    model_scoped: [{ display_name: "Fable", utilization: 7, resets_at: "not-a-date" }],
    spend: null,
    extra_usage: null,
  },
  limits: [{ kind: "session", percent: 12, severity: "ok", is_active: true }],
  codename_one: null,
};

async function fakeUsage() {
  if (env.FAKE_CLAUDE_PID_FILE) appendFileSync(env.FAKE_CLAUDE_PID_FILE, `${process.pid}\n`);
  const dir = env.CLAUDE_CONFIG_DIR;
  const signedIn = Boolean(dir) && existsSync(join(dir, ".fake-signed-in"));
  const mode = env.FAKE_CLAUDE_USAGE_MODE ?? "ok";
  const send = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
  const reply = (id, body) =>
    send({ type: "control_response", response: { subtype: "success", request_id: id, response: body } });

  let body = USAGE_BODY;
  if (!signedIn) body = { subscription_type: null, rate_limits_available: false, rate_limits: null };
  else if (mode === "no-limits") body = { ...USAGE_BODY, rate_limits_available: false, rate_limits: null };
  else if (mode === "bad-body") body = "nope";

  const lines = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  for await (const line of lines) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (env.FAKE_CLAUDE_USAGE_DUMP_FILE) {
      appendFileSync(
        env.FAKE_CLAUDE_USAGE_DUMP_FILE,
        `${JSON.stringify({ argv: process.argv.slice(2), request: msg })}\n`,
      );
    }
    if (msg?.type !== "control_request") continue;
    const id = msg.request_id;
    if (msg.request?.subtype === "initialize") {
      reply(id, {});
    } else if (msg.request?.subtype === "get_usage") {
      if (env.FAKE_CLAUDE_USAGE_NOISE === "1") {
        process.stdout.write("this is not json\n");
        send({ type: "system", subtype: "status", status: "ready" });
        reply("someone-else", { subscription_type: "pro", rate_limits_available: false });
      }
      if (mode === "hang") continue;
      if (mode === "malformed") {
        process.stdout.write('{"type":"control_response","response":{"subtype":"succ\n');
        await exitAfterFlush(0); // nothing usable will follow
      }
      reply(id, body);
    }
  }
  await exitAfterFlush(0);
}

if (process.argv.includes("--input-format")) await fakeUsage();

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

if (prompt.startsWith("[[bot:")) {
  const { runBot } = await import("./studio-bots/runtime.mjs");
  await runBot(prompt, process.argv.slice(2)); // never returns: it ends the process
}

// Studio mode (FAKE_CLAUDE_STUDIO=1 or FAKE_CLAUDE_BOT_DIR; a prompt file alone does not: the adapter always passes one):
// every stdin starts with a marker, so one without it is a bug in the executor. It fails loudly instead of falling
// through to the legacy echo below, which only the older adapter tests use.
if (env.FAKE_CLAUDE_STUDIO === "1" || env.FAKE_CLAUDE_BOT_DIR !== undefined) {
  process.stderr.write("fake-claude: studio mode, but stdin does not start with a [[bot:<type>]] marker\n");
  await exitAfterFlush(64);
}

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
