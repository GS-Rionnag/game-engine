/* Alignment checks for the Burrow screen, run by the layout stories (Burrow.stories.tsx) in a real browser at
   1280 × 800 and 1100 × 720, light and dark. Each problem is one plain sentence; an empty list means the screen is
   tidy. What it checks:

   - the header holds the title, the phase rail and the meter with padding: nothing crosses its bottom divider;
   - in the rail, every phase's label and its count line start on one left edge, and no two phases overlap;
   - everything on the stage (Dots with their icons, bubbles, the board, the status line, the chat pill, the critics)
     stays between the header's divider and the message strip's;
   - no two of those overlap (a bubble may touch its own Dot, whose words it carries).

   Dots are drawn on a canvas: their boxes come from the stage's `data-boxes` (body, eyes and icon as drawn). */

type Box = { name: string; x: number; y: number; w: number; h: number; owner?: string };

const TOL = 1;

function boxOf(name: string, el: Element | null | undefined, owner?: string): Box | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return null;
  return { name, x: r.left, y: r.top, w: r.width, h: r.height, ...(owner ? { owner } : {}) };
}

const overlap = (a: Box, b: Box) =>
  Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > TOL &&
  Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > TOL;

const shown = (el: Element) => {
  const cs = getComputedStyle(el);
  return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05;
};

/** The left edge of the ink an element starts with: its first text's glyph box, else its first child element. */
function inkLeft(el: Element): number {
  const first = el.firstChild;
  if (first?.nodeType === Node.TEXT_NODE && first.textContent?.trim()) {
    const range = document.createRange();
    range.selectNodeContents(first);
    return range.getBoundingClientRect().left;
  }
  const child = el.querySelector("path") ?? el.firstElementChild ?? el;
  return child.getBoundingClientRect().left;
}

const fmt = (b: Box) =>
  `${b.name} [${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.w)}×${Math.round(b.h)}]`;

export function checkBurrowLayout(root: HTMLElement): string[] {
  const problems: string[] = [];
  const header = boxOf("header", root.querySelector("[data-testid=burrow-header]"));
  const strip = boxOf("message strip", root.querySelector("[data-testid=message-strip]"));
  const stageEl = root.querySelector<HTMLElement>("[data-testid=burrow-stage]");
  if (!header || !strip || !stageEl) return ["the Burrow is not on screen"];
  const divider = header.y + header.h - 1; // the header's bottom border
  const floor = strip.y - 1; // the message strip's top border

  /* --- header and rail --- */
  const headerKids = [
    ...[...root.querySelectorAll("[data-testid=burrow-header] > *")].map((el, i) =>
      boxOf(`header part ${i + 1}`, el),
    ),
  ].filter((b): b is Box => b !== null);
  for (const b of headerKids)
    if (b.y < header.y + 2 || b.y + b.h > divider - 2)
      problems.push(`${fmt(b)} does not fit inside the header with padding (${fmt(header)})`);
  const phases = [...root.querySelectorAll<HTMLElement>("[data-testid^=phase-][data-status]")];
  const phaseBoxes: Box[] = [];
  for (const li of phases) {
    const id = li.dataset.testid ?? "phase";
    const label = li.querySelector(`[data-testid=${id}-label]`);
    const count = li.querySelector(`[data-testid=${id}-count]`);
    for (const [part, el] of [
      ["label", label],
      ["count", count],
    ] as const) {
      const b = boxOf(`${id} ${part}`, el);
      if (!b) continue;
      phaseBoxes.push(b);
      if (b.y + b.h > divider - 2 || b.y < header.y + 2)
        problems.push(`${fmt(b)} crosses the header's edge or divider`);
    }
    if (label && count) {
      const dx = inkLeft(count) - inkLeft(label);
      if (Math.abs(dx) > 1.5)
        problems.push(`${id}: the count starts ${dx.toFixed(1)} px from its label's left edge`);
    }
  }
  for (let i = 0; i < phaseBoxes.length; i++)
    for (let j = i + 1; j < phaseBoxes.length; j++) {
      const a = phaseBoxes[i] as Box;
      const b = phaseBoxes[j] as Box;
      if (a.name.split(" ")[0] !== b.name.split(" ")[0] && overlap(a, b))
        problems.push(`${fmt(a)} overlaps ${fmt(b)}`);
    }

  /* --- the stage --- */
  const things: Box[] = [];
  const add = (b: Box | null) => {
    if (b) things.push(b);
  };
  add(boxOf("board", root.querySelector("[data-testid=burrow-board]")));
  add(boxOf("status line", root.querySelector("[data-testid=burrow-status]")));
  add(boxOf("chat pill", root.querySelector("[data-testid=director-chat-pill]")));
  add(boxOf("critics strip", root.querySelector("[data-testid=burrow-critics-strip]")));
  add(boxOf("critics' corner", root.querySelector("[data-testid=burrow-critics]")));
  for (const el of root.querySelectorAll(".bw-follow")) {
    const bubble = el.querySelector(".bw-bubble");
    const owner = el.closest("[data-follow]")?.getAttribute("data-follow") ?? undefined;
    if (bubble && shown(bubble)) add(boxOf("bubble", bubble, owner));
  }
  const dotStage = stageEl.querySelector<HTMLElement>(":scope > [data-testid=dot-stage]");
  if (dotStage?.dataset.boxes) {
    const host = dotStage.getBoundingClientRect();
    const boxes = JSON.parse(dotStage.dataset.boxes) as Record<
      string,
      [number, number, number, number]
    >;
    for (const [id, [x, y, w, h]] of Object.entries(boxes))
      things.push({ name: `Dot ${id}`, x: host.left + x, y: host.top + y, w, h, owner: id });
  }
  for (const b of things) {
    if (b.y < divider)
      problems.push(`${fmt(b)} crosses the header's divider (y ${Math.round(divider)})`);
    if (b.y + b.h > floor)
      problems.push(`${fmt(b)} crosses the message strip's divider (y ${Math.round(floor)})`);
  }
  for (let i = 0; i < things.length; i++)
    for (let j = i + 1; j < things.length; j++) {
      const a = things[i] as Box;
      const b = things[j] as Box;
      if (a.owner && a.owner === b.owner) continue; // a bubble and its own Dot
      if (overlap(a, b)) problems.push(`${fmt(a)} overlaps ${fmt(b)}`);
    }

  /* --- inside the critics' corner: ballots and quips clear of each other, the caption and the Polaroids --- */
  const corner = root.querySelector("[data-testid=burrow-critics]");
  if (corner) {
    const parts: Box[] = [];
    const cap = boxOf("corner caption", corner.querySelector(".ce-corner__cap"));
    if (cap) parts.push(cap);
    const screen = boxOf("corner screen", corner.querySelector(".ce-corner__screen"));
    if (screen) parts.push(screen);
    const critics = corner.querySelector<HTMLElement>(
      "[data-testid=critic-dots] [data-testid=dot-stage]",
    );
    if (critics?.dataset.boxes) {
      const host = critics.getBoundingClientRect();
      const boxes = JSON.parse(critics.dataset.boxes) as Record<
        string,
        [number, number, number, number]
      >;
      for (const [id, [x, y, w, h]] of Object.entries(boxes))
        parts.push({
          name: `critic Dot ${id}`,
          x: host.left + x,
          y: host.top + y,
          w,
          h,
          owner: id,
        });
    }
    corner.querySelectorAll("[data-testid=polaroid]").forEach((el, i) => {
      const b = boxOf(`Polaroid ${i + 1}`, el, "polaroids"); // the pile overlaps by design
      if (b) parts.push(b);
    });
    for (const el of corner.querySelectorAll("[data-testid=critic-bubble]")) {
      const owner = el.closest("[data-testid=critic]")?.getAttribute("data-bot") ?? undefined;
      const b = shown(el)
        ? boxOf(`critic bubble ${el.getAttribute("data-finding")}`, el, owner)
        : null;
      if (b) parts.push(b);
    }
    for (let i = 0; i < parts.length; i++)
      for (let j = i + 1; j < parts.length; j++) {
        const a = parts[i] as Box;
        const b = parts[j] as Box;
        if (a.owner && a.owner === b.owner) continue;
        if (overlap(a, b)) problems.push(`${fmt(a)} overlaps ${fmt(b)} in the critics' corner`);
      }
  }
  return problems;
}
