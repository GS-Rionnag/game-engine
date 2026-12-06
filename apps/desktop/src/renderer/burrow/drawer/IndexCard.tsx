/* One index card from the dataset drawer, in the Burrow's "Ink & wash" look: a cream card (it keeps its print colours
   in dark mode, like every physical object), a hand-cut ink edge over a watercolour wash in the kind's colour that
   bleeds past it, a red head rule, faint blue rules the serif text sits on. The highlighter is an ink-yellow marker
   stroke that sweeps across one field by animating background-size, the same technique as the M7 quote wash. */
import { motion } from "motion/react";
import type { Ref } from "react";
import type { DrawerCard, DrawerKind, HighlightKey } from "./drawer-model";

/** Watercolour wash per kind (Ink & wash palette; none of them is the reserved needs-you amber). */
const WASH: Record<DrawerKind, string> = {
  character: "#e8b0a4",
  place: "#b4d6a8",
  object: "#9cc3d8",
  event: "#c9b6dc",
  faction: "#cfc6ae",
  world: "#b9c1cf",
  narrative: "#b9c1cf",
};

/** spring.settle (DESIGN.md 4) for the lift, spring.default to settle back. */
const LIFT = { type: "spring", visualDuration: 0.45, bounce: 0.15 } as const;
const SETTLE = { type: "spring", visualDuration: 0.35, bounce: 0 } as const;

const CSS = `
.dd{--dd-paper:#fffaf0;--dd-ink:#1f2433;--dd-ink-soft:#4a5062;--dd-edge:rgba(31,36,51,.5);--dd-rule:rgba(84,132,178,.2);
  --dd-hl:242,232,92;--dd-red:var(--w-card-red,#c3242e)}
[data-theme="dark"] .dd{--dd-paper:#eeeae0;--dd-edge:rgba(8,10,18,.9)}
.dd-card{position:relative;isolation:isolate;color:var(--dd-ink);border-radius:3px 6px 4px 5px/5px 3px 6px 4px;outline-offset:3px}
.dd-card:focus-visible{outline:2px solid var(--ce-focus)}
.dd-face{position:relative;background:var(--dd-paper);border:1px solid var(--dd-edge);border-radius:inherit;box-shadow:var(--ce-shadow-1);padding:9px 12px 10px}
.dd-wash{position:absolute;inset:0;z-index:-1;border-radius:6px 3px 7px 4px/4px 7px 3px 6px;transform:translate(2.5px,-2px) rotate(.6deg);opacity:.55}
.dd-lift{position:absolute;inset:0;border-radius:inherit;box-shadow:var(--ce-shadow-3);opacity:0;pointer-events:none}
.dd-card:not([data-expanded]) :is(.dd-c1,.dd-c2):not(:has([data-hl-active])){display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden}
.dd-card:not([data-expanded]) .dd-c1:not(:has([data-hl-active])){-webkit-line-clamp:1}
.dd-card:not([data-expanded]) .dd-c2:not(:has([data-hl-active])){-webkit-line-clamp:2}
.dd-rows{background:repeating-linear-gradient(to bottom,transparent 0 19px,var(--dd-rule) 19px 20px);margin-top:6px}
.dd-hl{border-radius:3px 1px 4px 2px;-webkit-box-decoration-break:slice;box-decoration-break:slice;background-repeat:no-repeat;background-position:0 62%;
  background-image:linear-gradient(100deg,rgba(var(--dd-hl),.25),rgba(var(--dd-hl),.88) .5em,rgba(var(--dd-hl),.82) calc(100% - .6em),rgba(var(--dd-hl),.35));
  background-size:100% 82%}
.dd-hl[data-wipe]{animation:dd-wipe var(--dd-wipe-ms,350ms) cubic-bezier(.45,.05,.35,1) both}
@keyframes dd-wipe{from{background-size:0% 82%}to{background-size:100% 82%}}
@media (prefers-reduced-motion:reduce){.dd-hl[data-wipe]{animation:none}}
`;

/** The drawer's CSS, injected once (React hoists and de-duplicates it by `href`). */
export function DrawerStyles() {
  return (
    <style href="burrow-dataset-drawer" precedence="default">
      {CSS}
    </style>
  );
}

export interface CardHighlight {
  key: HighlightKey;
  /** A new token restarts the stroke. */
  token: number;
  /** Shown at rest, without the wipe (reduced motion, or a copy of a card already marked). */
  instant: boolean;
  /** Wipe duration in ms. */
  ms: number;
}

export interface IndexCardProps {
  card: DrawerCard;
  /** Roving tab stop: only the active card is in the tab order. */
  tabbable?: boolean;
  highlight?: CardHighlight;
  lifted?: boolean;
  reduced?: boolean;
  /** Every row in full (Enter, Space or a click); otherwise rows clamp to a line, the gist to two, the marked row opens. */
  expanded?: boolean;
  /** The flying copy: decorative, never focusable. */
  ghost?: boolean;
  ref?: Ref<HTMLElement>;
  onFocus?: () => void;
}

function Mark({
  on,
  highlight,
  children,
}: {
  on: boolean;
  highlight?: CardHighlight;
  children: React.ReactNode;
}) {
  if (!on || !highlight) return <>{children}</>;
  return (
    <span
      key={highlight.token}
      className="dd-hl"
      data-hl-active=""
      data-wipe={highlight.instant ? undefined : ""}
      style={{ "--dd-wipe-ms": `${highlight.ms}ms` } as React.CSSProperties}
    >
      {children}
    </span>
  );
}

export function IndexCard({
  card,
  tabbable = false,
  highlight,
  lifted = false,
  reduced = false,
  expanded = false,
  ghost = false,
  ref,
  onFocus,
}: IndexCardProps) {
  const hl = highlight?.key;
  const up = lifted && !reduced;
  const relLabel = `${card.relations} ${card.relations === 1 ? "link" : "links"}`;
  return (
    <motion.article
      ref={ref}
      className="dd-card"
      data-card=""
      data-slug={ghost ? undefined : card.slug}
      data-kind={card.kind}
      data-lifted={up ? "" : undefined}
      data-expanded={expanded ? "" : undefined}
      tabIndex={ghost ? undefined : tabbable ? 0 : -1}
      aria-hidden={ghost || undefined}
      aria-label={ghost ? undefined : `${card.name}, ${card.typeLabel}, ${relLabel}`}
      onFocus={onFocus}
      initial={false}
      animate={up ? { y: -5, rotate: -1.4 } : { y: 0, rotate: 0 }}
      transition={up ? LIFT : SETTLE}
    >
      <div className="dd-wash" style={{ background: WASH[card.kind] }} />
      <div className="dd-face">
        <motion.div
          className="dd-lift"
          initial={false}
          animate={{ opacity: up || ghost ? 1 : 0 }}
          transition={up ? LIFT : SETTLE}
        />
        <header className="flex items-baseline justify-between gap-2">
          <h4 className="m-0 min-w-0 font-text text-[16px] leading-[1.2] font-medium tracking-[-0.005em] [font-optical-sizing:auto]">
            <Mark on={hl === "name"} highlight={highlight}>
              {card.name}
            </Mark>
          </h4>
          <span className="shrink-0 font-ui text-[10.5px] tracking-[0.06em] text-[var(--dd-ink-soft)] uppercase">
            {card.typeLabel}
          </span>
        </header>
        <div aria-hidden className="mt-[5px] h-px bg-[var(--dd-red)] opacity-70" />
        <div className="dd-rows font-text text-[13px] leading-[20px]">
          {card.gist && (
            <p className="dd-c2 m-0 italic" data-field="gist">
              <Mark on={hl === "gist"} highlight={highlight}>
                {card.gist}
              </Mark>
            </p>
          )}
          {card.fields.length > 0 && (
            <dl className="m-0">
              {card.fields.map((f) => (
                <div key={f.key} className="dd-c1" data-field={f.key}>
                  <dt className="inline pr-1.5 font-ui text-[10.5px] tracking-[0.05em] text-[var(--dd-ink-soft)] uppercase">
                    {f.label}
                  </dt>
                  <dd className="m-0 inline">
                    <Mark on={hl === `field:${f.key}`} highlight={highlight}>
                      {f.value}
                    </Mark>
                  </dd>
                </div>
              ))}
            </dl>
          )}
          <p
            className="m-0 flex items-center gap-1.5 font-ui text-[11.5px] tabular-nums text-[var(--dd-ink-soft)]"
            data-field="relations"
          >
            <svg aria-hidden viewBox="-6 -6 12 12" width="10" height="10">
              <circle r="3.4" style={{ fill: "var(--w-thread)" }} />
            </svg>
            <Mark on={hl === "relations"} highlight={highlight}>
              {relLabel}
            </Mark>
          </p>
        </div>
      </div>
    </motion.article>
  );
}
