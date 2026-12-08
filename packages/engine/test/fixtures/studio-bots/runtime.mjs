// Fake CLI v2, bot mode (Phase R F38): what `fake-claude.mjs` runs when stdin starts with `[[bot:`.
//
// It behaves like the real `claude -p` the studio executor drives, for ONE bot run:
//   1. checks the argv the way the executor must send it: exit 64 when `--tools` is missing or not `""`, when `--bare` is
//      passed, or when `--plugin-dir` is present. The system prompt arrives as `--append-system-prompt-file <path>` (R1:
//      the Windows argv limit) or `--append-system-prompt <text>`; the fake reads it (a missing file is the real CLI's
//      "Append system prompt file not found", exit 1) and logs it. `--disable-slash-commands`,
//      `--exclude-dynamic-system-prompt-sections` and every other flag are accepted;
//   2. reads the marker line (`[[bot:<type>]]` or `[[bot:<type>:<variant>]]`) and loads the role's script;
//   3. connects to our MCP server named in the `--mcp-config` file as a real client (mcp-client.mjs), then prints
//      `system/init` shaped like the real 2.1.337 one (S1 spike): `mcp_servers` (connected | failed | pending, `MCP_TIMEOUT`
//      bounds the wait), `tools` = `StructuredOutput` (always there with `--json-schema`) plus the listed
//      `mcp__<server>__*` tools and no built-ins, `skills` and `slash_commands` empty, `plugins` = the 5 builtin ones;
//   4. plays the script's steps: each is one MCP tool call (a `tool_use` and a `tool_result` in the stream), serial, with
//      `MCP_TOOL_TIMEOUT` as the call timeout and `--allowedTools` as the permission list (a tool outside it is denied
//      without reaching the server, as with `--permission-mode dontAsk`);
//   5. answers with the script's structured output (a StructuredOutput tool call streamed as `input_json_delta`, then
//      `result.structured_output`), or with a fault. Every assistant message is a turn: with `--max-turns N`, turn N+1
//      ends the run as the real CLI does (`error_max_turns`, `is_error`, exit 1, no structured output).
//
// stdin (R1's format): the marker line, then sections that each start with a `=== ORDER|MODULE|BRIEF|DESIGN|WORLD|MAIL|RETRY ===`
// line; the log's `sections` holds them by name.
//
// Scripts: `<FAKE_CLAUDE_BOT_DIR>/<type>[.<variant>].json` (the directory holding this file by default). A script is one
// run, or `{ "runs": [run, …] }`: the Nth run of a role gets the Nth entry (the last repeats). A run is
//
//   { steps: [{ tool, arguments, onError? }], output?, progress?, delayMs?, costUsd?, faults? }
//
// - `arguments` and `output` are walked: `{ "$file": "files/coder/sim.ts.txt" }` becomes that file's text (relative to
//   the script's directory, LF), and the placeholders `{{staged}}` (the paths this run staged so far, comma-joined) and
//   `{{seed}}` (`FAKE_CLAUDE_SEED`, else the run's number) are replaced inside every string.
// - `onError` is "continue" (default: the model reads the refusal and goes on) or "stop" (the run ends with an error
//   result, like a model that gives up).
// - A run with no `output` ends like the real CLI after its own schema retries ran out: a success result WITHOUT
//   `structured_output`.
//
// Faults (`run.faults`, and `FAKE_CLAUDE_BOT_FAULTS`: a JSON array whose entries may carry `"bot": "<type>"` or
// `"<type>:<variant>"` to limit them):
//   { kind: "stall", at?: "start" | "mid" | "output", maxMs? }  stream nothing until killed (self-exit after maxMs, 60 s)
//   { kind: "crash" }                                            half of the StructuredOutput JSON, then exit 1, no result
//   { kind: "rate-limit", resetsAt?, window? }                   rate_limit_event "rejected" + an error result, exit 1
//   { kind: "rate-event", utilization, window?, status? }        an informational rate_limit_event, the run goes on
//   { kind: "slow-mcp", ms }                                     the MCP handshake starts `ms` late (≥ MCP_TIMEOUT → pending)
//   { kind: "tool-error" }                                       a first call with a bad argument shape: the server refuses it
//   { kind: "schema-invalid", times?, recover?, end? }                 `times` (default 2) invalid StructuredOutput attempts, each
//                                                                answered is_error; then, with `recover`, the valid output;
//                                                                else a SUCCESS result without structured_output; with
//                                                                end: "retries" the CLI's retry limit instead (error_max_structured_output_retries, exit 1)
//   { kind: "stderr", text }                                     text on stderr
//
// Environment: FAKE_CLAUDE_BOT_DIR, FAKE_CLAUDE_BOT_STATE (a directory where runs claim their number; without it every
// run is number 0), FAKE_CLAUDE_BOT_LOG (appends one JSON line per run: argv, stdin, init, calls, run number),
// FAKE_CLAUDE_SEED, MCP_TIMEOUT (default 30000) and MCP_TOOL_TIMEOUT (default 60000, the real CLI's).
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connectMcp, contentText } from "./mcp-client.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SESSION_ID = "00000000-0000-4000-8000-000000000002";
const MARKER = /^\[\[bot:([a-z]+)(?::([a-z][a-z0-9-]*))?\]\][ \t]*(?:\r?\n|$)/;
/** Tools whose successful calls count as staged files for `{{staged}}`. */
const WRITE_TOOLS = new Set(["fs_write", "fs_edit", "fs_delete"]);

const env = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const csv = (text) =>
  (text ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x !== "");

async function exitAfterFlush(code) {
  await new Promise((r) => process.stdout.write("", r));
  await new Promise((r) => process.stderr.write("", r));
  process.exit(code);
}

async function die(code, message) {
  process.stderr.write(`fake-claude (bot): ${message}\n`);
  await exitAfterFlush(code);
}

function flagValues(argv, name) {
  const found = [];
  for (let i = 0; i < argv.length - 1; i++) if (argv[i] === name) found.push(argv[i + 1]);
  return found;
}
const flagValue = (argv, name) => flagValues(argv, name).at(-1);

/** The stdin sections R1 writes (`=== NAME ===` header lines, never Markdown headings): name → text. */
function parseSections(prompt) {
  const sections = {};
  let name;
  for (const line of prompt.split(/\r?\n/).slice(1)) {
    const h = /^=== ([A-Z]+) ===$/.exec(line);
    if (h) {
      name = h[1];
      sections[name] = [];
    } else if (name !== undefined) sections[name].push(line);
  }
  return Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, v.join("\n").trim()]));
}

/** The system prompt text: `--append-system-prompt-file`'s file, else `--append-system-prompt`'s value. */
async function readSystemPrompt(argv) {
  const file = flagValue(argv, "--append-system-prompt-file");
  if (file === undefined) return flagValue(argv, "--append-system-prompt");
  try {
    return readFileSync(file, "utf8");
  } catch {
    await die(1, `Error: Append system prompt file not found: ${file}`);
    return undefined;
  }
}

/** The argv rules of the studio executor (plan A1/A6): exit 64 on a violation. */
async function checkArgv(argv) {
  if (argv.includes("--bare")) await die(64, "--bare is never passed (it disables the subscription login)");
  if (argv.includes("--plugin-dir")) await die(64, "--plugin-dir is not allowed: skills come through the MCP server");
  const tools = flagValue(argv, "--tools");
  if (tools === undefined) await die(64, '--tools "" is required (built-ins bring back ToolSearch deferral)');
  if (tools !== "") await die(64, `--tools must be "", got ${JSON.stringify(tools)}`);
}

/** Claims the next run number of `key` with exclusive file creation: atomic across concurrent processes. */
function claimRun(key) {
  const state = env.FAKE_CLAUDE_BOT_STATE;
  if (!state) return 0;
  const dir = join(resolve(state), key.replaceAll(":", "-"));
  mkdirSync(dir, { recursive: true });
  for (let n = readdirSync(dir).length; ; n++) {
    try {
      writeFileSync(join(dir, String(n)), `${process.pid}\n`, { flag: "wx" });
      return n;
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
    }
  }
}

function loadScript(dir, bot) {
  const names = bot.variant === undefined ? [bot.type] : [`${bot.type}.${bot.variant}`, bot.type];
  for (const name of names) {
    const file = join(dir, `${name}.json`);
    if (existsSync(file)) return { file, script: JSON.parse(readFileSync(file, "utf8")), key: name };
  }
  return undefined;
}

/** What a real 2.1.337 init lists even with every flag: five builtin plugins (S1 row 2c) and six builtin subagent types. */
const BUILTIN_PLUGINS = ["agents-md", "telemetry", "privacy", "plugin-authoring", "verbs"].map((n) => ({
  name: `cc-plugin-${n}`,
  path: "builtin",
  source: `cc-plugin-${n}@builtin`,
}));
const BUILTIN_AGENTS = ["general-purpose", "Explore", "Plan", "statusline-setup", "claude-code-guide", "verification"];

const MODEL_ALIASES = {
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-5-5",
  opus: "claude-opus-5-5",
};

/** Walks `v`: `$file` objects become the file's text; `{{staged}}` and `{{seed}}` are replaced in strings. */
function expand(v, ctx) {
  if (typeof v === "string") {
    return v.replaceAll("{{staged}}", ctx.staged.join(", ")).replaceAll("{{seed}}", ctx.seed);
  }
  if (Array.isArray(v)) return v.map((x) => expand(x, ctx));
  if (v && typeof v === "object") {
    if (typeof v.$file === "string") {
      const text = readFileSync(resolve(ctx.dir, v.$file), "utf8").replace(/\r\n?/g, "\n");
      return expand(text, ctx);
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x, ctx)]));
  }
  return v;
}

function readMcpServers(argv) {
  const value = flagValue(argv, "--mcp-config");
  if (value === undefined) return [];
  const text = value.trimStart().startsWith("{") ? value : readFileSync(value, "utf8");
  const config = JSON.parse(text);
  return Object.entries(config.mcpServers ?? {}).map(([name, c]) => ({ name, config: c }));
}

const streamEvent = (event, extra = {}) => out({ type: "stream_event", event, session_id: SESSION_ID, ...extra });

const chunksOf = (text, size) => {
  const points = Array.from(text); // by code point: a chunk never splits a surrogate pair
  const parts = [];
  for (let i = 0; i < points.length; i += size) parts.push(points.slice(i, i + size).join(""));
  return parts;
};

let messageNo = 0;
const nextIds = () => {
  messageNo += 1;
  const n = String(messageNo).padStart(5, "0");
  return { msgId: `msg_F${n}`, toolId: `toolu_F${n}` };
};

/** One assistant message holding one tool call (and optional prose), as the CLI streams it. Returns the tool id. */
function toolUse(name, input, { progress = [], partial = false, streamed = false } = {}) {
  const { msgId, toolId } = nextIds();
  const extra = { parent_tool_use_id: null, api_message_id: msgId };
  out({ type: "system", subtype: "status", status: "requesting", session_id: SESSION_ID });
  streamEvent(
    { type: "message_start", message: { model: "fake", id: msgId, type: "message", role: "assistant", content: [] } },
    extra,
  );
  let index = 0;
  if (progress.length > 0) {
    streamEvent({ type: "content_block_start", index, content_block: { type: "text", text: "" } }, extra);
    for (const text of progress) {
      streamEvent({ type: "content_block_delta", index, delta: { type: "text_delta", text } }, extra);
    }
    streamEvent({ type: "content_block_stop", index }, extra);
    index += 1;
  }
  streamEvent({ type: "content_block_start", index, content_block: { type: "tool_use", id: toolId, name, input: {} } }, extra);
  if (streamed || partial) {
    const parts = ["", ...chunksOf(JSON.stringify(input), 24)];
    const shown = partial ? parts.slice(0, Math.max(2, Math.ceil(parts.length / 2))) : parts;
    for (const partial_json of shown) {
      streamEvent({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } }, extra);
    }
  }
  if (partial) return toolId; // the process dies here
  out({
    type: "assistant",
    message: {
      model: "fake",
      id: msgId,
      type: "message",
      role: "assistant",
      content: [{ type: "tool_use", id: toolId, name, input }],
    },
    session_id: SESSION_ID,
  });
  streamEvent({ type: "content_block_stop", index }, extra);
  return toolId;
}

function toolResult(toolId, content, isError) {
  const block = { type: "tool_result", tool_use_id: toolId, content, ...(isError && { is_error: true }) };
  out({ type: "user", message: { role: "user", content: [block] }, session_id: SESSION_ID });
}

const endMessage = () => {
  streamEvent({ type: "message_delta", delta: { stop_reason: "tool_use" } });
  streamEvent({ type: "message_stop" });
};

function resultLine(turns, startedAt, costUsd, fields) {
  return {
    type: "result",
    duration_ms: Math.max(1, Date.now() - startedAt),
    duration_api_ms: 1,
    num_turns: turns,
    session_id: SESSION_ID,
    total_cost_usd: costUsd,
    usage: {
      input_tokens: 2 * Math.max(1, turns),
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 100 * Math.max(1, turns),
      output_tokens: 20 * Math.max(1, turns),
    },
    ...fields,
  };
}

function rateEvent({ utilization = 1, window = "five_hour", resetsAt, status = "allowed" }) {
  const reset = resetsAt ?? Math.floor(Date.now() / 1000) + 3600;
  return {
    type: "rate_limit_event",
    rate_limit_info: {
      status,
      resetsAt: reset,
      rateLimitType: window,
      unifiedWindows: { [window]: { utilization, resetsAt: reset, status } },
    },
    session_id: SESSION_ID,
  };
}

async function stall(maxMs) {
  const keepAlive = setInterval(() => {}, 1e9);
  await sleep(maxMs ?? 60_000);
  clearInterval(keepAlive);
  process.exit(1);
}

/** Faults from the environment that apply to this bot. */
function envFaults(bot) {
  if (!env.FAKE_CLAUDE_BOT_FAULTS) return [];
  const all = JSON.parse(env.FAKE_CLAUDE_BOT_FAULTS);
  const names = [bot.type, bot.variant === undefined ? undefined : `${bot.type}:${bot.variant}`];
  return all.filter((f) => f.bot === undefined || names.includes(f.bot));
}

/** Runs one bot. Never returns: it ends the process. `prompt` is the whole stdin text, marker line first. */
export async function runBot(prompt, argv = process.argv.slice(2)) {
  const startedAt = Date.now();
  await checkArgv(argv);
  const marker = MARKER.exec(prompt);
  if (!marker) await die(64, "the first stdin line is not a bot marker ([[bot:<type>]])");
  const bot = { type: marker[1], ...(marker[2] !== undefined && { variant: marker[2] }) };

  const dir = env.FAKE_CLAUDE_BOT_DIR ? resolve(env.FAKE_CLAUDE_BOT_DIR) : HERE;
  const found = loadScript(dir, bot);
  if (!found) await die(2, `no script for ${bot.type}${bot.variant ? `:${bot.variant}` : ""} in ${dir}`);
  const runs = Array.isArray(found.script.runs) ? found.script.runs : [found.script];
  const runNo = claimRun(found.key);
  const run = runs[Math.min(runNo, runs.length - 1)];
  const seed = env.FAKE_CLAUDE_SEED ?? String(runNo);
  const ctx = { dir: dirname(found.file), staged: [], seed };

  const faults = [...envFaults(bot), ...(run.faults ?? [])];
  const fault = (kind) => faults.find((f) => f.kind === kind);
  const systemPrompt = await readSystemPrompt(argv);
  const log = {
    bot,
    run: runNo,
    argv,
    systemPrompt,
    stdin: prompt,
    sections: parseSections(prompt),
    init: undefined,
    calls: [],
  };
  const writeLog = () => {
    if (env.FAKE_CLAUDE_BOT_LOG) appendFileSync(env.FAKE_CLAUDE_BOT_LOG, `${JSON.stringify(log)}\n`);
  };

  for (const f of faults) if (f.kind === "stderr") process.stderr.write(f.text ?? "");
  if ((run.delayMs ?? 0) > 0) await sleep(run.delayMs);

  // ── MCP: connect every server the config names; a slow or failed one does not stop the run ─────────────────
  const servers = readMcpServers(argv);
  const mcpTimeout = Number(env.MCP_TIMEOUT ?? 30_000);
  const toolTimeout = Number(env.MCP_TOOL_TIMEOUT ?? 60_000);
  const slow = fault("slow-mcp");
  const abort = new AbortController();
  const connections = servers.map(({ name, config }) => {
    const attempt = (async () => {
      if (slow) await sleep(slow.ms ?? 0);
      return connectMcp({ url: config.url, headers: config.headers ?? {}, signal: abort.signal });
    })();
    const settled = attempt.then(
      (client) => ({ name, status: "connected", client }),
      (error) => ({ name, status: "failed", error }),
    );
    const timed = Promise.race([settled, sleep(mcpTimeout).then(() => ({ name, status: "pending" }))]);
    return { name, timed };
  });
  const connected = await Promise.all(connections.map((c) => c.timed));
  const clients = new Map(connected.filter((c) => c.status === "connected").map((c) => [c.name, c.client]));
  const failed = connected.filter((c) => c.status === "failed");
  for (const c of failed) process.stderr.write(`fake-claude (bot): MCP server ${c.name} failed: ${c.error?.message}\n`);

  const allowed = new Set(csv(flagValue(argv, "--allowedTools")));
  const tools = [];
  const toolServer = new Map(); // full tool name → { server, name }
  for (const [name, client] of clients) {
    // Like the real CLI (Z-L1c, measured on 2.1.337): one tool whose input schema is not a plain object at the top
    // (a top-level oneOf/anyOf/allOf, or no `type: "object"`) and NONE of that server's tools are listed.
    const badSchema = client.tools.some((t) => {
      const s = t.inputSchema;
      return !s || s.type !== "object" || "oneOf" in s || "anyOf" in s || "allOf" in s;
    });
    if (badSchema) continue;
    for (const t of client.tools) {
      const full = `mcp__${name}__${t.name}`;
      tools.push(full);
      toolServer.set(full, { client, name: t.name });
    }
  }
  const init = {
    type: "system",
    subtype: "init",
    cwd: process.cwd(),
    session_id: SESSION_ID,
    tools: [...(argv.includes("--json-schema") ? ["StructuredOutput"] : []), ...tools],
    mcp_servers: connected.map((c) => ({ name: c.name, status: c.status, source: "dynamic" })),
    model: MODEL_ALIASES[flagValue(argv, "--model") ?? "sonnet"] ?? flagValue(argv, "--model") ?? "claude-sonnet-5-5",
    permissionMode: flagValue(argv, "--permission-mode") ?? "default",
    slash_commands: [],
    apiKeySource: "none",
    claude_code_version: "2.1.337",
    output_style: "default",
    agents: BUILTIN_AGENTS,
    skills: [],
    plugins: BUILTIN_PLUGINS,
    memory_paths: { auto: join(process.cwd(), ".fake-memory") },
    original_cwd: process.cwd(),
    additional_directories: [],
  };
  log.init = init;
  out(init);

  const stallFault = fault("stall");
  if (stallFault && (stallFault.at ?? "start") === "start") await stall(stallFault.maxMs);

  // ── the steps ─────────────────────────────────────────────────────────────────────────────────────────────
  const costUsd = run.costUsd ?? 0.01;
  const progress = run.progress ?? [];
  const maxTurns =
    flagValue(argv, "--max-turns") === undefined ? undefined : Number(flagValue(argv, "--max-turns"));
  let turns = 0;
  /** Counts one assistant message; past `--max-turns` the run ends the way the real CLI's does (S1 row 5b). */
  const countTurn = async () => {
    turns += 1;
    if (maxTurns === undefined || turns <= maxTurns) return;
    const errors = [`Reached maximum number of turns (${maxTurns})`];
    out(
      resultLine(turns, startedAt, costUsd, {
        subtype: "error_max_turns",
        is_error: true,
        terminal_reason: "max_turns",
        stop_reason: "tool_use",
        errors,
      }),
    );
    writeLog();
    await exitAfterFlush(1);
  };

  let stopped;
  const toolError = fault("tool-error");
  const steps = [
    ...(toolError && tools.length > 0
      ? [{ fullTool: tools[0], arguments: { __bad_argument__: true }, onError: "continue" }]
      : []),
    ...(connected.some((c) => c.status !== "connected") ? [] : (run.steps ?? [])),
  ];
  for (const [i, step] of steps.entries()) {
    const full = step.fullTool ?? `mcp__${servers[0]?.name ?? "ce"}__${step.tool}`;
    const args = expand(step.arguments ?? {}, ctx);
    const toolId = toolUse(full, args);
    await countTurn();
    let result;
    const target = toolServer.get(full);
    if (allowed.size > 0 && !allowed.has(full)) {
      result = {
        isError: true,
        content: [{ type: "text", text: `Permission to use ${full} has been denied.` }],
      };
    } else if (!target) {
      result = {
        isError: true,
        content: [{ type: "text", text: `Error: No such tool available: ${full}` }],
      };
    } else {
      result = await target.client.callTool(target.name, args, {
        toolUseId: toolId,
        timeoutMs: toolTimeout,
      });
    }
    const text = contentText(result.content);
    log.calls.push({ tool: full, arguments: args, isError: result.isError, text });
    toolResult(toolId, result.isError ? text : result.content, result.isError);
    endMessage();
    if (!result.isError && WRITE_TOOLS.has(step.tool ?? "")) {
      const path = args.path;
      if (typeof path === "string" && !ctx.staged.includes(path) && step.tool !== "fs_delete") {
        ctx.staged.push(path);
      }
    }
    if (result.isError && (step.onError ?? "continue") === "stop") {
      stopped = text;
      break;
    }
    if (stallFault?.at === "mid" && i === 0) await stall(stallFault.maxMs);
  }
  abort.abort();

  if (stopped !== undefined) {
    const fields = { subtype: "error_during_execution", is_error: true, result: stopped };
    out(resultLine(turns, startedAt, costUsd, fields));
    writeLog();
    await exitAfterFlush(1);
  }
  if (stallFault?.at === "output") await stall(stallFault.maxMs);

  const rejected = fault("rate-limit");
  if (rejected) {
    const resetsAt = rejected.resetsAt ?? Math.floor(Date.now() / 1000) + 3600;
    out(rateEvent({ ...rejected, utilization: 1, resetsAt, status: "rejected" }));
    const fields = { subtype: "error_during_execution", is_error: true, result: "5-hour limit reached" };
    out(resultLine(turns, startedAt, 0, fields));
    writeLog();
    await exitAfterFlush(1);
  }
  for (const f of faults) if (f.kind === "rate-event") out(rateEvent(f));
  if (!faults.some((f) => f.kind === "rate-event")) out(rateEvent({ utilization: 0.05 }));

  const output = run.output === undefined ? undefined : expand(run.output, ctx);

  if (fault("crash")) {
    toolUse("StructuredOutput", output ?? {}, { progress, partial: true });
    writeLog();
    await exitAfterFlush(1);
  }

  /** The CLI's own retries ran out (S1 row 5a): a SUCCESS result, exit 0, prose in `result`, no `structured_output`. */
  const gaveUp = async (prose) => {
    const fields = {
      subtype: "success",
      is_error: false,
      terminal_reason: "completed",
      stop_reason: "end_turn",
      result: prose,
    };
    out(resultLine(turns + 1, startedAt, costUsd, fields));
    writeLog();
    await exitAfterFlush(0);
  };

  const invalid = fault("schema-invalid");
  if (invalid) {
    const attempts = invalid.times ?? 2;
    for (let i = 0; i < attempts; i++) {
      const input = { __fake_invalid__: i + 1 };
      const shown = i === 0 ? progress : [];
      const toolId = toolUse("StructuredOutput", input, { progress: shown, streamed: true });
      await countTurn();
      toolResult(
        toolId,
        "Output does not match required schema: /: must NOT have additional properties",
        true,
      );
      endMessage();
    }
    if (invalid.end === "retries") {
      // The CLI's own retry limit (S1 row 5c; the subtype is in the binary, no run ever produced it: the fields are a guess).
      const errors = [`Failed to provide valid structured output after ${attempts} attempts`];
      const fields = { subtype: "error_max_structured_output_retries", is_error: true, errors };
      out(resultLine(turns, startedAt, costUsd, fields));
      writeLog();
      await exitAfterFlush(1);
    }
    if (!invalid.recover || output === undefined) {
      await gaveUp("The StructuredOutput call was rejected again.");
    }
  }

  if (output === undefined) await gaveUp("No structured output.");
  const toolId = toolUse("StructuredOutput", output, {
    progress: invalid ? [] : progress,
    streamed: true,
  });
  await countTurn();
  toolResult(toolId, "Structured output provided successfully", false);
  endMessage();
  const done = {
    subtype: "success",
    is_error: false,
    terminal_reason: "completed",
    stop_reason: "tool_use",
    result: JSON.stringify(output),
    structured_output: output,
  };
  out(resultLine(turns, startedAt, costUsd, done));
  writeLog();
  await exitAfterFlush(0);
}
