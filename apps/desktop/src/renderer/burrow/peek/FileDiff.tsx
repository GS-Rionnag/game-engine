/* A studio file write as a line diff (spec section 6, Peek). `FileDiffView` fetches the earlier and the new text through
   an injected `loadText(path, hash)` (Phase U wires it to `readProjectFile`; the stories fake it), compares them with
   the bounded diff in file-diff.ts, and shows the result. Deleted, binary, unchanged, empty and too-large files get a
   plain note instead; a write with no known earlier version shows its text whole, unmarked, and says so.

   The text is untrusted bot output: it is only ever rendered as React text children, never as HTML. Added and removed
   lines carry a +/− sign and a screen-reader word as well as a tint, so meaning never rests on colour alone. Long
   lines wrap (nothing scrolls sideways), so the line numbers, signs and tints always stay put. No motion: the view is
   reading material, so reduced motion needs nothing from it. */
import { useEffect, useRef, useState } from "react";
import {
  compareFiles,
  type FileChange,
  type FileContent,
  type FileDiffRow,
  plainFile,
} from "./file-diff";

/** Fetch one version of a file's text (or a binary note). Rejects when it cannot be read. */
export type LoadFileText = (path: string, hash: string) => Promise<FileContent>;

/** The studio write being peeked at, as the parent builds it from `file.written` / `file.deleted` and the file table. */
export interface PeekFileWrite {
  path: string;
  /** The new version's hash. Ignored for a deletion. */
  hash: string;
  /** The version before this write (`WriteRec.prevHash`). Absent for a new file, or when none is known: the text is
   *  then shown whole, with no marks, and says the earlier version is not available. */
  prevHash?: string;
  /** The write event said it created the file. Only then is the file called new. */
  created?: boolean;
  deleted?: boolean;
}

type Loaded = { state: "loading" } | { state: "error" } | { state: "ready"; change: FileChange };

const KIND = {
  // 8% tints: dense enough to read as bands, light enough that line numbers and signs keep 4.5:1 on them.
  add: {
    sign: "+",
    word: "added",
    tone: "text-success",
    wash: "bg-[color-mix(in_srgb,var(--ce-success)_8%,transparent)]",
  },
  del: {
    sign: "−",
    word: "removed",
    tone: "text-danger",
    wash: "bg-[color-mix(in_srgb,var(--ce-danger)_8%,transparent)]",
  },
  ctx: { sign: "", word: "", tone: "text-muted", wash: "" },
} as const;

/** Trailing spaces and tabs of a changed line, so a whitespace-only edit does not look like two identical rows. */
const TRAILING = /^([\s\S]*?)([ \t]+)$/;
const showWhitespace = (ws: string) => ws.replace(/ /g, "·").replace(/\t/g, "→");

function Row({ row }: { row: Exclude<FileDiffRow, { kind: "gap" }> }) {
  const k = KIND[row.kind];
  const no = row.kind === "del" ? row.oldNo : row.newNo;
  const split = row.kind === "ctx" ? null : TRAILING.exec(row.text);
  const body = split ? (split[1] as string) : row.text;
  const trail = split ? (split[2] as string) : "";
  return (
    // The tint is on the row, which is as wide as the panel: lines wrap, nothing scrolls sideways.
    <div
      data-testid="file-diff-row"
      data-kind={row.kind}
      className={`grid grid-cols-[2.5rem_1rem_minmax(0,1fr)] items-baseline ${k.wash}`}
    >
      <span
        aria-hidden
        className="select-none pr-1.5 text-right font-mono text-[11px] leading-[1.55] tabular-nums text-muted"
      >
        {no}
      </span>
      <span
        aria-hidden
        className={`select-none text-center font-mono text-[12px] font-semibold leading-[1.55] ${k.tone}`}
      >
        {k.sign}
      </span>
      <code className="min-w-0 whitespace-pre-wrap pr-3 font-mono text-[12px] leading-[1.55] text-text [overflow-wrap:anywhere] [tab-size:4]">
        {k.word && <span className="sr-only">{k.word}: </span>}
        {body}
        {trail && (
          <>
            <span aria-hidden className="text-muted opacity-60">
              {showWhitespace(trail)}
            </span>
            <span className="sr-only"> (trailing whitespace)</span>
          </>
        )}
      </code>
    </div>
  );
}

function Gap({ hidden }: { hidden: number }) {
  return (
    <div
      data-testid="file-diff-gap"
      className="border-y border-line-soft bg-board-well px-3 py-0.5 text-center font-ui text-micro text-muted"
    >
      <span aria-hidden>⋯ </span>
      {hidden} unchanged lines
    </div>
  );
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function note(change: Exclude<FileChange, { kind: "diff" } | { kind: "no-earlier" }>): string {
  switch (change.kind) {
    case "deleted":
      return "This file was deleted.";
    case "binary": {
      const size = change.bytes === undefined ? "" : ` (${plural(change.bytes, "byte")})`;
      return `A binary file${change.mime ? `, ${change.mime}` : ""}${size}. There is no text to compare.`;
    }
    case "unchanged":
      return "No changes: the new text matches the earlier version.";
    case "unchanged-whitespace":
      return change.only === "line-endings"
        ? "Only line endings changed: every line reads the same."
        : "Only the final newline changed: every line reads the same.";
    case "empty":
      return "A new, empty file.";
    case "too-large":
      return "This file is too large to compare.";
  }
}

function Rows({
  rows,
  omitted,
  label,
}: {
  rows: readonly FileDiffRow[];
  omitted: number;
  label: string;
}) {
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a plain labelled block of rows; there is no list or table semantics to claim */}
      <div
        role="group"
        aria-label={label}
        data-testid="file-diff-rows"
        className="overflow-hidden rounded-md border border-line-soft bg-surface py-1"
      >
        {rows.map((row, i) =>
          row.kind === "gap" ? (
            // Rows never reorder: the index is the identity of a position in a fixed text.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            <Gap key={i} hidden={row.hidden} />
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            <Row key={i} row={row} />
          ),
        )}
      </div>
      {omitted > 0 && (
        <p
          data-testid="file-diff-more"
          className="m-0 mt-1 font-ui text-ui-sm tabular-nums text-muted"
        >
          {omitted.toLocaleString("en-US")} more {omitted === 1 ? "line" : "lines"} not shown
        </p>
      )}
    </>
  );
}

function summaryOf(change: FileChange): string | null {
  if (change.kind === "diff") {
    return `${change.created ? "new file · " : ""}${change.added} added · ${change.removed} removed`;
  }
  return change.kind === "no-earlier" ? "earlier version not available" : null;
}

function ChangeView({ path, change }: { path: string; change: FileChange }) {
  const summary = summaryOf(change);
  return (
    <section aria-label={`Changes to ${path}`} data-testid="file-diff">
      <header className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-2">
        <h3 className="m-0 min-w-0 truncate font-ui text-ui-sm font-medium text-muted">
          <span className="text-text" title={path}>
            {path}
          </span>
        </h3>
        {summary && (
          <span
            data-testid="file-diff-summary"
            className="font-ui text-ui-sm tabular-nums text-muted"
          >
            {summary}
          </span>
        )}
      </header>
      {change.kind === "diff" ? (
        <Rows rows={change.rows} omitted={change.omitted} label={`Diff of ${path}`} />
      ) : change.kind === "no-earlier" ? (
        <>
          <p
            role="status"
            data-testid="file-diff-banner"
            className="m-0 mb-1.5 font-text text-[13px] italic leading-[1.4] text-muted"
          >
            Earlier version not available, so nothing is marked as changed. This is the new text.
          </p>
          <Rows rows={change.rows} omitted={change.omitted} label={`Text of ${path}`} />
        </>
      ) : (
        <p
          role="status"
          data-testid="file-diff-note"
          data-kind={change.kind}
          className="m-0 rounded-md border border-line-soft bg-surface-raised px-2.5 py-2 font-text text-[13.5px] leading-[1.4] text-muted"
        >
          {note(change)}
        </p>
      )}
    </section>
  );
}

async function load(file: PeekFileWrite, loadText: LoadFileText): Promise<FileChange> {
  if (file.deleted) return { kind: "deleted" };
  // "New file" only when the write event said so; a missing earlier hash on an edit is not the same thing.
  if (file.created === true) return compareFiles(null, await loadText(file.path, file.hash));
  if (file.prevHash === undefined) return plainFile(await loadText(file.path, file.hash));
  const [before, after] = await Promise.all([
    loadText(file.path, file.prevHash),
    loadText(file.path, file.hash),
  ]);
  return compareFiles(before, after);
}

export function FileDiffView({
  file,
  loadText,
  onSettled,
}: {
  file: PeekFileWrite;
  loadText: LoadFileText;
  /** Called once the text has loaded (or failed) and the view has its final height. */
  onSettled?: () => void;
}) {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const settled = useRef(onSettled);
  settled.current = onSettled;
  useEffect(() => {
    if (loaded.state !== "loading") settled.current?.();
  }, [loaded.state]);
  const { path, hash, prevHash, created, deleted } = file;
  // The parent may rebuild `file` and `loadText` every render: refetch on the file's values, never on identity.
  const loader = useRef(loadText);
  loader.current = loadText;
  useEffect(() => {
    let live = true;
    setLoaded({ state: "loading" });
    load({ path, hash, prevHash, created, deleted }, loader.current).then(
      (change) => live && setLoaded({ state: "ready", change }),
      () => live && setLoaded({ state: "error" }),
    );
    return () => {
      live = false;
    };
  }, [path, hash, prevHash, created, deleted]);

  if (loaded.state === "ready") return <ChangeView path={path} change={loaded.change} />;
  return (
    <section aria-label={`Changes to ${path}`} data-testid="file-diff">
      <p
        role="status"
        data-testid="file-diff-note"
        data-kind={loaded.state}
        className="m-0 rounded-md border border-line-soft bg-surface-raised px-2.5 py-2 font-text text-[13.5px] italic leading-[1.4] text-muted"
      >
        {loaded.state === "loading"
          ? `Loading changes to ${path}…`
          : `Could not load ${path}. The earlier version may no longer be kept.`}
      </p>
    </section>
  );
}
