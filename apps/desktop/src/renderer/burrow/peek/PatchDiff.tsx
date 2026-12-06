/* The Tinker's patch as a structured diff (Burrow spec section 6, "Peek panel"). One row per change: a sign, the
   path it touched, and the words (added / removed / changed) so colour is never the only signal (DESIGN.md 8). */
import { type DiffKind, type DiffRow, diffSummary, type PatchDiff } from "./patch-diff";

const KIND: Record<DiffKind, { sign: string; word: string; tone: string }> = {
  added: { sign: "+", word: "added", tone: "text-success" },
  removed: { sign: "−", word: "removed", tone: "text-danger" },
  changed: { sign: "~", word: "changed", tone: "text-accent" },
};

function Row({ row }: { row: DiffRow }) {
  const k = KIND[row.kind];
  return (
    <li
      className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-1.5 border-b border-line-soft px-2.5 py-1.5 last:border-b-0"
      data-testid="diff-row"
      data-kind={row.kind}
    >
      <span
        aria-hidden
        className={`pt-px text-center font-ui text-ui font-semibold leading-[1.25] ${k.tone}`}
      >
        {k.sign}
      </span>
      <div className="min-w-0">
        <p className="m-0 break-words font-ui text-ui-sm font-medium text-text">
          <span className="sr-only">{k.word}: </span>
          {row.path}
        </p>
        {row.before !== undefined && (
          <p
            className={`m-0 break-words font-text text-[13px] leading-[1.35] text-muted ${row.after === undefined ? "" : "line-through decoration-faint/70"}`}
          >
            <span className="sr-only">was </span>
            {row.before}
          </p>
        )}
        {row.after !== undefined && (
          <p className="m-0 break-words font-text text-[13px] leading-[1.35] text-text">
            {row.before !== undefined && <span className="sr-only">now </span>}
            {row.after}
          </p>
        )}
      </div>
    </li>
  );
}

/** A path can repeat across ops (a set, then an append on the same field): repeats get a counter, not the index. */
function keyed(rows: readonly DiffRow[]): [string, DiffRow][] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base = `${row.kind}:${row.path}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return [n === 0 ? base : `${base}#${n}`, row];
  });
}

export function PatchDiffView({ diff, className = "" }: { diff: PatchDiff; className?: string }) {
  return (
    <section className={className} aria-label={`Patch to ${diff.slot}`} data-testid="patch-diff">
      <header className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-2">
        <h3 className="m-0 font-ui text-ui-sm font-medium text-muted">
          Patch to <span className="text-text">{diff.slot}</span>
        </h3>
        <span className="font-ui text-ui-sm tabular-nums text-muted">{diffSummary(diff)}</span>
      </header>
      {diff.rows.length > 0 ? (
        <ul className="m-0 list-none overflow-hidden rounded-md border border-line-soft bg-surface p-0">
          {keyed(diff.rows).map(([key, row]) => (
            <Row key={key} row={row} />
          ))}
        </ul>
      ) : (
        <p className="m-0 font-text text-[13px] italic text-muted">Nothing changed.</p>
      )}
      {diff.unchanged > 0 && diff.rows.length > 0 && (
        <p className="m-0 mt-1 font-ui text-micro text-faint">
          {diff.unchanged} already in place, skipped
        </p>
      )}
    </section>
  );
}
