/* The round card (R/Q G42): one question round on the board, in place of the legacy QuestionCard. The Director's free
   questions and the engine's cards (enum and picker kinds) in one paper card: the questions scroll, the header and the
   footer stay. Single cards are radio groups, multi cards checkbox groups; the engine's recommended value is
   preselected and marked "Suggested"; "You decide" hands a question to the Director where the card allows it; the
   player-role and featured cards are searchable lists. Words from the Director are serif; choices and states are sans.

   Answers leave once, on "Send answers" (host-origin IPC); while they travel the card is locked. Nothing loops. */
import type { StudioAnswer, StudioQuestion } from "@ce/contracts";
import { useId, useMemo, useState } from "react";
import { Button } from "../components/Button";
import { NeedsYouBadge } from "./NeedsYouBadge";
import {
  cardHint,
  type Draft,
  draftAnswer,
  filterOptions,
  initialDraft,
  pickBounds,
  roundAnswers,
  togglePick,
} from "./studio-model";

export interface RoundCardProps {
  round: number;
  questions: readonly StudioQuestion[];
  /** Sends the round's answers; rejects with plain words when the studio refused them. */
  onAnswer: (answers: StudioAnswer[]) => Promise<void>;
  className?: string;
}

/** A chip's state mark: an empty ring (pick one) or box (pick several) that fills with a tick when chosen. */
function Box({ on, round }: { on: boolean; round: boolean }) {
  return (
    <span
      aria-hidden
      className={`grid size-3.5 shrink-0 place-items-center border ${round ? "rounded-full" : "rounded-xs"} ${on ? "border-accent bg-accent-fill text-on-accent" : "border-faint bg-surface-raised text-transparent"}`}
    >
      <Check on={on} />
    </span>
  );
}

function Check({ on }: { on: boolean }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 12 12"
      className={`size-3 shrink-0 ${on ? "opacity-100" : "opacity-0"}`}
    >
      <path
        d="M2.5 6.2 5 8.6l4.5-5.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const CHIP =
  "inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-sm border px-2.5 py-1 text-left font-ui text-ui transition-[background-color,border-color,color] duration-120 ease-out-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:pointer-events-none";
const CHIP_OFF = "border-line bg-surface text-text hover:border-faint";
const CHIP_ON = "border-accent bg-accent-wash text-accent";

function Chips({
  q,
  draft,
  onChange,
  locked,
}: {
  q: StudioQuestion;
  draft: Draft;
  onChange: (d: Draft) => void;
  locked: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {q.options.map((o) => {
        const multi = pickBounds(q).max > 1;
        const on = draft.picked.includes(o.value);
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            disabled={locked}
            title={o.explain}
            data-testid="round-option"
            data-value={o.value}
            onClick={() => onChange(togglePick(q, draft, o.value))}
            className={`${CHIP} ${on ? CHIP_ON : CHIP_OFF}`}
          >
            <Box on={on} round={!multi} />
            <span className="min-w-0 break-words">{o.label}</span>
            {q.recommended === o.value ? (
              <span className="ml-0.5 shrink-0 rounded-xs bg-surface-raised px-1 py-0.5 font-ui text-micro font-semibold uppercase tracking-[0.06em] text-muted">
                Suggested
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

function Picker({
  q,
  draft,
  onChange,
  locked,
}: {
  q: StudioQuestion;
  draft: Draft;
  onChange: (d: Draft) => void;
  locked: boolean;
}) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => filterOptions(q.options, query), [q.options, query]);
  const multi = pickBounds(q).max > 1;
  const searchId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={searchId} className="sr-only">
        Search the choices
      </label>
      <input
        id={searchId}
        type="search"
        value={query}
        disabled={locked}
        placeholder="Search"
        data-testid="round-search"
        onChange={(e) => setQuery(e.target.value)}
        className="h-8 w-full rounded-md border border-line bg-surface px-2.5 font-ui text-ui text-text placeholder:text-faint focus-visible:border-accent focus-visible:outline-none"
      />
      <div className="max-h-[168px] overflow-y-auto rounded-md border border-line-soft bg-surface">
        {shown.length === 0 ? (
          <p className="m-0 px-3 py-2 font-ui text-ui-sm text-muted">Nothing matches.</p>
        ) : (
          shown.map((o) => {
            const on = draft.picked.includes(o.value);
            return (
              <button
                key={o.value}
                type="button"
                aria-pressed={on}
                disabled={locked}
                data-testid="round-option"
                data-value={o.value}
                onClick={() => onChange(togglePick(q, draft, o.value))}
                className={`flex w-full items-start gap-2 border-b border-line-soft px-3 py-1.5 text-left last:border-b-0 transition-colors duration-120 ease-out-strong focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus ${on ? "bg-accent-wash text-accent" : "text-text hover:bg-surface-raised"}`}
              >
                <span
                  aria-hidden
                  className={`mt-0.5 grid size-4 shrink-0 place-items-center ${multi ? "rounded-xs" : "rounded-full"} border ${on ? "border-accent bg-accent-fill text-on-accent" : "border-line bg-surface-raised"}`}
                >
                  <Check on={on} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-ui text-ui">{o.label}</span>
                  {o.explain ? (
                    <span className="block font-ui text-ui-sm text-muted">{o.explain}</span>
                  ) : null}
                </span>
                {q.recommended === o.value ? (
                  <span className="mt-0.5 shrink-0 font-ui text-micro font-semibold uppercase tracking-[0.06em] text-muted">
                    Suggested
                  </span>
                ) : null}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

function Question({
  q,
  index,
  draft,
  onChange,
  locked,
}: {
  q: StudioQuestion;
  index: number;
  draft: Draft;
  onChange: (d: Draft) => void;
  locked: boolean;
}) {
  const textId = useId();
  const answered = draftAnswer(q, draft) !== null;
  const hint = cardHint(q);
  return (
    <fieldset
      data-testid="round-question"
      data-topic={q.topic}
      data-kind={q.kind}
      data-answered={answered}
      className="m-0 flex min-w-0 flex-col gap-2 border-0 border-b border-line-soft p-0 pb-4 last:border-b-0"
    >
      <legend className="contents">
        <span className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-baseline">
          <span className="font-ui text-ui-sm font-semibold tabular-nums text-muted">
            {index + 1}
          </span>
          <span data-align="question" className="font-text text-[16px] leading-[1.35] text-text">
            {q.text}
          </span>
        </span>
      </legend>
      <div className="flex min-w-0 flex-col gap-2 pl-6">
        {hint ? (
          <p data-align="answer" className="m-0 font-ui text-ui-sm text-muted">
            {hint}
          </p>
        ) : null}
        {q.options.length > 0 ? (
          q.kind === "picker" ? (
            <Picker q={q} draft={draft} onChange={onChange} locked={locked} />
          ) : (
            <Chips q={q} draft={draft} onChange={onChange} locked={locked} />
          )
        ) : null}
        {q.allowText ? (
          <>
            <label htmlFor={textId} className="sr-only">
              Your answer
            </label>
            <textarea
              id={textId}
              rows={2}
              maxLength={500}
              disabled={locked}
              value={draft.text}
              data-testid="round-text"
              placeholder={q.options.length > 0 ? "Or in your own words" : "Your answer"}
              onChange={(e) =>
                onChange({
                  ...draft,
                  text: e.target.value,
                  youDecide: false,
                  ...(e.target.value.trim() ? { picked: [] } : {}),
                })
              }
              className="block w-full resize-none rounded-md border border-line bg-surface-raised px-2.5 py-1.5 font-text text-[15px] leading-[1.4] text-text shadow-1 placeholder:font-ui placeholder:text-ui placeholder:text-faint focus-visible:border-accent focus-visible:outline-none"
            />
          </>
        ) : null}
        {q.allowYouDecide ? (
          <div>
            <button
              type="button"
              aria-pressed={draft.youDecide}
              disabled={locked}
              data-testid="round-you-decide"
              onClick={() => onChange({ picked: [], text: "", youDecide: !draft.youDecide })}
              className={`${CHIP} border-dashed ${draft.youDecide ? CHIP_ON : "border-line bg-transparent text-muted hover:border-faint hover:text-text"}`}
            >
              <Box on={draft.youDecide} round={false} />
              You decide
            </button>
          </div>
        ) : null}
      </div>
    </fieldset>
  );
}

export function RoundCard({ round, questions, onAnswer, className = "" }: RoundCardProps) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    Object.fromEntries(questions.map((q) => [q.id, initialDraft(q)])),
  );
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { answers, missing } = roundAnswers(questions, drafts);
  const done = questions.length - missing;
  const headingId = useId();

  const send = () => {
    if (!answers || sending) return;
    setSending(true);
    setError(null);
    onAnswer(answers).then(
      () => setSending(false),
      (e: unknown) => {
        setSending(false);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };

  return (
    <section
      data-testid="round-card"
      data-check-frame="Round card"
      data-round={round}
      aria-labelledby={headingId}
      className={`bw-paper flex h-full min-h-0 w-full max-w-[600px] flex-col overflow-hidden rounded-md border border-line bg-surface-raised shadow-2 ${className}`}
    >
      <header className="flex shrink-0 items-center gap-3 border-b border-line-soft px-5 py-2.5">
        <h2 id={headingId} className="m-0 min-w-0 flex-1 truncate font-ui text-ui text-text">
          <span className="font-semibold">Round {round}</span>
          <span className="text-muted"> · The Director asks before the brief</span>
        </h2>
        <NeedsYouBadge />
      </header>
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pt-3.5 pb-4">
          {questions.map((q, i) => (
            <Question
              key={q.id}
              q={q}
              index={i}
              locked={sending}
              draft={drafts[q.id] ?? initialDraft(q)}
              onChange={(d) => setDrafts((all) => ({ ...all, [q.id]: d }))}
            />
          ))}
        </div>
        <footer className="flex shrink-0 items-center gap-3 border-t border-line-soft px-5 py-2.5">
          <p
            className={`m-0 min-w-0 flex-1 font-ui text-ui-sm ${error ? "text-danger" : "text-muted"}`}
            role={error ? "alert" : undefined}
            aria-live="polite"
          >
            {error ?? (
              <span className="tabular-nums" data-testid="round-progress">
                {done === questions.length
                  ? `All ${questions.length} answered: ready to send`
                  : `${questions.length - done} of ${questions.length} still need an answer`}
              </span>
            )}
          </p>
          <Button
            type="submit"
            variant="primary"
            data-testid="round-send"
            disabled={answers === null}
            loading={sending}
            loadingLabel="Sending…"
          >
            Send answers
          </Button>
        </footer>
      </form>
    </section>
  );
}
