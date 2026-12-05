import { useId, useState } from "react";
import { initialSelection, type QuestionOption } from "./question-picker";

export interface QuestionPickerProps {
  /** The question, set in the serif (words from the Director). */
  question: string;
  options: readonly QuestionOption[];
  /** Controlled selection. */
  value?: string;
  /** Uncontrolled start; defaults to the suggested option. */
  defaultValue?: string;
  onChange?: (id: string) => void;
  /** Radio group name. Generated when omitted; give each question its own. */
  name?: string;
  className?: string;
}

/**
 * One setup question (DESIGN.md 5): a native radio group drawn as selectable cards. Arrow keys move within the
 * group and select (native radio behaviour); Tab moves to the next group. The suggested answer is preselected.
 */
export function QuestionPicker({
  question,
  options,
  value,
  defaultValue,
  onChange,
  name,
  className = "",
}: QuestionPickerProps) {
  const uid = useId();
  const groupName = name ?? `q-${uid}`;
  const [inner, setInner] = useState(() => initialSelection(options, defaultValue));
  const selected = value ?? inner;

  return (
    <fieldset className={`m-0 min-w-0 border-0 p-0 ${className}`}>
      <legend className="mb-2.5 p-0 font-text text-read text-text">{question}</legend>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(10.5rem,1fr))] gap-2">
        {options.map((o) => (
          <label key={o.id} className="group relative block cursor-pointer">
            <input
              type="radio"
              name={groupName}
              value={o.id}
              checked={o.id === selected}
              onChange={() => {
                setInner(o.id);
                onChange?.(o.id);
              }}
              className="peer sr-only"
            />
            <span className="flex h-full min-h-14 items-start gap-2.5 rounded-md border border-line bg-surface px-3 py-2.5 shadow-1 transition-[transform,background-color,border-color] duration-120 ease-out-strong peer-checked:border-accent peer-checked:bg-accent-wash peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus peer-active:scale-[.97] hover:border-faint peer-checked:hover:border-accent">
              {/* radio mark: a ring that fills with a dot; the check is also in the accessible state */}
              <span
                aria-hidden
                className="mt-0.5 grid size-3.5 shrink-0 place-items-center rounded-full border border-faint bg-surface-raised transition-[border-color] duration-120 ease-out-strong group-has-[:checked]:border-accent"
              >
                <span className="size-1.5 scale-0 rounded-full bg-accent opacity-0 transition-[transform,opacity] duration-120 ease-out-strong group-has-[:checked]:scale-100 group-has-[:checked]:opacity-100" />
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ui font-medium text-text">
                  {o.label}
                  {o.suggested ? (
                    <span className="rounded-xs bg-accent-wash px-1.5 py-[3px] text-micro font-medium text-accent group-has-[:checked]:bg-surface-raised">
                      Suggested
                    </span>
                  ) : null}
                </span>
                {o.description ? (
                  <span className="text-ui-sm text-muted">{o.description}</span>
                ) : null}
              </span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
