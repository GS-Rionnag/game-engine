# design.md layout

`design.md` is prose for the other bots; the machine-readable twin is `meta`. Keep both consistent. Keep every line short (a
single very long line cannot be read whole with `fs_read`) and the file under about 250 lines. Use these headings.

```md
# <Game title>

## Pitch
One or two sentences from the brief. Tone words from the brief.

## Core-loop contract
The player does <verb> to achieve <objective> while <pressure>.
They win when <condition>. They lose when <condition>.

## Controls
| Action id | Label | Keys | Notes |
|---|---|---|---|
| left | Move left | ArrowLeft, KeyA | |
| jump | Jump | Space, ArrowUp | edge-triggered |

## World and cast
- Player: <slug or "a new character"> (name via ce.world; never typed)
- Featured: <slug>, <slug> (one line each: what they do in the game)
- Places or props taken from the world: <slug> ...

## Rules and numbers
Every number a coder needs, with units per second and per tick (divide by 60 for a tick).
| Name | Value | Used by |
|---|---|---|
| gravity | 1800 u/s^2 (0.5 u/tick^2) | sim |

## Entities
| id | type | size | behaviour | in hud? |
|---|---|---|---|---|

## Levels
| id | summary | new idea | par time |
|---|---|---|---|

## Win and lose
Exactly what the winCheck and loseCheck test, as store fields. What the screen shows at each.

## Modules
One row per meta module: id, owner, paths, what it exports, who imports it, dependsOn.

## Art direction (code-drawn unless the brief says otherwise)
Palette (5 to 8 hex colours), shapes per entity, motion notes, what must read at a glance.

## Sound cues
Cue name, trigger (store change or event), feel (rising, low thud, bright chime), length.

## Text needs
Title, HUD labels, win and lose lines, hints, any dialogue (speaker slug and purpose).

## Tester notes
The intended route in one sentence; the first hazard; what looks stuck but is not; what "won" looks like.

## Cut list
Things the brief hinted at that were left out, so nobody adds them back.
```

## Writing rules

- One owner per fact. A number lives once, in "Rules and numbers"; other sections point to it.
- Say what the player sees, not how it is coded. Coders choose the code; you choose the rules.
- Hazards: give the next-change frame as an absolute frame in the store, and the telegraph length in frames.
- Names of world characters, places and things appear as slugs in this file and as `ce.world.name(slug)` in code.
- If the brief changes and the engine re-approves it, update this file first, then `meta`.
