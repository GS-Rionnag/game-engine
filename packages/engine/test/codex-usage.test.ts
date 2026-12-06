import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AccountUsage } from "@ce/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resolveCodexExecutable } from "../src/providers/codex/resolve";
import {
  buildInitializeRequest,
  type CodexUsageResult,
  codexProbeEnv,
  parseRateLimitsResult,
  readCodexUsage,
} from "../src/providers/codex/usage";

const fake = fileURLToPath(new URL("./fixtures/fake-codex.mjs", import.meta.url));
const NOW = 1_800_000_000_000;
const isWin = process.platform === "win32";

// Spawn-heavy cases: these are ceilings for a stuck test, never sleeps.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/** The result, completed with placeholder host fields, must satisfy the contract. */
function asAccountUsage(r: CodexUsageResult) {
  return AccountUsage.safeParse({
    provider: "codex",
    accountId: "codex-default",
    label: "Test",
    ...r,
  });
}

const FIVE_HOUR_RESET = Date.parse("2026-12-07T10:00:00Z");
const WEEK_RESET = Date.parse("2026-12-10T00:00:00Z");

describe("parseRateLimitsResult", () => {
  const result = {
    ordinaryUsageAllowed: true,
    rateLimits: {
      limitId: "codex",
      primary: { usedPercent: 12.5, windowDurationMins: 300, resetsAt: FIVE_HOUR_RESET / 1000 },
      secondary: { usedPercent: 54, windowDurationMins: 10_080, resetsAt: WEEK_RESET / 1000 },
      credits: null,
      planType: "Plus",
    },
    rateLimitResetCredits: { availableCount: 3, credits: [] },
    accountId: "acct-secret",
  };

  it("maps session and weekly windows, the plan and the reset credits", () => {
    const r = parseRateLimitsResult(result, NOW);
    expect(r).toEqual({
      checkedAt: NOW,
      plan: "plus",
      resetCredits: 3,
      windows: [
        {
          id: "codex_primary",
          kind: "session",
          label: "Session",
          usedPercent: 12.5,
          resetsAt: FIVE_HOUR_RESET,
          windowMins: 300,
        },
        {
          id: "codex_secondary",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 54,
          resetsAt: WEEK_RESET,
          windowMins: 10_080,
        },
      ],
    });
    expect(asAccountUsage(r).success).toBe(true);
  });

  it("classifies windows by duration: 30 days is monthly, anything else is other", () => {
    const r = parseRateLimitsResult(
      {
        rateLimits: {
          primary: { usedPercent: 10, windowDurationMins: 43_200 },
          secondary: { usedPercent: 20, windowDurationMins: 1440 },
        },
      },
      NOW,
    );
    expect(r.windows).toEqual([
      {
        id: "codex_primary",
        kind: "monthly",
        label: "Monthly",
        usedPercent: 10,
        windowMins: 43_200,
      },
      { id: "codex_secondary", kind: "other", label: "Usage", usedPercent: 20, windowMins: 1440 },
    ]);
    expect(asAccountUsage(r).success).toBe(true);
  });

  it("keeps a window with no duration as other, and drops a duration past the contract's limit", () => {
    const r = parseRateLimitsResult(
      {
        rateLimits: {
          primary: { usedPercent: 10 },
          secondary: { usedPercent: 20, windowDurationMins: 60 * 24 * 40 },
        },
      },
      NOW,
    );
    expect(r.windows).toEqual([
      { id: "codex_primary", kind: "other", label: "Usage", usedPercent: 10 },
      { id: "codex_secondary", kind: "monthly", label: "Monthly", usedPercent: 20 },
    ]);
    expect(asAccountUsage(r).success).toBe(true);
  });

  it("clamps usedPercent and skips a window with no number", () => {
    const r = parseRateLimitsResult(
      {
        rateLimits: {
          primary: { usedPercent: 140, windowDurationMins: 300, resetsAt: "soon" },
          secondary: { usedPercent: "lots", windowDurationMins: 10_080 },
        },
      },
      NOW,
    );
    expect(r.windows).toEqual([
      { id: "codex_primary", kind: "session", label: "Session", usedPercent: 100, windowMins: 300 },
    ]);
    for (const resetsAt of [1e13, 1e300, 1e308, -5, 0, Number.MAX_SAFE_INTEGER]) {
      const hostile = parseRateLimitsResult(
        { rateLimits: { primary: { usedPercent: 5, windowDurationMins: 300, resetsAt } } },
        NOW,
      );
      expect(hostile.windows, String(resetsAt)).toEqual([
        { id: "codex_primary", kind: "session", label: "Session", usedPercent: 5, windowMins: 300 },
      ]);
      expect(asAccountUsage(hostile).success, String(resetsAt)).toBe(true);
    }
    const low = parseRateLimitsResult(
      { rateLimits: { primary: { usedPercent: -4, windowDurationMins: 300 } } },
      NOW,
    );
    expect(low.windows[0]?.usedPercent).toBe(0);
  });

  it("falls back to rateLimitsByLimitId.codex", () => {
    const r = parseRateLimitsResult(
      {
        rateLimitsByLimitId: {
          codex: { primary: { usedPercent: 5, windowDurationMins: 300 }, planType: "pro" },
        },
      },
      NOW,
    );
    expect(r.plan).toBe("pro");
    expect(r.windows.map((w) => w.id)).toEqual(["codex_primary"]);
  });

  it("slugs the plan, and omits one that cannot fit the contract", () => {
    const base = { primary: { usedPercent: 1, windowDurationMins: 300 } };
    expect(
      parseRateLimitsResult({ rateLimits: { ...base, planType: "ChatGPT Pro" } }, NOW).plan,
    ).toBe("chatgpt_pro");
    for (const planType of ["", "  ", "!!!", null, 7]) {
      expect(
        parseRateLimitsResult({ rateLimits: { ...base, planType } }, NOW).plan,
      ).toBeUndefined();
    }
    const long = parseRateLimitsResult(
      { rateLimits: { ...base, planType: "a very long plan name that goes on and on" } },
      NOW,
    );
    expect(long.plan).toMatch(/^[a-z0-9_-]{1,30}$/);
    expect(asAccountUsage(long).success).toBe(true);
  });

  it("omits reset credits that are absent or not a valid count", () => {
    const rate = { rateLimits: { primary: { usedPercent: 1, windowDurationMins: 300 } } };
    expect(parseRateLimitsResult(rate, NOW)).not.toHaveProperty("resetCredits");
    for (const availableCount of [-1, 1.5, 1000, "2", null]) {
      expect(
        parseRateLimitsResult({ ...rate, rateLimitResetCredits: { availableCount } }, NOW),
      ).not.toHaveProperty("resetCredits");
    }
    expect(
      parseRateLimitsResult({ ...rate, rateLimitResetCredits: { availableCount: 0 } }, NOW)
        .resetCredits,
    ).toBe(0);
  });

  it("turns unreadable results into probe-failed", () => {
    for (const bad of [
      "nope",
      null,
      5,
      [],
      {},
      { rateLimits: {} },
      { rateLimits: { primary: null } },
    ]) {
      const r = parseRateLimitsResult(bad, NOW);
      expect(r.unavailable?.reason).toBe("probe-failed");
      expect(r.windows).toEqual([]);
      expect(asAccountUsage(r).success).toBe(true);
    }
  });
});

describe("probe request and environment", () => {
  it("builds an LF-terminated initialize request without a jsonrpc field", () => {
    const line = buildInitializeRequest();
    expect(line.endsWith("\n")).toBe(true);
    expect(line.indexOf("\n")).toBe(line.length - 1);
    const msg = JSON.parse(line);
    expect(msg).not.toHaveProperty("jsonrpc");
    expect(msg).toMatchObject({
      id: 1,
      method: "initialize",
      params: {
        clientInfo: {
          name: expect.any(String),
          title: expect.any(String),
          version: expect.any(String),
        },
        capabilities: { experimentalApi: true },
      },
    });
  });

  it("allowlists the environment and sets the originator override", () => {
    const env = codexProbeEnv({
      PATH: "/bin",
      HOME: "/home/x",
      CODEX_HOME: "/codex",
      HTTPS_PROXY: "http://proxy",
      ANTHROPIC_API_KEY: "sk-ant",
      OPENAI_API_KEY: "sk-openai",
      CODEX_API_KEY: "sk-codex",
      NODE_OPTIONS: "--require evil",
      ELECTRON_RUN_AS_NODE: "1",
      CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "somebody else",
      SOMETHING_ELSE: "x",
    });
    expect(env).toEqual({
      PATH: "/bin",
      HOME: "/home/x",
      CODEX_HOME: "/codex",
      HTTPS_PROXY: "http://proxy",
      CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "Character Engine",
    });
  });
});

describe("readCodexUsage (fake CLI)", () => {
  let root: string;
  let n = 0;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "ce codex usage "));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  /** The probe's `env` option is the source environment; the fake is picked with CE_CODEX_PATH. */
  const probe = (
    knobs: Record<string, string> = {},
    opts: { timeoutMs?: number; override?: string } = {},
  ) =>
    readCodexUsage({
      env: { ...process.env, CE_CODEX_PATH: fake, ...knobs },
      fallbacks: false,
      ...opts,
    });
  const dumpFile = () => join(root, `dump-${++n}.jsonl`);
  const lines = (file: string): Array<Record<string, unknown>> =>
    readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));

  it("returns the signed-in windows, plan and reset credits, valid against the contract", async () => {
    const r = await probe();
    expect(r.unavailable).toBeUndefined();
    expect(r).toMatchObject({ plan: "plus", resetCredits: 2 });
    expect(r.windows).toEqual([
      {
        id: "codex_primary",
        kind: "session",
        label: "Session",
        usedPercent: 12.5,
        resetsAt: FIVE_HOUR_RESET,
        windowMins: 300,
      },
      {
        id: "codex_secondary",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 54,
        resetsAt: WEEK_RESET,
        windowMins: 10_080,
      },
    ]);
    expect(Math.abs(r.checkedAt - Date.now())).toBeLessThan(60_000);
    expect(asAccountUsage(r).success).toBe(true);
  });

  it("maps a free plan's 30-day primary window to monthly", async () => {
    const r = await probe({ FAKE_CODEX_MODE: "free" });
    expect(r.unavailable).toBeUndefined();
    expect(r.plan).toBe("free");
    expect(r.resetCredits).toBe(0);
    expect(r.windows).toEqual([
      {
        id: "codex_primary",
        kind: "monthly",
        label: "Monthly",
        usedPercent: 41.5,
        resetsAt: WEEK_RESET,
        windowMins: 43_200,
      },
    ]);
    expect(asAccountUsage(r).success).toBe(true);
  });

  it("sends app-server, then initialize → initialized → account/rateLimits/read, in that order", async () => {
    const dump = dumpFile();
    const r = await probe({ FAKE_CODEX_DUMP_FILE: dump });
    expect(r.windows).toHaveLength(2);
    const [start, ...requests] = lines(dump);
    expect(start).toMatchObject({ kind: "start", argv: ["app-server"] });
    expect(requests.map((l) => l.msg)).toEqual([
      {
        id: 1,
        method: "initialize",
        params: {
          clientInfo: expect.objectContaining({ name: expect.any(String) }),
          capabilities: { experimentalApi: true },
        },
      },
      { method: "initialized" },
      { id: 2, method: "account/rateLimits/read", params: null },
    ]);
  });

  it("skips notifications and matches responses by id", async () => {
    const r = await probe({ FAKE_CODEX_NOISE: "1" });
    expect(r.unavailable).toBeUndefined();
    // The decoy response (id 102, 99 % used) must not win over the one for id 2.
    expect(r.windows.map((w) => w.usedPercent)).toEqual([12.5, 54]);
    expect(r.plan).toBe("plus");
  });

  it("reports a signed-out account", async () => {
    const r = await probe({ FAKE_CODEX_MODE: "signed-out" });
    expect(r).toMatchObject({ windows: [], unavailable: { reason: "signed-out" } });
    expect(asAccountUsage(r).success).toBe(true);
  });

  it("treats a bare -32600 (Invalid Request) as probe-failed, not signed-out", async () => {
    const r = await probe({ FAKE_CODEX_MODE: "invalid-request" });
    expect(r).toMatchObject({ windows: [], unavailable: { reason: "probe-failed" } });
  });

  it("turns another JSON-RPC error into probe-failed, without echoing its message", async () => {
    const r = await probe({ FAKE_CODEX_MODE: "error" });
    expect(r).toMatchObject({ windows: [], unavailable: { reason: "probe-failed" } });
    expect(JSON.stringify(r)).not.toContain("acct-secret");
  });

  it("turns a malformed reply and an unreadable result into probe-failed", async () => {
    for (const mode of ["malformed", "bad-result", "empty"]) {
      const r = await probe({ FAKE_CODEX_MODE: mode });
      expect(r, mode).toMatchObject({ windows: [], unavailable: { reason: "probe-failed" } });
      expect(asAccountUsage(r).success).toBe(true);
    }
  });

  it("gives up on a hung CLI within the timeout and kills it", async () => {
    const pids = join(root, "pids-hang");
    const started = Date.now();
    const r = await probe(
      { FAKE_CODEX_MODE: "hang", FAKE_CODEX_PID_FILE: pids },
      { timeoutMs: 400 },
    );
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(r).toMatchObject({ windows: [], unavailable: { reason: "probe-failed" } });
    const pid = Number(readFileSync(pids, "utf8").trim().split("\n")[0]);
    await vi.waitFor(
      () => {
        expect(() => process.kill(pid, 0)).toThrow();
      },
      { timeout: 10_000 },
    );
  });

  it("does not leak provider keys and sets the originator override", async () => {
    const dump = dumpFile();
    await probe({
      FAKE_CODEX_DUMP_FILE: dump,
      ANTHROPIC_API_KEY: "sk-ant-leak",
      OPENAI_API_KEY: "sk-openai-leak",
      CODEX_API_KEY: "sk-codex-leak",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-leak",
      NODE_OPTIONS: "--max-old-space-size=64",
      CODEX_HOME: join(root, "codex-home"),
      CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "someone else",
    });
    const seen = (lines(dump)[0]?.env ?? {}) as Record<string, string>;
    const keys = Object.keys(seen).map((k) => k.toUpperCase());
    expect(
      keys.filter((k) => /^(ANTHROPIC_|OPENAI_)|API_KEY|OAUTH_TOKEN|^NODE_OPTIONS$/.test(k)),
    ).toEqual([]);
    expect(JSON.stringify(seen)).not.toMatch(/leak/);
    expect(seen.CODEX_HOME).toBe(join(root, "codex-home"));
    expect(seen.CODEX_INTERNAL_ORIGINATOR_OVERRIDE).toBe("Character Engine");
  });

  it("runs without a shell: a path with spaces and shell metacharacters works", async () => {
    const dir = join(root, "has space & (parens); $x");
    mkdirSync(dir, { recursive: true });
    const copy = join(dir, "fake codex.mjs");
    copyFileSync(fake, copy);
    const r = await probe({}, { override: copy });
    expect(r.unavailable).toBeUndefined();
    expect(r.windows).toHaveLength(2);
  });

  it("honours CE_CODEX_PATH, and an explicit override beats it", async () => {
    const viaEnv = await readCodexUsage({
      env: { ...process.env, CE_CODEX_PATH: fake, FAKE_CODEX_MODE: "free" },
      fallbacks: false,
    });
    expect(viaEnv.plan).toBe("free");
    const viaOverride = await readCodexUsage({
      env: {
        ...process.env,
        CE_CODEX_PATH: join(root, "missing.mjs"),
        FAKE_CODEX_MODE: "free",
      },
      override: fake,
      fallbacks: false,
    });
    expect(viaOverride.plan).toBe("free");
  });

  it("says not-installed when the executable is missing", async () => {
    const r = await probe({ CE_CODEX_PATH: join(root, "does-not-exist.mjs") });
    expect(r).toMatchObject({ windows: [], unavailable: { reason: "not-installed" } });
    expect(asAccountUsage(r).success).toBe(true);
  });

  it("says not-installed when nothing named codex is on PATH", async () => {
    const r = await readCodexUsage({ env: { PATH: join(root, "empty") }, fallbacks: false });
    expect(r).toMatchObject({ windows: [], unavailable: { reason: "not-installed" } });
  });
});

describe("resolveCodexExecutable", () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "ce codex resolve "));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const touch = (file: string, content = ""): string => {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, content);
    if (!isWin) chmodSync(file, 0o755);
    return file;
  };
  // Fallback locations are disabled so results depend only on the test env.
  const opts = (env: Record<string, string | undefined>) => ({ env, fallbacks: false });

  it("runs a .mjs override through node", async () => {
    const file = touch(join(root, "override", "fake codex.mjs"));
    expect(await resolveCodexExecutable(opts({ CE_CODEX_PATH: file }))).toEqual({
      command: process.execPath,
      argsPrefix: [file],
    });
  });

  it("uses a non-script override as the command", async () => {
    const file = touch(join(root, "override", isWin ? "codex.exe" : "codex"));
    expect(await resolveCodexExecutable(opts({ CE_CODEX_PATH: file }))).toEqual({
      command: file,
      argsPrefix: [],
    });
  });

  it("returns null for a missing override even if codex is on PATH", async () => {
    const dir = join(root, "onpath-a");
    touch(join(dir, isWin ? "codex.exe" : "codex"));
    expect(
      await resolveCodexExecutable(opts({ CE_CODEX_PATH: join(root, "missing"), PATH: dir })),
    ).toBeNull();
  });

  it("returns null when codex is not on PATH", async () => {
    expect(await resolveCodexExecutable(opts({ PATH: join(root, "empty") }))).toBeNull();
  });

  it("finds a native codex on PATH", async () => {
    const dir = join(root, "onpath-b");
    const file = touch(join(dir, isWin ? "codex.exe" : "codex"));
    const exe = await resolveCodexExecutable(opts({ PATH: dir, PATHEXT: ".EXE" }));
    expect(exe?.argsPrefix).toEqual([]);
    expect(exe?.command.toLowerCase()).toBe(
      isWin ? file.toLowerCase() : realpathSync(file).toLowerCase(),
    );
  });

  it("runs the npm package's bin/codex.js with node instead of its shim", async () => {
    const dir = join(root, "npm-global");
    const script = touch(join(dir, "node_modules", "@openai", "codex", "bin", "codex.js"));
    let shim: string;
    if (isWin) {
      shim = touch(
        join(dir, "codex.cmd"),
        '@ECHO off\r\n"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
      );
    } else {
      shim = join(dir, "codex");
      symlinkSync(script, shim);
    }
    const exe = await resolveCodexExecutable(opts({ PATH: dir, PATHEXT: ".CMD" }));
    expect(exe?.command).toBe(process.execPath);
    expect(exe?.argsPrefix.map((p) => realpathSync(p).toLowerCase())).toEqual([
      realpathSync(script).toLowerCase(),
    ]);
    expect(shim).toBeTruthy();
  });

  it.runIf(isWin)("reads the target out of a shim that is not in the standard layout", async () => {
    const dir = join(root, "odd-shim");
    const script = touch(join(dir, "lib", "codex.js"));
    touch(join(dir, "codex.cmd"), '@ECHO off\r\n"%dp0%\\lib\\codex.js" %*\r\n');
    const exe = await resolveCodexExecutable(opts({ PATH: dir, PATHEXT: ".CMD" }));
    expect(exe).toEqual({ command: process.execPath, argsPrefix: [script] });
  });
});
