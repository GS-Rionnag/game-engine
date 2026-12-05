/** Which board element an agent's streamed output is currently about. */
interface Focus {
  kind: "place" | "cast" | "object";
  factIds: [string];
}

export interface FocusTrackerOptions {
  onFocus: (focus: Focus) => void;
  now?: () => number;
}

const KIND: Record<string, Focus["kind"]> = { char: "cast", place: "place", obj: "object" };
/** An id counts once a character follows it, so "char.ali" waiting for "ce" is not announced. */
const ID = /\b(char|place|obj)\.[a-z0-9-]+(?=[^a-z0-9-])/g;
/** Longest id plus slack: all that has to be kept to complete an id split across deltas. */
const TAIL = 80;
/** At most four hints a second. */
const MIN_GAP_MS = 250;

/**
 * Watches an agent's streamed (partial JSON) text for fact ids and reports the latest one as a
 * focus hint, throttled and without repeating the id it announced last. Hints are for the live
 * view's hand cursor, so a dropped one costs nothing: the next id replaces it.
 */
export function createFocusTracker(opts: FocusTrackerOptions): { push(delta: string): void } {
  const now = opts.now ?? Date.now;
  let pending = "";
  let lastId: string | undefined;
  let lastAt = Number.NEGATIVE_INFINITY;

  return {
    push(delta) {
      pending += delta;
      let latest: RegExpExecArray | undefined;
      for (const m of pending.matchAll(ID)) latest = m;
      if (!latest) {
        pending = pending.slice(-TAIL);
        return;
      }
      pending = pending.slice(latest.index + latest[0].length);
      const id = latest[0];
      const kind = KIND[latest[1] ?? ""];
      if (kind === undefined || id === lastId || now() - lastAt < MIN_GAP_MS) return;
      lastId = id;
      lastAt = now();
      opts.onFocus({ kind, factIds: [id] });
    },
  };
}
