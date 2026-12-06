import { type AnimationPlaybackControls, animate, motionValue } from "motion/react";
import {
  type DependencyList,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useMotionReduced } from "../../theme/use-motion-reduced";

/** Within this many px of the bottom counts as "at the bottom" (sub-pixel scroll positions, zoom). */
const AT_BOTTOM_PX = 2;
/** A scroll event within this many px of where we last wrote scrollTop is ours, not the user's. */
const OWN_WRITE_PX = 2;
/** spring.default (DESIGN.md 4): lifts, layout moves. Critically damped, so following never overshoots. */
const FOLLOW_SPRING = { type: "spring", visualDuration: 0.35, bounce: 0 } as const;

export interface SpringAutoScrollOptions {
  /** Re-follow when any of these change (e.g. the log length). Growth *inside* a child is picked up on its own. */
  deps?: DependencyList;
}

export interface SpringAutoScroll {
  /** True while following the latest content; false once the user has scrolled away from the bottom. */
  atBottom: boolean;
  /** Spring to the bottom and resume following (the "↓ latest" pill's action). Instant under reduced motion. */
  scrollToLatest: () => void;
}

const distanceFromBottom = (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop;

/**
 * Chat-style auto-follow for a scroll container (Burrow design 6): new content springs into view; the moment the
 * user scrolls up (wheel, touch, keyboard, scrollbar) following stops and the in-flight spring is cancelled, so the
 * user is never fought. Following resumes when they return to the bottom or call `scrollToLatest`.
 *
 * Content growth is observed with a ResizeObserver on the container and its direct children (it fires after layout,
 * so there is no forced reflow), so a bubble that grows as it types is followed without the caller bumping `deps`.
 * Motion's `animate` drives a MotionValue that is written to `scrollTop`; retargeting keeps the spring's velocity,
 * so a continuously growing log scrolls smoothly instead of restarting each frame.
 */
export function useSpringAutoScroll(
  ref: RefObject<HTMLElement | null>,
  { deps = [] }: SpringAutoScrollOptions = {},
): SpringAutoScroll {
  const reduced = useMotionReduced();
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;

  const [atBottom, setAtBottom] = useState(true);
  const followingRef = useRef(true);
  const [position] = useState(() => motionValue(0));
  const controlsRef = useRef<AnimationPlaybackControls | null>(null);
  const lastWrittenRef = useRef<number | null>(null);
  const targetRef = useRef(0);

  const setFollowing = useCallback((next: boolean) => {
    followingRef.current = next;
    setAtBottom(next);
  }, []);

  const stopSpring = useCallback(() => {
    controlsRef.current?.stop();
    controlsRef.current = null;
    lastWrittenRef.current = null;
  }, []);

  /** Move toward the bottom: a spring normally, a plain jump when `instant` or under reduced motion. */
  const followTo = useCallback(
    (instant: boolean) => {
      const el = ref.current;
      if (!el) return;
      const target = Math.max(0, el.scrollHeight - el.clientHeight);
      if (instant || reducedRef.current) {
        stopSpring();
        if (Math.abs(target - el.scrollTop) > 0.5) el.scrollTop = target;
        return;
      }
      if (controlsRef.current && Math.abs(target - targetRef.current) < 0.5) return; // already heading there
      if (!controlsRef.current && Math.abs(target - el.scrollTop) < 0.5) return;
      // A running spring is kept in step with scrollTop by its own writes; only a fresh one needs a start point.
      if (!controlsRef.current) position.jump(el.scrollTop);
      targetRef.current = target;
      controlsRef.current?.stop();
      controlsRef.current = animate(position, target, FOLLOW_SPRING);
    },
    [ref, stopSpring, position],
  );

  // Spring output -> scrollTop. Writes only; `lastWritten` lets the scroll listener tell our scrolls from the user's.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return position.on("change", (value) => {
      lastWrittenRef.current = value;
      el.scrollTop = value;
    });
  }, [ref, position]);

  // The user is in charge: listen for intent, cancel the spring at once, and decide whether to keep following.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const scrolledAway = () => el.scrollHeight > el.clientHeight && el.scrollTop > 0;
    const takeOver = (up: boolean) => {
      stopSpring();
      if (up && scrolledAway()) setFollowing(false);
    };

    const onWheel = (e: WheelEvent) => takeOver(e.deltaY < 0);
    let touchY = 0;
    const onTouchStart = (e: TouchEvent) => {
      touchY = e.touches[0]?.clientY ?? 0;
    };
    const onTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY ?? touchY;
      takeOver(y > touchY); // finger moving down drags the content down: the reader is going up
      touchY = y;
    };
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === "ArrowUp" ||
        e.key === "PageUp" ||
        e.key === "Home" ||
        (e.key === " " && e.shiftKey)
      ) {
        takeOver(true);
      } else if (
        e.key === "ArrowDown" ||
        e.key === "PageDown" ||
        e.key === "End" ||
        e.key === " "
      ) {
        takeOver(false);
      }
    };
    const onScroll = () => {
      const own = lastWrittenRef.current;
      if (own !== null && Math.abs(el.scrollTop - own) <= OWN_WRITE_PX) return; // our spring, not the user
      // Anything else (scrollbar drag, the browser's own scrolling, the reader returning): follow position.
      stopSpring();
      setFollowing(distanceFromBottom(el) <= AT_BOTTOM_PX);
    };

    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("keydown", onKey);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("keydown", onKey);
      el.removeEventListener("scroll", onScroll);
    };
  }, [ref, setFollowing, stopSpring]);

  // Content growth inside the container (a child grows, the container resizes, children are added or removed).
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const onResize = () => {
      if (followingRef.current) followTo(false);
    };
    const observer = new ResizeObserver(onResize);
    const watch = () => {
      observer.disconnect();
      observer.observe(el);
      for (const child of Array.from(el.children)) observer.observe(child);
    };
    watch();
    const mutations = new MutationObserver(watch);
    mutations.observe(el, { childList: true }); // direct children only: cheap, and never fires for text writes
    return () => {
      mutations.disconnect();
      observer.disconnect();
    };
  }, [ref, followTo]);

  // New content signalled by the caller: follow. The very first run jumps (no spring on mount).
  const firstRun = useRef(true);
  useLayoutEffect(() => {
    const instant = firstRun.current;
    firstRun.current = false;
    if (followingRef.current) followTo(instant);
  }, [followTo, ...deps]);

  useEffect(() => stopSpring, [stopSpring]);

  const scrollToLatest = useCallback(() => {
    setFollowing(true);
    followTo(false);
  }, [followTo, setFollowing]);

  return { atBottom, scrollToLatest };
}
