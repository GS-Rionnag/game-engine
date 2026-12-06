#!/usr/bin/env node
// Fake `codex` CLI for the usage-probe tests. Only `app-server` is implemented: stdio JSON-RPC, LF-framed lines
// with no "jsonrpc" field, the way codex-cli 0.174 speaks it.
//   initialize (id)                       -> {id, result:{userAgent}}
//   initialized (notification)            -> nothing
//   account/rateLimits/read (id)          -> per FAKE_CODEX_MODE; before `initialize` it fails with -32002
// Exits 0 on stdin EOF (not in hang mode).
//
//   FAKE_CODEX_MODE      ok (default; plus plan, 5 h + weekly windows, 2 reset credits) |
//                        free (free plan: primary is a 30-day window, no secondary, no reset credits) |
//                        signed-out (JSON-RPC error -32600 "authentication required") |
//                        invalid-request (a bare -32600 "Invalid Request") | error (JSON-RPC error -32603) |
//                        bad-result (result is not an object) | empty (a result with no windows) |
//                        malformed (an unparseable line instead of the answer, then exit 0) | hang (no answer)
//   FAKE_CODEX_NOISE=1   unsolicited notifications before and after each response, plus a decoy response with a
//                        different id (and different numbers) before the real one
//   FAKE_CODEX_DUMP_FILE appends one JSON line for the start ({kind:"start", argv, env}) and one per request
//                        ({kind:"request", msg})
//   FAKE_CODEX_PID_FILE  appends this process pid
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const env = process.env;
const mode = env.FAKE_CODEX_MODE ?? "ok";
const noise = env.FAKE_CODEX_NOISE === "1";

if (process.argv.slice(2).includes("--version")) {
  process.stdout.write("codex-cli 0.174.0\n");
  process.exit(0);
}
if (process.argv[2] !== "app-server") {
  process.stderr.write("fake codex: only `app-server` is implemented\n");
  process.exit(2);
}

if (env.FAKE_CODEX_PID_FILE) appendFileSync(env.FAKE_CODEX_PID_FILE, `${process.pid}\n`);
const dump = (entry) => {
  if (env.FAKE_CODEX_DUMP_FILE) appendFileSync(env.FAKE_CODEX_DUMP_FILE, `${JSON.stringify(entry)}\n`);
};
dump({ kind: "start", argv: process.argv.slice(2), env: { ...env } });

const send = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const notify = () => {
  send({ method: "remoteControl/status/changed", params: { status: "disabled" } });
  send({ method: "account/updated", params: { authMode: "chatgpt", planType: "plus" } });
};

async function exitAfterFlush(code) {
  await new Promise((r) => process.stdout.write("", r));
  process.exit(code);
}

const window = (usedPercent, windowDurationMins, resetsAt) => ({
  usedPercent,
  windowDurationMins,
  resetsAt,
});
// 2026-12-07T10:00:00Z and 2026-12-10T00:00:00Z as epoch seconds.
const FIVE_HOUR_RESET = Date.parse("2026-12-07T10:00:00Z") / 1000;
const WEEK_RESET = Date.parse("2026-12-10T00:00:00Z") / 1000;

function rateLimits(m) {
  if (m === "free") {
    return {
      limitId: "codex",
      primary: window(41.5, 43_200, WEEK_RESET),
      secondary: null,
      credits: null,
      planType: "free",
    };
  }
  return {
    limitId: "codex",
    primary: window(12.5, 300, FIVE_HOUR_RESET),
    secondary: window(54, 10_080, WEEK_RESET),
    credits: { hasCredits: false, unlimited: false, balance: null },
    individualLimit: null,
    spendControlReached: false,
    planType: "plus",
    rateLimitReachedType: null,
  };
}

function readResult(m) {
  if (m === "empty") {
    return { rateLimits: { limitId: "codex", primary: null, secondary: null, planType: "plus" } };
  }
  const limits = rateLimits(m);
  return {
    ordinaryUsageAllowed: true,
    rateLimits: limits,
    rateLimitsByLimitId: { codex: limits },
    rateLimitResetCredits: { availableCount: m === "free" ? 0 : 2, credits: [] },
    accountId: "acct-secret-0000",
    rateLimitUpsell: null,
  };
}

let initialized = false;

function onRequest(msg) {
  if (noise) notify();
  if (msg.method === "initialize") {
    initialized = true;
    send({ id: msg.id, result: { userAgent: "fake-codex/0.174.0" } });
  } else if (msg.method === "account/rateLimits/read") {
    if (!initialized) {
      send({ id: msg.id, error: { code: -32002, message: "Not initialized" } });
    } else if (mode === "hang") {
      return;
    } else if (mode === "malformed") {
      process.stdout.write("{this is not json\n");
      void exitAfterFlush(0);
      return;
    } else if (mode === "signed-out") {
      send({
        id: msg.id,
        error: { code: -32600, message: "codex account authentication required to read rate limits" },
      });
    } else if (mode === "invalid-request") {
      send({ id: msg.id, error: { code: -32600, message: "Invalid Request" } });
    } else if (mode === "error") {
      send({ id: msg.id, error: { code: -32603, message: "internal error: acct-secret-0000" } });
    } else if (mode === "bad-result") {
      send({ id: msg.id, result: "nope" });
    } else {
      if (noise) {
        // A response for some other request: matching must be by id.
        send({ id: msg.id + 100, result: { rateLimits: { primary: window(99, 300, 1) } } });
      }
      send({ id: msg.id, result: readResult(mode) });
    }
  } else {
    send({ id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } });
  }
  if (noise) notify();
}

const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
rl.on("line", (line) => {
  if (line.trim() === "") return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  dump({ kind: "request", msg });
  if (typeof msg.method !== "string") return;
  if (msg.id === undefined) return; // notification (`initialized`)
  onRequest(msg);
});
rl.on("close", () => {
  if (mode !== "hang") void exitAfterFlush(0);
});
if (mode === "hang") setInterval(() => {}, 1000);
