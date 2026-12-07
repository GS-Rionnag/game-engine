// Every player-facing line of the game, in one place, so the Scribe and the Inspector can find and check them. Names
// of world characters, places and things come from `ce.world` (src/ce/world-data.ts), never typed here.
export const STRINGS = {
  title: "Box Goal",
  hint: "Move the box to the goal with the arrow keys",
  steps: "Steps",
  reached: "Goal reached!",
} as const;
