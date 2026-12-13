import { motion } from "motion/react";
import type { CSSProperties } from "react";
import type { CrewRole, Suit } from "./crew-card";

/** Suit pips are SVG, never emoji or font glyphs (DESIGN.md 3). Shapes match the Red Thread mockup. */
function SuitPip({ suit, size }: { suit: Suit; size: number }) {
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox="-10 -10 20 20"
      className="block shrink-0 fill-current"
    >
      {suit === "heart" ? (
        <path d="M0 8 C -10 0 -9.5 -8 -4.6 -8 C -2.2 -8 -.6 -6.4 0 -4.6 C .6 -6.4 2.2 -8 4.6 -8 C 9.5 -8 10 0 0 8Z" />
      ) : suit === "diamond" ? (
        <path d="M0 -9.5 L7 0 L0 9.5 L-7 0Z" />
      ) : suit === "spade" ? (
        <path d="M0 -9 C 3.5 -4.5 9 -1.5 9 3 C 9 6.4 5 7.6 1.6 5.2 L 3.2 9.4 H -3.2 L -1.6 5.2 C -5 7.6 -9 6.4 -9 3 C -9 -1.5 -3.5 -4.5 0 -9Z" />
      ) : (
        <>
          <circle cx="0" cy="-4.6" r="3.9" />
          <circle cx="-4.5" cy="1.6" r="3.9" />
          <circle cx="4.5" cy="1.6" r="3.9" />
          <path d="M-1 1 L-3 9.4 H3 L1 1Z" />
        </>
      )}
    </svg>
  );
}

function CornerIndex({ role, flipped }: { role: CrewRole; flipped?: boolean }) {
  return (
    <span
      className={`absolute flex flex-col items-center gap-px text-ui-sm font-semibold leading-none ${
        flipped ? "right-[5px] bottom-[5px] rotate-180" : "top-[5px] left-[5px]"
      }`}
    >
      {role.rank}
      <SuitPip suit={role.suit} size={9} />
    </span>
  );
}

/** A white 45° lattice on cobalt (Quillbarrow). The lattice colour is the card face, so it follows the world. */
const BACK_LATTICE: CSSProperties = {
  backgroundImage: [45, -45]
    .map(
      (deg) =>
        `repeating-linear-gradient(${deg}deg, color-mix(in srgb, var(--w-card-face) 16%, transparent) 0 1px, transparent 1px 6px)`,
    )
    .join(","),
};

// DESIGN.md 4: spring.settle lifts the card after the flip; spring.default drops it.
const SPRING_SETTLE = { type: "spring", visualDuration: 0.45, bounce: 0.15 } as const;
const SPRING_DEFAULT = { type: "spring", visualDuration: 0.35, bounce: 0 } as const;
/** The lift starts at t+420 ms, overlapping the 600 ms flip's last 30 %. */
const LIFT_AFTER_FLIP_S = 0.42;

export interface PlayingCardProps {
  role: CrewRole;
  faceUp: boolean;
  lifted: boolean;
  /** True on the render where the card was just called (face down → face up), so the lift waits for the flip. */
  justFlipped: boolean;
}

/**
 * The 52 × 74 crew card. The flip is a CSS transform transition (600 ms, ease-in-out-strong) so it retargets if
 * interrupted; the lift is a Motion spring on transform; the lifted shadow is a separate layer that only fades.
 */
export function PlayingCard({ role, faceUp, lifted, justFlipped }: PlayingCardProps) {
  const red = role.suit === "heart" || role.suit === "diamond";
  const lift = lifted
    ? { ...SPRING_SETTLE, delay: justFlipped ? LIFT_AFTER_FLIP_S : 0 }
    : SPRING_DEFAULT;
  const turn =
    "absolute inset-0 rounded-sm backface-hidden transition-transform duration-600 ease-in-out-strong motion-reduce:transition-none";
  return (
    <motion.div
      aria-hidden
      data-testid="crew-card-graphic"
      data-face={faceUp ? "up" : "down"}
      className="relative h-[74px] w-[52px] shrink-0 perspective-[500px]"
      initial={false}
      animate={{ y: lifted ? -6 : 0, rotate: lifted ? -4 : 0 }}
      transition={lift}
    >
      <motion.span
        className="absolute inset-0 rounded-sm shadow-2"
        initial={false}
        animate={{ opacity: lifted ? 1 : 0 }}
        transition={lift}
      />
      <span
        className={`${turn} border border-(--w-card-edge) bg-card-face shadow-1 ${
          red ? "text-card-red" : "text-card-ink"
        } ${faceUp ? "rotate-y-0" : "-rotate-y-180"}`}
      >
        <CornerIndex role={role} />
        <span className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">
          <SuitPip suit={role.suit} size={22} />
        </span>
        <CornerIndex role={role} flipped />
      </span>
      <span
        className={`${turn} border-[3px] border-card-face bg-card-back outline outline-(--w-card-edge) ${
          faceUp ? "rotate-y-180" : "rotate-y-0"
        }`}
        style={BACK_LATTICE}
      />
    </motion.div>
  );
}
