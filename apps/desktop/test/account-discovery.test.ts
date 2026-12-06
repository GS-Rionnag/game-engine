import path from "node:path";
import type { AccountStatus } from "@ce/contracts";
import { AccountId, ClaudeAccount } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  accountIdFor,
  type DiscoveryDeps,
  displayNameFor,
  findCandidates,
  firstRunAccounts,
  withStatus,
} from "../src/main/account-discovery";

type Entry = { name: string; kind: "dir" | "file"; content: string };

/** In-memory filesystem. Case-insensitive when `home` is a Windows path, like NTFS. */
class FakeFs {
  readonly win: boolean;
  readonly pf: typeof path.posix;
  readonly reads: string[] = [];
  private readonly entries = new Map<string, Entry>();
  private readonly links = new Map<string, string>();

  constructor(readonly home: string) {
    this.win = /^[A-Za-z]:[\\/]/.test(home);
    this.pf = this.win ? path.win32 : path.posix;
    this.dir(home);
  }

  private key(p: string): string {
    const n = this.pf.normalize(p).replace(/[\\/]+$/, "");
    return this.win ? n.toLowerCase() : n;
  }

  dir(p: string): this {
    const parent = this.pf.dirname(p);
    if (parent !== p && !this.entries.has(this.key(parent))) this.dir(parent);
    if (!this.entries.has(this.key(p))) {
      this.entries.set(this.key(p), { name: this.pf.basename(p), kind: "dir", content: "" });
    }
    return this;
  }

  file(p: string, content = ""): this {
    this.dir(this.pf.dirname(p));
    this.entries.set(this.key(p), { name: this.pf.basename(p), kind: "file", content });
    return this;
  }

  link(p: string, target: string): this {
    this.dir(p);
    this.links.set(this.key(p), target);
    return this;
  }

  /** A dir the scan accepts as a Claude config dir. */
  config(p: string): this {
    return this.file(this.pf.join(p, "settings.json"), "{}");
  }

  deps(env: Record<string, string | undefined> = {}): DiscoveryDeps {
    return {
      env,
      homedir: this.home,
      readdir: async (d) => {
        const e = this.entries.get(this.key(d));
        if (!e) throw Object.assign(new Error(`ENOENT ${d}`), { code: "ENOENT" });
        if (e.kind !== "dir") throw Object.assign(new Error(`ENOTDIR ${d}`), { code: "ENOTDIR" });
        const parentKey = this.key(d);
        const names: string[] = [];
        for (const [k, child] of this.entries) {
          if (k !== parentKey && this.key(this.pf.dirname(k)) === parentKey) names.push(child.name);
        }
        return names;
      },
      exists: async (p) => this.entries.has(this.key(p)),
      readFile: async (p) => {
        this.reads.push(p);
        const e = this.entries.get(this.key(p));
        if (e?.kind !== "file") throw Object.assign(new Error(`ENOENT ${p}`), { code: "ENOENT" });
        return e.content;
      },
      realpath: async (p) => this.links.get(this.key(p)) ?? p,
    };
  }
}

const posixHome = "/home/dev";
const winHome = "C:\\Users\\dev";

function posix(): FakeFs {
  return new FakeFs(posixHome);
}

describe("findCandidates", () => {
  it("orders env, ~/.claude, scanned ~/.claude* dirs, then T3 instances", async () => {
    const fs = posix();
    fs.config("/opt/cfg").config("/home/dev/.claude").config("/home/dev/.claude_zeta");
    fs.config("/home/dev/.claude_alpha").config("/srv/t3-home");
    fs.file(
      "/home/dev/.t3/userdata/settings.json",
      JSON.stringify({
        providerInstances: {
          one: { driver: "claudeAgent", displayName: "Team", config: { homePath: "/srv/t3-home" } },
        },
      }),
    );
    const out = await findCandidates(fs.deps({ CLAUDE_CONFIG_DIR: "/opt/cfg" }));
    expect(out.map((c) => [c.configDir, c.source])).toEqual([
      ["/opt/cfg", "env"],
      ["/home/dev/.claude", "home"],
      ["/home/dev/.claude_alpha", "scan"],
      ["/home/dev/.claude_zeta", "scan"],
      ["/srv/t3-home", "t3"],
    ]);
  });

  it("yields one candidate when the env var points at a scanned folder", async () => {
    const fs = posix().config("/home/dev/.claude_work");
    const out = await findCandidates(fs.deps({ CLAUDE_CONFIG_DIR: "/home/dev/.claude_work" }));
    expect(out).toEqual([
      { configDir: "/home/dev/.claude_work", displayName: "Claude Work", source: "env" },
    ]);
  });

  it("ignores an empty or blank CLAUDE_CONFIG_DIR", async () => {
    const fs = posix().config("/home/dev/.claude");
    for (const value of ["", "   ", undefined]) {
      const out = await findCandidates(fs.deps({ CLAUDE_CONFIG_DIR: value }));
      expect(out.map((c) => c.source)).toEqual(["home"]);
    }
  });

  it("ignores an env dir that does not exist", async () => {
    const fs = posix();
    const out = await findCandidates(fs.deps({ CLAUDE_CONFIG_DIR: "/nope" }));
    expect(out).toEqual([]);
  });

  it("ignores ~/.claude.json (a file) and any non-directory", async () => {
    const fs = posix().file("/home/dev/.claude.json", "{}").file("/home/dev/.claude", "oops");
    fs.file("/home/dev/.claude.json.backup", "{}");
    expect(await findCandidates(fs.deps())).toEqual([]);
  });

  it("scans only dirs that look like Claude config dirs", async () => {
    const fs = posix();
    fs.file("/home/dev/.claude_creds/.credentials.json", "{}");
    fs.file("/home/dev/.claude_state/.claude.json", "{}");
    fs.file("/home/dev/.claude_prefs/settings.json", "{}");
    fs.dir("/home/dev/.claude_proj/projects");
    fs.dir("/home/dev/.claude-empty");
    fs.file("/home/dev/.claude-router/config.yml", "x");
    fs.file("/home/dev/.other/settings.json", "{}");
    const out = await findCandidates(fs.deps());
    expect(out.map((c) => c.configDir)).toEqual([
      "/home/dev/.claude_creds",
      "/home/dev/.claude_prefs",
      "/home/dev/.claude_proj",
      "/home/dev/.claude_state",
    ]);
    expect(out.every((c) => c.source === "scan")).toBe(true);
  });

  it("keeps ~/.claude even when it looks empty, since it is the default home", async () => {
    const fs = posix().dir("/home/dev/.claude");
    const out = await findCandidates(fs.deps());
    expect(out).toEqual([
      { configDir: "/home/dev/.claude", displayName: "Claude", source: "home" },
    ]);
  });

  it("dedupes by realpath, keeping the earliest source", async () => {
    const fs = posix().config("/data/real-work");
    fs.link("/home/dev/.claude_work", "/data/real-work");
    fs.link("/home/dev/.claude_alias", "/data/real-work");
    const out = await findCandidates(fs.deps({ CLAUDE_CONFIG_DIR: "/data/real-work" }));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ configDir: "/data/real-work", source: "env" });
  });

  it("tolerates a realpath failure by using the path itself", async () => {
    const fs = posix().config("/home/dev/.claude");
    const deps = fs.deps();
    deps.realpath = async () => {
      throw new Error("EPERM");
    };
    expect(await findCandidates(deps)).toHaveLength(1);
  });

  it("tolerates an unreadable home directory", async () => {
    const fs = posix();
    const deps = fs.deps({ CLAUDE_CONFIG_DIR: "/home/dev/.claude_work" });
    fs.config("/home/dev/.claude_work");
    const real = deps.readdir;
    deps.readdir = async (d) => {
      if (d === posixHome) throw new Error("EACCES");
      return real(d);
    };
    const out = await findCandidates(deps);
    expect(out.map((c) => c.source)).toEqual(["env"]);
  });

  it("reads only the T3 settings file", async () => {
    const fs = posix().config("/home/dev/.claude").config("/home/dev/.claude_work");
    fs.file("/home/dev/.claude/.credentials.json", "TOKEN");
    await findCandidates(fs.deps());
    expect(fs.reads.every((p) => p.endsWith("settings.json") && p.includes(".t3"))).toBe(true);
  });

  describe("T3 Code instances", () => {
    const t3File = "/home/dev/.t3/userdata/settings.json";

    it("never exposes env values or other sensitive fields", async () => {
      const secret = "sk-ant-SECRET-do-not-leak";
      const fs = posix().config("/srv/work");
      fs.file(
        t3File,
        JSON.stringify({
          providerInstances: {
            work: {
              driver: "claudeAgent",
              displayName: "Claude Work",
              enabled: true,
              config: { binaryPath: "/usr/bin/claude", homePath: "/srv/work", apiKey: secret },
              environment: [
                { name: "ANTHROPIC_API_KEY", value: secret, sensitive: true },
                { name: "FOO", value: "plain-value-xyz", sensitive: false },
              ],
              env: { ANTHROPIC_API_KEY: secret },
              token: secret,
            },
          },
        }),
      );
      const out = await findCandidates(fs.deps());
      const json = JSON.stringify(out);
      expect(json).not.toContain(secret);
      expect(json).not.toContain("plain-value-xyz");
      expect(json).not.toContain("ANTHROPIC_API_KEY");
      expect(out).toEqual([
        {
          configDir: "/srv/work",
          displayName: "Claude Work",
          source: "t3",
          binaryPath: "/usr/bin/claude",
        },
      ]);
    });

    it("lets the T3 displayName and binaryPath enrich an already-found folder", async () => {
      const fs = posix().config("/home/dev/.claude_work");
      fs.file(
        t3File,
        JSON.stringify({
          instances: [
            {
              driver: "claudeAgent",
              displayName: "Work account",
              config: { homePath: "/home/dev/.claude_work", binaryPath: "/bin/claude" },
            },
          ],
        }),
      );
      const out = await findCandidates(fs.deps());
      expect(out).toEqual([
        {
          configDir: "/home/dev/.claude_work",
          displayName: "Work account",
          source: "scan",
          binaryPath: "/bin/claude",
        },
      ]);
    });

    it("expands a leading ~ in homePath", async () => {
      const fs = posix().config("/home/dev/.claude_x");
      fs.file(
        t3File,
        JSON.stringify({ a: { driver: "claudeAgent", config: { homePath: "~/.claude_x" } } }),
      );
      const out = await findCandidates(fs.deps());
      expect(out.map((c) => c.configDir)).toEqual(["/home/dev/.claude_x"]);
    });

    it("skips other drivers, missing folders, and instances without a homePath", async () => {
      const fs = posix().config("/srv/ok");
      fs.file(
        t3File,
        JSON.stringify({
          a: { driver: "codex", config: { homePath: "/srv/ok" } },
          b: { driver: "claudeAgent", config: { homePath: "/srv/missing" } },
          c: { driver: "claudeAgent", config: { binaryPath: "/bin/claude" } },
          d: { driver: "claudeAgent", config: { homePath: 42 } },
          e: { driver: "claudeAgent", config: { homePath: "   " } },
        }),
      );
      expect(await findCandidates(fs.deps())).toEqual([]);
    });

    it.each([
      ["bad JSON", "{not json"],
      ["an empty file", ""],
      ["null", "null"],
      ["an array of junk", '[1,"a",null,[]]'],
      ["a string", '"hello"'],
      ["a deeply odd shape", '{"a":{"b":{"c":{"d":{"e":{"f":{"driver":"claudeAgent"}}}}}}}'],
    ])("tolerates %s", async (_label, text) => {
      const fs = posix().config("/home/dev/.claude").file(t3File, text);
      const out = await findCandidates(fs.deps());
      expect(out.map((c) => c.source)).toEqual(["home"]);
    });

    it("tolerates a missing file and a read error", async () => {
      const fs = posix().config("/home/dev/.claude");
      expect((await findCandidates(fs.deps())).map((c) => c.source)).toEqual(["home"]);
      fs.file(t3File, "{}");
      const deps = fs.deps();
      deps.readFile = async () => {
        throw new Error("EBUSY");
      };
      expect((await findCandidates(deps)).map((c) => c.source)).toEqual(["home"]);
    });
  });

  describe("Windows paths", () => {
    it("dedupes case-insensitively", async () => {
      const fs = new FakeFs(winHome).config("C:\\Users\\dev\\.claude_work");
      const out = await findCandidates(
        fs.deps({ CLAUDE_CONFIG_DIR: "c:\\users\\DEV\\.CLAUDE_WORK" }),
      );
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ configDir: "c:\\users\\DEV\\.CLAUDE_WORK", source: "env" });
    });

    it("dedupes a T3 homePath that differs only by case and slash style", async () => {
      const fs = new FakeFs(winHome).config("C:\\Users\\dev\\.claude_work");
      fs.file(
        "C:\\Users\\dev\\.t3\\userdata\\settings.json",
        JSON.stringify({
          a: {
            driver: "claudeAgent",
            displayName: "Claude Work",
            config: { homePath: "c:/users/dev/.Claude_Work" },
          },
        }),
      );
      const out = await findCandidates(fs.deps());
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({
        configDir: "C:\\Users\\dev\\.claude_work",
        source: "scan",
        displayName: "Claude Work",
      });
    });

    it("finds the env var under any key case, as Windows env is case-insensitive", async () => {
      const fs = new FakeFs(winHome).config("D:\\cfg");
      const out = await findCandidates(fs.deps({ Claude_Config_Dir: "D:\\cfg" }));
      expect(out.map((c) => c.configDir)).toEqual(["D:\\cfg"]);
    });

    it("scans and joins with backslashes", async () => {
      const fs = new FakeFs(winHome).config("C:\\Users\\dev\\.claude_work");
      const out = await findCandidates(fs.deps());
      expect(out).toEqual([
        { configDir: "C:\\Users\\dev\\.claude_work", displayName: "Claude Work", source: "scan" },
      ]);
    });
  });

  it("keeps paths that differ only by case apart on a case-sensitive filesystem", async () => {
    const fs = posix().config("/home/dev/.claude_work").config("/home/dev/.claude_WORK");
    expect(await findCandidates(fs.deps())).toHaveLength(2);
  });
});

describe("displayNameFor", () => {
  it("title-cases the folder name", () => {
    expect(displayNameFor("/home/dev/.claude_work")).toBe("Claude Work");
    expect(displayNameFor("/home/dev/.claude")).toBe("Claude");
    expect(displayNameFor("C:\\Users\\dev\\.claude-team_two")).toBe("Claude Team Two");
    expect(displayNameFor("/home/dev/.claude_work/")).toBe("Claude Work");
  });

  it("prefers a non-blank T3 name, trimmed", () => {
    expect(displayNameFor("/home/dev/.claude_work", "  Work Max  ")).toBe("Work Max");
    expect(displayNameFor("/home/dev/.claude_work", "   ")).toBe("Claude Work");
    expect(displayNameFor("/home/dev/.claude_work", "")).toBe("Claude Work");
  });

  it("stays within the 1..60 character contract", () => {
    expect(displayNameFor("/x/.claude", "n".repeat(100))).toHaveLength(60);
    expect(displayNameFor("/")).toBe("Claude");
    expect(displayNameFor("/home/dev/....")).toBe("Claude");
  });
});

describe("accountIdFor", () => {
  it("makes a slug", () => {
    expect(accountIdFor("Claude Work", new Set())).toBe("claude-work");
    expect(accountIdFor("  Team  #2 (Max)! ", new Set())).toBe("team-2-max");
    expect(accountIdFor("Café Ünï", new Set())).toBe("cafe-uni");
  });

  it("is unique against taken ids", () => {
    const taken = new Set(["claude-work", "claude-work-2"]);
    expect(accountIdFor("Claude Work", taken)).toBe("claude-work-3");
    expect(taken.size).toBe(2);
  });

  it("always yields a valid AccountId, even for hostile names", () => {
    const names = ["", "!!!", "日本語", "-", "---a---", "x".repeat(200), "../../etc/passwd", "A_B"];
    for (const name of names) {
      const id = accountIdFor(name, new Set());
      expect(AccountId.safeParse(id).success, `${JSON.stringify(name)} → ${id}`).toBe(true);
    }
    expect(accountIdFor("", new Set())).toBe("account");
  });

  it("never yields a Windows device name (falls through to the suffixed id)", () => {
    for (const name of ["Con", "PRN", "aux", "Nul", "COM1", "lpt9"]) {
      const id = accountIdFor(name, new Set());
      expect(id).toBe(`${name.toLowerCase()}-2`);
    }
    expect(accountIdFor("Console", new Set())).toBe("console");
    expect(accountIdFor("Con", new Set(["con-2"]))).toBe("con-3");
  });

  it("stays valid and unique when the slug is at the length limit", () => {
    const long = "x".repeat(200);
    const first = accountIdFor(long, new Set());
    expect(first).toHaveLength(64);
    const second = accountIdFor(long, new Set([first]));
    expect(second).not.toBe(first);
    expect(AccountId.safeParse(second).success).toBe(true);
  });
});

const signedIn = (extra: Partial<AccountStatus> = {}): AccountStatus => ({
  installed: true,
  loggedIn: true,
  checkedAt: 1,
  ...extra,
});
const signedOut: AccountStatus = { installed: true, loggedIn: false, checkedAt: 1 };

describe("withStatus", () => {
  const cands = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      configDir: `/c/${i}`,
      displayName: `C${i}`,
      source: "scan" as const,
    }));

  it("attaches each status, in input order", async () => {
    const out = await withStatus(cands(3), async (dir) => signedIn({ email: dir }));
    expect(out.map((c) => c.status.email)).toEqual(["/c/0", "/c/1", "/c/2"]);
    expect(out[1]).toMatchObject({ configDir: "/c/1", displayName: "C1", source: "scan" });
  });

  it("turns a hung check into a status with an error", async () => {
    const out = await withStatus(
      cands(2),
      (dir) => (dir === "/c/0" ? new Promise(() => {}) : Promise.resolve(signedIn())),
      { timeoutMs: 20 },
    );
    expect(out[0]?.status.loggedIn).toBeUndefined();
    expect(out[0]?.status.error).toMatch(/timed out/i);
    expect(typeof out[0]?.status.checkedAt).toBe("number");
    expect(out[1]?.status.loggedIn).toBe(true);
  });

  it("signals abort to a check that times out", async () => {
    let aborted = false;
    await withStatus(
      cands(1),
      (_dir, signal) =>
        new Promise(() => {
          signal?.addEventListener("abort", () => {
            aborted = true;
          });
        }),
      { timeoutMs: 10 },
    );
    expect(aborted).toBe(true);
  });

  it("turns a throwing check into a status with an error", async () => {
    const out = await withStatus(cands(1), async () => {
      throw new Error("spawn EACCES");
    });
    expect(out[0]?.status.error).toContain("spawn EACCES");
    expect(out[0]?.status.loggedIn).toBeUndefined();
  });

  it("respects the concurrency limit (default 4)", async () => {
    let running = 0;
    let peak = 0;
    const check = async (): Promise<AccountStatus> => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return signedOut;
    };
    await withStatus(cands(12), check);
    expect(peak).toBe(4);
    peak = 0;
    await withStatus(cands(12), check, { concurrency: 2 });
    expect(peak).toBe(2);
  });

  it("handles an empty list", async () => {
    expect(await withStatus([], async () => signedOut)).toEqual([]);
  });
});

describe("firstRunAccounts", () => {
  const cand = (dir: string, name: string, status: AccountStatus, binaryPath?: string) => ({
    configDir: dir,
    displayName: name,
    source: "scan" as const,
    status,
    ...(binaryPath ? { binaryPath } : {}),
  });

  it("adds every signed-in candidate as an external account, default = first signed-in", () => {
    const { accounts, defaultAccountId } = firstRunAccounts([
      cand("/a", "Out", signedOut),
      cand("/b", "Claude Work", signedIn(), "/bin/claude"),
      cand("/c", "Claude", signedIn()),
    ]);
    expect(accounts).toEqual([
      {
        id: "claude-work",
        driver: "claude",
        displayName: "Claude Work",
        enabled: true,
        configDir: "/b",
        binaryPath: "/bin/claude",
        managedConfigDir: false,
        env: [],
      },
      {
        id: "claude",
        driver: "claude",
        displayName: "Claude",
        enabled: true,
        configDir: "/c",
        managedConfigDir: false,
        env: [],
      },
    ]);
    expect(defaultAccountId).toBe("claude-work");
  });

  it("produces accounts the contract accepts, with unique ids for equal names", () => {
    const { accounts } = firstRunAccounts([
      cand("/a", "Claude", signedIn()),
      cand("/b", "Claude", signedIn()),
      cand("/c", "Claude", signedIn()),
    ]);
    expect(new Set(accounts.map((a) => a.id)).size).toBe(3);
    for (const a of accounts) expect(ClaudeAccount.safeParse(a).success).toBe(true);
  });

  it("does not count a failed or unknown check as signed in", () => {
    const { accounts } = firstRunAccounts([
      cand("/a", "A", { installed: true, checkedAt: 1, error: "Timed out" }),
      cand("/b", "B", { installed: false, loggedIn: true, checkedAt: 1 }),
      cand("/c", "C", signedOut),
    ]);
    expect(accounts.map((a) => a.configDir)).toEqual(["/b"]);
  });

  it("falls back to one inheriting claude-default account when nobody is signed in", () => {
    for (const input of [[], [cand("/a", "A", signedOut)]]) {
      const { accounts, defaultAccountId } = firstRunAccounts(input);
      expect(accounts).toHaveLength(1);
      const [only] = accounts;
      expect(only).toMatchObject({
        id: "claude-default",
        driver: "claude",
        enabled: true,
        managedConfigDir: false,
        env: [],
      });
      expect(only && "configDir" in only).toBe(false);
      expect(defaultAccountId).toBe("claude-default");
      expect(ClaudeAccount.safeParse(only).success).toBe(true);
    }
  });

  it("never produces an empty configDir", () => {
    const { accounts } = firstRunAccounts([cand("", "Blank", signedIn())]);
    expect(JSON.stringify(accounts)).not.toContain('"configDir":""');
    expect(accounts[0]?.id).toBe("claude-default");
  });
});
