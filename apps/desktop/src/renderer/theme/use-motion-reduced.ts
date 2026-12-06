import { useReducedMotion } from "motion/react";
import { useSyncExternalStore } from "react";
import { useOptionalTheme } from "./ThemeProvider";

const ATTR = "data-reduced-motion";

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: [ATTR] });
  return () => observer.disconnect();
}

const read = () => document.documentElement.getAttribute(ATTR) === "true";

/**
 * The one reduced-motion hook. True when the app's effective motion setting is reduced (Settings > Motion, with
 * "System" following the OS), or when Storybook's Motion toolbar forces html[data-reduced-motion="true"].
 * Outside a ThemeProvider it falls back to the OS setting. Components keep a non-animated equivalent for every
 * animation (DESIGN.md 4.3).
 */
export function useMotionReduced(): boolean {
  const theme = useOptionalTheme();
  const os = useReducedMotion() ?? false;
  const forced = useSyncExternalStore(subscribe, read, () => false);
  return forced || (theme ? theme.reducedMotion : os);
}
