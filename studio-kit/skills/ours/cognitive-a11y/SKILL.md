---
name: cognitive-a11y
description: "Plain-language and cognitive accessibility rules for game text: short clear sentences, consistent terms, one instruction at a time, no time-pressured reading, persistent goals, and kind error messages."
---

# Cognitive accessibility for game text

Written for the Scribe (and used by critics). Good text is easy to read for everyone, including people with dyslexia,
attention or memory differences, anxiety, or a second language. These rules shape wording and pacing; they never change
the facts the world supports.

## Wording

- One idea per sentence, about 15 words or fewer. Prefer common words ("use", not "utilise").
- Put the action first: "Press Space to jump", not "To perform a jump, the Space key should be pressed".
- Say what to do, not only what is wrong: "No keys left. Find a key to open the door."
- Use the same word for the same thing everywhere. Do not rename a thing for variety.
- Avoid idioms, sarcasm, puns that carry instructions, and double negatives. Humour is fine when the instruction is plain.
- Spell out abbreviations once. Write numbers as numerals for quantities ("3 coins").
- Use sentence case. Avoid ALL CAPS paragraphs and long italic or underlined runs; a short heading in capitals is fine.
- Keep lists to 3 to 5 items.

## Structure

- Introduce one new idea at a time, in the place it is needed, and let the player try it before adding another.
- Keep the goal visible: a one-line objective on screen ("Find 3 coins: 1 / 3"), updated as it changes.
- Give a recap after a break or a lose screen: what the goal is, what the controls are.
- Give feedback for every action in words or a cue (and never rely on sound or colour alone).
- Controls reminder: show the two or three keys that matter at the moment, not the whole list.

## Pacing and pressure

- Never force reading under time pressure. Text that must be read to proceed waits for the player; it does not vanish on a
  timer. If a line is on a timer, keep it on screen at least 120 frames plus 5 per character beyond 24, and repeat it.
- Do not interrupt a hard moment with a long text box.
- Let the player re-read: instructions can be shown again (a help action or a repeating hint after idle time).
- Calm failure messages. "Not this time. Try again?" beats "You failed". No blame, no shaming, no fake urgency.

## Layout of text on screen

- Left-aligned, at least a 16 px base size, with a clear contrast (at least 4.5:1). Short lines of 30 to 60 characters.
- Keep text away from busy backgrounds; ask the Artist for a plain panel behind text if needed.
- Do not put text in a place that moves or flashes.

## Check yourself

Rewrite examples (generic):

| Hard | Plain |
|---|---|
| "Utilise the directional keys to traverse the terrain." | "Use the arrow keys to move." |
| "Your attempt was unsuccessful due to insufficient vitality." | "You ran out of health. Try again?" |
| "Do not fail to avoid the hazards." | "Stay away from the red spikes." |
| "OBJECTIVES: COLLECT ALL ITEMS BEFORE TIME EXPIRES" | "Collect all 5 items before the timer ends." |

Before you finish: read each line aloud. If you have to re-read it, shorten it. Every instruction has a verb; every name
is used consistently; nothing important depends on tone alone.
