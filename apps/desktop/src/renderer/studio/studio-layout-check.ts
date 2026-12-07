/* Alignment checks for the studio's own surfaces (R5: the start screen, the account menu, the round card, the brief
   sheet, the needs-you cards, the unsupported card), run by the studio stories in a real browser at 1280 × 800 and
   1100 × 720, light and dark (the owner's UI-alignment rule). Each problem is one plain sentence; an empty list means
   the surface is tidy. For every `[data-check-frame]` (a card or a screen column) it checks:

   - every visible piece (text lines, buttons, inputs, badges) stays inside the frame;
   - no two pieces overlap (a piece may sit inside another: a label in its button);
   - no piece crosses a divider (a border-top or border-bottom line of a header, a footer or a row);
   - no text is clipped where it should wrap (a box narrower than its text, unless it truncates on purpose);
   - pieces that share a `data-align` key start on one left edge (a definition list's terms, its values…).

   Content scrolled out of view inside a scrolling body is skipped: scrolling it into view is the user's to do.

   Across the whole root it also checks:
   - no two frames intersect unless one holds the other (a popover marked `[data-check-layer]` may lie over the page);
   - no two pieces of text overlap anywhere (a fading label left over its successor, words over a badge…);
   - the Burrow's phase rail shows every label whole (no ellipsis). */

type Box = { name: string; el: Element; x: number; y: number; w: number; h: number };

const TOL = 1;

const PIECES = [
  "button",
  "input",
  "textarea",
  "label",
  "h1",
  "h2",
  "h3",
  "p",
  "dt",
  "dd",
  "li",
  "kbd",
  "[data-testid=needs-you-badge]",
  "[data-testid=cue-light]",
  "[role=menu]",
].join(",");

const shown = (el: Element): boolean => {
  for (let e: Element | null = el; e; e = e.parentElement) {
    const cs = getComputedStyle(e);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05)
      return false;
  }
  return true;
};

function nameOf(el: Element): string {
  const id = el.getAttribute("data-testid");
  const text = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 32);
  return `${el.tagName.toLowerCase()}${id ? `#${id}` : ""}${text ? ` "${text}"` : ""}`;
}

function boxOf(el: Element): Box | null {
  const r = el.getBoundingClientRect();
  // Screen-reader-only text is a 1 px box: not a piece of the layout.
  if (r.width <= 1.5 || r.height <= 1.5) return null;
  return { name: nameOf(el), el, x: r.left, y: r.top, w: r.width, h: r.height };
}

const inside = (a: Box, b: { x: number; y: number; w: number; h: number }) =>
  a.x >= b.x - TOL &&
  a.y >= b.y - TOL &&
  a.x + a.w <= b.x + b.w + TOL &&
  a.y + a.h <= b.y + b.h + TOL;

const overlap = (a: Box, b: Box) =>
  Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > TOL &&
  Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > TOL;

/** The nearest scrolling ancestor inside the frame, if any. */
function scroller(el: Element, frame: Element): Element | null {
  for (let e = el.parentElement; e && e !== frame; e = e.parentElement) {
    const o = getComputedStyle(e).overflowY;
    if ((o === "auto" || o === "scroll") && e.scrollHeight > e.clientHeight + 1) return e;
  }
  return null;
}

/** Divider lines: a top or bottom border on a box that is not itself boxed in (inputs and chips have four sides). */
function dividers(frame: Element): { y: number; x: number; w: number; el: Element }[] {
  const out: { y: number; x: number; w: number; el: Element }[] = [];
  for (const el of frame.querySelectorAll("*")) {
    if (!shown(el)) continue;
    const cs = getComputedStyle(el);
    const side = (s: string) => Number.parseFloat(s) > 0;
    const left = side(cs.borderLeftWidth);
    const right = side(cs.borderRightWidth);
    if (left || right) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1) continue;
    if (side(cs.borderTopWidth)) out.push({ y: r.top, x: r.left, w: r.width, el });
    if (side(cs.borderBottomWidth)) out.push({ y: r.bottom, x: r.left, w: r.width, el });
  }
  return out;
}

export function checkStudioLayout(root: HTMLElement): string[] {
  const problems: string[] = [];
  for (const frame of root.querySelectorAll<HTMLElement>("[data-check-frame]")) {
    if (!shown(frame)) continue;
    const fb = boxOf(frame);
    if (!fb) continue;
    const label = frame.getAttribute("data-check-frame") || nameOf(frame);
    const pieces: Box[] = [];
    for (const el of frame.querySelectorAll(PIECES)) {
      if (!shown(el)) continue;
      // A popover (the account menu) is its own layer and its own frame: it may lie over the page under it.
      const layer = el.closest("[data-check-layer]");
      if (layer && layer !== frame && frame.contains(layer)) continue;
      const b = boxOf(el);
      if (!b) continue;
      const sc = scroller(el, frame);
      if (sc) {
        const sb = boxOf(sc);
        if (sb && !inside(b, sb)) continue; // scrolled away (or half): the scroll body clips it, by design
      }
      pieces.push(b);
    }
    for (const p of pieces) {
      if (!inside(p, fb)) {
        problems.push(`${label}: ${p.name} sticks out of the frame`);
      }
      // Clipped text: a box that hides overflow and is narrower than its content, unless it ellipsizes.
      const cs = getComputedStyle(p.el);
      if (
        (cs.overflowX === "hidden" || cs.overflowX === "clip") &&
        cs.textOverflow !== "ellipsis" &&
        p.el.scrollWidth > (p.el as HTMLElement).clientWidth + 1
      ) {
        problems.push(`${label}: ${p.name} has clipped text`);
      }
    }
    for (let i = 0; i < pieces.length; i++) {
      for (let j = i + 1; j < pieces.length; j++) {
        const a = pieces[i] as Box;
        const b = pieces[j] as Box;
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        if (overlap(a, b)) problems.push(`${label}: ${a.name} overlaps ${b.name}`);
      }
    }
    for (const d of dividers(frame)) {
      // A line scrolled out of a scrolling body is clipped away: it divides nothing.
      const sc = scroller(d.el, frame);
      const sb = sc ? boxOf(sc) : null;
      if (sb && (d.y < sb.y - TOL || d.y > sb.y + sb.h + TOL)) continue;
      const layer = d.el.closest("[data-check-layer]");
      if (layer && layer !== frame && frame.contains(layer)) continue;
      for (const p of pieces) {
        if (d.el.contains(p.el) && (Math.abs(d.y - p.y) < TOL || Math.abs(d.y - (p.y + p.h)) < TOL))
          continue;
        const across = Math.min(p.x + p.w, d.x + d.w) - Math.max(p.x, d.x) > TOL;
        if (across && p.y < d.y - TOL && p.y + p.h > d.y + TOL) {
          problems.push(`${label}: ${p.name} crosses a divider at y=${Math.round(d.y)}`);
        }
      }
    }
    const groups = new Map<string, Box[]>();
    for (const el of frame.querySelectorAll("[data-align]")) {
      if (!shown(el)) continue;
      const b = boxOf(el);
      if (!b) continue;
      const k = el.getAttribute("data-align") ?? "";
      groups.set(k, [...(groups.get(k) ?? []), b]);
    }
    for (const [k, bs] of groups) {
      const x0 = bs[0]?.x ?? 0;
      const off = bs.find((b) => Math.abs(b.x - x0) > TOL);
      if (off)
        problems.push(
          `${label}: "${k}" starts at ${Math.round(off.x)} instead of ${Math.round(x0)}`,
        );
    }
  }
  problems.push(...framesIntersect(root), ...textOverlaps(root), ...railTruncated(root));
  return [...new Set(problems)];
}

const inLayer = (el: Element, root: Element): boolean => {
  const layer = el.closest("[data-check-layer]");
  return layer !== null && root.contains(layer);
};

/** Frames that are siblings (neither holds the other, neither is a popover layer) must not intersect. */
function framesIntersect(root: HTMLElement): string[] {
  const frames: Box[] = [];
  for (const el of root.querySelectorAll("[data-check-frame]")) {
    if (!shown(el) || el.hasAttribute("data-check-layer")) continue;
    const b = boxOf(el);
    if (b) frames.push({ ...b, name: el.getAttribute("data-check-frame") || b.name });
  }
  const out: string[] = [];
  for (let i = 0; i < frames.length; i++) {
    for (let j = i + 1; j < frames.length; j++) {
      const a = frames[i] as Box;
      const b = frames[j] as Box;
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      if (overlap(a, b)) out.push(`${a.name} ${at(a)} and ${b.name} ${at(b)} overlap`);
    }
  }
  return out;
}

/** Elements that carry their own words (a non-blank text node of their own). */
function textLeaves(root: HTMLElement): Box[] {
  const out: Box[] = [];
  for (const el of root.querySelectorAll("*")) {
    if (el.closest("svg, script, style")) continue;
    const own = Array.from(el.childNodes).some(
      (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "",
    );
    if (!own || !shown(el) || inLayer(el, root)) continue;
    const b = boxOf(el);
    if (!b) continue;
    const sc = scroller(el, root);
    if (sc) {
      const sb = boxOf(sc);
      if (sb && !inside(b, sb)) continue;
    }
    out.push(b);
  }
  return out;
}

function textOverlaps(root: HTMLElement): string[] {
  const leaves = textLeaves(root);
  const out: string[] = [];
  for (let i = 0; i < leaves.length; i++) {
    for (let j = i + 1; j < leaves.length; j++) {
      const a = leaves[i] as Box;
      const b = leaves[j] as Box;
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      if (overlap(a, b)) out.push(`text ${a.name} overlaps text ${b.name}`);
    }
  }
  return out;
}

/** The phase rail's labels must fit: an ellipsis there hides which phase is which. */
function railTruncated(root: HTMLElement): string[] {
  const out: string[] = [];
  for (const rail of root.querySelectorAll('[aria-label="Build phases"]')) {
    for (const el of rail.querySelectorAll<HTMLElement>("*")) {
      if (!shown(el)) continue;
      const cs = getComputedStyle(el);
      if (cs.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1) {
        out.push(`the phase rail cuts "${(el.textContent ?? "").trim()}" short`);
      }
    }
  }
  return out;
}

const at = (b: Box): string =>
  `[${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.w)}×${Math.round(b.h)}]`;
