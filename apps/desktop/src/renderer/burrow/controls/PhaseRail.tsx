/* The phase rail (Burrow spec section 6): the plan as seven phases with live counts from the order DAG.
   Prop-driven: pass the orders, the pure phase-model folds them. Nothing here changes size when counts change:
   every phase always draws its bar, its label and a reserved count line. Bars fill by sliding a full-width layer
   (transform only), done is inked, running is green, failures are marked with a glyph as well as colour. */
import { useMemo } from "react";
import { useMotionReduced } from "../../theme/use-motion-reduced";
import { buildPhases, type PhaseOrder, type PhaseSummary } from "./phase-model";

export interface PhaseRailProps {
  /** Every order of the build: the rail folds them into phases itself. */
  orders: readonly PhaseOrder[];
  /** True for a studio build (Questions → Brief → … → Play-test), false for a mystery build. Left out, the rail goes
   *  by the orders: see `railKindOf`. */
  studio?: boolean;
  className?: string;
}

/** A layer that slides in from the left until `ratio` of the track is covered. The stripes never stretch. */
function Fill({
  ratio,
  className,
  reduced,
}: {
  ratio: number;
  className: string;
  reduced: boolean;
}) {
  return (
    <span
      aria-hidden
      className={`absolute inset-0 ${className} ${reduced ? "" : "transition-transform duration-300 ease-out-strong"}`}
      style={{ transform: `translateX(${(ratio - 1) * 100}%)` }}
    />
  );
}

function Bar({
  phase,
  current,
  reduced,
}: {
  phase: PhaseSummary;
  current: boolean;
  reduced: boolean;
}) {
  const t = Math.max(phase.total, 1);
  const done = phase.done / t;
  const failed = (phase.done + phase.failed) / t;
  const running = (phase.done + phase.failed + phase.running) / t;
  return (
    // The wrapper is always the same height; only the bar inside grows for the current phase.
    <span aria-hidden className="flex h-2 items-center">
      <span
        className={`relative block w-full overflow-hidden rounded-full bg-line-soft ${reduced ? "" : "transition-[height] duration-200 ease-out-strong"} ${current ? "h-2" : "h-1.5"}`}
      >
        <Fill ratio={running} reduced={reduced} className="bg-cue-go" />
        <Fill ratio={failed} reduced={reduced} className="bg-danger" />
        <Fill ratio={done} reduced={reduced} className="bg-text" />
      </span>
    </span>
  );
}

function Check() {
  return (
    <svg aria-hidden viewBox="0 0 12 12" className="size-3 shrink-0" fill="none">
      <path
        d="M2.5 6.3 5 8.8l4.5-5.3"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Item({
  phase,
  current,
  index,
  last,
  reduced,
}: {
  phase: PhaseSummary;
  current: boolean;
  index: number;
  last: boolean;
  reduced: boolean;
}) {
  const settled = phase.status === "done";
  const idle = phase.total === 0;
  // Tooltips line up with the rail's ends so they never hang outside it.
  const align = index === 0 ? "left-0" : last ? "right-0" : "left-1/2 -translate-x-1/2";
  return (
    <li
      aria-current={current ? "step" : undefined}
      data-testid={`phase-${phase.id}`}
      data-status={phase.status}
      className="group relative min-w-0"
    >
      <div
        className={`flex flex-col gap-1.5 rounded-sm px-1.5 py-1.5 ${reduced ? "" : "transition-colors duration-150 ease-out-strong"} ${current ? "bg-accent-wash" : "group-hover:bg-line-soft"}`}
      >
        <Bar phase={phase} current={current} reduced={reduced} />
        <span
          className={`truncate font-ui text-ui-sm font-medium ${current || settled ? "text-text" : "text-muted"}`}
        >
          {phase.label}
        </span>
        {/* The count line always exists, so a count appearing or changing moves nothing. */}
        <span
          aria-hidden
          className="flex h-3.5 items-center gap-1.5 font-ui text-micro tabular-nums"
        >
          <span
            className={`inline-flex min-w-[2.25ch] items-center gap-0.5 ${settled ? "text-text" : "text-muted"}`}
            data-testid={`phase-${phase.id}-count`}
          >
            {settled ? <Check /> : null}
            {idle ? "–" : `${phase.done}/${phase.total}`}
          </span>
          <span
            className={`size-1.5 shrink-0 rounded-full bg-cue-go ${phase.running > 0 ? "" : "invisible"}`}
            data-testid={`phase-${phase.id}-running`}
          />
          <span
            className={`grid size-3.5 shrink-0 place-items-center rounded-full bg-danger font-bold text-[9px] leading-none text-canvas ${phase.failed > 0 ? "" : "invisible"}`}
            data-testid={`phase-${phase.id}-failed`}
          >
            !
          </span>
        </span>
        {/* The same facts in words, for screen readers (the visual counts above are shorthand). */}
        <span className="sr-only">
          {phase.label}, {phase.gloss}: {phase.counts}
          {current ? " (in progress now)" : ""}
        </span>
      </div>
      <span
        aria-hidden
        className={`pointer-events-none absolute top-full z-10 mt-1 w-max max-w-[15rem] rounded-md border border-line bg-surface-raised px-2.5 py-1.5 font-ui text-ui-sm text-text opacity-0 shadow-2 ${reduced ? "" : "transition-opacity duration-120 ease-out-strong"} group-hover:opacity-100 ${align}`}
        data-testid={`phase-${phase.id}-tip`}
      >
        <span className="block font-medium">
          {phase.label} <span className="font-normal text-muted">· {phase.gloss}</span>
        </span>
        <span className="mt-0.5 block text-muted">{phase.counts}</span>
      </span>
    </li>
  );
}

/** Columns follow the label length (never narrower than a 7-letter word, so the count line has room), so a long label
 *  like "Art & Sound" is never cut. The widths depend only on the labels: the rail never shifts while a build runs. */
function columnsFor(phases: readonly PhaseSummary[]): string {
  return phases.map((p) => `minmax(0, ${Math.max(p.label.length, 7)}fr)`).join(" ");
}

export function PhaseRail({ orders, studio, className = "" }: PhaseRailProps) {
  const reduced = useMotionReduced();
  const { phases, current } = useMemo(
    () => buildPhases(orders, studio === undefined ? {} : { studio }),
    [orders, studio],
  );
  return (
    <ol
      aria-label="Build phases"
      className={`m-0 grid list-none gap-x-0.5 p-0 ${className}`}
      style={{ gridTemplateColumns: columnsFor(phases) }}
    >
      {phases.map((phase, i) => (
        <Item
          key={phase.id}
          phase={phase}
          current={phase.id === current}
          index={i}
          last={i === phases.length - 1}
          reduced={reduced}
        />
      ))}
    </ol>
  );
}
