---
name: dialogue-data
description: "Dialogue as plain data: node graphs with speakers, choices and flag conditions that a coder's small runner plays, with rules for size, reachability, no dead ends and names from ce.world."
---

# Dialogue data

For games with conversations, signs, barks or a story told in lines. The Scribe writes the **data** in `src/text/**`; a coder
writes the small **runner** in the sim. Read `ours/in-character-lines` first for voice, names and canon rules.

## Principles

- Dialogue is JSON-like data, not code. No functions in the nodes, no `eval`, no expressions in strings.
- The runner keeps only **state**: the current node id, a few flags and a counter, all in the sim store. The text itself
  stays in the data module and is looked up by id.
- Speakers are world slugs; show their name with `ce.world.name(slug)`. `"narrator"` and `"you"` are allowed non-world speakers.
- The data is checked by the Inspector like any text: every line must be supported by the world's canon.

## Format

```ts
import type { WorldSlug } from "../ce";

export type Speaker = WorldSlug | "narrator" | "you";

export type Cond = { flag: string; is: boolean } | { count: string; atLeast: number };

export type Choice = { text: string; next: string; set?: string; if?: Cond };

export type Node = {
  id: string;
  speaker: Speaker;
  text: string;            // one to two sentences, at most 140 characters
  next?: string;           // a single follow-on node (no choices)
  choices?: Choice[];      // 2 to 3 choices; mutually exclusive with `next`
  end?: true;              // the conversation ends here
};

export type Conversation = { id: string; start: string; nodes: Node[] };
```

Barks (one-liners fired by events) are a flat table: `{ event: string; lines: string[] }[]`. Pick a bark with the sim RNG in
`update` (`ctx.rng.pick(lines)`), store the chosen index, and draw it from the store; never pick in the view.

## Rules for the data

1. Every `next` and every `choice.next` names an existing node id. Every node is reachable from `start`.
2. **No dead ends.** Every path ends at a node with `end: true`, and a player can always leave the conversation.
3. At most three choices; choice text up to 40 characters; a choice reads as something the player says or does.
4. A node with `choices` has no `next`; a node without either has `end: true`.
5. Flags set by a choice (`set: "metGuide"`) are lowercase camelCase names; conditions only test flags and counters.
6. Keep conversations short: 3 to 12 nodes each. One screen of reading is about two nodes.
7. Choices must matter to the game or to the tone; do not offer three ways to say yes.
8. A conversation that gates the win (a clue, a key) must be repeatable, so a player who skipped it can return.

## Runner notes (for the coder; put them in the module `purpose`)

- State: `{ convo: string | null; node: string | null; flags: Record<string, boolean>; counters: Record<string, number> }`.
- Input: a `confirm` action advances a node with no choices; `up` and `down` move a highlighted choice; `confirm` picks it.
  Use `pressed`, not `isDown`. Pointer clicks arrive only as button actions, never as positions.
- Draw the current node's speaker name and text through the HUD (text drawn on canvas or engine text reaches the text log).
- Pause the world while a conversation is open, or the player is hurt while reading.

## Self-check

- Walk every conversation from `start` along every choice; each path reaches an `end`.
- All node ids are unique within a conversation; all flags that are tested are set somewhere.
- No name is typed as a literal: speakers by slug, mentions by `ce.world.name(slug)`.
- Lines fit the sizes above, and `build_check` is clean.
