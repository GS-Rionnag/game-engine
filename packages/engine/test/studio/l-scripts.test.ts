/**
 * Z: the L live-build scripts (`tools/studio/l*.json`, R/Q plan H46) parse as `StudioMakeScript`s, run on a synthetic
 * world from the dev CLI's default worlds folder and the `~/.claude_work` account under the owner's $12 hard cap, and
 * every scripted enum answer is an option of the engine's card for that topic (the engine answer is always there).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildEnumCard, type CardContext, EnumTopic } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { StudioMakeScript } from "../../src/studio";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const SCRIPTS = ["l1", "l1b", "l2"] as const;
/** `npm run studio:make`'s default `CE_STUDIO_CLI_WORLDS` (apps/desktop/package.json). */
const WORLDS = join(REPO, "packages/engine/test/fixtures");
const CTX: CardContext = {
  codexSignedIn: false,
  aiAudioKeySet: false,
  characters: [],
  featuredCandidates: ["somewhere"],
};

describe("L scripts (H46)", () => {
  for (const name of SCRIPTS) {
    it(`${name}.json is a valid synthetic-world script under the $12 cap`, () => {
      const raw: unknown = JSON.parse(
        readFileSync(join(REPO, "tools/studio", `${name}.json`), "utf8"),
      );
      const s = StudioMakeScript.parse(raw);
      expect(s.hardCapUsd).toBe(12);
      expect(s.account.configDir).toBe("~/.claude_work");
      expect(s.criticPanel ?? "quick").toBe("quick");
      expect(existsSync(join(WORLDS, s.worldId, "data"))).toBe(true);
      expect(s.out).toBe(`out/${name}.events.jsonl`);
      expect(s.answers.some((a) => a.topic === "engine")).toBe(true);
      for (const a of s.answers) {
        const topic = EnumTopic.safeParse(a.topic);
        if (!topic.success || a.answer.kind !== "options") continue;
        const values = buildEnumCard(topic.data, CTX).options.map((o) => o.value);
        for (const v of a.answer.values) expect(values, `${name}: ${a.topic}`).toContain(v);
      }
    });
  }
});
