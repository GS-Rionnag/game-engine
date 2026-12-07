// The starter template's controls, as the engine writes them into game.json (actions the shared sim reads).
import type { ActionMap } from "@ce/contracts";

export const STARTER_CONTROLS: ActionMap = {
  pointer: false,
  actions: [
    { id: "left", label: "Left", keys: ["ArrowLeft"] },
    { id: "right", label: "Right", keys: ["ArrowRight"] },
    { id: "up", label: "Up", keys: ["ArrowUp"] },
    { id: "down", label: "Down", keys: ["ArrowDown"] },
  ],
};
