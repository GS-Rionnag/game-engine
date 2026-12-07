/** A studio kit written to a temp folder, with a lock that matches it (R1 kit tests). */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const skillMd = (name: string, description: string, body = "Body."): string =>
  `---\nname: ${name}\ndescription: "${description}"\n---\n\n# ${name}\n\n${body}\n`;

const sha = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

/** The default fixture skills: ours (core and on demand), an engine template per engine, and a vendored family. */
export function defaultSkills(): Record<string, Record<string, string>> {
  const ours = (name: string, body?: string) => ({
    "SKILL.md": skillMd(name, `Our ${name} skill.`, body),
  });
  return {
    "ours/sandbox-rules": {
      ...ours("sandbox-rules", "Never use the network."),
      "references/limits.md": "# Limits\n\nline two\n",
    },
    "ours/tester-api": ours("tester-api"),
    "ours/world-sdk": ours("world-sdk"),
    "ours/playtest-bot": ours("playtest-bot"),
    "ours/persona-newcomer": ours("persona-newcomer"),
    "ours/game-template-phaser": ours("game-template-phaser"),
    "ours/game-template-canvas": ours("game-template-canvas"),
    "ours/game-template-pixi": ours("game-template-pixi"),
    "ours/game-template-three": ours("game-template-three"),
    "phaser/tweens": { "SKILL.md": skillMd("tweens", "Tweens in Phaser.") },
    "phaser/scenes": { "SKILL.md": skillMd("scenes", "Scenes in Phaser.") },
  };
}

export const defaultRoles = () => ({
  v: 1,
  roles: {
    coder: {
      core: ["ours/sandbox-rules", "ours/tester-api", "ours/game-template-{engine}"],
      onDemand: ["ours/world-sdk", "ours/sandbox-rules"],
      byEngine: { phaser: { onDemand: ["phaser/*"] }, canvas: {} },
    },
    tester: { core: ["ours/playtest-bot"], onDemand: ["ours/tester-api"] },
    critic: {
      core: ["ours/playtest-bot"],
      byPersona: { newcomer: { core: ["ours/persona-newcomer"] } },
    },
  },
});

export interface FixtureKit {
  dir: string;
  lock: {
    lockfileVersion: number;
    skills: Record<string, { files: Record<string, { sha256: string }> }>;
  };
  /** Writes (or overwrites) a file under `skills/` without touching the lock. */
  put(rel: string, text: string): void;
  cleanup(): void;
}

/** Writes `skills` (id → file → text) under a temp `skills/` folder and returns a lock matching them. */
export function fixtureKit(skills = defaultSkills()): FixtureKit {
  const dir = mkdtempSync(path.join(tmpdir(), "ce-kit-"));
  const put = (rel: string, text: string) => {
    const full = path.join(dir, "skills", ...rel.split("/"));
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  };
  const lock: FixtureKit["lock"] = { lockfileVersion: 1, skills: {} };
  for (const [id, files] of Object.entries(skills)) {
    const entry: Record<string, { sha256: string }> = {};
    for (const [f, text] of Object.entries(files)) {
      put(`${id}/${f}`, text);
      entry[f] = { sha256: sha(text) };
    }
    lock.skills[`skills/${id}`] = { files: entry };
  }
  return { dir, lock, put, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
