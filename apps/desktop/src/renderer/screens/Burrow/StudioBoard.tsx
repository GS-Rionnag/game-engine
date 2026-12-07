/* The board at the centre of the Burrow (studio spec §6.2): before the first good play build, the brief as a paper
   sheet; after it, the game's screen. The running game itself (the player frame on the latest build) lands with the
   live-game work order; until then the screen shows the build's title card and its status.

   Words from the brief are serif (they are the customer's and the Director's); states and counts are sans. Changes
   cross-fade (180 ms); a new brief version settles the sheet with a small lift. Nothing loops. */
import type { BriefRecord } from "@ce/contracts";
import { AnimatePresence, motion } from "motion/react";
import type { BriefSheet, BuildStatus } from "../../burrow/model/selectors";
import { useMotionReduced } from "../../theme/use-motion-reduced";

export interface StudioBoardProps {
  brief: BriefSheet;
  /** The newest play build (none until the first one). */
  play: BuildStatus;
  /** The newest test build, for the badge. */
  test: BuildStatus;
  /** The game's title once `game.json` exists. */
  title?: string;
  pitch?: string;
}

const EASE = [0.23, 1, 0.32, 1] as const;

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3 py-1.5">
      <dt className="pt-px font-ui text-ui-sm text-muted">{label}</dt>
      <dd className="m-0 font-text text-[14px] leading-[1.35] text-text">{value}</dd>
    </div>
  );
}

const ENGINE: Record<string, string> = {
  phaser: "Phaser",
  pixi: "PixiJS",
  canvas: "Canvas",
  three: "Three.js",
};

function BriefPaper({ sheet, record }: { sheet: BriefSheet; record: BriefRecord }) {
  const b = record.brief;
  const engine = ENGINE[b.engine.value] ?? b.engine.value;
  return (
    <article
      data-testid="board-brief"
      aria-label={`Brief: ${b.title}`}
      className="bw-paper relative flex h-full min-h-0 w-full max-w-[560px] flex-col overflow-hidden rounded-md border border-line bg-surface-raised px-7 pt-6 pb-4 shadow-2"
    >
      <header className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <p className="m-0 font-ui text-micro font-semibold uppercase tracking-[0.08em] text-muted">
            Brief · version {record.version}
          </p>
          <h2 className="m-0 mt-1 font-text text-[26px] font-normal leading-[1.1] tracking-[-0.01em] text-text">
            {b.title}
          </h2>
        </div>
        {sheet.needsApproval ? (
          <span
            data-testid="board-brief-waiting"
            className="mt-1 inline-flex shrink-0 items-center gap-1.5 rounded-full border border-cue-standby/60 px-2.5 py-1 font-ui text-ui-sm font-medium text-warning"
          >
            <span aria-hidden className="size-2 rounded-full bg-cue-standby" />
            Waiting for your OK
          </span>
        ) : (
          <span
            data-testid="board-brief-approved"
            className="bw-stamp mt-0.5 shrink-0 rounded-sm border-2 border-success px-2 py-0.5 font-ui text-ui-sm font-bold uppercase tracking-[0.12em] text-success"
          >
            Approved
          </span>
        )}
      </header>
      <p className="m-0 mt-3 font-text text-read italic leading-[1.4] text-text">{b.pitch}</p>
      <dl className="bw-paper-fields m-0 mt-4 min-h-0 flex-1 divide-y divide-line-soft overflow-hidden border-t border-line-soft">
        <Field label="Core loop" value={b.coreLoop.value} />
        <Field label="Goal" value={b.goal.value} />
        <Field label="Win" value={b.win.value} />
        <Field label="Lose" value={b.lose.value} />
        <Field label="Controls" value={b.controls.value.summary} />
        <Field label="Built with" value={engine} />
      </dl>
    </article>
  );
}

function BuildChip({ test, play }: { test: BuildStatus; play: BuildStatus }) {
  const failing = test.state === "failing";
  return (
    <span
      data-testid="board-build-chip"
      data-state={failing ? "failing" : play.state}
      className="inline-flex items-center gap-1.5 rounded-full bg-surface-raised/90 px-2.5 py-1 font-ui text-ui-sm font-medium text-text shadow-1"
    >
      <span
        aria-hidden
        className={`size-2 rounded-full ${failing ? "bg-danger" : play.stale ? "bg-cue-clear" : "bg-cue-go"}`}
      />
      {failing
        ? `Test build: ${test.errors} ${test.errors === 1 ? "error" : "errors"}`
        : play.stale
          ? "Newer changes building"
          : "Latest build"}
    </span>
  );
}

export function StudioBoard({ brief, play, test, title, pitch }: StudioBoardProps) {
  const reduced = useMotionReduced();
  const view = play.state === "ok" ? "game" : brief.record ? "brief" : "empty";
  const key = view === "brief" ? `brief-${brief.version}` : view;
  return (
    <div
      data-testid="studio-board"
      data-view={view}
      className="relative grid size-full place-items-center overflow-hidden rounded-lg border border-line-soft bg-board-well p-5"
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div
          key={key}
          className="grid size-full min-h-0 place-items-center"
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.985 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.15, ease: EASE } }}
          transition={reduced ? { duration: 0.2 } : { duration: 0.32, ease: EASE }}
        >
          {view === "brief" && brief.record ? (
            <BriefPaper sheet={brief} record={brief.record} />
          ) : view === "game" ? (
            <div
              data-testid="board-game"
              className="bw-screen relative grid size-full place-items-center overflow-hidden rounded-md"
            >
              <div className="max-w-[80%] text-center">
                <p className="m-0 font-ui text-micro font-semibold uppercase tracking-[0.14em] text-[#c9c4ff]/80">
                  Now playing
                </p>
                <h2 className="m-0 mt-2 font-text text-[34px] font-normal leading-[1.05] text-[#f6f1e6]">
                  {title ?? brief.record?.brief.title ?? "Your game"}
                </h2>
                {pitch ? (
                  <p className="m-0 mx-auto mt-3 max-w-[44ch] font-text text-[15px] italic leading-[1.4] text-[#d9d3e8]/85">
                    {pitch}
                  </p>
                ) : null}
              </div>
              <div className="absolute top-3 left-3">
                <BuildChip test={test} play={play} />
              </div>
            </div>
          ) : (
            <p
              data-testid="board-empty"
              className="m-0 max-w-[34ch] text-center font-text text-read italic text-muted"
            >
              The brief appears here once the Director has your answers.
            </p>
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
