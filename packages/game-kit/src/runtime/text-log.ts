// Run-time text capture (plan item 31; test builds only). Every sim frame the tester sweeps visible text (engine scan,
// `ce.ui`, DOM); every render the canvas hook reports `fillText`/`strokeText`. Observations merge into runs
// `{f, until, text, source, box}`: a run continues while the same text from the same source is seen on consecutive
// sim frames; a gap starts a new run. `ce.credits` text never reaches the log (it is not drawn through these paths).
// Uses only captured built-ins (intrinsics.ts). Runs inside the game sandbox; canvas prototypes are injected.
import type { TextBox, TextEntry } from "@ce/contracts";
import type { TextDraft } from "./game";
import {
  $apply,
  $defineProperty,
  $getOwnPropertyDescriptor,
  $getPrototypeOf,
  $isFinite,
  append,
  charCodeAt,
  dict,
  hasOwn,
  strSlice,
  strTrim,
} from "./intrinsics";

const TEXT_MAX = 500;

/** The descriptor of `key` on `o` or its prototype chain. */
function protoDescriptor(o: object, key: string): PropertyDescriptor | undefined {
  for (let p: unknown = o; typeof p === "object" && p !== null; p = $getPrototypeOf(p)) {
    const d = $getOwnPropertyDescriptor(p, key);
    if (d !== undefined) return d;
  }
  return undefined;
}
const CURRENT_MAX = 1024;

export interface TextLog {
  /** Records the drafts seen at sim frame `frame` (frames never go backwards between `clear`s). */
  observe(frame: number, drafts: readonly TextDraft[]): void;
  /** Runs still visible at or after `sinceFrame` (`until >= sinceFrame`), oldest first, at most `max`. */
  since(sinceFrame: number, max: number): TextEntry[];
  /** Boxes of the text seen at the latest observed frame, at most `max`. */
  bounds(max: number): TextBox[];
  /** Runs dropped because the log was full. */
  dropped(): number;
  clear(): void;
}

/** Trims, and caps at 500 UTF-16 units without splitting a surrogate pair. Empty → undefined. */
function cleanText(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let t = strTrim(raw);
  if (t.length === 0) return undefined;
  if (t.length > TEXT_MAX) {
    let end = TEXT_MAX;
    const c = charCodeAt(t, end - 1);
    if (c >= 0xd800 && c <= 0xdbff) end--;
    t = strSlice(t, 0, end);
  }
  return t;
}

function toBox(text: string, b: TextDraft["box"]): TextBox | undefined {
  if (b === undefined || b === null || typeof b !== "object") return undefined;
  const { x, y, w, h } = b;
  if (!$isFinite(x) || !$isFinite(y) || !$isFinite(w) || !$isFinite(h)) return undefined;
  // biome-ignore lint/complexity/useMathMinMax: live Math.max is patchable after load; this path uses no live built-ins.
  const pos = (n: number): number => (n > 0 ? n : 0);
  return { x, y, w: pos(w), h: pos(h), text, clipped: b.clipped === true };
}

const copyBox = (b: TextBox): TextBox => ({
  x: b.x,
  y: b.y,
  w: b.w,
  h: b.h,
  text: b.text,
  clipped: b.clipped,
});

/** A run as stored: `box` is always an own key (possibly undefined). */
interface Run {
  f: number;
  until: number;
  text: string;
  source: TextEntry["source"];
  box: TextBox | undefined;
}

export function createTextLog(maxEntries = 20_000): TextLog {
  let runs: Run[] = [];
  /** key → index into `runs` of the newest run for that key. */
  let open = dict<number>();
  let lastFrame = -1;
  let current: TextBox[] = [];
  let droppedCount = 0;

  return {
    observe(frame, drafts) {
      if (frame !== lastFrame) {
        lastFrame = frame;
        current = [];
      }
      for (let i = 0; i < drafts.length; i++) {
        const d = drafts[i] as TextDraft;
        const text = cleanText(d.text);
        if (text === undefined) continue;
        const box = hasOwn(d, "box") ? toBox(text, d.box) : undefined;
        if (box !== undefined && current.length < CURRENT_MAX) append(current, box);
        const key = `${d.source}\u0000${text}`;
        const run = key in open ? runs[open[key] as number] : undefined;
        if (run !== undefined && run.until >= frame - 1) {
          if (frame > run.until) run.until = frame;
          continue;
        }
        if (runs.length >= maxEntries) {
          droppedCount++;
          continue;
        }
        open[key] = runs.length;
        append(runs, { f: frame, until: frame, text, source: d.source, box });
      }
    },
    since(sinceFrame, max) {
      const out: TextEntry[] = [];
      for (let i = 0; i < runs.length && out.length < max; i++) {
        const r = runs[i] as Run;
        if (r.until < sinceFrame) continue;
        append(
          out,
          r.box !== undefined
            ? { f: r.f, until: r.until, text: r.text, source: r.source, box: copyBox(r.box) }
            : { f: r.f, until: r.until, text: r.text, source: r.source },
        );
      }
      return out;
    },
    bounds(max) {
      const out: TextBox[] = [];
      for (let i = 0; i < current.length && i < max; i++)
        append(out, copyBox(current[i] as TextBox));
      return out;
    },
    dropped: () => droppedCount,
    clear() {
      runs = [];
      open = dict();
      lastFrame = -1;
      current = [];
      droppedCount = 0;
    },
  };
}

/** The parts of a 2D context the hook reads. */
interface Ctx2DLike {
  canvas?: { width?: number; height?: number };
  measureText?(text: string): {
    width: number;
    actualBoundingBoxAscent?: number;
    actualBoundingBoxDescent?: number;
  };
}

/**
 * Wraps `fillText`/`strokeText` on each prototype (CanvasRenderingContext2D, OffscreenCanvasRenderingContext2D) so
 * every draw reports a `source: "canvas"` draft to `sink`. The bridge installs it before game code loads, so a game
 * cannot grab the originals; with `lock` the wrappers are non-writable and non-configurable, so it cannot restore them
 * either. Sink errors never break drawing. Returns an uninstaller (a no-op when locked).
 */
export function hookCanvasText(
  protos: readonly object[],
  sink: (d: TextDraft) => void,
  lock = false,
): () => void {
  const undo: (() => void)[] = [];
  const names = ["fillText", "strokeText"] as const;
  for (let p = 0; p < protos.length; p++) {
    const proto = protos[p] as object;
    for (let n = 0; n < names.length; n++) {
      const name = names[n] as (typeof names)[number];
      const original = (proto as Record<string, unknown>)[name];
      if (typeof original !== "function") continue;
      // Captured now, next to the originals: a game that later patches `measureText` or the `canvas` getter on the
      // prototype cannot change the boxes we log. (A context without a `canvas` accessor — a test fake — falls back
      // to its own data property.)
      const measure = (proto as Record<string, unknown>).measureText;
      const canvasGet = protoDescriptor(proto, "canvas")?.get;
      const wrapped = function (this: Ctx2DLike, ...args: unknown[]): unknown {
        try {
          const text = args[0];
          const x = args[1];
          const y = args[2];
          const maxWidth = args[3];
          if (typeof text === "string" && typeof x === "number" && typeof y === "number") {
            const m =
              typeof measure === "function"
                ? ($apply(measure, this, [text]) as ReturnType<
                    NonNullable<Ctx2DLike["measureText"]>
                  >)
                : undefined;
            let w = m?.width ?? 0;
            if (typeof maxWidth === "number" && maxWidth < w) w = maxWidth;
            const ascent = m?.actualBoundingBoxAscent ?? 0;
            const h = ascent + (m?.actualBoundingBoxDescent ?? 0);
            const canvas = (
              canvasGet !== undefined
                ? $apply(canvasGet, this, [])
                : $getOwnPropertyDescriptor(this, "canvas")?.value
            ) as Ctx2DLike["canvas"];
            const cw = canvas?.width;
            const ch = canvas?.height;
            const clipped =
              x < 0 ||
              y - ascent < 0 ||
              (typeof cw === "number" && x + w > cw) ||
              (typeof ch === "number" && y - ascent + h > ch);
            sink({ text, source: "canvas", box: { x, y: y - ascent, w, h, clipped } });
          }
        } catch {
          // Capture must never break the game's drawing.
        }
        return $apply(original as (...a: unknown[]) => unknown, this, args);
      };
      $defineProperty(proto, name, { value: wrapped, writable: !lock, configurable: !lock });
      if (lock) continue;
      append(undo, () =>
        $defineProperty(proto, name, { value: original, writable: true, configurable: true }),
      );
    }
  }
  return () => {
    for (let i = 0; i < undo.length; i++) (undo[i] as () => void)();
  };
}
