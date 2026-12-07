/**
 * RK1 (R/Q plan D35, §4): the shipped role prompts. Each prompt names only the tools its run is granted, says nothing
 * that points a bot at the network, stays within the size caps, and describes only the stdin sections the executor
 * really writes. Checked for every catalogue run, variants included, so a new prompt or tool grant is covered too.
 */
import { BotType } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import { buildStdin, sectionHeader } from "../../src/executor/stdin";
import { ROLE_TOOLS } from "../../src/mcp/registry";
import {
  type BotEntry,
  type BotRun,
  loadCatalogue,
  promptFiles,
  resolveRun,
} from "../../src/stages/bots/catalogue";
import { PROMPT_TEXTS } from "../../src/stages/bots/prompts";
import { makeOrder } from "../burrow/helpers";

const cat = loadCatalogue();

/** The play tools Q1 grants the tester and the critic (R/Q plan A11, C25). Listed here so the prompts can be written
 * before the grant lands; once `ROLE_TOOLS` has them the union changes nothing. */
const PLAY_TOOLS = [
  "game_act",
  "game_sequence",
  "game_wait",
  "game_rewind",
  "game_reset",
  "game_look",
  "game_investigate",
] as const;
const PLAYERS: ReadonlySet<string> = new Set(["tester", "critic"]);

/** Every tool name a prompt could mean: all role grants plus the play tools. */
const KNOWN_TOOLS: ReadonlySet<string> = new Set([
  ...Object.values(ROLE_TOOLS).flat(),
  ...PLAY_TOOLS,
]);

/** Anything shaped like one of our tool names (`fs_read`, `kit_list`, `game_act`, …), known or invented. */
const TOOL_LIKE =
  /\b(?:fs|kit|world|game|build|strings|play|image|audio|sfx|assets?)_[a-z][a-z_]*\b/g;

/** Names of the CLI's own tools: every run has none of them (`--tools ""`), so no prompt may mention one. */
const CLI_TOOLS =
  /\b(?:Bash|WebFetch|WebSearch|TodoWrite|ToolSearch|NotebookEdit|Glob|Grep|SlashCommand)\b|mcp__/;

/**
 * Words that point a bot at the network. The sound source value `internet` may appear only as that machine value in
 * backticks (the brief can list it); every other use is refused.
 */
const NETWORK_WORDS: readonly RegExp[] = [
  /https?:\/\//i,
  /\bhttps?\b/i,
  /\bwww\./i,
  /\bcdn\b/i,
  /\bnpx\b/i,
  /\bnpm\b/i,
  /\bcurl\b/i,
  /\bwget\b/i,
  /\bdownload/i,
  /\bfetch/i,
  /\bweb ?(?:search|fetch|site|page)s?\b/i,
  /\bonline\b/i,
  /\burls?\b/i,
  /\bbrowse/i,
  /\bnetwork/i,
  /\binternet\b/i,
];

/** Size caps (plan D35: each prompt ≤ ~250 lines). Lines stay short so a reviewer can read them. */
const CAPS = { lines: 250, lineChars: 200, bytes: 20 * 1024 } as const;

/** Every run of every catalogue entry: the default run and each variant, with the tools it is granted. */
interface PromptRun {
  label: string;
  file: string;
  allowed: ReadonlySet<string>;
}

function runsOf(entry: BotEntry): { label: string; run: BotRun }[] {
  return [
    { label: entry.type, run: resolveRun(entry) },
    ...Object.keys(entry.variants ?? {}).map((v) => ({
      label: `${entry.type}:${v}`,
      run: resolveRun(entry, v),
    })),
  ];
}

const RUNS: PromptRun[] = BotType.options.flatMap((type) => {
  const entry = cat[type];
  if (entry === undefined) return [];
  return runsOf(entry).map(({ label, run }) => {
    const granted =
      type === "director" || run.mcp.length === 0
        ? []
        : [...ROLE_TOOLS[type], ...(PLAYERS.has(type) ? PLAY_TOOLS : [])];
    return { label, file: run.prompt, allowed: new Set(granted) };
  });
});

const textOf = (file: string): string => {
  const t = PROMPT_TEXTS[file];
  if (t === undefined) throw new Error(`no prompt text for ${file}`);
  return t;
};

/** The section names `buildStdin` writes when every input is present, in order. */
function stdinSections(): string[] {
  const text = buildStdin({
    order: makeOrder({ botType: "coder", spec: { id: "o-1", to: "coder-1", task: "t" } }),
    module: { id: "sim", owner: "coder", paths: ["src/game/**"], purpose: "p", dependsOn: [] },
    brief: "# Brief",
    design: "{}",
    cards: [{ slug: "a-b", name: "A", type: "character", summary: "s" }],
    mail: [{ from: "coder-2", text: "hi", provenance: "say", seq: 1 }],
    retry: { issues: ["x"], staged: [] },
  });
  return [...text.matchAll(/^=== ([A-Z]+) ===$/gm)].map((m) => m[1] ?? "");
}

/** The `## Your input` block of a prompt (up to the next `## ` heading). */
function inputBlock(text: string): string {
  const start = text.indexOf("## Your input");
  if (start < 0) return "";
  const next = text.indexOf("\n## ", start + 1);
  return text.slice(start, next < 0 ? undefined : next);
}

describe("role prompts", () => {
  it("covers every prompt file the catalogue names, and only those", () => {
    const named = new Set(
      BotType.options.flatMap((t) => {
        const e = cat[t];
        return e === undefined ? [] : promptFiles(e);
      }),
    );
    expect([...named].sort()).toEqual(Object.keys(PROMPT_TEXTS).sort());
  });

  it.each(RUNS)("$label: is a real prompt, not the placeholder", ({ file }) => {
    const text = textOf(file);
    expect(text).not.toMatch(/placeholder: RK1/i);
    expect(text.startsWith("# ")).toBe(true);
  });

  it.each(RUNS)("$label: names only the tools its run is granted", ({ file, allowed }) => {
    const text = textOf(file);
    const named = new Set([...text.matchAll(TOOL_LIKE)].map((m) => m[0]));
    for (const tool of named) {
      expect(KNOWN_TOOLS.has(tool), `${file} names an unknown tool ${tool}`).toBe(true);
      expect(allowed.has(tool), `${file} names ${tool}, which its run is not granted`).toBe(true);
    }
    expect(text, `${file} names a CLI tool`).not.toMatch(CLI_TOOLS);
  });

  it.each(RUNS)("$label: a run with tools names at least one of them", ({ file, allowed }) => {
    if (allowed.size === 0) return;
    const named = [...textOf(file).matchAll(TOOL_LIKE)].map((m) => m[0]);
    expect(named.some((t) => allowed.has(t))).toBe(true);
  });

  it.each(RUNS)("$label: has no network words", ({ file }) => {
    const text = textOf(file).replaceAll("`internet`", "`sound-source-value`");
    for (const word of NETWORK_WORDS) {
      expect(text, `${file} matches ${word}`).not.toMatch(word);
    }
  });

  it.each(RUNS)("$label: stays within the size caps", ({ file }) => {
    const text = textOf(file);
    const lines = text.split("\n");
    expect(lines.length).toBeLessThanOrEqual(CAPS.lines);
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(CAPS.bytes);
    for (const [i, line] of lines.entries()) {
      expect(line.length, `${file}:${i + 1}`).toBeLessThanOrEqual(CAPS.lineChars);
    }
    expect(text.includes("\r")).toBe(false);
  });

  it("describes only the stdin sections the executor writes", () => {
    const sections = stdinSections();
    expect(sections).toEqual(["ORDER", "MODULE", "BRIEF", "DESIGN", "WORLD", "MAIL", "RETRY"]);
    const known = new Set(sections);
    for (const { label, file } of RUNS) {
      if (label === "director") continue;
      const block = inputBlock(textOf(file));
      expect(block, `${file} has a "## Your input" section`).not.toBe("");
      expect(block).toContain(sectionHeader("NAME"));
      const named = [...block.matchAll(/`([A-Z]{3,})`/g)].map((m) => m[1] ?? "");
      expect(named.length, file).toBeGreaterThan(0);
      for (const s of named) expect(known.has(s), `${file} describes a section ${s}`).toBe(true);
      expect(named, `${file} describes the ORDER section`).toContain("ORDER");
    }
  });

  it("tells the Director about its ledger, delta and static prefix", () => {
    const text = textOf("director.md");
    for (const h of ["# LEDGER", "# DELTA", "# RULES", "# WORLD"]) expect(text).toContain(h);
  });
});
