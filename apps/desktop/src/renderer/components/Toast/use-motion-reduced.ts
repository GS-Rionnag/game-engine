import { useReducedMotion } from "motion/react";
import { useSyncExternalStore } from "react";

const ATTR = "data-reduced-motion";

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: [ATTR] });
  return () => observer.disconnect();
}

const read = () => document.documentElement.getAttribute(ATTR) === "true";

/**
 * True when motion should be reduced: the OS setting (via Motion) or Storybook's Motion toolbar, which sets
 * `html[data-reduced-motion="true"]`. Components keep a non-animated equivalent for every animation (DESIGN.md 4.3).
 */
export function useMotionReduced(): boolean {
  const os = useReducedMotion() ?? false;
  const forced = useSyncExternalStore(subscribe, read, () => false);
  return os || forced;
}
