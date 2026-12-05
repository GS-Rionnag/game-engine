import type { DialogueView, EndingView } from "./model";

/** Everything the overlay needs to draw one frame of UI. Plain data, built from the game state. */
export interface OverlayModel {
  mode: "world" | "dialogue" | "notebook" | "accuse" | "ended";
  dialogue: DialogueView | null;
  notebook: string[];
  suspects: { characterId: string; name: string }[];
  selected: number;
  hint: string | null;
  ending: EndingView | null;
  clueCount: number;
  /** Which edge the dialogue box docks to: away from the player so it never hides them. */
  dock: "top" | "bottom";
}

export interface OverlayHandlers {
  choose(index: number): void;
  advance(): void;
  openPanel(panel: "notebook" | "accuse"): void;
  closePanel(): void;
  select(index: number): void;
  confirmAccuse(): void;
  restart(): void;
}

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
const FONT = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
const PANEL_BG = "rgba(14,14,22,0.92)";
const PANEL_BORDER = "1px solid rgba(255,255,255,0.14)";
const ACCENT = "#e8c547";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  css: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.style.cssText = css;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** A pressable control: scales down on press, never takes keyboard focus away from the game. */
function pressable(node: HTMLElement, onPress: () => void): void {
  node.style.cursor = "pointer";
  node.style.pointerEvents = "auto";
  node.style.transition = `transform 140ms ${EASE_OUT}, background-color 140ms ease`;
  node.addEventListener("mousedown", (e) => e.preventDefault());
  node.addEventListener("pointerdown", () => {
    node.style.transform = "scale(0.97)";
  });
  const release = () => {
    node.style.transform = "";
  };
  node.addEventListener("pointerup", release);
  node.addEventListener("pointerleave", release);
  node.addEventListener("click", onPress);
}

const kbd = (label: string) =>
  el(
    "span",
    `display:inline-block;min-width:1.4em;padding:0 0.35em;margin-right:0.5em;text-align:center;border-radius:4px;background:rgba(255,255,255,0.14);color:#fff;font-weight:600;font-size:0.85em;line-height:1.5`,
    label,
  );

export interface Overlay {
  /** The element to put over the canvas. */
  readonly root: HTMLElement;
  render(model: OverlayModel): void;
  toast(text: string): void;
  setFontSize(px: number): void;
  destroy(): void;
}

export function createOverlay(handlers: OverlayHandlers): Overlay {
  const root = el(
    "div",
    `position:absolute;inset:0;overflow:hidden;pointer-events:none;font-family:${FONT};color:#eee;font-size:14px;line-height:1.35`,
  );
  const chips = el("div", "position:absolute;top:0.6em;right:0.6em;display:flex;gap:0.4em");
  const toastHost = el(
    "div",
    "position:absolute;top:3.4em;left:0.6em;right:0.6em;pointer-events:none;display:flex;flex-direction:column;gap:0.4em;align-items:center",
  );
  // Thin, low-contrast scrollbars that match the dark panels (Firefox + Chromium).
  const scrollStyle = document.createElement("style");
  scrollStyle.textContent =
    ".ce-scroll{scrollbar-width:thin;scrollbar-color:rgba(255,255,255,0.22) transparent}" +
    ".ce-scroll::-webkit-scrollbar{width:8px;height:8px}" +
    ".ce-scroll::-webkit-scrollbar-track{background:transparent}" +
    ".ce-scroll::-webkit-scrollbar-thumb{background:rgba(255,255,255,0.22);border-radius:4px;border:2px solid transparent;background-clip:padding-box}" +
    ".ce-scroll::-webkit-scrollbar-thumb:hover{background:rgba(255,255,255,0.36);background-clip:padding-box}";
  root.append(scrollStyle);
  const hint = el(
    "div",
    `position:absolute;left:0.6em;bottom:0.6em;padding:0.3em 0.7em;border-radius:6px;background:${PANEL_BG};border:${PANEL_BORDER};font-size:0.9em;display:none`,
  );
  const dialogue = el("div", "position:absolute;left:0;right:0;bottom:0;padding:0.6em");
  const panel = el(
    "div",
    "position:absolute;inset:0;display:none;align-items:center;justify-content:center;padding:1em;background:rgba(0,0,0,0.45)",
  );
  root.append(chips, toastHost, hint, dialogue, panel);

  const notebookChip = el("div", chipCss(), "");
  notebookChip.append(kbd("C"), el("span", "", "Notebook"));
  const countBadge = el("span", `margin-left:0.5em;color:${ACCENT};font-weight:600`);
  notebookChip.append(countBadge);
  pressable(notebookChip, () => handlers.openPanel("notebook"));
  const accuseChip = el("div", chipCss());
  accuseChip.append(kbd("A"), el("span", "", "Accuse"));
  pressable(accuseChip, () => handlers.openPanel("accuse"));
  chips.append(notebookChip, accuseChip);

  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
  };

  function chipCss(): string {
    return `display:flex;align-items:center;padding:0.3em 0.7em;border-radius:6px;background:${PANEL_BG};border:${PANEL_BORDER};font-size:0.9em;user-select:none`;
  }

  function renderDialogue(d: DialogueView | null, dock: "top" | "bottom"): void {
    dialogue.style.top = dock === "top" ? "2.6em" : "";
    dialogue.style.bottom = dock === "bottom" ? "0" : "";
    dialogue.replaceChildren();
    dialogue.style.display = d ? "block" : "none";
    if (!d) return;
    const box = el(
      "div",
      `pointer-events:auto;padding:0.8em 1em;border-radius:10px;background:${PANEL_BG};border:${PANEL_BORDER}`,
    );
    box.append(
      el(
        "div",
        `color:${ACCENT};font-weight:700;letter-spacing:0.02em;margin-bottom:0.25em`,
        d.speaker,
      ),
      el("div", "font-size:1.05em;margin-bottom:0.2em", d.line),
    );
    if (d.choices.length === 0) {
      const next = el("div", "text-align:right;opacity:0.65;font-size:0.85em;margin-top:0.3em");
      next.append(kbd("Space"), el("span", "", "Continue"));
      pressable(next, handlers.advance);
      box.append(next);
    } else {
      const list = el("div", "display:flex;flex-direction:column;gap:0.25em;margin-top:0.5em");
      d.choices.forEach((text, i) => {
        const row = el(
          "div",
          "padding:0.3em 0.5em;border-radius:6px;background:rgba(255,255,255,0.07)",
        );
        row.append(kbd(String(i + 1)), el("span", "", text));
        pressable(row, () => handlers.choose(i));
        row.addEventListener("pointerenter", () => {
          row.style.backgroundColor = "rgba(255,255,255,0.16)";
        });
        row.addEventListener("pointerleave", () => {
          row.style.backgroundColor = "rgba(255,255,255,0.07)";
        });
        list.append(row);
      });
      box.append(list);
    }
    dialogue.append(box);
  }

  function renderPanel(m: OverlayModel): void {
    panel.replaceChildren();
    const open = m.mode === "notebook" || m.mode === "accuse" || m.mode === "ended";
    panel.style.display = open ? "flex" : "none";
    panel.style.pointerEvents = open ? "auto" : "none";
    if (!open) return;
    const card = el(
      "div",
      `pointer-events:auto;box-sizing:border-box;width:100%;max-width:26em;max-height:100%;overflow:auto;padding:1em 1.1em;border-radius:12px;background:${PANEL_BG};border:${PANEL_BORDER}`,
    );
    card.className = "ce-scroll";
    if (m.mode === "notebook") {
      card.append(
        el("div", `color:${ACCENT};font-weight:700;margin-bottom:0.5em`, "Clue notebook"),
      );
      if (m.notebook.length === 0) {
        card.append(el("div", "opacity:0.65", "Nothing yet. Talk to people and inspect things."));
      }
      m.notebook.forEach((text, i) => {
        const row = el(
          "div",
          "display:flex;gap:0.6em;padding:0.35em 0;border-top:1px solid rgba(255,255,255,0.08)",
        );
        row.append(
          el("span", `color:${ACCENT};font-weight:700`, String(i + 1)),
          el("span", "min-width:0;overflow-wrap:anywhere", text),
        );
        card.append(row);
      });
      const close = el("div", "margin-top:0.8em;text-align:right;opacity:0.7;font-size:0.85em");
      close.append(kbd("Esc"), el("span", "", "Close"));
      pressable(close, handlers.closePanel);
      card.append(close);
    } else if (m.mode === "accuse") {
      card.append(el("div", `color:${ACCENT};font-weight:700;margin-bottom:0.2em`, "Who did it?"));
      card.append(
        el(
          "div",
          "opacity:0.65;font-size:0.85em;margin-bottom:0.6em",
          "A wrong accusation ends the case.",
        ),
      );
      m.suspects.forEach((s, i) => {
        const on = i === m.selected;
        const row = el(
          "div",
          `padding:0.4em 0.6em;margin-bottom:0.25em;border-radius:6px;border:1px solid ${on ? ACCENT : "transparent"};background:${on ? "rgba(232,197,71,0.16)" : "rgba(255,255,255,0.06)"}`,
        );
        row.append(kbd(String(i + 1)), el("span", "", s.name));
        pressable(row, () => handlers.select(i));
        card.append(row);
      });
      const bar = el(
        "div",
        "display:flex;justify-content:space-between;align-items:center;margin-top:0.8em",
      );
      const keys = el("div", "opacity:0.7;font-size:0.8em");
      keys.append(
        kbd("↑↓"),
        el("span", "", "Choose"),
        el("span", "", "  "),
        kbd("Esc"),
        el("span", "", "Cancel"),
      );
      const go = el(
        "div",
        `padding:0.4em 0.9em;border-radius:6px;background:${ACCENT};color:#1a1a22;font-weight:700`,
        "Accuse",
      );
      pressable(go, handlers.confirmAccuse);
      bar.append(keys, go);
      card.append(bar);
    } else if (m.ending) {
      card.style.textAlign = "center";
      card.append(
        el(
          "div",
          `font-size:1.5em;font-weight:800;color:${m.ending.won ? ACCENT : "#ff7a7a"}`,
          m.ending.title,
        ),
        el("div", "margin:0.5em 0 0.9em;opacity:0.9", m.ending.detail),
      );
      const again = el(
        "div",
        `display:inline-block;padding:0.5em 1.2em;border-radius:8px;background:${ACCENT};color:#1a1a22;font-weight:700`,
        "Play again",
      );
      pressable(again, handlers.restart);
      card.append(
        again,
        el("div", "margin-top:0.6em;opacity:0.55;font-size:0.8em", "Enter or Space"),
      );
      // The result is the one celebratory moment: let it settle in.
      card.style.opacity = "0";
      card.style.transform = "scale(0.96)";
      card.style.transition = `opacity 260ms ${EASE_OUT}, transform 260ms ${EASE_OUT}`;
      requestAnimationFrame(() => {
        card.style.opacity = "1";
        card.style.transform = "scale(1)";
      });
    }
    panel.append(card);
  }

  function renderHint(m: OverlayModel): void {
    const show = m.mode === "world" && m.hint !== null;
    hint.style.display = show ? "block" : "none";
    hint.replaceChildren();
    if (show && m.hint) hint.append(kbd("Space"), el("span", "", m.hint));
  }

  return {
    root,
    render(m) {
      countBadge.textContent = m.clueCount > 0 ? String(m.clueCount) : "";
      const uiOpen = m.mode === "world";
      chips.style.opacity = uiOpen ? "1" : "0.4";
      renderDialogue(m.mode === "dialogue" ? m.dialogue : null, m.dock);
      // Toasts sit under the HUD, or at the bottom while the dialogue box is docked to the top,
      // so they never cover the dialogue.
      const toastBottom = m.mode === "dialogue" && m.dock === "top";
      toastHost.style.top = toastBottom ? "" : "3.4em";
      toastHost.style.bottom = toastBottom ? "0.8em" : "";
      renderPanel(m);
      renderHint(m);
    },
    toast(text) {
      const t = el(
        "div",
        `box-sizing:border-box;max-width:28em;padding:0.45em 0.8em;border-radius:8px;overflow-wrap:anywhere;background:${PANEL_BG};border:1px solid ${ACCENT};font-size:0.9em;opacity:0;transform:translateY(-6px);transition:opacity 200ms ${EASE_OUT},transform 200ms ${EASE_OUT}`,
      );
      t.append(
        el("span", `color:${ACCENT};font-weight:700;margin-right:0.5em`, "New clue"),
        el("span", "", text),
      );
      toastHost.append(t);
      requestAnimationFrame(() => {
        t.style.opacity = "1";
        t.style.transform = "translateY(0)";
      });
      later(() => {
        t.style.opacity = "0";
        later(() => t.remove(), 220);
      }, 2500);
    },
    setFontSize(px) {
      root.style.fontSize = `${px}px`;
    },
    destroy() {
      for (const id of timers) clearTimeout(id);
      timers.clear();
      root.remove();
    },
  };
}
