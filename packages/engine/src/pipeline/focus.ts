/** Which board element an agent's streamed output is currently about. */
interface Focus {
  kind: "place" | "cast" | "object";
  factIds: [string];
}

export interface FocusTrackerOptions {
  onFocus: (focus: Focus) => void;
  now?: () => number;
  /**
   * Dataset mode: announce quoted slugs this returns a kind for ("character" → cast, "place", "object"; any
   * other kind is ignored). When omitted, the legacy `char.`/`place.`/`obj.` ids are tracked as before.
   */
  kindOf?: (id: string) => string | undefined;
}

const SLUG_KIND: Record<string, Focus["kind"]> = {
  character: "cast",
  place: "place",
  object: "object",
};
/** A complete quoted slug: the closing quote is what says the id has fully streamed. */
const QUOTED_SLUG = /"([a-z0-9]+(?:-[a-z0-9]+)*)"/g;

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
      if (opts.kindOf) {
        let lastEnd = -1;
        let hit: { id: string; kind: Focus["kind"] } | undefined;
        for (const m of pending.matchAll(QUOTED_SLUG)) {
          lastEnd = m.index + m[0].length;
          const id = m[1] ?? "";
          const kind = SLUG_KIND[opts.kindOf(id) ?? ""];
          if (kind !== undefined) hit = { id, kind };
        }
        pending = lastEnd < 0 ? pending.slice(-TAIL) : pending.slice(lastEnd);
        if (!hit || hit.id === lastId || now() - lastAt < MIN_GAP_MS) return;
        lastId = hit.id;
        lastAt = now();
        opts.onFocus({ kind: hit.kind, factIds: [hit.id] });
        return;
      }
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
