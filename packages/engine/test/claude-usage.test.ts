import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AccountUsage } from "@ce/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeProvider } from "../src/providers/claude/adapter";
import {
  buildUsageArgs,
  buildUsageRequest,
  type ClaudeUsageResult,
  parseUsageBody,
  readClaudeUsage,
} from "../src/providers/claude/usage";

const fake = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const NOW = 1_800_000_000_000;

// Spawn-heavy cases: these are ceilings for a stuck test, never sleeps.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/** The result, completed with placeholder host fields, must satisfy the contract. */
function asAccountUsage(r: ClaudeUsageResult) {
  return AccountUsage.safeParse({ provider: "claude", accountId: "acct-1", label: "Test", ...r });
}

describe("buildUsageArgs / buildUsageRequest", () => {
  it("never passes --bare and keeps the probe free of settings, tools, sessions and MCP", () => {
    const args = buildUsageArgs();
    expect(args).not.toContain("--bare");
    expect(args).toEqual([
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--setting-sources",
      "",
      "--no-session-persistence",
      "--tools",
      "",
      "--strict-mcp-config",
    ]);
  });

  it("builds one LF-terminated get_usage control request", () => {
    const line = buildUsageRequest("req-1");
    expect(line.endsWith("\n")).toBe(true);
    expect(line.indexOf("\n")).toBe(line.length - 1);
    expect(JSON.parse(line)).toEqual({
      type: "control_request",
      request_id: "req-1",
      request: { subtype: "get_usage", skip_behaviors: true },
    });
  });
});

describe("parseUsageBody", () => {
  const body = {
    subscription_type: "Max",
    rate_limits_available: true,
    rate_limits: {
      five_hour: {
        utilization: 12.4,
        utilization_precise: 12.37,
        resets_at: "2026-12-07T10:00:00.000Z",
      },
      seven_day: { utilization: 54, resets_at: "2026-12-10T00:00:00.000Z" },
      model_scoped: [
        { display_name: "Fable", utilization: 7, resets_at: "2026-12-10T00:00:00.000Z" },
      ],
    },
  };

  it("maps session, weekly and model windows", () => {
    const r = parseUsageBody(body, NOW);
    expect(r).toEqual({
      checkedAt: NOW,
      plan: "max",
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          usedPercent: 12.37, // utilization_precise wins
          resetsAt: Date.parse("2026-12-07T10:00:00.000Z"),
          windowMins: 300,
        },
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 54,
          resetsAt: Date.parse("2026-12-10T00:00:00.000Z"),
          windowMins: 10_080,
        },
        {
          id: "seven_day_fable",
          kind: "weekly",
          label: "Weekly · Fable",
          usedPercent: 7,
          resetsAt: Date.parse("2026-12-10T00:00:00.000Z"),
          windowMins: 10_080,
          modelName: "Fable",
        },
      ],
    });
    expect(asAccountUsage(r).success).toBe(true);
  });

  it("clamps utilization and skips an invalid reset date", () => {
    const r = parseUsageBody(
      {
        rate_limits_available: true,
        subscription_type: "pro",
        rate_limits: {
          five_hour: { utilization: 140, resets_at: "not-a-date" },
          seven_day: { utilization: -3, resets_at: null },
        },
      },
      NOW,
    );
    expect(r.windows).toEqual([
      { id: "five_hour", kind: "session", label: "Session", usedPercent: 100, windowMins: 300 },
      { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 0, windowMins: 10_080 },
    ]);
    expect(asAccountUsage(r).success).toBe(true);
  });

  it("skips pieces that are missing or have no number, and ignores unknown fields", () => {
    const r = parseUsageBody(
      {
        rate_limits_available: true,
        subscription_type: "max",
        whatever: { nested: true },
        rate_limits: {
          five_hour: null,
          seven_day: { utilization: "lots" },
          model_scoped: [null, { utilization: 5 }, { display_name: "Opus", utilization: 30 }, 4],
          surprise: 1,
        },
      },
      NOW,
    );
    expect(r.windows.map((w) => w.id)).toEqual(["seven_day_opus"]);
    expect(asAccountUsage(r).success).toBe(true);
  });

  it("slugs model names, truncates long labels and dedupes ids", () => {
    const long = "A very long model display name that goes on and on and on forever";
    const r = parseUsageBody(
      {
        rate_limits_available: true,
        subscription_type: "max",
        rate_limits: {
          model_scoped: [
            { display_name: "Claude Opus 4.5", utilization: 1 },
            { display_name: "claude-opus 4.5!", utilization: 2 },
            { display_name: long, utilization: 3 },
          ],
        },
      },
      NOW,
    );
    expect(r.windows.map((w) => w.id)).toEqual([
      "seven_day_claude_opus_4_5",
      "seven_day_claude_opus_4_5_2",
      "seven_day_a_very_long_model_display_name_that_goes",
    ]);
    expect(r.windows[2]?.label.length).toBeLessThanOrEqual(60);
    expect(r.windows[2]?.modelName?.length).toBeLessThanOrEqual(40);
    expect(asAccountUsage(r).success).toBe(true);
  });

  it("omits a plan that does not fit the contract", () => {
    const r = parseUsageBody({ ...body, subscription_type: "!!!" }, NOW);
    expect(r.plan).toBeUndefined();
    expect(r.windows).toHaveLength(3);
  });

  it("slugs a plan name like the model ids", () => {
    expect(parseUsageBody({ ...body, subscription_type: "Max 20x" }, NOW).plan).toBe("max_20x");
    expect(parseUsageBody({ ...body, subscription_type: "pro" }, NOW).plan).toBe("pro");
    const long = parseUsageBody({ ...body, subscription_type: "x".repeat(50) }, NOW);
    expect(long.plan).toBe("x".repeat(30));
    expect(asAccountUsage(long).success).toBe(true);
  });

  it("truncates labels and model names by code point, not inside a surrogate pair", () => {
    const emoji = String.fromCodePoint(0x1f600);
    const one = (display_name: string) =>
      parseUsageBody(
        {
          rate_limits_available: true,
          subscription_type: "max",
          rate_limits: { model_scoped: [{ display_name, utilization: 1 }] },
        },
        NOW,
      );
    const edge = one(`${"a".repeat(30)}${emoji.repeat(30)}`);
    const w = edge.windows[0];
    expect(w?.modelName).toBe(`${"a".repeat(30)}${emoji.repeat(10)}`);
    expect(Array.from(w?.label ?? "")).toHaveLength(60);
    expect(w?.label.endsWith(emoji)).toBe(true);
    expect(one(`${"a".repeat(39)}${emoji}tail`).windows[0]?.modelName).toBe(
      `${"a".repeat(39)}${emoji}`,
    );
    expect(asAccountUsage(edge).success).toBe(true);
  });

  it("kills the process tree when the child emits an error", async () => {
    const killTree = vi.fn(async () => {});
    const r = await readClaudeUsage({
      exe: { command: join(tmpdir(), "ce-no-such-claude"), argsPrefix: [] },
      env: process.env,
      killTree,
      reapGroup: vi.fn(),
    } as unknown as Parameters<typeof readClaudeUsage>[0]);
    expect(r.unavailable?.reason).toBe("probe-failed");
    expect(killTree).toHaveBeenCalledTimes(1);
  });

  it("reads signed-out, unsupported and unreadable bodies", () => {
    const out = parseUsageBody(
      { subscription_type: null, rate_limits_available: false, rate_limits: null },
      NOW,
    );
    expect(out).toMatchObject({
      checkedAt: NOW,
      windows: [],
      unavailable: { reason: "signed-out" },
    });
    expect(asAccountUsage(out).success).toBe(true);

    const unsupported = parseUsageBody(
      { subscription_type: "max", rate_limits_available: false, rate_limits: null },
      NOW,
    );
    expect(unsupported).toMatchObject({
      plan: "max",
      windows: [],
      unavailable: { reason: "unsupported" },
    });
    expect(asAccountUsage(unsupported).success).toBe(true);

    for (const bad of ["nope", null, 5, [], {}, { rate_limits_available: true, rate_limits: {} }]) {
      const r = parseUsageBody(bad, NOW);
      expect(r.unavailable?.reason).toBe("probe-failed");
      expect(r.windows).toEqual([]);
      expect(asAccountUsage(r).success).toBe(true);
    }
  });
});

describe("ClaudeProvider.usage (fake CLI)", () => {
  let root: string;
  let n = 0;
  const account = (signedIn: boolean) => {
    const configDir = join(root, `acct-${++n}`, "claude");
    mkdirSync(configDir, { recursive: true });
    if (signedIn) writeFileSync(join(configDir, ".fake-signed-in"), "x");
    return configDir;
  };
  const useFake = (env: Record<string, string> = {}) => {
    vi.stubEnv("CE_CLAUDE_PATH", fake);
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "ce usage "));
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  beforeEach(() => vi.stubEnv("CLAUDE_CONFIG_DIR", ""));
  afterEach(() => vi.unstubAllEnvs());

  it("returns the signed-in windows, valid against the contract", async () => {
    useFake();
    const r = await new ClaudeProvider({ configDir: account(true) }).usage();
    expect(r.unavailable).toBeUndefined();
    expect(r.plan).toBe("max");
    expect(r.windows).toEqual([
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: 12.37,
        resetsAt: Date.parse("2026-12-07T10:00:00.000Z"),
        windowMins: 300,
      },
      {
        id: "seven_day",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 54,
        resetsAt: Date.parse("2026-12-10T00:00:00.000Z"),
        windowMins: 10_080,
      },
      // The fixture's reset date for this one is invalid, so it has none.
      {
        id: "seven_day_fable",
        kind: "weekly",
        label: "Weekly · Fable",
        usedPercent: 7,
        windowMins: 10_080,
        modelName: "Fable",
      },
    ]);
    expect(Math.abs(r.checkedAt - Date.now())).toBeLessThan(60_000);
    expect(asAccountUsage(r).success).toBe(true);
  });

  it("sends --input-format stream-json without --bare and matches the echoed request_id", async () => {
    const dump = join(root, "dump.jsonl");
    useFake({ FAKE_CLAUDE_USAGE_DUMP_FILE: dump });
    const r = await new ClaudeProvider({ configDir: account(true) }).usage();
    expect(r.windows).toHaveLength(3); // the reply carried the id we sent, or the probe would have failed
    const [seen] = readFileSync(dump, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(seen.argv).toEqual(buildUsageArgs());
    expect(seen.argv).not.toContain("--bare");
    expect(seen.request).toMatchObject({
      type: "control_request",
      request: { subtype: "get_usage", skip_behaviors: true },
    });
    expect(String(seen.request.request_id).length).toBeGreaterThan(8);
  });

  it("ignores extra stdout lines, including a response for another request_id", async () => {
    useFake({ FAKE_CLAUDE_USAGE_NOISE: "1" });
    const r = await new ClaudeProvider({ configDir: account(true) }).usage();
    expect(r.unavailable).toBeUndefined();
    expect(r.plan).toBe("max");
    expect(r.windows).toHaveLength(3);
  });

  it("reports a signed-out account", async () => {
    useFake();
    const r = await new ClaudeProvider({ configDir: account(false) }).usage();
    expect(r).toMatchObject({ windows: [], unavailable: { reason: "signed-out" } });
    expect(asAccountUsage(r).success).toBe(true);
  });

  it("reports unsupported when rate limits are not available on a signed-in account", async () => {
    useFake({ FAKE_CLAUDE_USAGE_MODE: "no-limits" });
    const r = await new ClaudeProvider({ configDir: account(true) }).usage();
    expect(r).toMatchObject({ windows: [], unavailable: { reason: "unsupported" } });
    expect(asAccountUsage(r).success).toBe(true);
  });

  it("turns a malformed reply into probe-failed", async () => {
    useFake({ FAKE_CLAUDE_USAGE_MODE: "malformed" });
    const r = await new ClaudeProvider({ configDir: account(true) }).usage();
    expect(r).toMatchObject({ windows: [], unavailable: { reason: "probe-failed" } });
  });

  it("turns a matching reply with an unreadable body into probe-failed", async () => {
    useFake({ FAKE_CLAUDE_USAGE_MODE: "bad-body" });
    const r = await new ClaudeProvider({ configDir: account(true) }).usage();
    expect(r).toMatchObject({ windows: [], unavailable: { reason: "probe-failed" } });
  });

  it("gives up on a hung CLI within the timeout and kills it", async () => {
    const pids = join(root, "pids-hang");
    useFake({ FAKE_CLAUDE_USAGE_MODE: "hang", FAKE_CLAUDE_PID_FILE: pids });
    const started = Date.now();
    const r = await new ClaudeProvider({ configDir: account(true), usageTimeoutMs: 400 }).usage();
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

  it("says not-installed when the executable is missing", async () => {
    vi.stubEnv("CE_CLAUDE_PATH", join(root, "does-not-exist.mjs"));
    const r = await new ClaudeProvider().usage();
    expect(r).toMatchObject({ windows: [], unavailable: { reason: "not-installed" } });
    expect(existsSync(join(root, "does-not-exist.mjs"))).toBe(false);
    expect(asAccountUsage(r).success).toBe(true);
  });
});
