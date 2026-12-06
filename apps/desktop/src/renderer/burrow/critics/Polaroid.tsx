/* <Polaroid>: one critic screenshot, pinned to the huddle table (Burrow spec §3.1, §6).

   Choreography (see CriticsCorner for the whole beat): the card drops in from above with a slight rotation and a
   small overshoot (spring, 0.4 s), then the red felt-tip circle draws itself round the evidence region (0.45 s,
   starting as the card lands). When a newer card arrives this one settles: smaller, a touch lower, a touch dimmer,
   on a bounce-free spring. Exit is a 150 ms fade. Everything is transform / opacity / stroke-dashoffset (pathLength).
   Reduced motion: no pop, no draw, no settle animation; the card simply sits in its resting pose with the circle drawn.

   Layout: the root is positioned by percent (left/top) with the individual `translate` property, leaving `transform`
   to Motion. The picture keeps its own aspect ratio, and the circle lives in an SVG whose viewBox is the screenshot's
   pixel size, so the evidence region scales with the picture.

   No screenshot yet (a studio finding that points at a frame, text, a file...): the picture area holds the evidence in
   plain words instead ("Frame 412"), and text from the game is quoted as plain text (React text, never markup; the
   model already cleaned it and cut it to 200 characters). Same card, same motion, no ring. */
import type { ShotRegion } from "@ce/contracts";
import { motion } from "motion/react";
import { useMemo, useState } from "react";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import {
  type EvidenceNote,
  regionEllipse,
  type Slot,
  scribbleCircle,
  settledPose,
} from "./critics-model";

export interface PolaroidProps {
  findingId: string;
  /** Image URL or data URI. Without one the card shows `note` where the picture would be. */
  src?: string | undefined;
  /** The evidence in plain words; shown in place of the picture while there is none. */
  note?: EvidenceNote | undefined;
  /** Evidence region in the screenshot's own pixels; ringed in red when present. */
  region?: ShotRegion;
  /** The sober claim (for the accessible name). */
  claim: string;
  /** Handwritten caption on the white margin, e.g. "layout · major". */
  caption: string;
  slot: Slot;
  /** 0 = newest; older cards settle. */
  age: number;
  tilt: number;
  /** Paint order (newer on top). */
  order: number;
  onOpen?: (findingId: string) => void;
}

const WIDTH = 128;
const PICTURE = 108;
const DEFAULT_SIZE = { w: 320, h: 200 };

const CSS = `
.ce-polaroid{position:absolute;display:block;width:${WIDTH}px;translate:-50% -50%;will-change:transform}
.ce-polaroid__card{appearance:none;position:relative;display:block;width:100%;margin:0;padding:10px ${(WIDTH - PICTURE) / 2}px 0;border:0;border-radius:var(--radius-xs);background:#fffaf0;color:#1f2433;font:inherit;text-align:left;cursor:pointer;box-shadow:var(--ce-shadow-2);-webkit-tap-highlight-color:transparent}
[data-theme="dark"] .ce-polaroid__card{outline:1px solid rgba(238,234,224,.14)}
.ce-polaroid__card:focus-visible{outline:2px solid var(--ce-focus);outline-offset:3px}
.ce-polaroid__pic{position:relative;display:block;width:${PICTURE}px;overflow:hidden;background:#dfe3dc;box-shadow:inset 0 0 0 1px rgba(31,36,51,.18)}
.ce-polaroid__img{display:block;width:100%;height:100%;object-fit:fill}
.ce-polaroid__ring{position:absolute;inset:0;display:block;width:100%;height:100%;overflow:visible;pointer-events:none}
.ce-polaroid__note{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;gap:2px;box-sizing:border-box;padding:5px 7px;overflow:hidden;color:#1f2433;background:repeating-linear-gradient(135deg,transparent 0 7px,rgba(31,36,51,.05) 7px 8px)}
.ce-polaroid__note-title{display:block;font:600 11px/1.2 var(--font-text);overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow-wrap:anywhere}
.ce-polaroid__note[data-quoted] .ce-polaroid__note-title{-webkit-line-clamp:1}
.ce-polaroid__note-quote{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;font:italic 400 10px/1.25 var(--font-text);overflow-wrap:anywhere}
.ce-polaroid__cap{display:block;height:34px;box-sizing:border-box;padding:6px 0 0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font:italic 400 11.5px/1.25 var(--font-text)}
.ce-polaroid__tape{position:absolute;left:50%;top:-7px;width:44px;height:14px;margin-left:-22px;background:var(--w-thread-wash);box-shadow:0 0 0 1px rgba(31,36,51,.06);transform:rotate(-3deg);pointer-events:none}
`;

export function Polaroid({
  findingId,
  src,
  note,
  region,
  claim,
  caption,
  slot,
  age,
  tilt,
  order,
  onOpen,
}: PolaroidProps) {
  const reduced = useMotionReduced();
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const dims = size ?? DEFAULT_SIZE;
  const pose = settledPose(age);
  const captionOnly = !src;
  const ringed = src && region && size ? region : undefined;
  const ring = useMemo(
    () => (ringed ? scribbleCircle(regionEllipse(ringed, dims), findingId) : null),
    [ringed, dims, findingId],
  );
  // One CSS pixel of ink on the card, in the screenshot's own units.
  const ink = (2.4 * dims.w) / PICTURE;
  const target = { opacity: pose.opacity, scale: pose.scale, y: pose.y, rotate: tilt };

  return (
    <motion.div
      className="ce-polaroid"
      data-testid="polaroid"
      data-age={age}
      data-finding={findingId}
      style={{ left: `${slot.x}%`, top: `${slot.y}%`, zIndex: 10 + order }}
      initial={reduced ? false : { opacity: 0, scale: 0.6, y: -22, rotate: tilt * 3 }}
      animate={target}
      exit={reduced ? undefined : { opacity: 0, scale: 0.94, transition: { duration: 0.15 } }}
      transition={
        reduced
          ? { duration: 0 }
          : age === 0
            ? {
                type: "spring",
                visualDuration: 0.4,
                bounce: 0.25,
                opacity: { duration: 0.18, ease: [0.23, 1, 0.32, 1] },
              }
            : { type: "spring", visualDuration: 0.35, bounce: 0 }
      }
      whileHover={reduced ? undefined : { y: pose.y - 3 }}
      whileTap={reduced ? undefined : { scale: pose.scale * 0.97 }}
    >
      <style href="ce-polaroid" precedence="default">
        {CSS}
      </style>
      <button
        type="button"
        className="ce-polaroid__card"
        aria-label={`Open ${findingId}: ${claim}${captionOnly && note ? `. Evidence: ${note.caption}${note.quote ? `, "${note.quote}"` : ""}` : ""}`}
        onClick={() => onOpen?.(findingId)}
      >
        <span className="ce-polaroid__tape" aria-hidden />
        <span className="ce-polaroid__pic" style={{ aspectRatio: `${dims.w} / ${dims.h}` }}>
          {src ? (
            <img
              className="ce-polaroid__img"
              src={src}
              alt=""
              draggable={false}
              decoding="async"
              onLoad={(e) => {
                const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
                if (w > 0 && h > 0) setSize({ w, h });
              }}
            />
          ) : (
            <span
              className="ce-polaroid__note"
              data-testid="polaroid-note"
              data-quoted={note?.quote ? "" : undefined}
            >
              <span className="ce-polaroid__note-title">{note?.caption ?? "No picture yet"}</span>
              {note?.quote ? (
                <span className="ce-polaroid__note-quote" data-testid="polaroid-quote">
                  “{note.quote}”
                </span>
              ) : null}
            </span>
          )}
          {ring && (
            <svg
              className="ce-polaroid__ring"
              viewBox={`0 0 ${dims.w} ${dims.h}`}
              preserveAspectRatio="none"
              aria-hidden
              data-testid="polaroid-circle"
            >
              <motion.path
                d={ring}
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ stroke: "var(--w-thread)", strokeWidth: ink }}
                initial={reduced ? false : { pathLength: 0, opacity: 0.2 }}
                animate={{ pathLength: 1, opacity: 1 }}
                transition={
                  reduced
                    ? { duration: 0 }
                    : {
                        pathLength: { duration: 0.45, delay: 0.28, ease: [0.23, 1, 0.32, 1] },
                        opacity: { duration: 0.1, delay: 0.28 },
                      }
                }
              />
            </svg>
          )}
        </span>
        <span className="ce-polaroid__cap">{caption}</span>
      </button>
    </motion.div>
  );
}
