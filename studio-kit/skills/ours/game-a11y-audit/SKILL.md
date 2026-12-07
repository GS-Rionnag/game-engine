---
name: game-a11y-audit
description: "Accessibility audit for web games the bots can check: keyboard-only play, remappable and low-effort controls, contrast and text size, colour-independent cues, flashing and motion, captions for sound, and pause and difficulty options."
---

# Game accessibility audit

Used by critics (especially the accessibility persona) and by makers who want to avoid findings. It is grounded in widely
shared game accessibility practice, written for what a bot can observe in this studio: state text, screenshots, text
bounds, and the project's source. List only problems you can show.

## What you can and cannot check

You can see: the controls list, drawn text and its position, screenshots, how the game responds to actions, and the source
files if your tools include `fs_read`. You cannot hear, and you cannot test a screen reader or real eyesight. Say what you
could not test.

## Checks

### Input and controls
- **Keyboard only:** the whole game, including starting, retrying and menus, can be done with actions from the game's
  controls. No step needs a pointer position (the kit exposes only action presses).
- **Rebinding:** the studio fixes the keys per game. Check instead that the labels match what each action does, that there
  are at least two schemes where the brief asks for them, and that no action needs more than two keys at once.
- **Low effort:** no required rapid mashing, no required holding for long. If a hold is needed, a toggle or a shorter
  hold exists. Timing windows are forgiving (coyote and buffer frames for jump games).
- **Simultaneous inputs:** at most two actions at a time for the main verb.
- **Restart and pause:** a restart action exists, takes one input, and loses no more than the current attempt.

### Vision
- **Contrast:** text against its background at least 4.5:1; important gameplay objects against the background at least 3:1.
  Judge from screenshots (`game_look`) and the palette in the art module.
- **Not by colour alone:** every state conveyed by colour also differs by shape, icon, pattern or text (team, hazard,
  collectible, health).
- **Text size:** body text at least 16 px at the base viewport and at most 60 characters per line; no text smaller than
  12 px. Use text bounds from the state: tiny `h` values or `clipped: true` are findings.
- **Clutter:** no text over busy art without a plain panel.

### Motion and flashing
- No more than three flashes in any one second, and no large high-contrast flashing areas.
- Screen shake, flashes and camera sway are small and short, and never carry required information.
- No motion that cannot be avoided in a first-person 3D game (head bob, strong field-of-view changes) without a way to
  turn it off.

### Sound
- **Nothing essential by sound alone:** every sound cue that matters (a warning, a pickup, a win) has a visual or text twin.
  Sound is cosmetic and may be muted, so test builds are silent; check the source for the visual twin.
- Volume peaks are modest; no sudden very loud sound.

### Time and pressure
- Required reading has no timer, or the text stays long enough (see `ours/cognitive-a11y`).
- Timed sections are generous or optional; difficulty has more than one setting where the brief allows.
- Hazards telegraph at least half a second before they hurt.

### Cognition
- The goal is visible on screen. Instructions are short and use the same words for the same things.
- No required memory of something shown only once.

## How to report

One finding per problem, category `accessibility` (use `readability` for text that is hard to read, `controls` for input
problems). Evidence: a `shot` or `region` of the issue, a `text` entry for a text problem, a `state-diff` for a response
problem, or a `file` and line for a missing alternative. Keep `claim` factual and measurable ("The hint text is 11 px high",
not "the text is small"). Severity guide: `major` when a player cannot play or read something essential; `minor` for
discomfort; `nit` for polish.

Do not invent standards. If you are unsure whether a rule applies to this game, say what you saw and keep it `minor`.
