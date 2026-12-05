export interface QuestionOption {
  id: string;
  label: string;
  description?: string;
  /** The Director's suggested answer. Preselected when nothing else is chosen, and marked "Suggested". */
  suggested?: boolean;
}

/** The option selected before the user touches anything: explicit default, else the suggested one, else the first. */
export function initialSelection(
  options: readonly QuestionOption[],
  defaultValue?: string,
): string | undefined {
  if (defaultValue !== undefined && options.some((o) => o.id === defaultValue)) return defaultValue;
  return (options.find((o) => o.suggested) ?? options[0])?.id;
}
