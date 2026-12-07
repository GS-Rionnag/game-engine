/// <reference path="./md-raw.d.ts" />
/**
 * The role prompts (R1, A10). Each `stages/bots/<role>.md` is imported with `?raw`, so its text is bundled into the
 * engine host (a packaged app has no repo to read prompts from); Vite and Vitest both support it. `PROMPT_TEXTS` is
 * keyed by the catalogue's prompt file name, which is what `promptPins` hashes. RK1 replaces the placeholder texts.
 */
import type { MakerBotType } from "@ce/contracts";
import archivist from "./archivist.md?raw";
import artist from "./artist.md?raw";
import builder from "./builder.md?raw";
import { type Catalogue, entryOf, resolveRun } from "./catalogue";
import coder from "./coder.md?raw";
import critic from "./critic.md?raw";
import criticCross from "./critic-cross.md?raw";
import criticJudge from "./critic-judge.md?raw";
import criticVote from "./critic-vote.md?raw";
import designer from "./designer.md?raw";
import director from "./director.md?raw";
import inspector from "./inspector.md?raw";
import scribe from "./scribe.md?raw";
import sound from "./sound.md?raw";
import tester from "./tester.md?raw";

/** Every shipped prompt, by its file name under `stages/bots/`. */
export const PROMPT_TEXTS: Readonly<Record<string, string>> = Object.freeze({
  "archivist.md": archivist,
  "artist.md": artist,
  "builder.md": builder,
  "coder.md": coder,
  "critic.md": critic,
  "critic-cross.md": criticCross,
  "critic-judge.md": criticJudge,
  "critic-vote.md": criticVote,
  "designer.md": designer,
  "director.md": director,
  "inspector.md": inspector,
  "scribe.md": scribe,
  "sound.md": sound,
  "tester.md": tester,
});

/** A role's prompt text (a variant's, when given). Throws for a type, variant or file with no prompt. */
export interface PromptSource {
  get(type: MakerBotType | "director", variant?: string): string;
}

/** The prompts the catalogue names, from `texts` (default: the shipped ones). */
export function createPromptSource(
  catalogue: Catalogue,
  texts: Readonly<Record<string, string>> = PROMPT_TEXTS,
): PromptSource {
  return {
    get(type, variant) {
      const file = resolveRun(entryOf(catalogue, type), variant).prompt;
      const text = Object.hasOwn(texts, file) ? texts[file] : undefined;
      if (text === undefined) throw new Error(`no prompt text for ${file} (${type})`);
      return text;
    },
  };
}
