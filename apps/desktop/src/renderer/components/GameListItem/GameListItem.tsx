import { useId } from "react";
import { Button } from "../Button";
import { CueLight } from "../CueLight";
import { formatRelativeDate } from "./relative-date";

export type GameStatus = "ready" | "building" | "failed";

export interface GameSummary {
  id: string;
  title: string;
  logline: string;
  /** Last change: Date, epoch ms or ISO string. Shown relative ("3 days ago"). */
  updatedAt: Date | number | string;
  /** Kind of game, e.g. "Mystery". */
  type?: string;
  /** Board snapshot. A porcelain placeholder is drawn when absent. */
  thumbnailSrc?: string;
  status?: GameStatus;
}

export interface GameListItemProps {
  game: GameSummary;
  /** Play (ready), view the build (building) or see why it stopped (failed). */
  onOpen: (id: string) => void;
  onRename?: (id: string) => void;
  /** No confirmation: the shelf offers an undo toast instead (DESIGN.md 5). */
  onDelete?: (id: string) => void;
  /** Injectable clock so relative dates are stable in stories and tests. */
  now?: Date | number;
  className?: string;
}

const OPEN_LABEL: Record<GameStatus, string> = {
  ready: "Play",
  building: "View build",
  failed: "See why",
};

// A quiet lattice standing in for the board: the world's board line at low strength, with one ivory piece.
const LATTICE = [
  "repeating-linear-gradient(45deg, color-mix(in srgb, var(--w-board-line) 16%, transparent) 0 1px, transparent 1px 10px)",
  "repeating-linear-gradient(-45deg, color-mix(in srgb, var(--w-board-line) 16%, transparent) 0 1px, transparent 1px 10px)",
].join(", ");

function Thumbnail({ title, src }: { title: string; src?: string }) {
  return (
    <div className="relative h-[60px] w-[88px] shrink-0 overflow-hidden rounded-sm border border-line-soft bg-board shadow-1 transition-transform duration-180 ease-out-strong group-hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-y-0">
      {src ? (
        <img src={src} alt="" className="size-full object-cover" draggable={false} />
      ) : (
        <div className="grid size-full place-items-center" style={{ backgroundImage: LATTICE }}>
          <span
            aria-hidden
            className="grid size-6 place-items-center rounded-full border border-line bg-[var(--w-piece)] font-text text-[13px] font-medium text-[var(--w-piece-ink)] shadow-1"
          >
            {title.trim().charAt(0).toUpperCase()}
          </span>
        </div>
      )}
    </div>
  );
}

/** A saved game on the shelf: board thumbnail, serif title and logline, relative date, one clear way in. */
export function GameListItem({
  game,
  onOpen,
  onRename,
  onDelete,
  now,
  className = "",
}: GameListItemProps) {
  const uid = useId();
  const titleId = `game-${uid}`;
  const status = game.status ?? "ready";
  const date = formatRelativeDate(game.updatedAt, now);
  const secondaryActions = onRename || onDelete;

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the row click is a mouse convenience; the open button is the keyboard and screen-reader path
    <article
      aria-labelledby={titleId}
      data-status={status}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest("button")) onOpen(game.id);
      }}
      className={`group relative flex cursor-pointer items-center gap-4 rounded-md border border-line-soft bg-surface p-3 transition-colors duration-180 ease-out-strong hover:bg-surface-raised has-[[data-open]:focus-visible]:outline-2 has-[[data-open]:focus-visible]:outline-offset-2 has-[[data-open]:focus-visible]:outline-focus ${className}`}
    >
      <Thumbnail title={game.title} src={game.thumbnailSrc} />

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h3
          id={titleId}
          className="m-0 truncate font-text text-[17px] font-medium leading-[1.25] text-text"
        >
          {game.title}
        </h3>
        <p className="m-0 line-clamp-2 font-text text-read text-muted">{game.logline}</p>
        <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-ui-sm text-muted">
          {status === "building" ? (
            <span className="inline-flex items-center gap-1.5 text-text">
              <CueLight state="go" decorative />
              Building
              <span aria-hidden className="text-faint">
                ·
              </span>
            </span>
          ) : null}
          {status === "failed" ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-danger">
              <CueLight state="error" decorative />
              Stopped
              <span aria-hidden className="text-faint">
                ·
              </span>
            </span>
          ) : null}
          {game.type ? (
            <>
              <span>{game.type}</span>
              <span aria-hidden className="text-faint">
                ·
              </span>
            </>
          ) : null}
          <span className="tabular-nums">{date}</span>
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {secondaryActions ? (
          <div className="flex items-center gap-0.5 opacity-0 transition-opacity duration-180 ease-out-strong focus-within:opacity-100 group-hover:opacity-100 motion-reduce:opacity-100">
            {onRename ? (
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Rename ${game.title}`}
                onClick={() => onRename(game.id)}
              >
                Rename
              </Button>
            ) : null}
            {onDelete ? (
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Delete ${game.title}`}
                onClick={() => onDelete(game.id)}
                className="hover:text-danger"
              >
                Delete
              </Button>
            ) : null}
          </div>
        ) : null}
        {/* The row draws the focus ring (has-[...] above), so the button's own outline is replaced, not removed. */}
        <Button
          data-open
          variant={status === "ready" ? "primary" : "secondary"}
          size="sm"
          aria-label={`${OPEN_LABEL[status]} ${game.title}`}
          onClick={() => onOpen(game.id)}
          className="focus-visible:outline-none"
        >
          {OPEN_LABEL[status]}
        </Button>
      </div>
    </article>
  );
}
