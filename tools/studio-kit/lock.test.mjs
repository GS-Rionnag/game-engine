// The studio kit must match its lock and its role map: a changed byte, an unlisted file, a bad skill or a role that
// names a missing skill fails here. The synthetic kits show each gate fires; the last test runs the real kit.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { verifyStudioKit } from "./verify.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SKILL = (name, extra = "") =>
  `---\nname: ${name}\ndescription: "A tiny test skill."\n---\n\n# ${name}\n${extra}`;

/** A kit with one of our skills (`ours/tiny`), a lock that matches it, and a role map that names it. */
function kit({ skill = SKILL("tiny"), roles } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ce-studio-kit-"));
  dirs.push(dir);
  mkdirSync(join(dir, "skills", "ours", "tiny"), { recursive: true });
  writeFileSync(join(dir, "skills", "ours", "tiny", "SKILL.md"), skill);
  const lock = {
    lockfileVersion: 1,
    licenses: {},
    skills: {
      "skills/ours/tiny": {
        source: { type: "ours" },
        files: { "SKILL.md": { sha256: sha256(SKILL("tiny")) } },
      },
    },
  };
  writeFileSync(join(dir, "skills-lock.json"), JSON.stringify(lock));
  writeFileSync(
    join(dir, "roles.json"),
    JSON.stringify(roles ?? { v: 1, roles: { sound: { core: ["ours/tiny"] } } }),
  );
  return dir;
}

describe("studio kit lock", () => {
  it("passes a consistent kit", () => {
    expect(verifyStudioKit(kit())).toEqual([]);
  });

  it("fails when a locked file's hash differs", () => {
    const problems = verifyStudioKit(kit({ skill: SKILL("tiny", "changed after locking\n") }));
    expect(problems).toContain("skills/ours/tiny/SKILL.md: sha256 does not match the lock");
  });

  it("fails on a file that is not in the lock", () => {
    const dir = kit();
    mkdirSync(join(dir, "skills", "ours", "tiny", "references"));
    writeFileSync(join(dir, "skills", "ours", "tiny", "references", "extra.md"), "extra\n");
    expect(verifyStudioKit(dir)).toContain("skills/ours/tiny/references/extra.md: not in the lock");
  });

  it("fails on a bad name, a long line and a role naming a missing skill", () => {
    const skill = SKILL("tiny", `${"x".repeat(201)}\n`).replace("name: tiny", "name: other");
    const dir = kit({ skill, roles: { v: 1, roles: { sound: { core: ["ours/missing"] } } } });
    const problems = verifyStudioKit(dir).join("\n");
    expect(problems).toContain('frontmatter name "other" must be "tiny"');
    expect(problems).toContain("outside a code block (max 200)");
    expect(problems).toContain('"ours/missing" is not a lock entry');
  });

  it("rejects unknown role tokens and roles", () => {
    const dir = kit({
      roles: { v: 1, roles: { sound: { core: ["ours/{kind}"] }, director: { core: [] } } },
    });
    const problems = verifyStudioKit(dir).join("\n");
    expect(problems).toContain("uses a token other than {engine}");
    expect(problems).toContain('"director" is not a studio role');
  });

  it("the real studio-kit matches its lock and its role map", () => {
    expect(verifyStudioKit(join(REPO, "studio-kit"))).toEqual([]);
  });
});
