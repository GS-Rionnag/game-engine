import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeProvider } from "../src/providers/claude/adapter";
import { isAllowedSignInUrl, type SignInUpdate } from "../src/providers/claude/auth";

const fake = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
const SECRET = "s3cr3t-token-value-4242";
const OAUTH = "oauth-token-value-9999";

let root: string;
let n = 0;
const dirs = () => {
  const dir = join(root, `acct-${++n}`);
  mkdirSync(dir, { recursive: true });
  return { configDir: join(dir, "claude"), dir };
};

// Every case spawns real processes (the fake CLI, taskkill). Under machine load a single spawn can take
// seconds, so these are ceilings for a stuck test, never sleeps: a passing test returns as soon as it is done.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "ce auth "));
});
afterAll(async () => {
  // A fake CLI still running holds its config dir open (EPERM on Windows): wait for every pid it logged to
  // exit before removing the tree, and retry the removal while the OS releases the handles.
  const logged = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
    (f) => basename(f) === "pids",
  );
  const pids = logged.flatMap((f) =>
    readFileSync(join(root, f), "utf8").split("\n").filter(Boolean).map(Number),
  );
  await until(() => pids.every((pid) => !alive(pid)), 25_000).catch(() => {});
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
// The developer's own CLAUDE_CONFIG_DIR must never be the fake CLI's marker location.
beforeEach(() => vi.stubEnv("CLAUDE_CONFIG_DIR", ""));
afterEach(() => vi.unstubAllEnvs());

function useFake(env: Record<string, string> = {}): void {
  vi.stubEnv("CE_CLAUDE_PATH", fake);
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
}

const signedInMarker = (configDir: string) => join(configDir, ".fake-signed-in");
function markSignedIn(configDir: string): void {
  mkdirSync(configDir, { recursive: true });
  writeFileSync(signedInMarker(configDir), "x");
}

async function until(check: () => boolean, ms = 25_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("condition not met in time");
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const states = (updates: SignInUpdate[]) => updates.map((u) => u.state);

describe("ClaudeProvider.authStatus", () => {
  it("reports a signed-in account and ignores unknown fields", async () => {
    const { configDir } = dirs();
    markSignedIn(configDir);
    useFake();
    const before = Date.now();
    const status = await new ClaudeProvider({ configDir }).authStatus();
    expect(status).toMatchObject({
      installed: true,
      loggedIn: true,
      authMethod: "claude.ai",
      email: "fake@example.com",
      orgName: "Fake Org",
      plan: "max",
      loginExpiresAt: "2027-01-01T00:00:00.000Z",
      version: "2.1.330",
    });
    expect(status.path).toBeTruthy();
    expect(status.error).toBeUndefined();
    expect(status.checkedAt).toBeGreaterThanOrEqual(before);
    expect(status).not.toHaveProperty("somethingNew");
  });

  it("reads the JSON of a signed-out account even though the CLI exits 1", async () => {
    const { configDir } = dirs();
    useFake();
    const status = await new ClaudeProvider({ configDir }).authStatus();
    expect(status).toMatchObject({ installed: true, loggedIn: false, authMethod: "none" });
    expect(status.error).toBeUndefined();
  });

  it("maps a missing planTier or subscriptionType to plan", async () => {
    useFake({
      FAKE_CLAUDE_AUTH_STATUS_RAW: JSON.stringify({ loggedIn: true, planTier: "pro" }),
    });
    const status = await new ClaudeProvider().authStatus();
    expect(status).toMatchObject({ loggedIn: true, plan: "pro" });
  });

  it("turns garbage into an error without echoing it", async () => {
    useFake({
      FAKE_CLAUDE_AUTH_STATUS_RAW: `not json ${SECRET}`,
      FAKE_CLAUDE_EXIT_CODE: "1",
    });
    const status = await new ClaudeProvider({ env: { MY_TOKEN: SECRET } }).authStatus();
    expect(status.installed).toBe(true);
    expect(status.loggedIn).toBeUndefined();
    expect(status.error).toBeTruthy();
    expect(JSON.stringify(status)).not.toContain(SECRET);
  });

  it("turns JSON without a loggedIn flag into an error", async () => {
    useFake({ FAKE_CLAUDE_AUTH_STATUS_RAW: '{"hello":"world"}' });
    const status = await new ClaudeProvider().authStatus();
    expect(status.error).toBeTruthy();
  });

  it("times out", async () => {
    // The CLI hangs far longer than the test ceiling, so passing at all proves the 300 ms limit cut it off.
    useFake({ FAKE_CLAUDE_AUTH_STATUS_HANG_MS: "120000" });
    const started = Date.now();
    const status = await new ClaudeProvider({ authLimits: { statusMs: 300 } }).authStatus();
    expect(Date.now() - started).toBeLessThan(60_000);
    expect(status).toMatchObject({ installed: true });
    expect(status.error).toMatch(/timed out/i);
    expect(status.loggedIn).toBeUndefined();
  });

  it("says not installed when the executable is missing", async () => {
    vi.stubEnv("CE_CLAUDE_PATH", join(root, "does-not-exist.mjs"));
    const status = await new ClaudeProvider().authStatus();
    expect(status).toEqual({ installed: false, checkedAt: expect.any(Number) });
  });
});

describe("ClaudeProvider.signIn", () => {
  it("runs the happy path: starting, waiting-for-browser with the url, signed-in", async () => {
    const { configDir, dir } = dirs();
    const trigger = join(dir, "trigger");
    useFake({ FAKE_CLAUDE_AUTH_TRIGGER: trigger });
    const updates: SignInUpdate[] = [];
    const p = new ClaudeProvider({ configDir });
    const run = p.signIn("claudeai", (u) => updates.push(u));
    await until(() => states(updates).includes("waiting-for-browser"));
    expect(existsSync(signedInMarker(configDir))).toBe(false);
    writeFileSync(trigger, "go");
    await run;
    expect(states(updates)).toEqual(["starting", "waiting-for-browser", "signed-in"]);
    expect(updates[1]?.url).toBe(
      "https://claude.ai/oauth/authorize?code=true&client_id=fake&state=fake&code_challenge=fake",
    );
    expect(updates[0]).not.toHaveProperty("url");
    expect((await p.authStatus()).loggedIn).toBe(true);
  });

  it("passes the chosen method to the CLI", async () => {
    const { configDir, dir } = dirs();
    const dump = join(dir, "dump.jsonl");
    const trigger = join(dir, "trigger");
    writeFileSync(trigger, "go");
    useFake({ FAKE_CLAUDE_AUTH_TRIGGER: trigger, FAKE_CLAUDE_AUTH_DUMP_FILE: dump });
    for (const method of ["claudeai", "console", "sso"] as const) {
      await new ClaudeProvider({ configDir }).signIn(method, () => {});
    }
    const logins = readFileSync(dump, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { argv: string[] })
      .filter((c) => c.argv[0] === "login")
      .map((c) => c.argv.slice(1));
    expect(logins).toEqual([["--claudeai"], ["--console"], ["--sso"]]);
  });

  it("cancels: reports canceled and leaves no process behind", async () => {
    const { configDir, dir } = dirs();
    const pids = join(dir, "pids");
    useFake({ FAKE_CLAUDE_PID_FILE: pids });
    const ac = new AbortController();
    const updates: SignInUpdate[] = [];
    const run = new ClaudeProvider({ configDir }).signIn(
      "claudeai",
      (u) => updates.push(u),
      ac.signal,
    );
    await until(() => states(updates).includes("waiting-for-browser"));
    const pid = Number(readFileSync(pids, "utf8").trim().split("\n").at(-1));
    expect(alive(pid)).toBe(true);
    ac.abort();
    await run;
    expect(states(updates)).toEqual(["starting", "waiting-for-browser", "canceled"]);
    await until(() => !alive(pid));
    expect(existsSync(signedInMarker(configDir))).toBe(false);
  });

  it("reports canceled without starting when the signal is already aborted", async () => {
    useFake();
    const updates: SignInUpdate[] = [];
    await new ClaudeProvider({ configDir: dirs().configDir }).signIn(
      "claudeai",
      (u) => updates.push(u),
      AbortSignal.abort(),
    );
    expect(states(updates)).toEqual(["canceled"]);
  });

  it("fails and kills the CLI when it prints a link outside the allowed hosts", async () => {
    const { configDir, dir } = dirs();
    const pids = join(dir, "pids");
    useFake({ FAKE_CLAUDE_AUTH_LOGIN_MODE: "bad-url", FAKE_CLAUDE_PID_FILE: pids });
    const updates: SignInUpdate[] = [];
    await new ClaudeProvider({ configDir }).signIn("claudeai", (u) => updates.push(u));
    expect(states(updates)).toEqual(["starting", "failed"]);
    expect(updates.every((u) => u.url === undefined)).toBe(true);
    expect(updates[1]?.error).toBeTruthy();
    expect(JSON.stringify(updates)).not.toContain("evil.example.com");
    const pid = Number(readFileSync(pids, "utf8").trim().split("\n").at(-1));
    await until(() => !alive(pid));
  });

  it("fails with a plain message when the CLI exits 1, never echoing its output", async () => {
    const { configDir } = dirs();
    useFake({ FAKE_CLAUDE_AUTH_LOGIN_MODE: "fail", FAKE_CLAUDE_AUTH_SECRET: SECRET });
    const updates: SignInUpdate[] = [];
    await new ClaudeProvider({ configDir, env: { MY_TOKEN: SECRET } }).signIn("sso", (u) =>
      updates.push(u),
    );
    expect(states(updates)).toEqual(["starting", "waiting-for-browser", "failed"]);
    expect(updates[2]?.error).toMatch(/exit code 1/);
    expect(JSON.stringify(updates)).not.toContain(SECRET);
  });

  it("fails with 'timed out' and kills the CLI after the app timeout", async () => {
    const { configDir, dir } = dirs();
    const pids = join(dir, "pids");
    useFake({ FAKE_CLAUDE_PID_FILE: pids });
    const updates: SignInUpdate[] = [];
    await new ClaudeProvider({ configDir, authLimits: { signInMs: 600 } }).signIn("claudeai", (u) =>
      updates.push(u),
    );
    expect(updates.at(-1)).toMatchObject({ state: "failed" });
    expect(updates.at(-1)?.error).toMatch(/timed out/i);
    const pid = Number(readFileSync(pids, "utf8").trim().split("\n").at(-1));
    await until(() => !alive(pid));
  });

  it("fails when the CLI exits 0 but the account is still signed out", async () => {
    // Without a config dir the fake cannot write its marker, so the CLI exits 0 but stays signed out.
    const { dir } = dirs();
    const trigger = join(dir, "trigger");
    writeFileSync(trigger, "go");
    useFake({ FAKE_CLAUDE_AUTH_TRIGGER: trigger });
    const updates: SignInUpdate[] = [];
    await new ClaudeProvider({}).signIn("claudeai", (u) => updates.push(u));
    expect(states(updates).at(-1)).toBe("failed");
    expect(updates.at(-1)?.error).toMatch(/still signed out/);
  });

  it("never hands BROWSER or CLAUDE_CODE_OAUTH_* to the CLI, but keeps the rest of the account env", async () => {
    const { configDir, dir } = dirs();
    const dump = join(dir, "dump.jsonl");
    const trigger = join(dir, "trigger");
    writeFileSync(trigger, "go");
    useFake({ FAKE_CLAUDE_AUTH_TRIGGER: trigger, FAKE_CLAUDE_AUTH_DUMP_FILE: dump });
    const updates: SignInUpdate[] = [];
    await new ClaudeProvider({
      configDir,
      env: {
        BROWSER: "C:\\evil\\open.exe",
        browser: "also-evil",
        CLAUDE_CODE_OAUTH_TOKEN: OAUTH,
        CLAUDE_CODE_OAUTH_REFRESH_TOKEN: OAUTH,
        CLAUDE_CODE_OAUTH_SCOPES: "user:inference",
        MY_PROXY: "keep-me",
      },
    }).signIn("claudeai", (u) => updates.push(u));
    const login = readFileSync(dump, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { argv: string[]; env: Record<string, string> })
      .find((c) => c.argv[0] === "login");
    expect(login).toBeDefined();
    const names = Object.keys(login?.env ?? {}).map((k) => k.toUpperCase());
    expect(names).not.toContain("BROWSER");
    expect(names.filter((k) => k.startsWith("CLAUDE_CODE_OAUTH_"))).toEqual([]);
    expect(login?.env.MY_PROXY).toBe("keep-me");
    expect(login?.env.CLAUDE_CONFIG_DIR).toBe(configDir);
    expect(JSON.stringify(updates)).not.toContain(OAUTH);
  });

  it("reports failure when the executable is missing", async () => {
    vi.stubEnv("CE_CLAUDE_PATH", join(root, "does-not-exist.mjs"));
    const updates: SignInUpdate[] = [];
    await new ClaudeProvider().signIn("claudeai", (u) => updates.push(u));
    expect(states(updates)).toEqual(["failed"]);
  });
});

describe("ClaudeProvider.signOut", () => {
  it("signs the account out", async () => {
    const { configDir } = dirs();
    markSignedIn(configDir);
    useFake();
    const p = new ClaudeProvider({ configDir });
    expect((await p.authStatus()).loggedIn).toBe(true);
    expect(await p.signOut()).toEqual({ ok: true });
    expect(existsSync(signedInMarker(configDir))).toBe(false);
    expect((await p.authStatus()).loggedIn).toBe(false);
  });

  it("reports a failing logout in plain words", async () => {
    useFake({ FAKE_CLAUDE_EXIT_CODE: "1" });
    const r = await new ClaudeProvider({ configDir: dirs().configDir }).signOut();
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/exit code 1/);
  });

  it("reports a missing executable", async () => {
    vi.stubEnv("CE_CLAUDE_PATH", join(root, "does-not-exist.mjs"));
    const r = await new ClaudeProvider().signOut();
    expect(r.ok).toBe(false);
    expect(r.error).toBeTruthy();
  });
});

describe("fake claude never writes outside the OS temp dir", () => {
  // Inside the repo, so outside tmpdir(). Removed after each case; nothing here may be written by a passing run.
  const guardRoot = join(dirname(fileURLToPath(import.meta.url)), ".tmp-guard");
  let outside: string;
  beforeEach(() => {
    mkdirSync(guardRoot, { recursive: true });
    outside = mkdtempSync(join(guardRoot, "cfg-"));
  });
  afterEach(() =>
    rmSync(guardRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  );

  const runFake = (args: string[], configDir: string) =>
    spawnSync(process.execPath, [fake, ...args], {
      input: "",
      encoding: "utf8",
      timeout: 30_000,
      env: { ...process.env, CLAUDE_CONFIG_DIR: configDir },
    });

  it("login exits 3 and creates no marker", () => {
    const before = readdirSync(outside);
    const r = runFake(["auth", "login", "--claudeai"], outside);
    expect(r.status).toBe(3);
    expect(r.stderr).toContain("refusing to write outside the temp dir");
    expect(readdirSync(outside)).toEqual(before);
    expect(existsSync(signedInMarker(outside))).toBe(false);
  });

  it("logout exits 3 and leaves an existing marker alone", () => {
    markSignedIn(outside);
    const r = runFake(["auth", "logout"], outside);
    expect(r.status).toBe(3);
    expect(r.stderr).toContain("refusing to write outside the temp dir");
    expect(readFileSync(signedInMarker(outside), "utf8")).toBe("x");
  });
});

describe("isAllowedSignInUrl", () => {
  it.each([
    "https://claude.ai/oauth/authorize?x=1",
    "https://claude.com/cai/oauth/authorize?x=1",
    "https://platform.claude.com/oauth/authorize?x=1",
    "https://console.anthropic.com/oauth/authorize",
  ])("allows %s", (url) => expect(isAllowedSignInUrl(url)).toBe(true));

  it.each([
    "http://claude.ai/oauth",
    "https://evil.example.com/oauth",
    "https://claude.ai.evil.com/oauth",
    "https://evilclaude.ai/oauth",
    "https://anthropic.com.evil.com/x",
    "https://claude.ai@evil.com/x",
    "https://claude.ai:8443/x",
    "https://notanthropic.com/x",
    "javascript:alert(1)",
    "not a url",
  ])("rejects %s", (url) => expect(isAllowedSignInUrl(url)).toBe(false));
});
