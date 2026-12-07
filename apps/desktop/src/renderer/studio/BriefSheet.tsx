/* The brief sheet (R/Q G42): the Director's proposal on the board, waiting for the customer. A paper sheet: the title
   and pitch, a revision's diff against the approved version, then every field (the Director's own choices marked).
   "Approve" approves it as it stands; "Approve with edits" turns the text fields into inputs and approves the edited
   brief (line breaks stripped, N4: each edited field is the customer's from then on).

   The brief-edit event order (C1/C3): the engine journals the customer's edits as a customer-authored proposal and
   approves it right after. Such a proposal never asks for the customer again: the sheet says it is being approved.
   Words from the brief are serif; labels, states and buttons sans. */
import type { BriefEdits } from "@ce/contracts";
import { useId, useState } from "react";
import type { BriefSheet as BriefSheetView } from "../burrow/model/selectors";
import { Button } from "../components/Button";
import { NeedsYouBadge } from "./NeedsYouBadge";
import {
  briefEdits,
  briefRows,
  EDITABLE,
  type EditableField,
  editableText,
  FIELD_LABEL,
  sameWords,
} from "./studio-model";

export interface BriefSheetProps {
  sheet: BriefSheetView;
  /** Approves `version` (with the customer's edits); rejects with plain words when the studio refused. */
  onApprove: (version: number, edits?: BriefEdits) => Promise<void>;
  className?: string;
}

function EditField({
  field,
  label,
  max,
  value,
  onChange,
  locked,
}: {
  field: EditableField;
  label: string;
  max: number;
  value: string;
  onChange: (v: string) => void;
  locked: boolean;
}) {
  const id = useId();
  const long = max > 100;
  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] items-start gap-3 py-2">
      <label htmlFor={id} className="pt-1.5 font-ui text-ui-sm text-muted">
        {label}
      </label>
      {long ? (
        <textarea
          id={id}
          rows={2}
          maxLength={max}
          value={value}
          disabled={locked}
          data-testid={`brief-edit-${field}`}
          onChange={(e) => onChange(e.target.value)}
          className="block w-full resize-none rounded-md border border-line bg-surface px-2.5 py-1.5 font-text text-[14px] leading-[1.4] text-text focus-visible:border-accent focus-visible:outline-none"
        />
      ) : (
        <input
          id={id}
          maxLength={max}
          value={value}
          disabled={locked}
          data-testid={`brief-edit-${field}`}
          onChange={(e) => onChange(e.target.value)}
          className="block h-8 w-full rounded-md border border-line bg-surface px-2.5 font-text text-[14px] text-text focus-visible:border-accent focus-visible:outline-none"
        />
      )}
    </div>
  );
}

export function BriefSheet({ sheet, onApprove, className = "" }: BriefSheetProps) {
  const record = sheet.record;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Partial<Record<EditableField, string>>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headingId = useId();
  if (!record) return null;
  const b = record.brief;
  const byCustomer = record.by === "customer";
  const waiting = sheet.needsApproval && !byCustomer;
  const result = briefEdits(b, draft);
  const diff = sheet.diff?.changes ?? [];

  const approve = (edits?: BriefEdits) => {
    if (sending || sheet.version === null) return;
    setSending(true);
    setError(null);
    onApprove(sheet.version, edits).then(
      () => setSending(false),
      (e: unknown) => {
        setSending(false);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };

  return (
    <article
      data-testid="brief-sheet"
      data-check-frame="Brief sheet"
      data-mode={editing ? "edit" : "read"}
      data-version={record.version}
      aria-labelledby={headingId}
      className={`bw-paper flex h-full min-h-0 w-full max-w-[600px] flex-col overflow-hidden rounded-md border border-line bg-surface-raised shadow-2 ${className}`}
    >
      <header className="flex shrink-0 items-start gap-4 border-b border-line-soft px-5 pt-3.5 pb-3">
        <div className="min-w-0 flex-1">
          <p className="m-0 font-ui text-micro font-semibold uppercase tracking-[0.08em] text-muted">
            {sheet.isRevision ? "Revised brief" : "Brief"} · version {record.version}
          </p>
          <h2
            id={headingId}
            className="m-0 mt-0.5 line-clamp-2 break-words font-text text-[21px] font-normal leading-[1.15] tracking-[-0.01em] text-text"
          >
            {b.title}
          </h2>
        </div>
        {waiting ? (
          <NeedsYouBadge label="Waiting for your OK" className="mt-0.5" />
        ) : (
          <span className="mt-0.5 inline-flex shrink-0 items-center rounded-full bg-accent-wash px-2.5 py-1 font-ui text-ui-sm font-medium whitespace-nowrap text-accent">
            Approving your edits…
          </span>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-3 pb-4">
        {editing ? (
          <div data-testid="brief-edit-fields" className="divide-y divide-line-soft">
            {EDITABLE.map((f) => (
              <EditField
                key={f.field}
                {...f}
                locked={sending}
                value={draft[f.field] ?? editableText(b, f.field)}
                onChange={(v) => setDraft((d) => ({ ...d, [f.field]: v }))}
              />
            ))}
          </div>
        ) : (
          <>
            {sameWords(b.pitch, b.title) ? null : (
              <p className="m-0 font-text text-read italic leading-[1.45] text-text">{b.pitch}</p>
            )}
            {diff.length > 0 ? (
              <section
                data-testid="brief-diff"
                aria-label={`Changes since version ${sheet.diff?.from}`}
                className="mt-3 rounded-sm border border-line-soft bg-surface px-3.5 py-2.5"
              >
                <p className="m-0 font-ui text-ui-sm font-semibold text-text">
                  Changed since version {sheet.diff?.from}
                </p>
                <ul className="m-0 mt-1.5 flex list-none flex-col gap-1.5 p-0">
                  {diff.map((c) => (
                    <li key={c.field} className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3">
                      <span className="pt-px font-ui text-ui-sm text-muted">
                        {FIELD_LABEL[c.field]}
                      </span>
                      <span className="min-w-0 font-text text-[14px] leading-[1.35]">
                        <del className="text-muted decoration-danger/70">{c.before || "—"}</del>
                        <span aria-hidden className="px-1.5 font-ui text-faint">
                          →
                        </span>
                        <ins className="text-text no-underline">{c.after || "—"}</ins>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <dl
              className={`m-0 divide-y divide-line-soft ${sameWords(b.pitch, b.title) && diff.length === 0 ? "-mt-1.5" : "mt-3 border-t border-line-soft"}`}
            >
              {briefRows(b).map((r) => (
                <div
                  key={r.field}
                  data-field={r.field}
                  className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 py-1.5"
                >
                  <dt data-align="term" className="pt-px font-ui text-ui-sm text-muted">
                    {r.label}
                  </dt>
                  <dd
                    data-align="value"
                    className="m-0 min-w-0 break-words font-text text-[14px] leading-[1.35] text-text"
                  >
                    {r.value}
                    {r.director ? (
                      <span className="ml-1.5 whitespace-nowrap font-ui text-micro text-muted">
                        Director's choice
                      </span>
                    ) : null}
                  </dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </div>

      {waiting ? (
        <footer className="flex shrink-0 items-center gap-3 border-t border-line-soft px-5 py-2.5">
          <p
            className={`m-0 min-w-0 flex-1 font-ui text-ui-sm ${error || (editing && result.problem) ? "text-danger" : "text-muted"}`}
            role={error ? "alert" : undefined}
            aria-live="polite"
          >
            {error ??
              (editing
                ? (result.problem ??
                  (result.changed.length > 0
                    ? `${result.changed.length} ${result.changed.length === 1 ? "field" : "fields"} changed`
                    : "Change any field, then approve."))
                : "Nothing is built until you approve.")}
          </p>
          {editing ? (
            <>
              <Button
                variant="ghost"
                disabled={sending}
                onClick={() => {
                  setEditing(false);
                  setDraft({});
                  setError(null);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                data-testid="brief-approve-edits"
                disabled={result.edits === null}
                loading={sending}
                loadingLabel="Approving…"
                onClick={() => result.edits && approve(result.edits)}
              >
                Approve with edits
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="secondary"
                data-testid="brief-edit"
                disabled={sending}
                onClick={() => setEditing(true)}
              >
                Approve with edits
              </Button>
              <Button
                variant="primary"
                data-testid="brief-approve"
                loading={sending}
                loadingLabel="Approving…"
                onClick={() => approve()}
              >
                Approve
              </Button>
            </>
          )}
        </footer>
      ) : null}
    </article>
  );
}
