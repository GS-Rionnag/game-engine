/* The Burrow's "needs you" look: ONE reserved amber and ONE motion (a slow pulse), shared by everything that may use
   them: question cards and quota or sign-in pauses (Burrow spec section 6). Never reuse it for ordinary work.
   The pulse is a compositor-only CSS loop (transform + opacity on a pseudo-element); reduced motion keeps the amber
   but drops the loop, so the dot is static. */
import { type CSSProperties, createElement, type ReactElement, useEffect } from "react";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { needsYouTitle } from "./crowd-strip-model";

/** CSS values to use in class names or inline styles (`bg-[var(--needs-you)]` or `NEEDS_YOU.fill`). */
export const NEEDS_YOU = {
  /** Amber fill: dots, borders, rings. Not for body text. */
  fill: "var(--needs-you)",
  /** Text or glyphs drawn on `fill`. */
  ink: "var(--needs-you-ink)",
  /** Pale amber background for pills and segments. */
  wash: "var(--needs-you-wash)",
  /** Readable amber for text on `wash` or on the surface. */
  text: "var(--needs-you-text)",
} as const;

/** Light and dark values, plus the pulse keyframes. Injected once (deduplicated by `href`) by `NeedsYouStyles`. */
const CSS = `
:root{--needs-you:#c67a00;--needs-you-ink:#1c2130;--needs-you-wash:#fbe9c4;--needs-you-text:#7a4700}
[data-theme="dark"]{--needs-you:#f2b33d;--needs-you-ink:#2a1b00;--needs-you-wash:rgba(242,179,61,.16);--needs-you-text:#f5c566}
.ny-dot{position:relative;display:inline-block;flex:none;width:var(--ny-size,.5rem);height:var(--ny-size,.5rem);border-radius:50%;background:var(--needs-you)}
.ny-dot::after{content:"";position:absolute;inset:0;border-radius:50%;background:var(--needs-you);opacity:0;pointer-events:none}
.ny-halo{position:relative}
.ny-halo::after{content:"";position:absolute;inset:-1px;border-radius:inherit;border:1.5px solid var(--needs-you);opacity:0;pointer-events:none}
.ny-dot[data-pulse="on"]::after{animation:ny-ring 1.8s cubic-bezier(.23,1,.32,1) infinite}
.ny-halo[data-pulse="on"]::after{animation:ny-halo 1.8s cubic-bezier(.23,1,.32,1) infinite}
@keyframes ny-ring{0%{transform:scale(1);opacity:.55}70%,100%{transform:scale(2.6);opacity:0}}
@keyframes ny-halo{0%{transform:scale(1);opacity:.7}70%,100%{transform:scale(1.14,1.55);opacity:0}}
@media (prefers-reduced-motion:reduce){.ny-dot::after,.ny-halo::after{animation:none!important}}
html[data-reduced-motion="true"] .ny-dot::after,html[data-reduced-motion="true"] .ny-halo::after{animation:none!important}
`;

/** Render once inside anything that uses the needs-you tokens or classes. */
export function NeedsYouStyles(): ReactElement {
  return createElement("style", { href: "burrow-needs-you", precedence: "default" }, CSS);
}

/** "on" lets the amber pulse loop; "off" (reduced motion) leaves it static. Put it on `data-pulse` of `.ny-dot` or `.ny-halo`. */
export function useNeedsYouPulse(): "on" | "off" {
  return useMotionReduced() ? "off" : "on";
}

/** The amber dot. Pulses unless `pulse` is false or motion is reduced (then it is simply a static amber dot). */
export function NeedsYouDot({
  size = "0.5rem",
  pulse = true,
  className = "",
}: {
  size?: string;
  pulse?: boolean;
  className?: string;
}): ReactElement {
  const mode = useNeedsYouPulse();
  return createElement("span", {
    "aria-hidden": true,
    className: `ny-dot ${className}`.trim(),
    "data-pulse": pulse ? mode : "off",
    style: { "--ny-size": size } as CSSProperties,
  });
}

/** Mirrors the needs-you count into `document.title` while it is above zero, and restores the old title after. */
export function useNeedsYouTitle(count: number): void {
  useEffect(() => {
    if (count <= 0) return;
    const base = document.title;
    const next = needsYouTitle(count, base);
    document.title = next;
    return () => {
      if (document.title === next) document.title = base;
    };
  }, [count]);
}
