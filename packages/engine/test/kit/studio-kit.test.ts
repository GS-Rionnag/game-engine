/**
 * R1 (R/Q plan A3, §2): the studio-kit loader. Role map resolution (tokens, merging), lock verification (hashes,
 * unlocked files, unlocked ids), our frontmatter rules, the 60 KiB core cap, and `read` paging with the long-line wrap.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  KIT_PAGE_BYTES,
  KIT_WRAP_BYTES,
  KitCorruptError,
  KitRequestError,
  loadStudioKit,
} from "../../src/kit";
import { defaultRoles, defaultSkills, type FixtureKit, fixtureKit, skillMd } from "./fixture-kit";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const bytes = (s: string): number => new TextEncoder().encode(s).length;

let kits: FixtureKit[] = [];
const make = (skills = defaultSkills()) => {
  const k = fixtureKit(skills);
  kits.push(k);
  return k;
};
afterEach(() => {
  for (const k of kits) k.cleanup();
  kits = [];
});

describe("loadStudioKit: resolution", () => {
  it("merges base → byEngine, expands {engine} and a trailing /*, drops duplicates (core wins)", async () => {
    const k = make();
    const kit = await loadStudioKit(k.dir, k.lock, defaultRoles());
    const phaser = kit.forRole("coder", { engine: "phaser" }).list();
    expect(phaser.map((s) => [s.skill, s.core])).toEqual([
      ["ours/sandbox-rules", true],
      ["ours/tester-api", true],
      ["ours/game-template-phaser", true],
      ["ours/world-sdk", false],
      ["phaser/scenes", false],
      ["phaser/tweens", false],
    ]);
    expect(phaser[0]?.description).toBe("Our sandbox-rules skill.");
    const canvas = kit
      .forRole("coder", { engine: "canvas" })
      .list()
      .map((s) => s.skill);
    expect(canvas).toContain("ours/game-template-canvas");
    expect(canvas).not.toContain("phaser/tweens");
  });

  it("leaves out {engine} entries without an engine, and gives a missing role nothing", async () => {
    const k = make();
    const kit = await loadStudioKit(k.dir, k.lock, defaultRoles());
    expect(
      kit
        .forRole("coder")
        .list()
        .map((s) => s.skill),
    ).toEqual(["ours/sandbox-rules", "ours/tester-api", "ours/world-sdk"]);
    const none = kit.forRole("scribe");
    expect(none.list()).toEqual([]);
    expect(none.core()).toBe("");
  });

  it("adds a persona's layer", async () => {
    const k = make();
    const kit = await loadStudioKit(k.dir, k.lock, defaultRoles());
    expect(
      kit
        .forRole("critic", { persona: "newcomer" })
        .list()
        .map((s) => s.skill),
    ).toEqual(["ours/playtest-bot", "ours/persona-newcomer"]);
    expect(
      kit
        .forRole("critic")
        .list()
        .map((s) => s.skill),
    ).toEqual(["ours/playtest-bot"]);
  });

  it("puts the core SKILL.md texts in the system-prompt text, the same every time", async () => {
    const k = make();
    const kit = await loadStudioKit(k.dir, k.lock, defaultRoles());
    const core = kit.forRole("coder", { engine: "phaser" }).core();
    expect(core).toContain('<skill id="ours/sandbox-rules">');
    expect(core).toContain("Never use the network.");
    expect(core).toContain('<skill id="ours/game-template-phaser">');
    expect(core).not.toContain("ours/world-sdk");
    expect(kit.forRole("coder", { engine: "phaser" }).core()).toBe(core);
  });

  it("refuses bad role maps: unknown tokens, the director, extra fields", async () => {
    const k = make();
    const bad = (roles: unknown) => loadStudioKit(k.dir, k.lock, { v: 1, roles });
    await expect(bad({ coder: { core: ["ours/{lang}"] } })).rejects.toThrow(KitCorruptError);
    await expect(bad({ coder: { core: ["ours/*/x"] } })).rejects.toThrow(KitCorruptError);
    await expect(bad({ coder: { core: ["../x"] } })).rejects.toThrow(KitCorruptError);
    await expect(bad({ director: { core: [] } })).rejects.toThrow(KitCorruptError);
    await expect(bad({ coder: { core: [], extra: 1 } })).rejects.toThrow(KitCorruptError);
    await expect(bad({ coder: { byEngine: { unity: {} } } })).rejects.toThrow(KitCorruptError);
  });
});

describe("loadStudioKit: lock verification", () => {
  it("refuses an id that is not in the lock", async () => {
    const k = make();
    const roles = { v: 1, roles: { tester: { core: ["ours/unknown"] } } };
    await expect(loadStudioKit(k.dir, k.lock, roles)).rejects.toThrow(/not in the skills lock/);
  });

  it("refuses a child folder of a /* that is not locked", async () => {
    const k = make();
    k.put("phaser/rogue/SKILL.md", skillMd("rogue", "x"));
    await expect(loadStudioKit(k.dir, k.lock, defaultRoles())).rejects.toThrow(
      /phaser\/rogue is not in the skills lock/,
    );
  });

  it("refuses a changed file, a missing file and a file the lock does not list", async () => {
    const changed = make();
    changed.put("ours/tester-api/SKILL.md", skillMd("tester-api", "tampered"));
    await expect(loadStudioKit(changed.dir, changed.lock, defaultRoles())).rejects.toThrow(
      /does not match the lock/,
    );

    const extra = make();
    extra.put("ours/tester-api/references/sneaky.md", "hi");
    await expect(loadStudioKit(extra.dir, extra.lock, defaultRoles())).rejects.toThrow(
      /files not in the lock: references\/sneaky.md/,
    );

    const missing = make();
    const entry = missing.lock.skills["skills/ours/tester-api"];
    if (entry) entry.files["references/gone.md"] = { sha256: "0".repeat(64) };
    await expect(loadStudioKit(missing.dir, missing.lock, defaultRoles())).rejects.toThrow(
      /references\/gone.md is missing/,
    );
  });

  it("does not check skills the map never reaches", async () => {
    const k = make();
    k.put("ours/unused/SKILL.md", "not locked, not reached");
    await expect(loadStudioKit(k.dir, k.lock, defaultRoles())).resolves.toBeDefined();
  });

  it("enforces our frontmatter: name = folder, description 1–300 chars", async () => {
    const wrongName = make({
      ...defaultSkills(),
      "ours/playtest-bot": { "SKILL.md": skillMd("playtest", "x") },
    });
    await expect(loadStudioKit(wrongName.dir, wrongName.lock, defaultRoles())).rejects.toThrow(
      /frontmatter name/,
    );
    const long = make({
      ...defaultSkills(),
      "ours/playtest-bot": { "SKILL.md": skillMd("playtest-bot", "d".repeat(301)) },
    });
    await expect(loadStudioKit(long.dir, long.lock, defaultRoles())).rejects.toThrow(/description/);
  });

  it("refuses a core text over 60 KiB for any engine", async () => {
    const big = make({
      ...defaultSkills(),
      "ours/game-template-three": {
        "SKILL.md": skillMd("game-template-three", "Three.", "x".repeat(61 * 1024)),
      },
    });
    await expect(loadStudioKit(big.dir, big.lock, defaultRoles())).rejects.toThrow(
      /coder \(three\): core skills are \d+ bytes/,
    );
  });

  it("verifies the real vendored skills against the real lock", async () => {
    const dir = path.join(repo, "studio-kit");
    const lock: unknown = JSON.parse(readFileSync(path.join(dir, "skills-lock.json"), "utf8"));
    const roles = {
      v: 1,
      roles: {
        coder: {
          byEngine: {
            phaser: { onDemand: ["phaser/*"] },
            pixi: { onDemand: ["pixijs"] },
            three: { onDemand: ["three", "three-core/*"] },
          },
        },
      },
    };
    const kit = await loadStudioKit(dir, lock, roles);
    const phaser = kit.forRole("coder", { engine: "phaser" }).list();
    expect(phaser.length).toBeGreaterThan(20);
    for (const s of phaser) expect(s.description.length).toBeLessThanOrEqual(300);
    const three = kit.forRole("coder", { engine: "three" });
    expect(three.read("three").text).toMatch(/^three SKILL\.md \(\d+ lines\), lines 1–/);
    // It hashes every vendored file (~1.2 s alone); under a full parallel `check` the default 5 s is not enough.
  }, 30_000);
});

describe("KitView.read", () => {
  it("reads SKILL.md by default and a reference file by name; refuses what the role can't see", async () => {
    const k = make();
    const view = (await loadStudioKit(k.dir, k.lock, defaultRoles())).forRole("coder", {
      engine: "phaser",
    });
    expect(view.read("ours/sandbox-rules").text).toContain("Never use the network.");
    const ref = view.read("ours/sandbox-rules", "references/limits.md");
    expect(ref.text).toBe(
      "ours/sandbox-rules references/limits.md (3 lines), lines 1–3:\n# Limits\n\nline two",
    );
    expect(ref.nextLine).toBeUndefined();
    expect(() => view.read("ours/playtest-bot")).toThrow(KitRequestError);
    expect(() => view.read("ours/sandbox-rules", "../../etc/passwd")).toThrow(/has no file/);
    expect(() => view.read("ours/sandbox-rules", undefined, 99)).toThrow(/past the end/);
  });

  it("pages under 24 KiB and hard-wraps a line over 20 KiB, marked", async () => {
    const lines = Array.from({ length: 400 }, (_, i) => `line ${i + 1} ${"y".repeat(150)}`);
    const giant = "g".repeat(50 * 1024);
    const k = make({
      ...defaultSkills(),
      "ours/world-sdk": {
        "SKILL.md": skillMd("world-sdk", "World SDK."),
        "references/big.md": `${lines.join("\n")}\n${giant}\nend\n`,
      },
    });
    const view = (await loadStudioKit(k.dir, k.lock, defaultRoles())).forRole("coder");
    let from: number | undefined = 1;
    let pages = 0;
    const seen: string[] = [];
    while (from !== undefined) {
      const p = view.read("ours/world-sdk", "references/big.md", from);
      expect(bytes(p.text)).toBeLessThanOrEqual(KIT_PAGE_BYTES);
      seen.push(p.text);
      from = p.nextLine;
      pages++;
      expect(pages).toBeLessThan(20);
    }
    const all = seen.join("\n");
    expect(all).toContain("line 400 ");
    expect(all).toContain("[line continues on the next line]");
    expect(all).toContain("\nend");
    // the giant line became three display lines, none over the wrap size plus its marker
    const gLines = all.split("\n").filter((l) => l.startsWith("ggg"));
    expect(gLines).toHaveLength(3);
    for (const l of gLines) expect(bytes(l)).toBeLessThanOrEqual(KIT_WRAP_BYTES + 64);
  });
});
