/* The board at the centre of the Burrow (studio spec §6.2, R/Q G42). What it shows, first match wins:
   - an unsupported build (an older studio's journal): the card that says so, in place of the board;
   - an open question round: the round card (the customer answers here);
   - a brief waiting for approval: the brief sheet with Approve / Approve with edits;
   - after the first good play build: the live game, the latest play dist in a sandboxed frame (`ce-game:`, scripts
     only; its audio waits for a click inside it);
   - else the approved brief as a paper sheet, or a line saying the brief comes after the answers.
   Needs-you cards (budget, fuzz waiver) queue behind the round and the brief: while either asks, they wait as one line
   at the board's foot; otherwise the first docks there, in the board's flow, under the game (never over it).

   Words from the brief are serif (they are the customer's and the Director's); states and counts are sans. Changes
   cross-fade (180 ms); a new brief version settles the sheet with a small lift. Nothing loops. */
import type { BriefEdits, BriefRecord, StudioAnswer } from "@ce/contracts";
import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { NeedsYouDot, NeedsYouStyles } from "../../burrow/director/needs-you";
import type { BriefSheet, BuildStatus, RoundView } from "../../burrow/model/selectors";
import { BriefSheet as BriefApproval } from "../../studio/BriefSheet";
import { UnsupportedCard } from "../../studio/NeedsYouCards";
import { RoundCard } from "../../studio/RoundCard";
import { sameWords } from "../../studio/studio-model";
import { useMotionReduced } from "../../theme/use-motion-reduced";

export interface NeedsItem {
  id: string;
  label: string;
  node: ReactNode;
}

export interface StudioBoardProps {
  brief: BriefSheet;
  /** The newest play build (none until the first one). */
  play: BuildStatus;
  /** The newest test build, for the badge. */
  test: BuildStatus;
  /** The game's title once `game.json` exists. */
  title?: string;
  pitch?: string;
  /** The newest question round; the card shows while it is open and `onAnswer` is given. */
  round?: RoundView | null;
  onAnswer?: (round: number, answers: StudioAnswer[]) => Promise<void>;
  /** Approve (with edits) the waiting brief; without it the brief only shows. */
  onApprove?: (version: number, edits?: BriefEdits) => Promise<void>;
  /** The latest play dist's page (`ce-game://…`); without it the game shows as its title card. */
  gameSrc?: string;
  /** The game's viewport (game.json), for the frame's shape. */
  viewport?: { width: number; height: number };
  /** The build can't continue here (an older studio's journal). */
  unsupported?: boolean;
  onNewBuild?: () => void;
  /** Needs-you cards in their order (the budget first); each with its title for the queued line. */
  needs?: readonly NeedsItem[];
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
      {sameWords(b.pitch, b.title) ? null : (
        <p className="m-0 mt-3 font-text text-read italic leading-[1.4] text-text">{b.pitch}</p>
      )}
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

function GameFrame({
  src,
  viewport,
  title,
}: {
  src: string;
  viewport?: { width: number; height: number };
  title: string;
}) {
  const w = viewport?.width ?? 16;
  const h = viewport?.height ?? 9;
  return (
    <div className="grid size-full min-h-0 place-items-center [container-type:size]">
      <iframe
        data-testid="board-game-frame"
        title={`${title}: the game`}
        src={src}
        // Scripts only: no same-origin, no forms, no popups, no top navigation (C22). Audio waits for a click inside.
        sandbox="allow-scripts"
        allow=""
        referrerPolicy="no-referrer"
        className="block rounded-sm border-0 bg-black shadow-2"
        style={{
          aspectRatio: `${w} / ${h}`,
          width: `min(100cqw, calc(100cqh * ${w} / ${h}))`,
        }}
      />
    </div>
  );
}

export function StudioBoard({
  brief,
  play,
  test,
  title,
  pitch,
  round,
  onAnswer,
  onApprove,
  gameSrc,
  viewport,
  unsupported = false,
  onNewBuild,
  needs = [],
}: StudioBoardProps) {
  const reduced = useMotionReduced();
  const view = unsupported
    ? "unsupported"
    : round?.open && onAnswer
      ? "round"
      : brief.needsApproval && brief.record && onApprove
        ? "approve"
        : play.state === "ok"
          ? "game"
          : brief.record
            ? "brief"
            : "empty";
  const key =
    view === "brief" || view === "approve"
      ? `${view}-${brief.version}`
      : view === "round"
        ? `round-${round?.n}`
        : view;
  const gameTitle = title ?? brief.record?.brief.title ?? "Your game";
  // The round and the brief come first: other needs-you cards wait behind them.
  const queued = view === "round" || view === "approve";
  return (
    <div
      data-testid="studio-board"
      data-view={view}
      className="relative grid size-full grid-rows-[minmax(0,1fr)_auto] overflow-hidden rounded-lg border border-line-soft bg-board-well p-5"
    >
      <div className="relative grid min-h-0 place-items-center">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div
            key={key}
            className="grid size-full min-h-0 place-items-center"
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.15, ease: EASE } }}
            transition={reduced ? { duration: 0.2 } : { duration: 0.32, ease: EASE }}
          >
            {view === "unsupported" ? (
              <UnsupportedCard {...(onNewBuild ? { onNewBuild } : {})} />
            ) : view === "round" && round && onAnswer ? (
              <RoundCard
                round={round.n}
                questions={round.questions}
                onAnswer={(answers) => onAnswer(round.n, answers)}
              />
            ) : view === "approve" && onApprove ? (
              <BriefApproval sheet={brief} onApprove={onApprove} />
            ) : view === "brief" && brief.record ? (
              <BriefPaper sheet={brief} record={brief.record} />
            ) : view === "game" && gameSrc ? (
              <div
                data-testid="board-game"
                data-live="true"
                data-check-frame="Game"
                className="bw-screen relative grid size-full min-h-0 place-items-stretch overflow-hidden rounded-md p-2.5 pt-10"
              >
                <GameFrame src={gameSrc} title={gameTitle} {...(viewport ? { viewport } : {})} />
                <div className="absolute top-2.5 left-3">
                  <BuildChip test={test} play={play} />
                </div>
              </div>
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
                    {gameTitle}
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
      {needs.length === 0 ? null : queued ? (
        <p
          data-testid="board-needs-queued"
          className="m-0 mt-2.5 flex min-w-0 items-center justify-center gap-2 font-ui text-ui-sm text-muted"
        >
          <NeedsYouStyles />
          <NeedsYouDot pulse={false} />
          <span
            className="min-w-0 truncate"
            data-truncate-ok=""
            title={needs.map((n) => n.label).join(" · ")}
          >
            Next, after this: {needs.map((n) => n.label).join(" · ")}
          </span>
        </p>
      ) : (
        <div
          data-testid="board-needs"
          data-needs={needs[0]?.id}
          className="mt-3 flex min-w-0 flex-col items-center gap-1.5"
        >
          {needs[0]?.node}
          {needs.length > 1 ? (
            <p className="m-0 font-ui text-ui-sm text-muted">
              Then:{" "}
              {needs
                .slice(1)
                .map((n) => n.label)
                .join(" · ")}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
