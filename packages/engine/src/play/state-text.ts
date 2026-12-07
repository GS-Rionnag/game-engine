/**
 * What a play tool answers (Q1 C25): the game's state as text, at most 8 KiB. Frame, outcome, proof eligibility, the
 * player box, the HUD, timers as absolute frames, the ≤ 40 entities nearest the player, the events since the last
 * call and the text first shown since the last call. Every string from the game is untrusted: it is quoted as JSON
 * (so it can never pass for one of our lines), stripped of control characters and capped.
 */
import type { EntityBox, GameEvent, Snapshot, TextEntry } from "@ce/contracts";

export const STATE_TEXT_MAX_BYTES = 8 * 1024;
export const NEAREST_ENTITIES = 40;
const EVENT_LINES = 40;
const TEXT_LINES = 30;
const STRING_MAX = 120;
const DATA_MAX = 160;
const FPS = 60;

export interface StateTextInput {
  /** What happened, one line (e.g. "Held right for 30 frames (frames 120 → 150)."). */
  head?: string;
  snap: Snapshot;
  eligible: boolean;
  entities: readonly EntityBox[];
  events: readonly GameEvent[];
  text: readonly TextEntry[];
  /** Extra lines after the head: the route note, page errors. */
  notes?: readonly string[];
}

const encoder = new TextEncoder();

/** A game string as a short JSON literal: control characters removed, at most `max` characters. */
/** A game string on one line: control and line-separator characters become spaces, at most `max` characters. */
function oneLine(s: string, max = STRING_MAX): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
  const clean = s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ");
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** A game string as a short JSON literal on one line (so it can never pass for one of our lines). */
export function quote(s: string, max = STRING_MAX): string {
  return JSON.stringify(oneLine(s, max));
}

const num = (n: number | undefined): string =>
  n === undefined ? "?" : Number.isInteger(n) ? String(n) : n.toFixed(1);

const box = (e: EntityBox): string =>
  `x ${num(e.x)} y ${num(e.y)} w ${num(e.w)} h ${num(e.h)}` +
  (e.vx !== undefined || e.vy !== undefined ? ` vx ${num(e.vx ?? 0)} vy ${num(e.vy ?? 0)}` : "") +
  (e.z !== undefined ? ` z ${num(e.z)}` : "");

const centre = (e: EntityBox) => ({ x: e.x + e.w / 2, y: e.y + e.h / 2 });

function nearest(
  entities: readonly EntityBox[],
  player: EntityBox | undefined,
): { list: EntityBox[]; total: number } {
  const others = entities.filter(
    (e) => player === undefined || !(e.id === player.id && e.type === player.type),
  );
  if (player === undefined)
    return { list: others.slice(0, NEAREST_ENTITIES), total: others.length };
  const p = centre(player);
  const d = (e: EntityBox) => {
    const c = centre(e);
    return (c.x - p.x) ** 2 + (c.y - p.y) ** 2;
  };
  const list = others
    .map((e) => ({ e, d: d(e) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, NEAREST_ENTITIES)
    .map((x) => x.e);
  return { list, total: others.length };
}

function eventLine(e: GameEvent): string {
  if (e.data === undefined) return `f${e.f} ${e.type}`;
  return `f${e.f} ${e.type} ${oneLine(JSON.stringify(e.data), DATA_MAX)}`;
}

/** Lines joined, cut to the byte cap on a line boundary with a note saying so. */
function fit(lines: readonly string[], max: number): string {
  const out: string[] = [];
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const n = encoder.encode(line).length + 1;
    if (used + n > max - 64) {
      out.push(`[${lines.length - i} more lines not shown]`);
      break;
    }
    out.push(line);
    used += n;
  }
  return out.join("\n");
}

export function stateText(i: StateTextInput): string {
  const s = i.snap;
  const lines: string[] = [];
  if (i.head !== undefined) lines.push(i.head);
  for (const n of i.notes ?? []) lines.push(n);
  lines.push(
    `frame ${s.frame} (${(s.frame / FPS).toFixed(2)} s) · won ${s.won ? "YES" : "no"} · lost ${
      s.lost ? "YES" : "no"
    } · proofEligible ${i.eligible ? "yes" : "no"}`,
  );
  lines.push(`held: ${s.held.length > 0 ? s.held.join(", ") : "nothing"}`);
  const p = s.player;
  lines.push(
    p === undefined
      ? "player: (the game reports no player entity)"
      : `player ${quote(p.id, 40)}: ${box(p)}${p.grounded !== undefined ? ` grounded ${p.grounded ? "yes" : "no"}` : ""}`,
  );
  const hud = Object.entries(s.hud);
  if (hud.length > 0) {
    lines.push(
      `hud: ${hud.map(([k, v]) => `${quote(k, 40)}=${typeof v === "string" ? quote(v, 80) : String(v)}`).join(" ")}`,
    );
  }
  if (s.timers.length > 0) {
    lines.push(
      `timers (absolute frames): ${s.timers
        .map(
          (t) =>
            `${quote(t.id, 40)} changes at f${t.nextChangeFrame} (in ${t.nextChangeFrame - s.frame})`,
        )
        .join("; ")}`,
    );
  }
  const { list: near, total } = nearest(i.entities, p);
  if (near.length > 0) {
    lines.push(
      `entities (${near.length} of ${total}${p !== undefined ? ", nearest the player first" : ""}):`,
    );
    for (const e of near) {
      const rel =
        p !== undefined
          ? ` (dx ${num(centre(e).x - centre(p).x)}, dy ${num(centre(e).y - centre(p).y)})`
          : "";
      lines.push(`- ${quote(e.type, 40)} ${quote(e.id, 40)}: ${box(e)}${rel}`);
    }
  } else {
    lines.push("entities: none");
  }
  if (i.events.length > 0) {
    lines.push(`events since the last call (${i.events.length}):`);
    const shown = i.events.slice(-EVENT_LINES);
    if (shown.length < i.events.length)
      lines.push(`[${i.events.length - shown.length} earlier events not shown]`);
    for (const e of shown) lines.push(`- ${eventLine(e)}`);
  }
  if (i.text.length > 0) {
    lines.push(`text first shown since the last call (${i.text.length}):`);
    const shown = i.text.slice(-TEXT_LINES);
    if (shown.length < i.text.length)
      lines.push(`[${i.text.length - shown.length} earlier lines not shown]`);
    for (const t of shown) lines.push(`- f${t.f}–f${t.until} ${t.source} ${quote(t.text)}`);
  }
  return fit(lines, STATE_TEXT_MAX_BYTES);
}
