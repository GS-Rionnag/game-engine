import type { Panel, UiMode } from "./input";

export interface HudChip {
  key: "C" | "A";
  label: "Notebook" | "Accuse";
  panel: Panel;
  /** Clues found; only on the notebook, only once there is one. */
  count?: number;
  /** Its panel is the one open. */
  active: boolean;
  /** Something else (dialogue, ending) owns the keyboard, so the chip steps back. */
  dimmed: boolean;
}

/** The two HUD chips, as the mockup draws them: "C Notebook n" and "A Accuse". */
export function hudChips({ clueCount, mode }: { clueCount: number; mode: UiMode }): HudChip[] {
  const dimmed = mode === "dialogue" || mode === "ended";
  const notebook: HudChip = {
    key: "C",
    label: "Notebook",
    panel: "notebook",
    active: mode === "notebook",
    dimmed,
  };
  if (clueCount > 0) notebook.count = clueCount;
  return [
    notebook,
    { key: "A", label: "Accuse", panel: "accuse", active: mode === "accuse", dimmed },
  ];
}
