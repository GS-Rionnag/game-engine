import { type HudChip, hudChips } from "./hud";
import type { UiMode } from "./input";
import type { DialogueView, EndingView, NotebookEntry, Suspect } from "./model";
import { prefersReducedMotion, prefersReducedTransparency } from "./motion";
import type { SourceCard } from "./quote";

/**
 * The DOM layer over the board. Every colour is a theme token (`var(--ce-*)`, `var(--w-*)`) set on
 * the mount element, so a theme change restyles it live. The frame's CSP has no `style-src`, so
 * there are no <style> elements: styles go through element.style, and motion through WAAPI.
 */

export interface OverlayModel {
  mode: UiMode;
  dialogue: DialogueView | null;
  notebook: NotebookEntry[];
  suspects: Suspect[];
  selected: number;
  /** Found clues that point at the selected suspect. */
  supporting: string[];
  hint: string | null;
  ending: EndingView | null;
  clueCount: number;
  /** Which edge the dialogue box docks to: away from the player so it never hides them. */
  dock: "top" | "bottom";
  /** The speaker's token in overlay pixels, for the source thread. */
  speakerAt?: { x: number; y: number; r: number };
}

export interface OverlayHandlers {
  choose(index: number): void;
  advance(): void;
  openPanel(panel: "notebook" | "accuse"): void;
  closePanel(): void;
  select(index: number): void;
  confirmAccuse(): void;
  restart(): void;
  /** After a wrong accusation: reopen the case with the clues found so far. */
  keepInvestigating(): void;
  /** After a wrong accusation: the player asked to see the culprit and motive. */
  revealAnswer(): void;
  /** Gives keyboard focus back to the game (e.g. when a dialogue closes). */
  focusGame(): void;
}

export interface Overlay {
  /** The element to put over the canvas. */
  readonly root: HTMLElement;
  render(model: OverlayModel): void;
  /** "Added to notebook: ..." slides in near the HUD. */
  toast(text: string): void;
  /** A clue knot flies from a point (overlay pixels) to the Notebook chip, then the count ticks. */
  flyClue(from: { x: number; y: number } | undefined): void;
  setFontSize(px: number): void;
  destroy(): void;
}

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
const EASE_IO = "cubic-bezier(0.77, 0, 0.175, 1)";
const EASE_DRAWER = "cubic-bezier(0.32, 0.72, 0, 1)";
const SANS =
  "'Schibsted Grotesk Variable','Schibsted Grotesk',system-ui,-apple-system,'Segoe UI',sans-serif";
const SERIF =
  "'Newsreader Variable',Newsreader,'Iowan Old Style','Palatino Linotype',Georgia,serif";
const SVG_NS = "http://www.w3.org/2000/svg";

/** Frosted sheet; solid when the user asked for no transparency. */
const glass = (radius: string, shadow = "var(--ce-shadow-3)"): string =>
  prefersReducedTransparency()
    ? `background:var(--ce-surface-raised);border:1px solid var(--ce-line);border-radius:${radius};box-shadow:${shadow}`
    : `background:var(--ce-glass);backdrop-filter:blur(18px) saturate(1.5);-webkit-backdrop-filter:blur(18px) saturate(1.5);border:1px solid var(--ce-line-soft);border-radius:${radius};box-shadow:inset 0 1px 0 rgba(255,255,255,.28),${shadow}`;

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

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  parent?: Element,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  parent?.appendChild(node);
  return node;
}

/** A pressable control: scales down on press, never takes keyboard focus away from the game. */
function pressable(node: HTMLElement, onPress: () => void): void {
  node.style.cursor = "pointer";
  node.style.pointerEvents = "auto";
  node.style.transition = `transform 120ms ${EASE_OUT}, background-color 150ms ease, border-color 150ms ease`;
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

/** A control the overlay may focus from code (never by Tab), showing `on` while focused. */
function focusable(node: HTMLElement, on: () => void, off: () => void): void {
  node.tabIndex = -1;
  node.style.outline = "none";
  node.addEventListener("focus", on);
  node.addEventListener("blur", off);
}

/** Hover colour, only for real pointers. */
function hoverable(node: HTMLElement, on: () => void, off: () => void): void {
  node.addEventListener("pointerenter", (e) => {
    if (e.pointerType === "mouse") on();
  });
  node.addEventListener("pointerleave", off);
}

const kbd = (label: string, filled = false) =>
  el(
    "span",
    `display:inline-block;min-width:1.2em;padding:0.25em 0.45em;margin-right:0.6em;text-align:center;border-radius:0.4em;font:600 0.8em/1 ${SANS};` +
      (filled
        ? "background:var(--ce-accent-fill);border:1px solid var(--ce-accent-fill);color:var(--ce-on-accent)"
        : "background:var(--ce-surface);border:1px solid var(--ce-line);color:var(--ce-text-muted)"),
    label,
  );

/** The HUD key cap: ink on paper, as in the mockup. */
const keycap = (label: string) =>
  el(
    "kbd",
    `font:600 0.8em/1 ${SANS};background:var(--ce-text);color:var(--ce-surface);border-radius:0.35em;padding:0.3em 0.45em`,
    label,
  );

type Motion = "pop" | "sheet" | "fade";

function enter(node: HTMLElement, kind: Motion): void {
  const reduced = prefersReducedMotion();
  const from =
    reduced || kind === "fade"
      ? { opacity: 0 }
      : kind === "sheet"
        ? { opacity: 0, transform: "translateX(1.6em)" }
        : { opacity: 0, transform: "translateY(8px) scale(0.98)" };
  node.animate([from, { opacity: 1, transform: "none" }], {
    duration: reduced ? 200 : kind === "sheet" ? 320 : 240,
    easing: kind === "sheet" ? EASE_DRAWER : EASE_OUT,
  });
}

function leave(node: HTMLElement, kind: Motion, done: () => void): Animation {
  const reduced = prefersReducedMotion();
  const to =
    reduced || kind === "fade"
      ? { opacity: 0 }
      : kind === "sheet"
        ? { opacity: 0, transform: "translateX(1.6em)" }
        : { opacity: 0, transform: "translateY(4px) scale(0.99)" };
  const a = node.animate([{ opacity: 1, transform: "none" }, to], {
    duration: reduced ? 150 : 150,
    easing: EASE_OUT,
    fill: "forwards",
  });
  a.onfinish = () => {
    done();
    // A finished fill-forwards animation would otherwise keep the node transparent when it returns.
    a.cancel();
  };
  return a;
}

/** Shows and hides a node with enter/exit motion; content is built by the caller before `show`. */
function presence(node: HTMLElement, kind: Motion, display: string) {
  let open = false;
  let leaving: Animation | null = null;
  node.style.display = "none";
  return {
    get open() {
      return open;
    },
    /** Returns true when it just opened. `onFresh` runs after layout, before the enter motion. */
    show(onFresh?: () => void): boolean {
      leaving?.cancel();
      leaving = null;
      node.style.display = display;
      if (open) return false;
      open = true;
      onFresh?.();
      enter(node, kind);
      return true;
    },
    hide(): void {
      if (!open) return;
      open = false;
      leaving = leave(node, kind, () => {
        node.style.display = "none";
        leaving = null;
      });
    },
  };
}

export function createOverlay(handlers: OverlayHandlers): Overlay {
  const root = el(
    "div",
    `position:absolute;inset:0;overflow:hidden;pointer-events:none;font-family:${SANS};color:var(--ce-text);font-size:14px;line-height:1.35`,
  );
  root.setAttribute("data-testid", "player-overlay");
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
  };

  // ---- HUD ----------------------------------------------------------------------------------
  const hud = el(
    "div",
    "position:absolute;left:1.15em;top:1em;display:flex;gap:0.6em;z-index:3;transition:opacity 180ms ease",
  );
  const chipEls = new Map<string, { chip: HTMLElement; badge: HTMLElement }>();
  function renderHud(count: number, mode: UiMode): void {
    const chips = hudChips({ clueCount: count, mode });
    for (const c of chips) {
      let parts = chipEls.get(c.key);
      if (!parts) {
        const chip = el(
          "div",
          `display:flex;align-items:center;gap:0.55em;padding:0.5em 0.75em 0.5em 0.5em;border-radius:0.65em;font:500 0.93em/1 ${SANS};user-select:none;border:1px solid var(--ce-line-soft);` +
            (prefersReducedTransparency()
              ? "background:var(--ce-surface)"
              : "background:color-mix(in srgb,var(--ce-surface) 82%,transparent);backdrop-filter:blur(10px) saturate(1.4);-webkit-backdrop-filter:blur(10px) saturate(1.4)"),
        );
        chip.setAttribute("role", "button");
        const badge = el(
          "span",
          `font:600 0.8em/1 ${SANS};color:#fff;background:var(--w-thread);border-radius:0.75em;padding:0.2em 0.5em;display:none`,
        );
        chip.append(keycap(c.key), el("span", "", c.label), badge);
        pressable(chip, () => handlers.openPanel(c.panel));
        hoverable(
          chip,
          () => {
            chip.style.borderColor = "var(--ce-line)";
          },
          () => paintChip(chip, chipState.get(c.key)),
        );
        hud.append(chip);
        parts = { chip, badge };
        chipEls.set(c.key, parts);
      }
      chipState.set(c.key, c);
      paintChip(parts.chip, c);
      if (c.count !== undefined) {
        parts.badge.textContent = String(c.count);
        parts.badge.style.display = "inline-block";
      } else parts.badge.style.display = "none";
    }
    hud.style.opacity = chips.every((c) => c.dimmed) ? "0.45" : "1";
  }
  const chipState = new Map<string, HudChip>();
  function paintChip(chip: HTMLElement, c: HudChip | undefined): void {
    chip.style.borderColor = c?.active ? "var(--ce-accent)" : "var(--ce-line-soft)";
  }
  function tick(): void {
    const badge = chipEls.get("C")?.badge;
    if (!badge || prefersReducedMotion()) return;
    badge.animate(
      [{ transform: "scale(1)" }, { transform: "scale(1.3)" }, { transform: "scale(1)" }],
      { duration: 180, easing: EASE_OUT },
    );
  }

  // ---- Hint, toasts -------------------------------------------------------------------------
  const hint = el(
    "div",
    `position:absolute;left:1.15em;bottom:1em;display:none;align-items:center;padding:0.45em 0.8em 0.45em 0.5em;font-size:0.93em;${glass("0.65em", "var(--ce-shadow-2)")}`,
  );
  const toastHost = el(
    "div",
    "position:absolute;left:1.15em;top:3.7em;max-width:min(30em,calc(100% - 2.3em));display:flex;flex-direction:column;gap:0.45em;align-items:flex-start;pointer-events:none;z-index:6",
  );
  toastHost.setAttribute("aria-live", "polite");

  // ---- Dialogue -----------------------------------------------------------------------------
  const dialogueHost = el(
    "div",
    "position:absolute;left:0;right:0;display:flex;justify-content:center;padding:0 1em;z-index:4",
  );
  const box = el(
    "div",
    `pointer-events:auto;box-sizing:border-box;width:100%;max-width:35em;padding:1.35em 1.5em 0.9em;${glass("1.15em")}`,
  );
  box.setAttribute("role", "dialog");
  // The focused choice answers Enter/Space itself, and the arrows walk the choices.
  box.addEventListener("keydown", (e) => {
    const row =
      e.target instanceof HTMLElement ? e.target.closest<HTMLElement>("[data-row]") : null;
    if (!row || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const rows = [...box.querySelectorAll<HTMLElement>("[data-row]")];
      const at = rows.indexOf(row);
      const next =
        rows[Math.min(Math.max(at + (e.key === "ArrowDown" ? 1 : -1), 0), rows.length - 1)];
      e.preventDefault();
      e.stopPropagation();
      next?.focus({ preventScroll: true });
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      const index = row.dataset.row;
      if (index === "next") handlers.advance();
      else handlers.choose(Number(index));
    }
  });
  dialogueHost.append(box);
  const dialogueP = presence(box, "pop", "block");
  const threadSvg = svg("svg", { width: "100%", height: "100%", "aria-hidden": "true" });
  threadSvg.style.cssText =
    "position:absolute;inset:0;pointer-events:none;overflow:visible;z-index:5";
  let dialogueKey = "";

  function sourceCard(card: SourceCard): { node: HTMLElement; knot: HTMLElement } {
    const node = el(
      "div",
      "display:flex;gap:0.65em;align-items:flex-start;padding:0.65em 0.8em;border-radius:0.75em;margin-bottom:0.5em;background:var(--w-thread-wash);border:1px solid color-mix(in srgb,var(--w-thread) 26%,transparent)",
    );
    const knot = el(
      "span",
      "flex:none;width:0.6em;height:0.6em;border-radius:50%;background:var(--w-thread);margin-top:0.5em",
    );
    const body = el("div", "min-width:0");
    const text = el(
      "p",
      `margin:0;font:italic 400 1.02em/1.4 ${SERIF};color:var(--ce-text);opacity:0.88;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden`,
      card.quote ? `“${card.quote}”` : card.name,
    );
    const fn = el(
      "sup",
      `font:600 0.72em/1 ${SANS};color:var(--w-thread);margin-left:0.15em`,
      String(card.footnote),
    );
    text.append(fn);
    body.append(
      text,
      el(
        "small",
        `display:block;font:500 0.82em/1.3 ${SANS};color:var(--ce-text-muted);margin-top:0.15em`,
        card.quote
          ? `${card.citation ? `${card.citation}. ` : ""}New line, built on this one`
          : "Built on this line",
      ),
    );
    node.append(knot, body);
    return { node, knot };
  }

  function renderDialogue(d: DialogueView | null, m: OverlayModel): void {
    if (!d) {
      if (box.contains(root.ownerDocument.activeElement)) handlers.focusGame();
      dialogueP.hide();
      threadSvg.replaceChildren();
      dialogueKey = "";
      return;
    }
    dialogueHost.style.top = m.dock === "top" ? "3.6em" : "";
    dialogueHost.style.bottom = m.dock === "bottom" ? "1em" : "";
    box.style.transformOrigin = m.dock === "top" ? "50% 100%" : "50% 0%";
    box.setAttribute("aria-label", `${d.speaker} speaks`);
    const keyNow = `${d.speakerId}|${d.line}|${d.sources.length}`;
    const hadFocus = box.contains(root.ownerDocument.activeElement);
    box.replaceChildren();

    const header = el("header", "display:flex;align-items:center;gap:0.85em;margin-bottom:0.7em");
    const chip = el(
      "span",
      `flex:none;width:2.7em;height:2.7em;border-radius:50%;display:grid;place-items:center;background:var(--w-piece);border:1.5px solid var(--w-board-line);color:var(--w-piece-ink);font:500 1.3em/1 ${SERIF}`,
      d.initial,
    );
    const who = el("div", "min-width:0");
    who.append(el("div", `font:600 1.04em/1.2 ${SANS}`, d.speaker));
    if (d.mood) {
      who.append(el("div", "font-size:0.93em;line-height:1.2;color:var(--ce-text-muted)", d.mood));
    }
    header.append(chip, who);

    const line = el(
      "p",
      `margin:0 0 0.8em;font:400 1.64em/1.32 ${SERIF};letter-spacing:-0.005em;text-wrap:pretty;overflow-wrap:anywhere`,
      `“${d.line}”`,
    );
    box.append(header, line);

    let firstKnot: HTMLElement | undefined;
    for (const card of d.sources.slice(0, 3)) {
      const c = sourceCard(card);
      firstKnot ??= c.knot;
      box.append(c.node);
    }

    if (d.choices.length === 0) {
      const next = el(
        "div",
        "display:flex;justify-content:flex-end;align-items:center;margin:0.2em -0.7em 0;padding:0.55em 0.7em;border-radius:0.65em;color:var(--ce-text-muted);font-size:0.93em",
      );
      next.append(kbd("Space"), el("span", "", "Continue"));
      next.dataset.row = "next";
      next.setAttribute("role", "button");
      pressable(next, handlers.advance);
      const nextOn = () => {
        next.style.backgroundColor = "var(--ce-accent-wash)";
      };
      const nextOff = () => {
        next.style.backgroundColor = "";
      };
      hoverable(next, nextOn, nextOff);
      focusable(next, nextOn, nextOff);
      box.append(next);
    } else {
      const list = el("div", "margin:0 -0.7em;display:flex;flex-direction:column");
      d.choices.forEach((text, i) => {
        const row = el(
          "div",
          `display:flex;align-items:center;padding:0.6em 0.7em;border-radius:0.65em;font:400 1.07em/1.3 ${SANS}`,
        );
        const cap = kbd(String(i + 1));
        row.append(cap, el("span", "min-width:0;overflow-wrap:anywhere", text));
        row.setAttribute("role", "button");
        row.dataset.row = String(i);
        pressable(row, () => handlers.choose(i));
        const rowOn = () => {
          row.style.backgroundColor = "var(--ce-accent-wash)";
          cap.style.background = "var(--ce-accent-fill)";
          cap.style.borderColor = "var(--ce-accent-fill)";
          cap.style.color = "var(--ce-on-accent)";
        };
        const rowOff = () => {
          row.style.backgroundColor = "";
          cap.style.background = "var(--ce-surface)";
          cap.style.borderColor = "var(--ce-line)";
          cap.style.color = "var(--ce-text-muted)";
        };
        hoverable(row, rowOn, rowOff);
        focusable(row, rowOn, rowOff);
        list.append(row);
      });
      box.append(list);
    }

    const key = keyNow;
    const drawThread = () => {
      threadSvg.replaceChildren();
      const at = m.speakerAt;
      if (!at || !firstKnot) return;
      const host = root.getBoundingClientRect();
      const k = firstKnot.getBoundingClientRect();
      const ex = k.left - host.left + k.width / 2;
      const ey = k.top - host.top + k.height / 2;
      // Leave the ring on the side facing the card, and enter the card from its left edge.
      const left = box.getBoundingClientRect().left - host.left;
      const dir = left >= at.x ? 1 : -1;
      const sx = at.x + dir * at.r;
      const sy = at.y;
      const gate = left - 6;
      const path = svg(
        "path",
        {
          d: `M${sx} ${sy} C ${sx + 90 * dir} ${sy}, ${gate - 70} ${ey + 50}, ${gate} ${ey} L ${ex - 8} ${ey}`,
          pathLength: 1,
          fill: "none",
          "stroke-width": 1.5,
          "stroke-linecap": "round",
        },
        threadSvg,
      );
      path.style.stroke = "var(--w-thread)";
      path.style.strokeDasharray = "1";
      const dot = svg("circle", { cx: sx, cy: sy, r: 3 }, threadSvg);
      dot.style.fill = "var(--w-thread)";
      if (!prefersReducedMotion()) {
        path.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], {
          duration: 320,
          delay: 80,
          easing: EASE_OUT,
          fill: "backwards",
        });
      }
    };
    const fresh = dialogueP.show(drawThread);
    if (!fresh && key !== dialogueKey) drawThread();
    // A new line, or a re-render that destroyed the focused row: put focus on the first choice.
    if (fresh || key !== dialogueKey || hadFocus) {
      box.querySelector<HTMLElement>("[data-row]")?.focus({ preventScroll: true });
    }
    dialogueKey = key;
  }

  // ---- Notebook (right sheet) ---------------------------------------------------------------
  const sheet = el(
    "aside",
    `position:absolute;right:0.8em;top:0.8em;bottom:0.8em;width:min(24em,calc(100% - 1.6em));box-sizing:border-box;display:flex;flex-direction:column;pointer-events:auto;z-index:5;${glass("1.15em")}`,
  );
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-label", "Notebook");
  const sheetP = presence(sheet, "sheet", "flex");

  function glyphDisc(letter: string): HTMLElement {
    return el(
      "span",
      `flex:none;width:1.45em;height:1.45em;border-radius:50%;display:grid;place-items:center;background:var(--w-piece);border:1.2px solid var(--w-board-line);color:var(--w-piece-ink);font:500 0.82em/1 ${SERIF}`,
      letter,
    );
  }

  function renderNotebook(m: OverlayModel): void {
    if (m.mode !== "notebook") {
      sheetP.hide();
      return;
    }
    sheet.replaceChildren();
    const head = el(
      "div",
      "display:flex;align-items:baseline;justify-content:space-between;padding:1.1em 1.2em 0.7em",
    );
    head.append(
      el("h2", `margin:0;font:400 1.36em/1.2 ${SERIF};letter-spacing:-0.01em`, "Notebook"),
      el(
        "span",
        "color:var(--ce-text-muted);font-size:0.93em",
        m.notebook.length === 1 ? "1 clue" : `${m.notebook.length} clues`,
      ),
    );
    const list = el(
      "div",
      "flex:1;min-height:0;overflow:auto;padding:0 1.2em;display:flex;flex-direction:column;gap:0.6em;scrollbar-width:thin;scrollbar-color:var(--ce-line) transparent",
    );
    if (m.notebook.length === 0) {
      list.append(
        el(
          "p",
          `margin:0.4em 0;font:italic 400 1.07em/1.45 ${SERIF};color:var(--ce-text-muted)`,
          "Talk to people and inspect things. Clues you find land here.",
        ),
      );
    }
    for (const e of [...m.notebook].reverse()) {
      const card = el(
        "article",
        "display:flex;gap:0.7em;padding:0.8em 0.85em;border-radius:0.8em;background:var(--ce-surface-raised);border:1px solid var(--ce-line-soft)",
      );
      const n = el(
        "span",
        `flex:none;width:1.45em;height:1.45em;border-radius:50%;display:grid;place-items:center;background:var(--w-thread);color:#fff;font:600 0.78em/1 ${SANS};margin-top:0.15em`,
        String(e.n),
      );
      const body = el("div", "min-width:0;display:flex;flex-direction:column;gap:0.5em");
      body.append(el("p", `margin:0;font:400 1.12em/1.4 ${SERIF};overflow-wrap:anywhere`, e.text));
      if (e.source) {
        const mini = el(
          "span",
          `align-self:flex-start;display:inline-flex;align-items:center;gap:0.45em;padding:0.25em 0.7em 0.25em 0.3em;border-radius:0.5em;background:var(--ce-surface);border:1px solid var(--ce-line-soft);font:500 0.86em/1.2 ${SANS};color:var(--ce-text-muted)`,
        );
        mini.append(
          glyphDisc(e.source.name.charAt(0).toUpperCase()),
          el("span", "", `${e.source.kind === "object" ? "Found at" : "From"} ${e.source.name}`),
        );
        body.append(mini);
      }
      card.append(n, body);
      list.append(card);
    }
    const foot = el(
      "div",
      "display:flex;justify-content:flex-end;align-items:center;padding:0.8em 1.2em 1em;color:var(--ce-text-muted);font-size:0.93em",
    );
    const close = el(
      "div",
      "display:flex;align-items:center;padding:0.3em 0.4em;border-radius:0.5em",
    );
    close.append(kbd("Esc"), el("span", "", "Close"));
    pressable(close, handlers.closePanel);
    foot.append(close);
    sheet.append(head, list, foot);
    sheetP.show();
  }

  // ---- Accuse + ending (centred modal over a scrim) -----------------------------------------
  const scrim = el(
    "div",
    "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:1em;box-sizing:border-box;background:color-mix(in srgb,var(--ce-scrim) 70%,transparent);pointer-events:auto;z-index:5",
  );
  const modal = el(
    "div",
    `box-sizing:border-box;width:100%;max-height:100%;overflow:auto;${glass("1.15em")};scrollbar-width:thin;scrollbar-color:var(--ce-line) transparent`,
  );
  scrim.append(modal);
  const scrimP = presence(scrim, "fade", "flex");
  let modalKey = "";
  let modalAnim: Animation | null = null;

  function suspectDisc(letter: string, size: string): HTMLElement {
    return el(
      "span",
      `width:${size};height:${size};border-radius:50%;display:grid;place-items:center;background:var(--w-piece);border:1.6px solid var(--w-board-line);color:var(--w-piece-ink);font:500 1.35em/1 ${SERIF};box-shadow:var(--ce-shadow-1,none)`,
      letter,
    );
  }

  function renderAccuse(m: OverlayModel): void {
    modal.style.maxWidth = "36em";
    modal.style.padding = "1.4em 1.5em 1.2em";
    modal.style.textAlign = "";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-label", "Accuse");
    modal.replaceChildren();
    modal.append(
      el("h2", `margin:0;font:400 1.64em/1.2 ${SERIF};letter-spacing:-0.01em`, "Who did it?"),
      el("p", "margin:0.3em 0 1em;color:var(--ce-text-muted)", "A wrong accusation ends the case."),
    );
    const row = el(
      "div",
      "display:grid;grid-template-columns:repeat(auto-fit,minmax(7.5em,1fr));gap:0.6em",
    );
    m.suspects.forEach((s, i) => {
      const on = i === m.selected;
      const card = el(
        "div",
        `position:relative;display:flex;flex-direction:column;align-items:center;gap:0.5em;padding:1.1em 0.5em 0.8em;border-radius:0.85em;box-sizing:border-box;${
          on
            ? "background:var(--ce-accent-wash);border:1.5px solid var(--ce-accent)"
            : "background:var(--ce-surface-raised);border:1.5px solid var(--ce-line-soft)"
        }`,
      );
      card.setAttribute("role", "button");
      card.setAttribute("aria-pressed", String(on));
      const num = kbd(String(i + 1), on);
      num.style.position = "absolute";
      num.style.left = "0.5em";
      num.style.top = "0.5em";
      num.style.margin = "0";
      card.append(
        num,
        suspectDisc(s.initial, "2.7em"),
        el("span", `font:500 0.96em/1.2 ${SANS};text-align:center`, s.name),
      );
      pressable(card, () => handlers.select(i));
      hoverable(
        card,
        () => {
          if (!on) card.style.borderColor = "var(--ce-line)";
        },
        () => {
          if (!on) card.style.borderColor = "var(--ce-line-soft)";
        },
      );
      row.append(card);
    });
    modal.append(row);

    const picked = m.suspects[m.selected];
    const support = el("div", "min-height:3.2em;margin-top:1em");
    support.append(
      el(
        "div",
        `font:500 0.86em/1.3 ${SANS};color:var(--ce-text-muted);margin-bottom:0.4em`,
        m.supporting.length > 0
          ? `Clues you found that point to ${picked?.name ?? "them"}`
          : "No clue you found points here yet.",
      ),
    );
    const chips = el("div", "display:flex;flex-wrap:wrap;gap:0.4em");
    m.supporting.slice(0, 4).forEach((text, i) => {
      const chip = el(
        "span",
        `display:inline-flex;align-items:center;gap:0.45em;max-width:100%;padding:0.3em 0.7em 0.3em 0.35em;border-radius:0.5em;background:var(--ce-surface);border:1px solid var(--ce-line-soft);font:500 0.86em/1.25 ${SANS}`,
      );
      chip.append(
        el(
          "span",
          `flex:none;width:1.4em;height:1.4em;border-radius:50%;display:grid;place-items:center;background:var(--w-thread);color:#fff;font:600 0.8em/1 ${SANS}`,
          String(i + 1),
        ),
        el("span", "min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap", text),
      );
      chips.append(chip);
    });
    support.append(chips);
    modal.append(support);

    const bar = el(
      "div",
      "display:flex;justify-content:space-between;align-items:center;gap:1em;margin-top:0.6em;flex-wrap:wrap",
    );
    const keys = el(
      "div",
      "display:flex;align-items:center;color:var(--ce-text-muted);font-size:0.86em;gap:0.4em",
    );
    keys.append(
      kbd("↑↓"),
      el("span", "margin-right:0.5em", "Choose"),
      kbd("Esc"),
      el("span", "", "Cancel"),
    );
    const go = el(
      "div",
      `padding:0 1.1em;height:2.45em;display:flex;align-items:center;border-radius:0.65em;background:var(--ce-accent-fill);color:var(--ce-on-accent);font:500 1em/1 ${SANS}`,
      picked ? `Accuse ${picked.name}` : "Accuse",
    );
    pressable(go, handlers.confirmAccuse);
    bar.append(keys, go);
    modal.append(bar);
  }

  function renderEnding(e: EndingView, instant: boolean): void {
    modal.style.maxWidth = "28em";
    modal.style.padding = "1.4em 1.6em 1.3em";
    modal.style.textAlign = "center";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-label", e.title);
    modal.replaceChildren();
    // A re-render of the same ending (e.g. after "Reveal the answer") swaps in place, without replaying.
    const reduced = prefersReducedMotion() || instant;
    const rise = (node: HTMLElement, delay: number) => {
      if (reduced) return;
      node.animate(
        [
          { opacity: 0, transform: "translateY(6px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 320, delay, easing: EASE_OUT, fill: "backwards" },
      );
    };

    // The reveal: every clue you found draws a thread to the culprit's piece.
    const W = 300;
    const H = 150;
    const stage = svg("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", "aria-hidden": "true" });
    stage.style.cssText = "display:block;max-width:20em;margin:0 auto 0.2em;overflow:visible";
    const cx = W / 2;
    const cy = 106;
    const knots = e.won ? Math.min(e.clueCount, 8) : 0;
    for (let i = 0; i < knots; i++) {
      const a = knots === 1 ? Math.PI / 2 : Math.PI * (0.14 + (0.72 * i) / (knots - 1));
      const kx = cx + Math.cos(a) * 110;
      const ky = cy - Math.sin(a) * 92;
      const tx = cx + Math.cos(a) * 26;
      const ty = cy - Math.sin(a) * 26;
      const path = svg(
        "path",
        {
          d: `M${kx} ${ky} Q ${(kx + tx) / 2 + Math.sin(a) * 14} ${(ky + ty) / 2} ${tx} ${ty}`,
          pathLength: 1,
          fill: "none",
          "stroke-width": 1.5,
          "stroke-linecap": "round",
        },
        stage,
      );
      path.style.stroke = "var(--w-thread)";
      path.style.strokeDasharray = "1";
      const knot = svg("g", {}, stage);
      const disc = svg("circle", { cx: kx, cy: ky, r: 8 }, knot);
      disc.style.fill = "var(--w-thread)";
      const num = svg(
        "text",
        { x: kx, y: ky + 3.4, "text-anchor": "middle", "font-size": 9.5 },
        knot,
      );
      num.style.fill = "#fff";
      num.style.fontFamily = SANS;
      num.style.fontWeight = "600";
      num.textContent = String(i + 1);
      if (!reduced) {
        knot.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: 200,
          delay: 160 + i * 50,
          fill: "backwards",
        });
        path.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], {
          duration: 500,
          delay: 420 + i * 55,
          easing: EASE_IO,
          fill: "backwards",
        });
      }
    }
    if (e.culprit) {
      const token = svg("g", {}, stage);
      const ring = svg("circle", { cx, cy, r: 30, fill: "none", "stroke-width": 1.5 }, token);
      ring.style.stroke = "var(--w-thread)";
      const body = svg("circle", { cx, cy, r: 24, "stroke-width": 1.6 }, token);
      body.style.fill = "var(--w-piece)";
      body.style.stroke = "var(--w-board-line)";
      const letter = svg(
        "text",
        {
          x: cx,
          y: cy + 7,
          "text-anchor": "middle",
          "font-size": e.culprit.initial.length > 1 ? 19 : 24,
        },
        token,
      );
      letter.style.fill = "var(--w-piece-ink)";
      letter.style.fontFamily = SERIF;
      letter.textContent = e.culprit.initial;
      if (!reduced) {
        const at = e.won ? 520 + knots * 55 : 120;
        token.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: 260,
          delay: e.won ? 80 : 60,
          fill: "backwards",
        });
        ring.animate(
          [
            { opacity: 0.9, transform: "scale(1)" },
            { opacity: 0, transform: "scale(1.45)" },
          ],
          { duration: 600, delay: at, easing: EASE_OUT, fill: "backwards" },
        );
        (ring.style as CSSStyleDeclaration).transformOrigin = `${cx}px ${cy}px`;
        (ring.style as CSSStyleDeclaration).transformBox = "view-box";
      }
    }
    if (e.won || e.culprit) modal.append(stage);

    const base = e.won ? 520 + knots * 55 : 160;
    const title = el(
      "h2",
      `margin:0.1em 0 0.35em;font:400 2.14em/1.1 ${SERIF};letter-spacing:-0.015em`,
      e.title,
    );
    rise(title, base);
    const detail = el(
      "p",
      `margin:0 auto 1.2em;max-width:24em;font:400 1.1em/1.45 ${SERIF};color:var(--ce-text-muted);text-wrap:pretty`,
      e.detail,
    );
    rise(detail, base + 120);
    modal.append(title, detail);
    const notes: string[] = [];
    if (e.accused) notes.push(`You accused ${e.accused.name}.`);
    if (e.missedClues !== undefined) {
      notes.push(
        e.missedClues === 0
          ? "You found every clue."
          : `${e.missedClues} ${e.missedClues === 1 ? "clue is" : "clues are"} still unfound.`,
      );
    }
    if (notes.length > 0) {
      const who = el(
        "p",
        "margin:-0.7em 0 1.1em;font-size:0.9em;color:var(--ce-text-muted)",
        notes.join(" "),
      );
      rise(who, base + 160);
      modal.append(who);
    }
    const button = (label: string, primary: boolean, onPress: () => void) => {
      const b = el(
        "div",
        `display:inline-flex;align-items:center;gap:0.5em;padding:0 1.3em;height:2.5em;border-radius:0.65em;font:500 1em/1 ${SANS};${
          primary
            ? "background:var(--ce-accent-fill);color:var(--ce-on-accent)"
            : "background:var(--ce-surface);border:1px solid var(--ce-line);color:var(--ce-text);box-sizing:border-box"
        }`,
        label,
      );
      b.setAttribute("role", "button");
      pressable(b, onPress);
      return b;
    };
    const row = el(
      "div",
      "display:flex;flex-wrap:wrap;gap:0.6em;justify-content:center;align-items:center",
    );
    if (e.canResume) {
      row.append(
        button("Keep investigating", true, handlers.keepInvestigating),
        button("Reveal the answer", false, handlers.revealAnswer),
      );
    } else {
      row.append(button(e.won ? "Play again" : "Try again", true, handlers.restart));
    }
    const keys = el(
      "div",
      "margin-top:0.7em;color:var(--ce-text-faint);font-size:0.86em",
      e.canResume ? "Enter keeps investigating. R reveals the answer." : "Enter or Space",
    );
    rise(row, base + 260);
    rise(keys, base + 300);
    modal.append(row, keys);
  }

  function renderModal(m: OverlayModel): void {
    const kind = m.mode === "accuse" ? "accuse" : m.mode === "ended" && m.ending ? "ending" : "";
    if (!kind) {
      scrimP.hide();
      modalKey = "";
      return;
    }
    if (kind === "accuse") renderAccuse(m);
    else if (m.ending) renderEnding(m.ending, modalKey === "ending");
    const fresh = scrimP.show();
    if (fresh || kind !== modalKey) {
      modalAnim?.cancel();
      if (!prefersReducedMotion()) {
        modalAnim = modal.animate(
          [
            { opacity: 0, transform: "translateY(8px) scale(0.98)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: 240, easing: EASE_OUT },
        );
      }
    }
    modalKey = kind;
  }

  root.append(hud, hint, toastHost, dialogueHost, threadSvg, sheet, scrim);

  return {
    root,
    render(m) {
      renderHud(m.clueCount, m.mode);
      renderDialogue(m.mode === "dialogue" ? m.dialogue : null, m);
      // Toasts sit under the HUD, or at the bottom while the dialogue box is docked to the top,
      // so they never cover the dialogue.
      const toastBottom = m.mode === "dialogue" && m.dock === "top";
      toastHost.style.top = toastBottom ? "" : "3.7em";
      toastHost.style.bottom = toastBottom ? "1em" : "";
      renderNotebook(m);
      renderModal(m);
      const showHint = m.mode === "world" && m.hint !== null;
      hint.style.display = showHint ? "flex" : "none";
      hint.replaceChildren();
      if (showHint && m.hint) hint.append(kbd("Space"), el("span", "", m.hint));
    },
    toast(text) {
      const t = el(
        "div",
        `box-sizing:border-box;max-width:100%;display:flex;align-items:baseline;gap:0.5em;padding:0.6em 0.9em;overflow-wrap:anywhere;font-size:0.93em;opacity:0;transform:translateY(-6px);transition:opacity 400ms ease,transform 400ms ${EASE_OUT};${glass("0.75em", "var(--ce-shadow-2)")}`,
      );
      t.append(
        el("span", "flex:none;color:var(--ce-text-muted)", "Added to notebook:"),
        el("em", `font:italic 400 1.06em/1.35 ${SERIF}`, text),
      );
      toastHost.append(t);
      requestAnimationFrame(() => {
        t.style.opacity = "1";
        t.style.transform = "translateY(0)";
      });
      later(() => {
        t.style.opacity = "0";
        t.style.transform = "translateY(-6px)";
        later(() => t.remove(), 420);
      }, 3200);
    },
    flyClue(from) {
      const chip = chipEls.get("C")?.chip;
      if (!from || !chip || prefersReducedMotion()) {
        tick();
        return;
      }
      const host = root.getBoundingClientRect();
      const c = chip.getBoundingClientRect();
      const to = { x: c.left - host.left + c.width / 2, y: c.top - host.top + c.height / 2 };
      const knot = el(
        "div",
        "position:absolute;left:0;top:0;width:0.8em;height:0.8em;margin:-0.4em 0 0 -0.4em;border-radius:50%;background:var(--w-thread);z-index:7;pointer-events:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--w-thread) 25%,transparent)",
      );
      root.append(knot);
      const mx = (from.x + to.x) / 2;
      const my = Math.min(from.y, to.y) - 48;
      const a = knot.animate(
        [
          { transform: `translate(${from.x}px,${from.y}px) scale(1)` },
          { transform: `translate(${mx}px,${my}px) scale(1.15)`, offset: 0.5 },
          { transform: `translate(${to.x}px,${to.y}px) scale(0.7)` },
        ],
        { duration: 520, easing: EASE_IO, fill: "forwards" },
      );
      a.onfinish = () => {
        knot.remove();
        tick();
      };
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
